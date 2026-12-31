import { expect } from "vitest";
import type { ProposalCommand, ProposalList } from "shared/DTO/actionProposals.js";
import type { ActionUseReceipt, EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { PcPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { SpellCast } from "shared/domain/dnd5e/spellCast.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { heldConcentration } from "shared/domain/encounters/dnd5e/combat/applications.js";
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
  ], effect: { duration: { kind: "manual" }, variants: [{ key: "tired", name: "Tired", rules: { concentration: false, conditions: [{ name: "incapacitated" }] } }] } } },
  Darkness: { level: 2, concentration: true, cast: { steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" } } } },
  spark: { level: 0, cast: { steps: [] } },
  swift: { level: 1, castingTime: "1 bonus action", cast: { steps: [{ targets: some, test: null, results: [{ on: "always", kind: "heal", amount: { dice: { base: 2, sides: 4 } } }] }] } },
  ward: { level: 1, castingTime: "1 reaction", cast: { steps: [] } },
} satisfies Record<string, { level: number; concentration?: true; castingTime?: string; cast: SpellCast }>;
export type SpellName = keyof typeof SPELLS;

/** Lin is a level 5 healer with every spell above, a save DC of 11 and a free second breath. */
export async function useTable() {
  const http = createHttpAgent();
  const author = await createGm();
  const placement = { campaignIds: null, hidden: false };
  const known = new Map<string, Spell>();
  const inputOf = (name: SpellName) => {
    const { cast, level, ...row } = SPELLS[name];
    const castingTime = "castingTime" in row ? row.castingTime : "1 action";
    return { name, source: "IRONVALE", level, school: "evocation", ritual: false, concentration: "concentration" in row, castingTime,
      castingUnit: castingTime.slice(2), range: "60 feet", components: { v: true, s: true, m: false }, materialConsumed: false, duration: "Instantaneous",
      description: "Text.", classes: [], damageTypes: [], saves: [], conditions: [], aliases: [], cast };
  };
  for (const name of Object.keys(SPELLS) as SpellName[]) {
    const answer = await asToken(http.post("/api/dnd5e/spells"), author.token).send({ ...inputOf(name), placement });
    expect(answer.status, answer.text).toBe(201);
    known.set(name, (answer.body as { spell: Spell }).spell);
  }
  const captain = ((await asToken(http.post("/api/dnd5e/entities"), author.token).send({ placement, data: { role: "creature", name: "Captain", hp: 30,
    actions: [{ name: "Blade", actionType: "action", description: "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage." }] },
  }).expect(201)).body as { entity: DnD5eEntityDetails }).entity.templateId;
  const t = await reactionTable({ captain, character: ({ build, revisions }: PcSheet) => ({ expectedRevision: revisions.build, build: { ...build,
    startingClassId: "cleric", levels: [1, 2, 3, 4, 5].map(level => ({ level, classId: "cleric", spells: [] })),
    classes: [{ id: "cleric", origin: { name: "Cleric" }, level: 5, hitDie: 8, spellcasting: "full" }],
    features: [...build.features, { id: "breath", name: "Second Wind", source: { name: "Fighter" }, category: "class", classId: "cleric", choices: [], paragraphs: ["Text."],
      timing: "bonus action", poolIds: ["breath"] }],
    pools: [{ id: "breath", label: "Second Wind", capacity: 2, source: { name: "Fighter" }, recovery: [{ on: "short", kind: "all" }] }],
    spellSources: [{ id: "cleric", origin: { name: "Cleric" }, classId: "cleric", ability: "wis", spells: [...known].map(([name, spell]) =>
      ({ id: name, name, source: "IRONVALE", level: spell.level, spellId: spell.id, availability: "alwaysPrepared" })) }],
  } }) });
  // Only the import gives a counter its key.
  await rebuild(t.lin, build => { build.pools.find(pool => pool.label === "Second Wind")!.resourceKey = "second-wind"; });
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
  return { ...t, player, copy, row, request, cast, editSpell, plain, apply, accept, propose, pending, receipt, entry, undo, member, left, effects, held };
}
export { CAPTAIN, LIN, ORIN };
