import fc from "fast-check";
import { expect, test, vi } from "vitest";
import { stepsArbitrary } from "shared/domain/encounters/dnd5e/combat/testing/arbitraries.js";
import type { InsertCombatEventRow } from "src/api/encounters/stats/combatEventsModel.js";
import type { ActionRecord, ActionRun } from "src/services/encounters/dnd5e/history/actionRecord.js";
import { combatProfile } from "../../../../tests/fixtures/encounters.js";
import { HIDDEN_IDS, MARKER_NAMES, MARKER_NUMBERS, play, revealsHidden } from "src/services/encounters/dnd5e/propertyHarness.testSupport.js";
import { recordOlderWithdrawals } from "../../../../tests/support/olderWithdrawals.js";

// Old combat holds returns to reserve that a new request may no longer make.
recordOlderWithdrawals();

// The database is the process boundary: history reads are replaced by the run the engine recorded,
// so what is under test is the projection from stored actions to what a viewer is sent.
const store = vi.hoisted(() => ({
  state: null as unknown, history: [] as unknown[], events: [] as unknown[], names: new Map<number, string>(),
  run: { encounterId: 12, runId: "fight" } as ActionRun,
}));
vi.mock("src/api/campaigns/campaignModel.js", async original => ({
  ...await original<object>(), getEncounterPartyIds: async () => [],
}));
vi.mock("src/db.js", () => ({
  corePool: {}, withReadSnapshot: (_pool: unknown, task: (db: unknown) => unknown) => task({}),
  withTransaction: (_pool: unknown, task: (db: unknown) => unknown) => task({}),
}));
vi.mock("src/api/encounters/encounterModel.js", () => ({
  default: { getEncounterDetailsById: async () => ({ campaign_id: 1, system: "dnd5e" }) },
}));
vi.mock("src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js", () => ({ getSnapshot: async () => store.state }));
vi.mock("src/api/encounters/history/actionModel.js", () => ({
  default: { currentRun: async () => store.run, listAfter: async () => store.history },
}));
vi.mock("src/api/encounters/history/actionReadModel.js", () => ({
  readAccess: async () => ({ active: true, current: true, member: true, phase: "running" }),
  readBindings: async () => [],
}));
vi.mock("src/api/encounters/stats/combatEventsModel.js", () => ({ default: { listForHistory: async () => store.events } }));
vi.mock("src/api/compendium/entities/dnd5e/dnd5eEntityModel.js", () => ({
  getCombatProfiles: async (ids: number[]) =>
    ids.map(id => combatProfile(id, store.names.has(id) ? { name: store.names.get(id)! } : {})),
}));

const { default: historyService } = await import("./historyService.js");

function leaves(value: unknown, found: { strings: string[]; numbers: number[] } = { strings: [], numbers: [] }) {
  if (typeof value === "string") found.strings.push(value);
  else if (typeof value === "number") found.numbers.push(value);
  else if (value && typeof value === "object") for (const child of Object.values(value)) leaves(child, found);
  return found;
}

/** What the engine recorded, as the table returns it. */
const stored = (rows: InsertCombatEventRow[]) =>
  rows.map((row, index) => ({ ...row, id: index + 1, corrected_from: null, is_voided: false, created_at: new Date() }));

const noReveal = (events: Parameters<typeof revealsHidden>[0]) => !revealsHidden(events);

test("A player's history page never carries a name, label, HP or condition of a hidden or parked combatant", async () => {
  store.names = new Map([[103, "ZZ-template-103"], [104, "ZZ-template-104"]]);
  let rows = 0;
  let results = 0;
  await fc.assert(fc.asyncProperty(stepsArbitrary(16), fc.constantFrom("exact", "status"), async (steps, monsterHp) => {
    const { accepted, start, actions, engine } = await play(steps, { markers: true, allow: noReveal });
    const board = accepted.at(-1)?.after ?? start;
    // Results carry amounts, so half the tables show players exact HP.
    store.state = { ...board, settings: { ...board.settings, visibility: { monsterHp } } };
    store.history = actions.map(action => ({ ...action, visibility: { monsterHp } }));
    store.events = stored(engine.combatEvents);
    const viewer = { user: { id: 2, is_gm: false }, system: "dnd5e", encounterId: 12 } as const;
    const page = await historyService.getHistory(viewer, 500);
    rows += page.entries.length;
    results += page.entries.flatMap(entry => entry.results).length;
    const { strings, numbers } = leaves(page);
    for (const marker of MARKER_NAMES) expect(strings.filter(text => text.includes(marker)), `name ${marker}`).toEqual([]);
    for (const marker of MARKER_NUMBERS) expect(numbers, `number ${marker}`).not.toContain(marker);
    // The hidden members' own IDs are not in any row's affected list either.
    for (const entry of page.entries) {
      expect(entry.affected.map(row => row.instanceId).filter(id => HIDDEN_IDS.includes(id))).toEqual([]);
    }
  }), { seed: 20261219, numRuns: 100 });
  // The property must not pass because every page was empty.
  expect(rows).toBeGreaterThan(100);
  expect(results).toBeGreaterThan(10);
});

test("The GM's page, by contrast, does name the hidden combatant, so the property distinguishes viewers", async () => {
  const { accepted, start, actions, engine } = await play([
    { kind: "damage", pick: 3, pick2: 0, amount: 4, flag: false, variant: 0 },
  ], { markers: true });
  store.state = accepted.at(-1)?.after ?? start;
  store.history = actions as ActionRecord[];
  store.events = stored(engine.combatEvents);
  const gmPage = await historyService.getHistory({ user: { id: 1, is_gm: true }, system: "dnd5e", encounterId: 12 }, 50);
  const playerPage = await historyService.getHistory({ user: { id: 2, is_gm: false }, system: "dnd5e", encounterId: 12 }, 50);
  const named = (page: unknown) => leaves(page).strings.some(text => MARKER_NAMES.some(marker => text.includes(marker)));
  expect(named(gmPage)).toBe(true);
  expect(named(playerPage)).toBe(false);
});
