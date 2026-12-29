import { expect, test } from "vitest";
import { paladinReversals } from "../../../../../tests/fixtures/paladinReversals.js";
import { checkReversalSequences } from "../../../../../tests/support/reversalSequences.js";

const quick = process.env.TEST_QUICK === "1";

test.each(["saves", "reactions", "recall"] as const)("tracked Paladin turns, private actions and %s", scenario => {
  const reactions = scenario !== "saves";
  const depth = quick && scenario !== "recall" ? 3 : { saves: 5, reactions: 5, recall: 6 }[scenario];
  const playable = paladinReversals(reactions, scenario === "recall");
  // Keep all three-move openings. For Recall, follow each with a private Attack
  // between a fresh turn and a paid reaction, testing whether the slot stays spent.
  const result = checkReversalSequences({
    ...playable,
    moves(state, step) {
      const moves = playable.moves(state, step);
      if (!quick || step < 3) return moves;
      return [...moves].filter(([name]) => name === ["turn", "attack", "paid"][step - 3]);
    },
  }, depth);
  const minimum = quick
    ? { sequences: scenario === "recall" ? 288 : 86, compared: scenario === "recall" ? 750 : 125 }
    : { sequences: scenario === "recall" ? 4608 : 1200, compared: scenario === "recall" ? 16_000 : 1000 };
  expect(result.sequences).toBeGreaterThanOrEqual(minimum.sequences);
  expect(result.compared).toBeGreaterThan(minimum.compared);
  expect(result.redone).toBe(result.compared);
  expect(result.swappedRedo).toBeGreaterThan(0);
}, 180_000);
