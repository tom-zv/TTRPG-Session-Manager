import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect } from "vitest";
import type { ActionProposal, ProposalCommand } from "shared/DTO/actionProposals.js";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { PcFeatureId, PcManualPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { StandardCondition } from "shared/domain/dnd5e/effects/conditionRules.js";
import type { FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import type { StatChange } from "shared/domain/dnd5e/statChange.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import type { SpellCast } from "shared/domain/dnd5e/spellCast.js";
import { projectBoard } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { withFollowUps } from "shared/domain/encounters/dnd5e/combat/followUps.js";
import { normalizeEffects, seedEffectCarry } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { inThisTurn, spend } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { pcFeatureValueMark } from "shared/domain/encounters/dnd5e/pcFeatureValueMarks.js";
import { activeUse, spellUse, type BoundUse } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { EncounterRequest } from "shared/sockets/encounters/types.js";
import { SheetActionContext } from "src/app/contexts/SheetActionContext.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { ALL_PC_COMMANDS, nerisVoss, reprojectSheet } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { PlayerEncounter } from "../../PlayerEncounter.js";
import { LiveEncounter } from "./LiveEncounterView.js";

/** The page of the GM or a player around one PC, a Goblin and an Orc, for the tests of the Use form. Each mocks the socket itself. */
export const RUN = "11111111-1111-4111-8111-111111111111";
export const campaign = testCampaign();
export const player = testUser({ id: 2, isGm: false });
const encounter: CurrentEncounterDTO = {
  id: 7, system: "dnd5e", campaignId: campaign.id, name: "Ford", description: "", location: "", difficulty: "", status: "active", createdAt: "2026-11-01T00:00:00.000Z",
};
export const PC = 3, GOBLIN = 4, ORC = 5;

const creatures = (base: number, perLevel?: number) => ({ who: "creatures", count: { base, ...(perLevel && { perLevel }) } }) as const;
/** One spell for each shape a cast can have. The last has no data in the Compendium. */
const CASTS: Record<string, { level: number; school?: Spell["school"]; ritual?: true; concentration?: true; castingTime?: string; cast?: SpellCast }> = {
  "Cure Wounds": { level: 1, cast: { steps: [{ targets: creatures(1), test: null, results: [{ on: "always", kind: "heal", amount: { dice: { base: 2, sides: 8, perLevel: 2 }, modifier: true } }] }] } },
  "Misty Step": { level: 2, cast: { steps: [], note: "Only to a free space." } },
  Fireball: { level: 3, cast: { steps: [{ targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" },
    results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], half: true, amount: { dice: { base: 8, sides: 6, perLevel: 1 } } }] }], note: "Plants save with Disadvantage." } },
  "Starry Wisp": { level: 0, cast: { steps: [{ targets: creatures(1), test: { kind: "attack", reach: "ranged" },
    results: [{ on: "landed", kind: "damage", damageTypes: ["radiant"], amount: { dice: { base: 1, sides: 8, perLevel: 1 } } }] }] } },
  "Giant Hand": { level: 5, concentration: true, cast: { steps: [
    { targets: creatures(1), test: null, results: [{ on: "always", kind: "effect" }] },
    { when: ["bonusAction"], targets: creatures(1), test: { kind: "attack", reach: "melee" }, results: [{ on: "landed", kind: "damage", damageTypes: ["force"], amount: { dice: { base: 5, sides: 8 } } }] },
  ], effect: { duration: { kind: "manual" } } } },
  Hailstorm: { level: 4, cast: { steps: [{ targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" }, results: [
    { on: "landed", kind: "damage", damageTypes: ["bludgeoning"], half: true, amount: { dice: { base: 2, sides: 10 } } },
    { on: "landed", kind: "damage", damageTypes: ["cold"], half: true, amount: { dice: { base: 4, sides: 6 } } }] }] } },
  "Scorching Ray": { level: 2, cast: { steps: [{ targets: { ...creatures(3, 1), repeat: true }, test: { kind: "attack", reach: "ranged" },
    results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 2, sides: 6 } } }] }] } },
  Bless: { level: 1, concentration: true, cast: { steps: [{ targets: creatures(3, 1), test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" } } } },
  Armor: { level: 1, cast: { steps: [{ targets: creatures(1), test: null, results: [{ on: "always", kind: "tempHp", amount: { flat: { base: 5 } } }] }] } },
  Moonfire: { level: 2, concentration: true, cast: { steps: [
    { targets: creatures(1), test: null, results: [{ on: "always", kind: "effect" }] },
    { when: ["targetTurnStart"], targets: creatures(1), test: null, results: [{ on: "always", kind: "damage", damageTypes: ["radiant"], amount: { dice: { base: 2, sides: 10, perLevel: 1 } } }] },
  ], effect: { duration: { kind: "manual" } }, note: "Shapechangers save with Disadvantage." } },
  Frost: { level: 1, cast: { steps: [
    { targets: creatures(1), test: { kind: "attack", reach: "ranged" }, results: [{ on: "landed", kind: "damage", damageTypes: ["piercing"], amount: { dice: { base: 1, sides: 10 } } }] },
    { targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" }, results: [{ on: "landed", kind: "damage", damageTypes: ["cold"], amount: { dice: { base: 2, sides: 6, perLevel: 1 } } }] },
  ] } },
  Slumber: { level: 1, concentration: true, cast: { steps: [{ targets: { who: "creatures", count: null }, test: { kind: "save", ability: "wis" }, results: [{ on: "landed", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, conditions: [{ name: "incapacitated" }], variants: [{ key: "asleep", name: "Asleep", rules: { conditions: [{ name: "unconscious" }] } }] } } },
  Mending: { level: 2, cast: { steps: [{ targets: creatures(1), test: null, results: [{ on: "always", kind: "end", conditions: ["blinded", "poisoned"], one: true }] }] } },
  Darts: { level: 1, cast: { steps: [{ targets: { ...creatures(3, 1), repeat: true }, test: null,
    results: [{ on: "always", kind: "damage", damageTypes: ["force"], amount: { dice: { base: 1, sides: 4 } } }] }] } },
  Chaos: { level: 1, cast: { steps: [{ targets: creatures(1), test: { kind: "attack", reach: "ranged" }, results: [
    { on: "landed", kind: "damage", damageTypes: ["acid", "cold"], amount: { dice: { base: 2, sides: 8 } } },
    { on: "landed", kind: "damage", damageTypes: ["acid", "cold"], amount: { dice: { base: 1, sides: 6, perLevel: 1 } } }] }] } },
  Recall: { level: 3, cast: { steps: [{ targets: creatures(1), test: null, results: [{ on: "always", kind: "life", becomes: "alive" }] }] } },
  "Healing Word": { level: 1, castingTime: "1 bonus action", cast: { steps: [] } },
  Oddity: { level: 1 },
  Rush: { level: 3, concentration: true, cast: { steps: [
    { targets: creatures(1), test: null, results: [{ on: "always", kind: "effect" }] },
    { when: ["ends"], targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "effect", variant: "tired" }] },
    { when: ["trigger"], targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "end", own: true }] },
  ], effect: { duration: { kind: "manual" }, variants: [{ key: "tired", name: "Tired", rules: {} }] } } },
  Web: { level: 2, concentration: true, cast: { steps: [
    { targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] },
    { when: ["enters"], targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" }, results: [{ on: "landed", kind: "effect" }] },
  ], effect: { duration: { kind: "manual" } } } },
  Aid: { level: 2, cast: { steps: [{ targets: creatures(3), test: null, results: [{ on: "always", kind: "effect" }] }],
    effect: { duration: { kind: "manual" }, changes: [{ kind: "add", to: "hpMax", amount: { by: "slot", steps: [[2, 5], [3, 10]] }, current: true }] } } },
  "Acid Splash": { level: 0, school: "evocation", cast: { steps: [{ targets: { who: "creatures", count: null }, test: { kind: "save", ability: "dex" },
    results: [{ on: "landed", kind: "damage", damageTypes: ["acid"], amount: { dice: { base: 1, sides: 6, perLevel: 1 } } }] }] } },
  "Hold Person": { level: 2, school: "enchantment", ritual: true, concentration: true, cast: { steps: [{ targets: { ...creatures(1, 1), creatureTypes: ["humanoid"] }, test: { kind: "save", ability: "wis" },
    results: [{ on: "landed", kind: "effect" }] }], effect: { duration: { kind: "manual" }, conditions: [{ name: "paralyzed" }] } } },
};
const NAMES = Object.keys(CASTS);
export const idOf = (name: string) => NAMES.indexOf(name) + 1;
const spellOf = (name: string): Spell => {
  const { level, school = "evocation", ritual = false, concentration = false, castingTime = "1 action", cast = { steps: [] } } = CASTS[name];
  return { id: idOf(name), name, source: "TEST", level, school, ritual, concentration, castingTime, castingUnit: castingTime.slice(2) as Spell["castingUnit"],
    components: { v: true, s: true, m: false }, classes: [], damageTypes: [], saves: [], aliases: [], range: "60 feet", materialConsumed: false,
    duration: "Instantaneous", description: "Text.", conditions: [], cast, revision: table.revision, locallyEdited: false };
};

const wizard = nerisVoss.build.classes[0];
/** A level 7 wizard with every spell above and one level 1 slot spent. */
export const sheet: PcSheet = reprojectSheet(nerisVoss, {
  build: { ...nerisVoss.build, features: [], pools: [], attacks: [], startingClassId: wizard.id,
    levels: [1, 2, 3, 4, 5, 6, 7].map(level => ({ level, classId: wizard.id, spells: [] })), classes: [{ ...wizard, level: 7, spellcasting: "full" }],
    spellSources: [{ id: "book" as never, origin: { name: "Wizard" }, classId: wizard.id, ability: "int",
      spells: NAMES.map(name => ({ id: name as never, name, level: CASTS[name].level, availability: "alwaysPrepared", ...(CASTS[name].cast && { spellId: idOf(name) }) })) }] },
  play: { ...nerisVoss.play, preparedSpellIds: [], spent: { "slot:1": 1 } },
  currentHp: undefined,
  context: { campaignId: campaign.id, authority: { kind: "live", encounterId: 7, instanceId: PC, operationVersion: 41,
    vitals: { currentHp: 33, maxHp: 40, tempHp: 0, exhaustion: 0, conditions: [] },
    combat: { conditions: [], deathSaveSuccesses: 0, deathSaveFailures: 0, reactionSpent: false, isConcentrating: false } },
  capabilities: { editBuild: true, commands: ALL_PC_COMMANDS, liveActions: true } },
});
export const pc = { ...sheet.entity, controllerRevision: 2, controllerUserIds: [player.id] };
const goblin = { ...pc, templateId: 202, name: "Goblin", role: "creature", controllerUserIds: [],
  actions: [{ name: "Longsword", actionType: "action", description: "Melee Attack Roll: +5, reach 5 ft. Hit: 7 (1d8 + 3) Slashing damage." }] };
/** It casts from its stat block: Fireball with a slot or by the block that has no numbers, and Bless from a list of two spells. */
const orc = { ...goblin, templateId: 203, name: "Orc", spellcasting: [
  { name: "Spellcasting", ability: "int", saveDc: 13, spellAttackBonus: 5, descriptions: ["It casts."], levels: [{ level: 1, slots: 1, spells: [{ name: "Bless", spellId: idOf("Bless") }] }, { level: 3, slots: 2, spells: [{ name: "Fireball", spellId: idOf("Fireball") }] }] },
  { name: "Old Staff", descriptions: ["It holds one."], frequencyGroups: [{ frequency: "daily", count: 1, spells: [{ name: "Fireball", spellId: idOf("Fireball"), note: "level 5 version" }] }] },
] };
export const blocks = [pc, goblin, orc];
export const copy = (instanceId: number) => ({ instanceId, templateId: blocks[instanceId - PC].templateId });

export const socket = () => fakeSocket("/encounter");
/** The same sheet with other slots spent. */
export const spending = (spent: Record<string, number>) => reprojectSheet(sheet, { play: { ...sheet.play, spent } });
/** The same sheet with a feature whose uses are paid by its own counter of two. Its card shows 1d10 + the Wizard level. */
export function trained(uses: FeatureUse[], spent = 0): PcSheet {
  const { build } = sheet, breath = "breath" as PcManualPoolId;
  const source = { name: "Training", catalogId: 90, applied: [pcFeatureValueMark({ kind: "dice", by: "classLevel", plus: "classLevel", steps: [{ level: 1, count: 1, faces: 10 }] })] };
  return { ...reprojectSheet(sheet, { play: { ...sheet.play, spent: { [breath]: spent } }, build: { ...build,
    features: [{ id: "training" as PcFeatureId, name: "Training", category: "class", classId: wizard.id, poolIds: [breath], choices: [], paragraphs: ["Text."], source }],
    pools: [{ id: breath, label: "Breath", resourceKey: "breath", capacity: 2, source, recovery: [{ on: "short", kind: "all" }] }] } }),
  featureCatalog: { 90: { kind: "classFeature", origin: "homebrew", revision: 3, uses } } };
}
/** What the server holds and was told in one test. A page opened later reads it anew. */
export const table = {
  proposals: [] as ActionProposal[], commands: [] as ProposalCommand[], resistant: [] as number[], ruled: [] as number[], sheet, revision: 1,
};

/** Fireball as its player sent it: 29 rolled on the Goblin with the level 3 slot, and the saves left to the GM. */
export function fireball(changes: Partial<ActionProposal> = {}, intent: Partial<UseIntent> = {}): ActionProposal {
  return { useId: "22222222-2222-4222-8222-222222222222", revision: 1, status: "pending", controllerRevision: 2, name: "Fireball", dc: 15, castLevel: 3,
    intent: { runId: RUN, actor: copy(PC), source: { kind: "spell", sourceId: "book" as never, entryId: "Fireball" as never, spell: { id: idOf("Fireball"), revision: 1 } },
      payment: { kind: "cast", casting: { kind: "slot", poolId: "slot:3" as never } }, rows: [{ step: 0, target: copy(GOBLIN) }],
      totals: [{ step: 0, result: 0, amount: 29 }], effect: null, added: [], ...intent }, ...changes };
}

/** The board they join. With `held`, Neris already concentrates on that spell for the Orc, cast at level 4, or with `ended` has just lost it. `turn`: whose it is. She has every condition of `conditions`, and spent `spent` since her turn began, or with `thisTurn` in the one being played. `onSheet`: a condition her sheet brought. */
export function board(held?: string, tempHp = 0, { changes, raging, selfEffect, conditions = [], buried = [], nextId, turn = PC, ended = false, spent = {}, thisTurn = false, onSheet, drained = [], cast = {}, single, twice }: { /** The held one is no spell, but what Neris has one of by this name. */ single?: string; changes?: StatChange[]; /** What the held spell keeps of its cast, where that is another. */ cast?: Partial<BoundUse>; /** What the Orc used of its stat block, or a mark and what it went on. */ drained?: (string | [string, string])[]; raging?: number; selfEffect?: string; onSheet?: string; thisTurn?: boolean; ended?: boolean; spent?: Record<string, string>; conditions?: StandardCondition[]; buried?: number[]; nextId?: number; turn?: number; /** A second one lies there, held by nobody's concentration. */ twice?: boolean } = {}) {
  const encounterState = state(3, { id: 7, version: 41, currentTurn: turn - PC, initiativeOrder: [PC, GOBLIN, ORC], nextInstanceId: 6,
    entityStates: [entity({ ...copy(PC), maxHp: 40, currentHp: 33, tempHp }), entity({ ...copy(GOBLIN), maxHp: 40, currentHp: 40 }),
      entity({ ...copy(ORC), maxHp: 40, currentHp: buried.includes(ORC) ? 0 : 40, inGrave: buried.includes(ORC) })] });
  if (raging !== undefined) {
    const roster = rosterState(encounterState);
    encounterState.effects = changeEffects(normalizeEffects(roster), roster, { type: "apply", source: raging,
      targets: [{ instanceId: raging }], preset: { name: "Rage", endsWhen: ["sourceIncapacitated"] } })!;
  }
  if (selfEffect) {
    const roster = rosterState(encounterState);
    encounterState.effects = changeEffects(encounterState.effects ?? normalizeEffects(roster), roster, { type: "apply", source: PC,
      targets: [{ instanceId: PC }], preset: { name: selfEffect } })!;
  }
  if (onSheet) encounterState.effects = seedEffectCarry(normalizeEffects(rosterState(encounterState)), PC, [{ id: onSheet as never, name: onSheet }]);
  if (held) {
    const roster = rosterState(encounterState);
    const effects = normalizeEffects(roster);
    encounterState.effects = changeEffects({ ...effects, nextId: Math.max(effects.nextId, nextId ?? 1) }, roster, {
      type: "apply", source: PC, targets: [{ instanceId: ORC }], preset: { name: held, concentration: single === undefined, changes }, single,
      ...(held in CASTS && { active: activeUse({ name: held, ...spellUse(spellOf(held), 4), level: CASTS[held].level, castLevel: 4, characterLevel: 7,
        modifier: 4, dc: 15, attack: 8, attackAdds: 1, concentration: true, command: null, spends: null, ...cast }) }) })!;
  }
  if (twice) {
    const { applications, ...rest } = encounterState.effects!, [first] = applications;
    encounterState.effects = { ...rest, nextId: 92, applications: [first, { ...first, id: 90, snapshot: { ...first.snapshot, concentration: false }, recipients: first.recipients.map(row => ({ ...row, id: 91 })) }] };
  }
  if (ended) {
    const roster = rosterState(encounterState), before = encounterState.effects!, [{ id: applicationId, revision }] = before.applications;
    encounterState.effects = withFollowUps(before, changeEffects(before, roster, { type: "remove", applicationId, revision })!, encounterState.entityStates);
  }
  for (const [kind, on] of Object.entries(spent)) encounterState.spends = spend(encounterState, thisTurn ? inThisTurn(rosterState(encounterState), encounterState.entityStates[0]) : encounterState.entityStates[0], kind, on);
  for (const [kind, on] of drained.map(mark => typeof mark === "string" ? [mark] : mark)) encounterState.spends = spend(encounterState, encounterState.entityStates[2], kind, on);
  for (const name of conditions) {
    const roster = rosterState(encounterState);
    const effects = normalizeEffects(roster);
    projectBoard(encounterState, changeEffects({ ...effects, nextId: Math.max(effects.nextId, nextId ?? 1) }, roster, { type: "apply", source: ORC, targets: [{ instanceId: PC }], preset: { name, conditions: [{ name }] } })!);
  }
  socket().autoAck("encounter:join", () => ({ success: true, encounterState }));
}

beforeEach(() => {
  installLayoutApis();
  sessionStorage.removeItem(`openUse.1.7.${RUN}`);
  sessionStorage.removeItem(`openUse.2.7.${RUN}`);
  Object.assign(table, { proposals: [], commands: [], resistant: [], ruled: [], sheet, revision: 1 });
  const history = "/api/dnd5e/encounters/7/history";
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/7", () => json({ encounter })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.get(history, () => json({ encounterId: 7, version: 41, phase: "running", runId: RUN, entries: [], nextCursor: null })),
    http.get(`${history}/:runId/uses/:useId`, () => json({ saved: false })),
    http.get(`${history}/:runId/proposals`, () => json({ proposals: table.proposals })),
    http.post(`${history}/:runId/proposals`, async ({ request }) => {
      const command = await request.json() as ProposalCommand;
      table.commands.push(command);
      table.proposals = command.kind === "withdraw" ? []
        : [fireball({ useId: command.useId, revision: command.revision + 1, status: command.kind === "send" ? "pending" : "returned",
          ...(command.kind === "send" && { intent: command.intent }) })];
      return json({ proposals: table.proposals });
    }),
    http.get("/api/dnd5e/encounters/7/damage-preview", ({ request }) => {
      const query = new URL(request.url).searchParams;
      return json({ encounterId: 7, version: 41, runId: RUN, source: copy(Number(query.get("sourceId"))),
        recipients: query.get("targetIds")!.split(",").map(Number).map(targetId => ({ recipient: copy(targetId), facts: { targetId, status: "known",
          defenses: table.resistant.includes(targetId) ? [{ kind: "resistance", damageType: "fire", source: "base" }]
            : table.ruled.includes(targetId) ? [{ kind: "resistance", damageType: "fire", conditionNote: "in dim light", source: "base" }] : [] } })) });
    }),
    http.get("/api/dnd5e/encounters/7/reactions", () => json({ characters: [] })),
    http.get("/api/campaigns/1/current-encounter", () => json({ encounter })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.get("/api/campaigns/1/members", () => json({ members: [] })),
    http.get("/api/campaigns/1/party", () => json({ party: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: blocks })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [pc] })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(table.sheet)),
    http.get("/api/dnd5e/effects", () => json([])),
    http.get("/api/dnd5e/effects/suggestions/:id", () => json([])),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/spells/:id", ({ params }) => json({ spell: spellOf(NAMES[Number(params.id) - 1]) })),
  );
  board();
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
});
afterEach(() => resetFakeSockets());

export type User = ReturnType<typeof userEvent.setup>;
export type Region = ReturnType<typeof within>;
export const requests = () => socket().emitsOf("encounter:request").map(([request]) => request as EncounterRequest<DnD5eEncounterEvent>);
export const used = () => requests().flatMap(({ requestedEvents }) => requestedEvents).map(event => {
  if (event.type !== "useAction") throw new Error(event.type);
  return event.values;
});

/** `use`: the spell a sheet elsewhere in the app sent here to be used. */
export function open(seat: "gm" | "desktop" | "phone", sheetOpen = true, use?: string) {
  let sent = use === undefined ? undefined : { ...copy(PC), campaignId: campaign.id, encounterId: 7, pick: { kind: "spell", sourceId: "book" as never, entryId: use as never } as const };
  const take = () => { const action = sent; sent = undefined; return action; };
  installMatchMedia(seat === "phone" ? 390 : 1440, { pointer: seat === "phone" ? "coarse" : "fine" });
  const gm = seat === "gm";
  const view = renderWithProviders(<SheetActionContext.Provider value={{ open: () => {}, take }}><KeyboardShortcutsProvider>
    {gm ? <LiveEncounter campaignId={campaign.id} encounterId={7} system="dnd5e" isGm /> : <PlayerEncounter />}
  </KeyboardShortcutsProvider></SheetActionContext.Provider>, { user: gm ? testUser() : player, campaigns: [campaign],
    route: `/encounter-manager/${campaign.id}${gm ? "/7" : sheetOpen ? `?sheet=${PC}` : ""}` });
  return { user: userEvent.setup(), view };
}

export const formOf = async (name: string) => within(await screen.findByRole("region", { name }));
// jsdom puts every input at (0, 0), so a field takes its focus by keyboard.
export async function type(user: User, field: HTMLElement, text: string) {
  field.focus();
  await user.keyboard(text);
}
/** From the sheet's Use, on either seat of the player or beside the GM's board. */
export async function useSpell(user: User, name: string, host: "phone" | "desktop" | "gm" = "phone") {
  const view = within(host === "desktop" ? await screen.findByRole("dialog", { name: pc.name })
    : await screen.findByRole("region", { name: host === "gm" ? "Sheet reader" : "My Sheet" }));
  const use = await view.findByRole("button", { name: "Use" });
  await waitFor(() => expect(use).toBeEnabled());
  await user.click(use);
  await user.click(await screen.findByRole("button", { name: new RegExp(`^${name}`) }));
  return formOf(name);
}
export async function choose(user: User, form: Region, ...names: string[]) {
  if (!form.queryByRole("group", { name: "Choose targets" })) await user.click(form.getByRole("button", { name: "Choose" }));
  for (const name of names) await user.click(form.getByRole("checkbox", { name: new RegExp(name) }));
  // The list closes by itself once the spell reaches nobody more.
  const done = form.queryByRole("button", { name: "Done" });
  if (done) await user.click(done);
}
export async function review(user: User, name = "Fireball") {
  await user.click(await screen.findByRole("button", { name: /pending/i }));
  await user.click(await screen.findByRole("button", { name: new RegExp(`Review · .*${name}`) }));
  return formOf(name);
}
export const mark = (form: Region, target: string, label: string) => within(form.getByRole("group", { name: `Result for ${target}` })).getByRole("button", { name: label });
export const buttons = (form: Region) => form.getAllByRole("button").map((button: HTMLElement) => button.getAttribute("aria-label") ?? button.textContent);
