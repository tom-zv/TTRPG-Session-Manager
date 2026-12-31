import { reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import fc from "fast-check";
import { describe, expect, test, vi } from "vitest";
import { restoreCombat } from "shared/domain/encounters/dnd5e/combat/restore.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { stepOf, type StepKind } from "shared/domain/encounters/dnd5e/combat/testing/arbitraries.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { normalizeDnD5eEncounterState as normalize } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { combatProfile } from "../../../../../tests/fixtures/encounters.js";
import { BOARDS, gm, runBatches, newTally, play, RUN_ID, withoutWatermarks } from "../propertyHarness.testSupport.js";
import type { ActionRecord, ActionReversal } from "./actionRecord.js";
import { recordOlderWithdrawals } from "../../../../../tests/support/olderWithdrawals.js";
import { planReversal, previewReversal, type ReversalContext } from "./planReversal.js";

// The board of these runs begins with a return to reserve that a new request may no longer make.
recordOlderWithdrawals();
vi.mock("src/api/campaigns/campaignModel.js", async original => ({
  ...await original<object>(), getEncounterPartyIds: async () => [],
}));

/** What an advance may carry. Each has to come up, or the property says nothing about it. */
const CASES = ["an answer", "a check put off", "a check of the incoming turn", "an end of concentration", "into a shared turn", "out of a shared turn",
  "into a second turn", "a buried turn", "a reminder settled", "a reminder put off", "damage asked for", "a reaction refreshed", "a new round"] as const;

function casesOf(before: DnD5eEncounterState, action: ActionRecord, after: DnD5eEncounterState) {
  const [out, into] = [before, after].map(state => currentSlot(rosterState(state))!.id);
  const effects = action.appliedEvents.flatMap(event => event.type === "effectChange" && event.values.kind === "turn" ? [event.values] : [])[0];
  const due = action.appliedEvents.flatMap(event => event.type === "remindersDue" ? event.values.due : []);
  const holding = (state: DnD5eEncounterState) => state.entityStates.filter(row => row.isConcentrating).length;
  const buried = (state: DnD5eEncounterState) => state.effects!.applications.flatMap(app => (app.buried ?? []).map(turn => [app.id, turn]));
  const pending = after.effects!.pending.filter(({ id }) => !before.effects!.pending.some(row => row.id === id));
  const met: Record<(typeof CASES)[number], boolean> = {
    "an answer": !!effects?.results.length,
    "a check put off": pending.some(row => row.status === "deferred"),
    "a check of the incoming turn": pending.some(row => row.status === "due"),
    "an end of concentration": holding(after) < holding(before),
    "into a shared turn": into.startsWith("group:"),
    "out of a shared turn": out.startsWith("group:"),
    "into a second turn": into.startsWith("extra:"),
    "a buried turn": JSON.stringify(buried(after)) !== JSON.stringify(buried(before)) && buried(before).length > 0,
    "a reminder settled": due.some(row => row.settled),
    "a reminder put off": due.some(row => !row.settled),
    "damage asked for": (after.effects!.dueDamage?.length ?? 0) > (before.effects!.dueDamage?.length ?? 0),
    "a reaction refreshed": before.entityStates.some(row => reactionSpent(before, row.instanceId) && !reactionSpent(after, row.instanceId)),
    "a new round": after.currentRound > before.currentRound,
  };
  return CASES.filter(name => met[name]);
}

const KINDS: readonly StepKind[] = ["damage", "bury", "unbury", "initiative", "applyEffect", "applyEffect", "applyEffect", "endConcentration",
  "group", "split", "park", "deploy", "saveMacro", "sourceMacro", "noDamage", "reaction", "reaction", "reminder", ...Array<StepKind>(8).fill("nextTurn")];
const profiles = new Map(Array.from({ length: 40 }, (_, i) => [100 + i, combatProfile(100 + i)]));

const met = new Set<string>();
describe.each(BOARDS)("With $board", ({ extra }) => {
  test.each(runBatches(80))("Undo of an advance leaves the board it was made on and Redo the board it made, field by field, from run $path", async batch => {
    await fc.assert(fc.asyncProperty(fc.array(stepOf(KINDS), { minLength: 4, maxLength: 16 }), extra, async (steps, extraTurn) => {
      const { start, accepted, actions } = await play(steps, { extraTurn, tally: newTally() });
      const board = (index: number) => normalize(structuredClone(index < 0 ? start : accepted[index].after));
      for (const [index, action] of actions.entries()) {
        if (action.appliedEvents[0]?.type !== "nextTurn") continue;
        const [before, after] = [board(index - 1), board(index)];
        for (const name of casesOf(before, action, after)) met.add(name);
        const history = structuredClone(actions.slice(0, index + 1));
        const context: ReversalContext = { runId: RUN_ID, encounterId: 12, state: after, history, bindings: [],
          viewer: { userId: gm.id, isGm: true, isCurrentMember: true }, profilesByTemplateId: profiles };
        const correct = (kind: ActionReversal["kind"]) => {
          const preview = previewReversal(context, kind, action.operationId);
          const plan = preview.ok ? planReversal(context, preview.preview) : preview;
          if (!plan.ok) throw new Error(`${kind} of the turn refused: ${plan.reason}`);
          // Stored and sent as JSON.
          const restored = restoreCombat(context.state, JSON.parse(JSON.stringify(plan.restore)));
          if (!restored) throw new Error(`Replay of the ${kind} failed`);
          restored.version++;
          context.state = restored;
          const operationId = crypto.randomUUID();
          Object.assign(history[index], { lastReversalId: operationId, isEffective: kind === "redo" });
          history.push({ ...history[index], version: restored.version, operationId, kind, appliedEvents: [], changes: [],
            isEffective: true, lastReversalId: null, reversal: { kind, targets: plan.preview.targets } });
        };
        correct("undo");
        expect(withoutWatermarks(context.state)).toEqual(withoutWatermarks(before));
        // The review of the turn that is back asks for the same checks.
        const asked = (state: DnD5eEncounterState) => pendingForTurn(rosterState(state)).map(({ applicationId, recipientId, saveIndex, turn, save }) =>
          ({ applicationId, recipientId, saveIndex, turn, save }));
        expect(asked(context.state)).toEqual(asked(before));
        correct("redo");
        expect({ ...context.state, version: 0, turnGeneration: 0 }).toEqual({ ...after, version: 0, turnGeneration: 0 });
      }
    }), { seed: 20261223, ...batch });
  });
});

test("Those runs met everything an advance can carry", () => {
  expect(CASES.filter(name => !met.has(name))).toEqual([]);
});
