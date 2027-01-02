import { expect } from "vitest";
import type { ProposalCommand, ProposalList } from "shared/DTO/actionProposals.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { ActionUseReceipt, EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { PcFeatureId, PcPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { UseStep } from "shared/domain/dnd5e/useRules.js";
import type { SpellCast } from "shared/domain/dnd5e/spellCast.js";
import type { DnD5eEntityDetails, EntitySpellcasting } from "shared/domain/encounters/dnd5e/entity.js";
import { creatureSource } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { pcFeatureValueMark } from "shared/domain/encounters/dnd5e/pcFeatureValueMarks.js";
import { listedSpells, paymentsFor, sourceNames } from "shared/domain/encounters/dnd5e/useAction/creatureSpells.js";
import type { UseActionRequest, UseIntent, UseRow } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import { createGm } from "../support/factories.js";
import { asToken, createHttpAgent } from "../support/http.js";
import { rebuild } from "../support/markedHunt.js";
import { emitWithAck } from "../support/socket.js";
import { encounterRequest } from "./encounters.js";
import { CAPTAIN, LIN, ORIN, reactionTable } from "./reactionTable.js";

const some = { who: "creatures", count: { base: 1 } } as const;
const area = { who: "creatures", count: null } as const;
const save = (ability: "dex" | "wis") => ({ kind: "save", ability }) as const;

const BLADE = { name: "Blade", actionType: "action" as const, description: "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage." };
/** The captain's one attack, as its stat block has it. */
export const blade = creatureSource({ actions: [BLADE] }, { section: "action", name: "Blade" });

/** Spells of our own, one for each way a cast can go. */
const SPELLS = {
  mend: { level: 1, cast: { steps: [{ targets: some, test: null, results: [{ on: "always", kind: "heal", amount: { dice: { base: 2, sides: 8, perLevel: 2 }, modifier: true } }] }] } },
  burst: { level: 3, cast: { steps: [{ targets: area, test: save("dex"), results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], half: true, amount: { dice: { base: 8, sides: 6 } } }] }] } },
  rays: { level: 1, cast: { steps: [{ targets: { ...some, count: { base: 3 }, repeat: true }, test: { kind: "attack", reach: "ranged" }, results: [
    { on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 2, sides: 6 } } }] }] } },
  shard: { level: 1, cast: { steps: [
    { targets: some, test: { kind: "attack", reach: "ranged" }, results: [{ on: "landed", kind: "damage", damageTypes: ["piercing"], amount: { dice: { base: 1, sides: 10 } } }] },
    { targets: area, test: save("dex"), results: [{ on: "landed", kind: "damage", damageTypes: ["cold"], amount: { dice: { base: 2, sides: 6 } } }] },
  ] } },
  courage: { level: 1, concentration: true, cast: { steps: [{ targets: { ...some, count: { base: 3 } }, test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, reminders: [{ context: "active", text: "Stands firm." }] } } },
  hold: { level: 2, concentration: true, cast: { steps: [{ targets: some, test: save("wis"), results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, conditions: [{ name: "paralyzed" }], saves: [
      { ability: "wis", anchor: "target", boundary: "end", dc: { kind: "sourceDC" }, onSuccess: "endRecipient", onFailure: "continue" },
    ] } } },
  grip: { level: 2, concentration: true, cast: { steps: [{ targets: some, test: save("wis"), results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, conditions: [{ name: "paralyzed" }] } } },
  shell: { level: 1, cast: { steps: [{ targets: some, test: null, results: [{ on: "always", kind: "tempHp", amount: { flat: { base: 8 } } }] }] } },
  word: { level: 3, cast: { steps: [{ targets: some, test: { kind: "hp", atMost: 100 }, results: [{ on: "landed", kind: "life", becomes: "dead" }] }] } },
  stride: { level: 2, cast: { steps: [] } },
  snare: { level: 2, concentration: true, cast: { steps: [
    { targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] },
    { targets: area, test: save("dex"), results: [{ on: "landed", kind: "effect", variant: "caught" }] },
  ], effect: { duration: { kind: "manual" }, variants: [{ key: "caught", name: "Caught",
    rules: { concentration: false, conditions: [{ name: "restrained" }], endsWhen: ["sourceConcentrationEnds"] } }] } } },
  guard: { level: 2, concentration: true, cast: { steps: [
    { targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] },
    { when: ["enters"], targets: area, test: save("wis"), results: [{ on: "landed", kind: "damage", damageTypes: ["radiant"], half: true, amount: { dice: { base: 3, sides: 8, perLevel: 1 } } }] },
  ], effect: { duration: { kind: "manual" } } } },
  bane: { level: 1, cast: { steps: [{ targets: some, test: save("wis"), results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, variants: [{ key: "slow", name: "Slow", rules: {} }, { key: "weak", name: "Weak", rules: {} }] } } },
  rush: { level: 3, concentration: true, cast: { steps: [
    { targets: some, test: null, results: [{ on: "always", kind: "effect" }] },
    { when: ["ends"], targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "effect", variant: "tired" }] },
  ], effect: { duration: { kind: "manual" }, extraAction: true, afterwards: "Weary.", variants: [{ key: "tired", name: "Tired", rules: { concentration: false, extraAction: false, conditions: [{ name: "incapacitated" }] } }] } } },
  Darkness: { level: 2, concentration: true, cast: { steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" } } } },
  venom: { level: 1, cast: { steps: [
    { targets: some, test: save("wis"), results: [{ on: "landed", kind: "effect" }] },
    { when: ["targetTurnStart"], targets: some, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["poison"], amount: { dice: { base: 1, sides: 6 } } }] },
  ], effect: { duration: { kind: "manual" }, conditions: [{ name: "poisoned" }] } } },
  spark: { level: 0, cast: { steps: [] } },
  splash: { level: 0, school: "evocation", cast: { steps: [{ targets: area, test: save("dex"), results: [{ on: "landed", kind: "damage", damageTypes: ["acid"], amount: { dice: { base: 1, sides: 6, perLevel: 1 } } }] }] } },
  charm: { level: 2, school: "enchantment", concentration: true, cast: { steps: [{ targets: { who: "creatures", count: { base: 1, perLevel: 1 } }, test: save("wis"), results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, conditions: [{ name: "paralyzed" }] } } },
  swift: { level: 1, castingTime: "1 bonus action", cast: { steps: [{ targets: some, test: null, results: [{ on: "always", kind: "heal", amount: { dice: { base: 2, sides: 4 } } }] }] } },
  ward: { level: 1, castingTime: "1 reaction", cast: { steps: [] } },
} satisfies Record<string, { level: number; school?: Spell["school"]; concentration?: true; castingTime?: string; cast: SpellCast }>;
export type SpellName = keyof typeof SPELLS;

