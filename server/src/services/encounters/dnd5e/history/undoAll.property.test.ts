import fc from "fast-check";
import { describe, expect, test, vi } from "vitest";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { restoreCombat } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { stepsArbitrary } from "shared/domain/encounters/dnd5e/combat/testing/arbitraries.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { normalizeDnD5eEncounterState as normalize } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { combatProfile } from "../../../../../tests/fixtures/encounters.js";
import { BOARDS, gm, halves, newTally, play, reachFailures, RUN_ID } from "../propertyHarness.testSupport.js";
import { STEP_KINDS } from "shared/domain/encounters/dnd5e/combat/testing/arbitraries.js";
import type { ActionRecord } from "./actionRecord.js";
import { planReversal, previewReversal, type ReversalContext } from "./planReversal.js";
import { recordOlderWithdrawals } from "../../../../../tests/support/olderWithdrawals.js";

// Old combat holds returns to reserve that a new request may no longer make.
recordOlderWithdrawals();

/** Allocation counters only grow, so undo is expected to leave them ahead of the start. */
function withoutWatermarks(state: DnD5eEncounterState) {
  const { version, nextInstanceId, turnGeneration, roster, effects, ...rest } = structuredClone(state);
  void version; void nextInstanceId; void turnGeneration;
  const { nextGroupId, lastCopyNumber, ...board } = roster ?? {} as NonNullable<typeof roster>;
  void nextGroupId; void lastCopyNumber;
  const { nextId, ...slice } = effects ?? {} as NonNullable<typeof effects>;
  void nextId;
  return { ...rest, roster: board, effects: slice };
}

vi.mock("src/api/campaigns/campaignModel.js", async original => ({
  ...await original<object>(), getEncounterPartyIds: async () => [],
}));

const FORWARD = STEP_KINDS.filter(kind => kind !== "undo" && kind !== "redo" && kind !== "rewind");

describe.each(BOARDS)("With $board", ({ extra }) => {
  const tally = newTally();
  test.each(halves(120))("Undoing every accepted action, newest first, returns the starting board, from run $path", async half => {
    await fc.assert(fc.asyncProperty(stepsArbitrary(14), extra, async (steps, extraTurn) => {
      const { start, accepted, actions } = await play(steps, { tally, extraTurn });
      const history: ActionRecord[] = actions;
      const originals = [...actions];
      const templates = new Map(Array.from({ length: 40 }, (_, i) => [100 + i, combatProfile(100 + i)]));
      const context: ReversalContext = {
        runId: RUN_ID, encounterId: 12, state: normalize(structuredClone(accepted.at(-1)?.after ?? start)), history,
        bindings: [], viewer: { userId: gm.id, isGm: true, isCurrentMember: true }, profilesByTemplateId: templates,
      };
      for (const action of originals.reverse()) {
        const preview = previewReversal(context, "undo", action.operationId);
        const plan = preview.ok ? planReversal(context, preview.preview) : preview;
        // Newest first, every later edit and turn is already undone, so no refusal is expected.
        if (!plan.ok) throw new Error(`Undo of ${action.kind} v${action.version} refused: ${plan.reason}`);
        const restored = restoreCombat(context.state, plan.restore);
        if (!restored) throw new Error(`Replay of ${action.kind} v${action.version} failed`);
        const replay = structuredClone(context.state);
        DnD5eEventProcessor.applyEvent(replay, { type: "restoreCombat", values: JSON.parse(JSON.stringify(plan.restore)) });
        expect(replay).toEqual(restored);
        context.state = restored;
        const operationId = crypto.randomUUID();
        for (const row of history) {
          if (!plan.preview.targets.some(target => target.operationId === row.operationId)) continue;
          row.lastReversalId = operationId;
          row.isEffective = false;
        }
        history.push({
          ...history[0], actorUserId: gm.id, source: "gm", version: ++restored.version, operationId, kind: "undo",
          appliedEvents: [], changes: [], isEffective: true, lastReversalId: null,
          reversal: { kind: "undo", targets: plan.preview.targets },
        });
      }
      expect(withoutWatermarks(context.state)).toEqual(withoutWatermarks(start));
    }), { seed: 20261219, ...half });
  });
  test("Those runs reached every kind of move", () => {
    expect(reachFailures(tally, FORWARD).filter(failure => !failure.startsWith("correction"))).toEqual([]);
    // The runs must have met the case the old tolerance was written for.
    expect(tally.initiativeWhileSourceDead).toBeGreaterThan(0);
  });
});
