import { expect, test } from "vitest";
import { paladinReversals } from "../../../../../tests/fixtures/paladinReversals.js";
import { checkReversalSequences } from "../../../../../tests/support/reversalSequences.js";

test.each(["saves", "reactions", "recall"] as const)("tracked Paladin turns, private actions and %s", scenario => {
  const reactions = scenario !== "saves";
  const depth = { saves: 5, reactions: 5, recall: 6 }[scenario];
  const result = checkReversalSequences(paladinReversals(reactions, scenario === "recall"), depth);
  expect(result.sequences).toBeGreaterThanOrEqual(scenario === "recall" ? 4608 : 1200);
  expect(result.compared).toBeGreaterThan(scenario === "recall" ? 16_000 : 1000);
  expect(result.redone).toBe(result.compared);
  expect(result.swappedRedo).toBeGreaterThan(0);
}, 180_000);
