import fc from "fast-check";
import { expect, test, vi } from "vitest";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { stepsArbitrary } from "shared/domain/encounters/dnd5e/combat/testing/arbitraries.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { runBatches, play } from "../propertyHarness.testSupport.js";
import { boardAt } from "./boardAt.js";
import { recordOlderWithdrawals } from "../../../../../tests/support/olderWithdrawals.js";

// Old combat holds returns to reserve that a new request may no longer make.
recordOlderWithdrawals();

vi.mock("src/api/campaigns/campaignModel.js", async original => ({
  ...await original<object>(), getEncounterPartyIds: async () => [],
}));
vi.mock("./commitReversal.js", async () => ({
  prepareReversal: (await import("../propertyHarness.testSupport.js")).prepareReversalDouble,
}));

/** What credit is read from: who stood there, as whom, on which side and in which group. */
function identities(members: ReturnType<typeof rosterState>["entityStates"], groups: ReturnType<typeof rosterState>["roster"]["groups"]) {
  return {
    members: members.map(({ instanceId, templateId, displayName, affiliation, affiliationSource }) =>
      ({ instanceId, templateId, displayName, affiliation, affiliationSource }))
      .sort((a, b) => a.instanceId - b.instanceId),
    groups: [...groups].sort((a, b) => a.id - b.id),
  };
}

let reversals = 0;
let regrouped = 0;
test.each(runBatches(120))(
  "The board of any earlier operation reads back as it was, through later changes, Undo, Redo and rewinds, from run $path", async batch => {
  await fc.assert(fc.asyncProperty(stepsArbitrary(16), async steps => {
    const { start, accepted, records } = await play(steps, { corrections: true });
    const live = (state: DnD5eEncounterState) => {
      const board = rosterState(state);
      return identities(board.entityStates, board.roster.groups);
    };
    const last = accepted.at(-1)?.after ?? start;
    reversals += records.filter(record => record.reversal).length;
    let before = start;
    for (const { operation, after } of accepted) {
      const then = boardAt(last, records, operation.version)!;
      expect(identities([...then.before.members], [...then.before.groups])).toEqual(live(before));
      expect(identities([...then.after.members], [...then.after.groups])).toEqual(live(after));
      if (JSON.stringify(live(after)) !== JSON.stringify(live(last))) regrouped++;
      before = after;
    }
  }), { seed: 20261221, ...batch });
});
test("Those runs took actions back and moved combatants between groups", () => {
  // Otherwise the current board would have been the answer every time.
  const quick = process.env.TEST_QUICK === "1";
  expect(reversals).toBeGreaterThan(quick ? 12 : 50);
  expect(regrouped).toBeGreaterThan(quick ? 30 : 100);
});
