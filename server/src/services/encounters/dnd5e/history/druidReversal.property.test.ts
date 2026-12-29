import { describe, expect, test } from "vitest";
import { planReversal, previewReversal } from "./planReversal.js";
import { druidReversals } from "../../../../../tests/fixtures/druidReversals.js";
import { checkReversalSequences } from "../../../../../tests/support/reversalSequences.js";

const quick = process.env.TEST_QUICK === "1";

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

describe("a call has the same result after Rewind or consecutive Undo, Redo and a second Rewind", () => {
  // Each branch keeps the opening cast in its history so the search can undo it too.
  const shortCounts: Record<string, number> = { recast: 43, link: 43, hit: 54, "edit HP": 44, "end call": 25, correct: 55 };
  const branches = { recast: 244, link: 253, hit: 336, "edit HP": 260, "end call": 125, correct: 347 };

  test("the opening cast and every second move cover all 1,566 sequences", () => {
    const scenario = druidReversals("call");
    const [[, opened]] = scenario.moves(scenario.start, 0);
    expect([...scenario.moves(opened, 1)].map(([name]) => name).sort()).toEqual(Object.keys(branches).sort());
    expect(Object.values(branches).reduce((sum, count) => sum + count, 1)).toBe(1566);
  });

  test.each(Object.entries(branches))("on every path whose second move is %s", (second, count) => {
    const scenario = druidReversals("call");
    const result = checkReversalSequences({
      ...scenario,
      moves(state, step) {
        const moves = scenario.moves(state, step);
        return step === 1 ? [...moves].filter(([name]) => name === second) : moves;
      },
    }, quick ? 4 : 5);
    expect(result.sequences).toBe(quick ? shortCounts[second] : count + 1);
    expect(result.compared).toBeGreaterThan(quick ? 25 : result.sequences);
    // At depth four only the early link can already require a repair.
    expect(result.repairs > 0).toBe(quick ? second === "link" : second !== "end call");
    expect(result.redone).toBe(result.compared);
    expect(result.swappedUndo).toBeGreaterThan(0);
    expect(result.swappedRedo).toBeGreaterThan(0);
  }, 15_000);
});

test("a guardian has the same result after Rewind or consecutive Undo, Redo and a second Rewind", () => {
  const result = checkReversalSequences(druidReversals("guardian"), quick ? 4 : 5);
  expect(result.sequences).toBe(quick ? 90 : 369);
  expect(result.compared).toBeGreaterThan(quick ? 300 : 1000);
  expect(result.repairs).toBeGreaterThan(0);
  expect(result.redone).toBe(result.compared);
  expect(result.swappedUndo).toBeGreaterThan(0);
  expect(result.swappedRedo).toBeGreaterThan(0);
}, 15_000);
