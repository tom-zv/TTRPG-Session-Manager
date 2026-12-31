import { expect, test } from "vitest";
import { planReversal, previewReversal } from "./planReversal.js";
import { wizardReversals } from "../../../../../tests/fixtures/wizardReversals.js";
import { checkReversalSequences } from "../../../../../tests/support/reversalSequences.js";

test("short Shape-Shifter sequences compare Rewind, each Undo and reordered Redos", () => {
  const tally = checkReversalSequences(wizardReversals(), 4);
  expect(tally.sequences).toBeGreaterThan(40);
  expect(tally.compared).toBeGreaterThan(80);
  expect(tally.redone).toBe(tally.compared);
  expect(tally.swappedUndo).toBeGreaterThan(0);
  expect(tally.swappedRedo).toBeGreaterThan(0);
}, 15_000);

test("a second cast's Beast never stands in for the first one's", () => {
  const scenario = wizardReversals();
  let current = scenario.start;
  for (const [step, name] of ["cast", "leave", "cast"].entries()) {
    current = [...scenario.moves(current, step)].find(([label]) => label === name)![1];
  }
  const result = previewReversal(current, "rewind", current.history[1].operationId);
  if (!result.ok) throw new Error(result.reason);
  const plan = planReversal(current, result.preview);
  if (!plan.ok) throw new Error(plan.reason);
  expect(plan.wizards.size).toBe(0);
  const before = scenario.apply({ ...current, state: plan.restored }, plan);
  expect(scenario.fields(before)["100/wizard/arcane/form"]).toBe(3);
});