const hits: UseStep["results"] = [{ on: "always", kind: "damage", damageTypes: ["radiant"], amount: { dice: { base: 1, sides: 4 } } }, { on: "always", kind: "effect" }];
/** The uses of one feature of our own, one for each way a feature is paid, rolled and left. Its card shows 1d10 + the Cleric level and a DC. */
const USES = {
  quick: { name: "Quickened Spell", onCast: { group: "metamagic", takes: "bonus action" }, limit: "turn", cost: { pool: "breath", amount: 2 }, steps: [] },
  heightened: { name: "Heightened Spell", onCast: { group: "metamagic", change: "heightened" }, cost: { pool: "breath", amount: 2 }, steps: [] },
  careful: { name: "Careful Spell", onCast: { group: "metamagic", change: "careful" }, cost: { pool: "breath", amount: 1 }, steps: [] },
  sculpt: { name: "Sculpt Spells", onCast: { school: "evocation", change: "sculpt" }, steps: [] },
  split: { name: "Split Enchantment", onCast: { school: "enchantment", slot: true, change: "twin" }, cost: { pool: "breath", amount: 1 }, steps: [] },
  subtle: { name: "Subtle Spell", onCast: { group: "metamagic" }, cost: { pool: "breath", amount: 1 }, steps: [] },
  mend: { name: "Second Wind", timing: "bonus action", cost: { pool: "breath", amount: 1 },
    steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: { printed: true } }] }] },
  stun: { name: "Stunning Blow", cost: { pool: "breath", amount: 2 },
    steps: [{ targets: some, test: { kind: "save", ability: "con" }, results: [{ on: "landed", kind: "effect", variant: "stunned" }, { on: "resisted", kind: "effect", variant: "slowed" }] }],
    effect: { duration: { kind: "manual" }, variants: [{ key: "stunned", name: "Stunned", rules: { conditions: [{ name: "stunned" }] } }, { key: "slowed", name: "Slowed", rules: {} }] } },
  inspire: { name: "Inspiration", timing: "bonus action", cost: { pool: "breath", amount: 1 }, steps: [{ targets: some, test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, shows: "printed" } },
  settle: { name: "Settle", endsConcentration: true, steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "tempHp", amount: { printed: true } }, { on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, losesTempHp: true, afterwards: "Tired." } },
  mantle: { name: "Mantle", concentration: true, steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }], effect: { duration: { kind: "manual" } } },
  touch: { name: "Touch", cost: { pool: "breath", per: { hp: 1, condition: 2 } }, steps: [{ targets: some, test: null, results: [
    { on: "always", kind: "heal", amount: "byHand" }, { on: "always", kind: "end", conditions: ["poisoned", "stunned"] }] }] },
  turn: { name: "Turn", cost: { pool: "breath", amount: 1 }, steps: [{ targets: area, test: save("wis"), results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, conditions: [{ name: "frightened" }] } },
  sear: { name: "Sear", with: "turn", steps: [{ targets: { who: "affected" }, test: null, results: [
    { on: "always", kind: "damage", damageTypes: ["radiant"], amount: { printed: true } }, { on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" } } },
  lash: { name: "Lash", steps: [{ targets: some, test: null, results: hits }, { targets: some, test: null, results: hits }], effect: { duration: { kind: "manual" } } },
  brand: { name: "Brand", with: "lash", steps: [{ targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "effect" }] }], effect: { duration: { kind: "manual" } } },
  strike: { name: "Quick Strike", limit: "turn", steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "tempHp", amount: "byHand" }] }] },
  surge: { name: "Surge", cost: { pool: "breath", amount: 1 }, steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "extraAction" }] }] },
  vigor: { name: "Vigor", cost: { pool: "breath", amount: 1 }, steps: [
    { targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: { plus: [{ of: "classLevel", times: 2 }] } }, { on: "always", kind: "effect" }] },
    { when: ["casterTurnStart"], targets: { who: "self" }, test: null, results: [{ on: "always", kind: "tempHp", amount: { flat: { base: 1 }, plus: [{ of: "classLevel", times: 0.5 }] } }] },
  ], effect: { duration: { kind: "manual" } } },
  twofold: { name: "Twofold", cost: { pool: "breath", amount: 2 }, slot: { kind: "slot", level: 1 }, steps: [] },
} satisfies Record<string, Omit<FeatureUse, "key">>;
export type UseName = keyof typeof USES;
const usesOf = (names = Object.keys(USES) as UseName[]): FeatureUse[] => names.map(key => ({ key, ...USES[key] }));

