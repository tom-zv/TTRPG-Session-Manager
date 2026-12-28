import { expect, test } from "vitest";
import { paladinReversals } from "../../../../../tests/fixtures/paladinReversals.js";
import { checkReversalSequences } from "../../../../../tests/support/reversalSequences.js";

test.each([false, true])("tracked Paladin turns, private actions and saves, paid and free reactions %s", reactions => {
  const result = checkReversalSequences(paladinReversals(reactions), 4);
  expect(result.sequences).toBeGreaterThan(80);
  expect(result.compared).toBeGreaterThan(100);
  expect(result.redone).toBe(result.compared);
  expect(result.swappedRedo).toBeGreaterThan(0);
}, 30_000);
