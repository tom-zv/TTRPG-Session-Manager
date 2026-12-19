import fc from "fast-check";
import { expect, test, vi } from "vitest";
import { stepsArbitrary } from "shared/domain/encounters/dnd5e/combat/testing/arbitraries.js";
import { normalizeDnD5eEncounterState as normalize } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { newTally, play, reachFailures } from "./propertyHarness.testSupport.js";

vi.mock("src/api/campaigns/campaignModel.js", async original => ({
  ...await original<object>(), getEncounterPartyIds: async () => [],
}));
vi.mock("./history/commitReversal.js", async () => ({
  prepareReversal: (await import("./propertyHarness.testSupport.js")).prepareReversalDouble,
}));

// Snapshots are stored as JSON. A board reloaded after any accepted operation must be the board
// that was saved, including a queued save. A key held as `undefined` in memory is absent after JSON, and every reader treats the two alike.
test("A board serialized to JSON, reloaded and normalized equals the board that was saved", async () => {
  const tally = newTally();
  await fc.assert(fc.asyncProperty(stepsArbitrary(16), async steps => {
    const { start, accepted } = await play(steps, { corrections: true, tally });
    for (const { operation, after } of [{ operation: { version: start.version }, after: start }, ...accepted]) {
      const reloaded = normalize(JSON.parse(JSON.stringify(after)));
      expect(reloaded, `reload at v${operation.version}`).toEqual(after);
    }
  }), { seed: 20261219, numRuns: 150 });
  expect(reachFailures(tally)).toEqual([]);
});
