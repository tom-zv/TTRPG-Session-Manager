import { describe, expect, test } from "vitest";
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

// Every path of five moves opens with the casting. One case for all 1,566 of a call's ran close to its time limit,
// so each second move has its own, and the last case checks what they reached together.
const secondMoves = {
  call: { recast: 245, link: 254, hit: 337, "edit HP": 261, "end call": 126, correct: 348 },
  guardian: { link: 87, hit: 158, zero: 54, correct: 73 },
};
const reached = { call: [] as ReturnType<typeof checkReversalSequences>[], guardian: [] as ReturnType<typeof checkReversalSequences>[] };

describe.each(["call", "guardian"] as const)("a %s has the same result after Rewind or consecutive Undo, Redo and a second Rewind", kind => {
  test.each(Object.entries(secondMoves[kind]))("on every path whose second move is %s", (second, sequences) => {
    const scenario = druidReversals(kind);
    const result = checkReversalSequences({
      ...scenario,
      moves: (state, index) => [...scenario.moves(state, index)].filter(([name]) => index !== 1 || name === second),
    }, 5);
    expect(result.sequences).toBe(sequences);
    expect(result.redone).toBe(result.compared);
    reached[kind].push(result);
  }, 15_000);

  test("on every second move there is, with repairs and swapped steps among them", () => {
    const scenario = druidReversals(kind);
    const [[, opened]] = scenario.moves(scenario.start, 0);
    expect([...scenario.moves(opened, 1)].map(([name]) => name)).toEqual(Object.keys(secondMoves[kind]));
    const total = (field: "sequences" | "compared" | "repairs" | "swappedUndo" | "swappedRedo") =>
      reached[kind].reduce((sum, result) => sum + result[field], 0);
    // Each case walks the opening casting itself; count it once.
    expect(total("sequences") - reached[kind].length + 1).toBe(kind === "call" ? 1566 : 369);
    expect(total("compared")).toBeGreaterThan(1000);
    expect(total("repairs")).toBeGreaterThan(0);
    expect(total("swappedUndo")).toBeGreaterThan(0);
    expect(total("swappedRedo")).toBeGreaterThan(0);
  });
});
