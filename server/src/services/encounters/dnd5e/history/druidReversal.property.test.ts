import { expect, test } from "vitest";
import { planReversal, previewReversal } from "./planReversal.js";
import { druidReversals } from "../../../../../tests/fixtures/druidReversals.js";
import { checkReversalSequences } from "../../../../../tests/support/reversalSequences.js";

test.each(["call", "guardian"] as const)("an adopted link lost after a build change cannot end an earlier %s", kind => {
  const scenario = druidReversals(kind);
  const [, cast] = [...scenario.moves(scenario.start, 0)][0];
  const [, linked] = [...scenario.moves(cast, 1)].find(([name]) => name === "link")!;
  const stand = linked.druids!.get(100)!;
  stand.buildRevision++;
  const offer = previewReversal(linked, "rewind", linked.history.at(-1)!.operationId);
  if (!offer.ok) throw new Error(offer.reason);
  const plan = planReversal(linked, offer.preview);
  if (!plan.ok) throw new Error(plan.reason);
  expect(plan.restored.effects?.applications).toHaveLength(0);
  expect(plan.druids.get(100)).toEqual(cast.druids!.get(100)!.state);
});

test.each([
  ["call", ["cast", "link", "end call"]],
  ["call", ["cast", "link", "end call", "hit"]],
  ["call", ["cast", "link", "recast", "remove"]],
  ["guardian", ["cast", "link", "zero", "recast"]],
  ["call", ["cast", "link", "remove", "recast", "tick"]],
  ["call", ["cast", "link", "tick", "recast"]],
  ["call", ["cast", "tick", "recast", "tick"]],
  ["call", ["cast", "link", "remove", "recast", "link", "remove"]],
  ["call", ["cast", "link", "hit", "prompt success", "remove", "recast"]],
  ["call", ["legacy", "hit", "prompt success", "remove", "recast"]],
  ["guardian", ["cast", "link", "hit", "prompt success", "zero", "recast"]],
] as const)("a %s keeps the correct effects, clocks and prompts through %j", (kind, actions) => {
  const scenario = druidReversals(kind, { turns: true, manual: actions[0] === "legacy" });
  const result = checkReversalSequences({
    ...scenario,
    moves: (state, index) => [...scenario.moves(state, index)].filter(([name]) => name === actions[index]),
  }, actions.length);
  expect(result.sequences).toBe(actions.length);
});

test.each(["call", "guardian"] as const)("a %s has the same result after Rewind or consecutive Undo, Redo and a second Rewind", kind => {
  const result = checkReversalSequences(druidReversals(kind), 5);
  expect(result.sequences).toBe(kind === "call" ? 1566 : 369);
  expect(result.compared).toBeGreaterThan(1000);
  expect(result.repairs).toBeGreaterThan(0);
  expect(result.redone).toBe(result.compared);
  expect(result.swappedUndo).toBeGreaterThan(0);
  expect(result.swappedRedo).toBeGreaterThan(0);
}, 15_000);
