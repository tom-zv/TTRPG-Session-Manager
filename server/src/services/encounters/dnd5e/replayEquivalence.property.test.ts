import fc from "fast-check";
import { expect, test, vi } from "vitest";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { stepsArbitrary } from "shared/domain/encounters/dnd5e/combat/testing/arbitraries.js";
import { newTally, play, reachFailures } from "./propertyHarness.testSupport.js";
import { recordOlderWithdrawals } from "../../../../tests/support/olderWithdrawals.js";

// Old combat holds returns to reserve that a new request may no longer make.
recordOlderWithdrawals();

vi.mock("src/api/campaigns/campaignModel.js", async original => ({
  ...await original<object>(), getEncounterPartyIds: async () => [],
}));
// A correction is prepared from the recorded run instead of the database. The executor, the engine
// and the planner are the real ones, so whatever event they return to clients is what is replayed.
vi.mock("./history/commitReversal.js", async () => ({
  prepareReversal: (await import("./propertyHarness.testSupport.js")).prepareReversalDouble,
}));

// The client applies each operation's events with DnD5eEventProcessor and then sets the version
// (LocalStateManager). Whatever the real request path accepts, corrections included, that must land
// on the server's board.
// The second board gives one member two turns, anywhere from ahead of its main turn to the tail.
test.each([["one turn each", undefined], ["a second turn", fc.integer({ min: -2, max: 22 })]])(
  "Replaying each operation the server returned on the client reducer gives the server's board, with %s", async (_, extra) => {
  const tally = newTally();
  await fc.assert(fc.asyncProperty(stepsArbitrary(16), extra ?? fc.constant(undefined), async (steps, extraTurn) => {
    const { start, accepted } = await play(steps, { corrections: true, tally, extraTurn });
    const client = structuredClone(start);
    for (const { operation, after } of accepted) {
      for (const event of operation.appliedEvents) DnD5eEventProcessor.applyEvent(client, event);
      client.version = operation.version;
      expect(client, `after ${operation.appliedEvents.map(event => event.type).join("+")} v${operation.version}`).toEqual(after);
    }
  }), { seed: 20261219, numRuns: 150 });
  expect(reachFailures(tally)).toEqual([]);
  expect(tally.extraTurns > 0).toBe(!!extra);
});