/** Lin is a level 5 healer with every spell above, a save DC of 11, and a feature with every use above and four breaths to pay them. */
export async function useTable() {
  const http = createHttpAgent();
  const author = await createGm();
  const placement = { campaignIds: null, hidden: false };
  const known = new Map<string, Spell>();
  const inputOf = (name: SpellName) => {
    const { cast, level, ...row } = SPELLS[name];
    const castingTime = "castingTime" in row ? row.castingTime : "1 action";
    const school = "school" in row ? row.school : "evocation";
    return { name, source: "IRONVALE", level, school, ritual: false, concentration: "concentration" in row, castingTime,
      castingUnit: castingTime.slice(2), range: "60 feet", components: { v: true, s: true, m: false }, materialConsumed: false, duration: "Instantaneous",
      description: "Text.", classes: [], damageTypes: [], saves: [], conditions: [], aliases: [], cast };
  };
  for (const name of Object.keys(SPELLS) as SpellName[]) {
    const answer = await asToken(http.post("/api/dnd5e/spells"), author.token).send({ ...inputOf(name), placement });
    expect(answer.status, answer.text).toBe(201);
    known.set(name, (answer.body as { spell: Spell }).spell);
  }
  const training = { kind: "feat", name: "Field Training", description: "Text.", placement: "global" };
  const { body } = await asToken(http.post("/api/dnd5e/pc-options"), author.token).send({ ...training, metadata: { uses: usesOf() } }).expect(201);
  const option = body as PcCatalogOptionDetail;
  const listed = (name: SpellName) => ({ name, source: "IRONVALE", spellId: known.get(name)!.id });
  const captainEntity = ((await asToken(http.post("/api/dnd5e/entities"), author.token).send({ placement, data: { role: "creature", name: "Captain", hp: 30,
    // Its lists, one for each way a stat block counts. The second block has no numbers of its own.
    spellcasting: [
      { name: "Spellcasting", ability: "wis", saveDc: 13, spellAttackBonus: 5, descriptions: [], levels: [{ level: 1, slots: 2, spells: [listed("mend")] }, { level: 3, slots: 1, spells: [listed("burst")] }],
        frequencyGroups: [{ frequency: "daily", count: 1, spells: [listed("guard"), listed("bane")] }, { frequency: "daily", count: 1, each: true, spells: [listed("shell"), listed("ward"), listed("rush")] }] },
      { name: "Relic", descriptions: [], frequencyGroups: [{ frequency: "daily", count: 1, spells: [listed("burst")] }] },
    ],
    actions: [BLADE] },
  }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
  const captain = captainEntity.templateId;
  const t = await reactionTable({ captain, character: ({ build, revisions }: PcSheet) => ({ expectedRevision: revisions.build, build: { ...build,
    startingClassId: "cleric", levels: [1, 2, 3, 4, 5].map(level => ({ level, classId: "cleric", spells: [] })),
    classes: [{ id: "cleric", origin: { name: "Cleric" }, level: 5, hitDie: 8, spellcasting: "full" }],
    features: [...build.features, { id: "training", name: "Field Training", source: { name: "Field Training" }, category: "class", classId: "cleric", choices: [], paragraphs: ["Text."],
      timing: "other", poolIds: ["breath"] }],
    pools: [{ id: "breath", label: "Breath", capacity: 4, source: { name: "Field Training" }, recovery: [{ on: "short", kind: "all" }] }],
    spellSources: [{ id: "cleric", origin: { name: "Cleric" }, classId: "cleric", ability: "wis", spells: [...known].map(([name, spell]) =>
      ({ id: name, name, source: "IRONVALE", level: spell.level, spellId: spell.id, availability: "alwaysPrepared" })) }],
  } }) });
  // Only an acquired option gives a counter its key, and a feature its link and its numbers.
  await rebuild(t.lin, build => {
    build.pools.find(pool => pool.label === "Breath")!.resourceKey = "breath";
    build.features.find(feature => feature.name === "Field Training")!.source = { name: "Field Training", catalogId: option.id, applied: [
      pcFeatureValueMark({ kind: "dice", by: "classLevel", plus: "classLevel", steps: [{ level: 1, count: 1, faces: 10 }] }), pcFeatureValueMark({ kind: "dc", abilities: ["wis"] })] };
  });
  const player = await t.join(t.mira);
  const { runId } = JSON.parse(await t.historyText(t.gm)) as { runId: string };
  const profiles = await getCombatProfiles([t.lin, t.captain]);
  const copy = (instanceId: number) => ({ instanceId, templateId: [t.captain, t.lin, t.orin, t.lin][instanceId] });
  const row = (target: number, outcome?: UseRow["outcome"], rest: Partial<UseRow> = {}): UseRow =>
    ({ step: 0, target: copy(target), ...(outcome && { outcome }), ...rest });
  const request = (intent: Pick<UseIntent, "source" | "payment"> & Partial<UseIntent>, rest: Partial<UseActionRequest> = {}): UseActionRequest => ({
    useId: crypto.randomUUID(), controllerRevision: profiles.find(profile => profile.id === copy(intent.actor?.instanceId ?? LIN).templateId)!.controllerRevision,
    intent: { runId, actor: copy(LIN), rows: [], totals: [], effect: null, added: [], ...intent }, ...rest,
  });
  /** A cast from the lowest slot, with what the table filled in. */
  const cast = (name: SpellName, intent: Partial<UseIntent> = {}, rest: Partial<UseActionRequest> = {}) => {
    const { id, revision, level } = known.get(name)!;
    return request({
      source: { kind: "spell", sourceId: "cleric", entryId: name, spell: { id, revision } } as UseIntent["source"],
      payment: { kind: "cast", casting: { kind: "slot", poolId: `slot:${level}` as PcPoolId } }, ...intent,
    }, rest);
  };
  /** A spell of the Captain's stat block, paid by its first way. */
  const creatureCast = (name: SpellName, intent: Partial<UseIntent> = {}, rest: Partial<UseActionRequest> = {}, block = "Spellcasting") => {
    const { spellcasting } = captainEntity, spell = known.get(name)!;
    const names = sourceNames(listedSpells({ spellcasting }).find(row => row.blockName === block && row.entry.name === name)!);
    const [{ casting, castLevel }] = paymentsFor({ spellcasting }, names, spell);
    return request({ actor: copy(CAPTAIN), source: { kind: "creatureSpell", ...names, castLevel, spell: { id: spell.id, revision: spell.revision } },
      payment: { kind: "cast", casting }, ...intent }, rest);
  };
  /** A use of the feature, with what the table filled in. */
  const use = (name: UseName, intent: Partial<UseIntent> = {}, rest: Partial<UseActionRequest> = {}) => request({
    source: { kind: "feature", featureId: "training" as PcFeatureId, use: name, option: { id: option.id, revision: option.revision! } },
    payment: "cost" in USES[name] ? { kind: "pool", poolId: "breath" as PcPoolId } : { kind: "none" }, ...intent,
  }, rest);
  /** The GM changes the Captain's lists. What is cast after it reads them as they are then. */
  const editCaptain = async (change: (blocks: EntitySpellcasting[]) => EntitySpellcasting[]) => {
    const spellcasting = change(structuredClone(captainEntity.spellcasting!));
    await asToken(http.put(`/api/dnd5e/entities/${captain}`), author.token).send({ data: { spellcasting } }).expect(200);
    captainEntity.spellcasting = spellcasting;
  };
  /** The GM leaves the feature only these uses in the Compendium. */
  const editUses = async (...names: UseName[]) => {
    await asToken(http.put(`/api/dnd5e/pc-options/${option.id}`), author.token).send({ kind: training.kind, name: training.name, description: training.description, expectedRevision: option.revision, metadata: { uses: usesOf(names) } }).expect(200);
  };
  /** The GM changes the spell in the Compendium. */
  const editSpell = async (name: SpellName, changes: Partial<Spell>) => {
    await asToken(http.put(`/api/dnd5e/spells/${known.get(name)!.id}`), author.token).send({ ...inputOf(name), ...changes }).expect(200);
  };
  const plain = (...targets: [step: number, target: number][]): UseActionRequest["defenses"] =>
    targets.map(([step, targetId]) => ({ step, facts: { targetId, status: "known", defenses: [] } }));
  const apply = async (values: UseActionRequest, client: typeof player | typeof t.table = player) => await emitWithAck(client.socket, "encounter:request",
    encounterRequest([{ type: "useAction", values }], { encounterId: t.encounterId, baseVersion: (await t.stored()).version })) as { success: boolean; error?: string };
  const accept = async (values: UseActionRequest, client: typeof player | typeof t.table = player) => {
    expect(await apply(values, client)).toEqual({ success: true });
    const { operationId } = (await t.entries(t.gm))[0];
    return operationId;
  };
  const url = `/api/dnd5e/encounters/${t.encounterId}/history/${runId}`;
  const propose = (command: ProposalCommand, who = t.mira) => asToken(t.http.post(`${url}/proposals`), who.token).send(command);
  const pending = async (who = t.mira) => ((await asToken(t.http.get(`${url}/proposals`), who.token).expect(200)).body as ProposalList).proposals;
  const receipt = async (useId: string, who = t.mira) => (await asToken(t.http.get(`${url}/uses/${useId}`), who.token).expect(200)).body as ActionUseReceipt;
  /** The row as this reader has it, or nothing. */
  const entry = async (operationId: string, who = t.mira) => (JSON.parse(await t.historyText(who, { mine: 0, undone: "show" })) as EncounterHistory)
    .entries.find(item => item.operationId === operationId);
  /** Turns it back, or forward again once it was undone. */
  const undo = async (operationId: string, gm = false) => {
    const correction = (await entry(operationId, gm ? t.gm : t.mira))?.correction;
    if (!correction?.ok) return correction ?? null;
    expect(await t.correct(gm ? t.table : player, correction.preview)).toEqual({ success: true });
    return true;
  };
  const member = async (id: number) => (await t.stored()).entityStates.find(entry => entry.instanceId === id)!;
  const left = async (id: string) => (await t.sheet()).calculated.pools.find(pool => pool.id === id)!.current;
  const effects = async () => ((await t.stored()).effects?.applications ?? []).map(app => ({ name: app.snapshot.name, on: app.recipients.map(entry => entry.instanceId) }));
  const held = async () => heldConcentration((await t.stored()).effects!, LIN);
  return { ...t, /** A named reaction. */ react: t.use, player, copy, row, request, cast, creatureCast, editCaptain, use, editSpell, editUses, plain, apply, accept, propose, pending, receipt, entry, undo, member, left, effects, held };
}
export { CAPTAIN, LIN, ORIN };
