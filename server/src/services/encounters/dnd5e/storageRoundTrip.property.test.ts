import fc from "fast-check";
import { describe, expect, test, vi } from "vitest";
import { stepsArbitrary } from "shared/domain/encounters/dnd5e/combat/testing/arbitraries.js";
import { normalizeDnD5eEncounterState as normalize } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { BOARDS, runBatches, newTally, play, reachFailures } from "./propertyHarness.testSupport.js";
import { recordOlderWithdrawals } from "../../../../tests/support/olderWithdrawals.js";

// Old combat holds returns to reserve that a new request may no longer make.
recordOlderWithdrawals();

vi.mock("src/api/campaigns/campaignModel.js", async original => ({
  ...await original<object>(), getEncounterPartyIds: async () => [],
}));
vi.mock("./history/commitReversal.js", async () => ({
  prepareReversal: (await import("./propertyHarness.testSupport.js")).prepareReversalDouble,
}));

// Snapshots are stored as JSON. A board reloaded after any accepted operation must be the board
// that was saved, including a queued save. A key held as `undefined` in memory is absent after JSON, and every reader treats the two alike.
// The occurrence ID is new exactly when a turn begins, and only a correction can bring one back.
describe.each(BOARDS)("With $board", ({ extra, secondTurn }) => {
  const tally = newTally();
  test.each(runBatches(150))("A board serialized to JSON, reloaded and normalized equals the board that was saved, from run $path", async batch => {
    await fc.assert(fc.asyncProperty(stepsArbitrary(16), extra, async (steps, extraTurn) => {
      const { start, accepted } = await play(steps, { corrections: true, tally, extraTurn });
      let previous = start;
      for (const { operation, after } of accepted) {
        const [was, now] = [previous, after].map(board => board.roster?.schedule.occurrence?.id);
        const type = operation.appliedEvents[0]?.type;
        const allowed = type === "nextTurn" ? [previous.turnGeneration! + 1]
          : type === "restoreCombat" ? [now] : [was, undefined, after.turnGeneration];
        expect(allowed, `occurrence after ${type} v${operation.version}`).toContain(now);
        // Within a round the count only goes down, unless a correction goes back.
        const counts = [previous, after].map(board => board.roster?.schedule.occurrence?.reached);
        const [from, to] = counts.map(count => count === null ? Number.NEGATIVE_INFINITY : count);
        const rises = after.currentRound === previous.currentRound && type !== "restoreCombat" &&
          from !== undefined && to !== undefined && to > from;
        expect(rises, `count after ${type} v${operation.version}`).toBe(false);
        previous = after;
      }
      for (const { operation, after } of [{ operation: { version: start.version }, after: start }, ...accepted]) {
        const reloaded = normalize(JSON.parse(JSON.stringify(after)));
        expect(reloaded, `reload at v${operation.version}`).toEqual(after);
      }
    }), { seed: 20261219, ...batch });
  });
  test("Those runs reached every kind of move", () => {
    expect(reachFailures(tally)).toEqual([]);
    expect(tally.extraTurns > 0).toBe(secondTurn);
  });
});
