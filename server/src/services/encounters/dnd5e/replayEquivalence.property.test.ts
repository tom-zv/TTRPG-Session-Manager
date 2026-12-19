import fc from "fast-check";
import { expect, test, vi } from "vitest";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { stepsArbitrary } from "shared/domain/encounters/dnd5e/combat/testing/arbitraries.js";
import { newTally, play, reachFailures } from "./propertyHarness.testSupport.js";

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
test("Replaying each operation the server returned on the client reducer gives the server's board", async () => {
  const tally = newTally();
  await fc.assert(fc.asyncProperty(stepsArbitrary(16), async steps => {
    const { start, accepted } = await play(steps, { corrections: true, tally });
    const client = structuredClone(start);
    for (const { operation, after } of accepted) {
      for (const event of operation.appliedEvents) DnD5eEventProcessor.applyEvent(client, event);
      client.version = operation.version;
      expect(client, `after ${operation.appliedEvents.map(event => event.type).join("+")} v${operation.version}`).toEqual(after);
    }
  }), { seed: 20261219, numRuns: 150 });
  expect(reachFailures(tally)).toEqual([]);
});
