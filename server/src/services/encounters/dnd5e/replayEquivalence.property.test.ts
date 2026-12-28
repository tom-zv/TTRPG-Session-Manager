import fc from "fast-check";
import { describe, expect, test, vi } from "vitest";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { stepOf, stepsArbitrary } from "shared/domain/encounters/dnd5e/combat/testing/arbitraries.js";
import { firstOpenRound, lastRoundOf, passedReminders, scheduleClock, scheduleOf } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { BOARDS, runBatches, newTally, play, reachFailures } from "./propertyHarness.testSupport.js";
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
describe.each(BOARDS)("With $board", ({ extra, secondTurn }) => {
  const tally = newTally();
  let rounds = 0;
  test.each(runBatches(150))("Replaying each operation the server returned on the client reducer gives the server's board, from run $path", async batch => {
    await fc.assert(fc.asyncProperty(stepsArbitrary(16), extra, async (steps, extraTurn) => {
      const { start, accepted } = await play(steps, { corrections: true, tally, extraTurn });
      const client = structuredClone(start);
      for (const { operation, after } of accepted) {
        for (const event of operation.appliedEvents) DnD5eEventProcessor.applyEvent(client, event);
        client.version = operation.version;
        expect(client, `after ${operation.appliedEvents.map(event => event.type).join("+")} v${operation.version}`).toEqual(after);
        // Whatever moved the turn, each repeating reminder came up in every round that passed it, and once.
        // The board starts on a turn from before occurrences were stored, which passes nothing in round 1.
        const clock = scheduleClock(after);
        const { reminders, due } = after.schedule!;
        expect(new Set(due.map(item => `${item.reminderId}:${item.round}`)).size).toBe(due.length);
        const wrong = (clock ? reminders : []).filter(reminder => {
          const last = firstOpenRound(reminder, clock)! - 1;
          const came = lastRoundOf(after.schedule!, reminder.id);
          rounds += Number(last > 1);
          return (last > 1 || came) && came !== last;
        });
        expect(wrong, `v${operation.version}`).toEqual([]);
      }
    }), { seed: 20261219, ...batch });
  });
  test("Those runs reached every kind of move", () => {
    expect(reachFailures(tally)).toEqual([]);
    expect(rounds).toBeGreaterThan(100);
    expect(tally.extraTurns > 0).toBe(secondTurn);
  });
});

// The GM writes, moves and stops reminders between turns and corrections. Whatever is accepted, none is left on
// the schedule behind the clock without having come up.
describe("With reminders written, moved and stopped", () => {
  const tally = newTally();
  const kinds = ["nextTurn", "nextTurn", "nextTurn", "reminder", "reminder", "undo", "undo", "redo", "redo", "rewind", "bury", "park"] as const;
  test.each(runBatches(250))("No correction leaves a reminder behind, from run $path", async batch => {
    await fc.assert(fc.asyncProperty(fc.array(stepOf(kinds), { minLength: 12, maxLength: 30, size: "max" }), async steps => {
      const { accepted } = await play(steps, { corrections: true, tally, started: true });
      for (const { operation, after } of accepted) {
        expect(passedReminders(scheduleOf(after), { round: 0, reached: null }, scheduleClock(after)),
          `after ${operation.appliedEvents.map(event => event.type).join("+")} v${operation.version}`).toEqual([]);
      }
    }), { seed: 20261222, ...batch });
  });
  test("Those runs undid and redid actions, and were refused both over a reminder", () => {
    expect(tally.corrections).toMatchObject({ undo: expect.any(Number), redo: expect.any(Number) });
    expect(tally.correctionRefusals).toMatchObject({ "undo: reminder": expect.any(Number), "redo: reminder": expect.any(Number) });
  });
});
