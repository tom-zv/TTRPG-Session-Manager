import { expect, test } from "vitest";
import type { ReversalContext } from "./planReversal.js";
import { planReversal, previewReversal } from "./planReversal.js";
import { wizardReversals } from "../../../../../tests/fixtures/wizardReversals.js";
import { checkReversalSequences } from "../../../../../tests/support/reversalSequences.js";

test.each([false, true])("short Wizard sequences compare Rewind, each Undo and reordered Redos (Beasts %s)", forms => {
  const tally = checkReversalSequences(wizardReversals(forms), forms ? 4 : 5);
  expect(tally.sequences).toBeGreaterThan(40);
  expect(tally.compared).toBeGreaterThan(80);
  expect(tally.redone).toBe(tally.compared);
  expect(tally.swappedUndo).toBeGreaterThan(0);
  expect(tally.swappedRedo).toBeGreaterThan(0);
}, 15_000);

function journey(forms: boolean, ...names: string[]) {
  const scenario = wizardReversals(forms);
  let current = scenario.start;
  for (const [step, name] of names.entries()) {
    const move = [...scenario.moves(current, step)].find(([label]) => name === label);
    if (!move) throw new Error("Missing " + name);
    current = move[1];
  }
  return { scenario, current };
}

function reverse(current: ReversalContext, kind: "rewind" | "undo", index = 0) {
  const result = previewReversal(current, kind, current.history[index].operationId);
  if (!result.ok) throw new Error(result.reason);
  expect(JSON.stringify(result.preview)).not.toMatch(/keptFields|usedThisTurn|boardLink|wizard\/|Wolf/);
  const plan = planReversal(current, result.preview);
  if (!plan.ok) throw new Error(plan.reason);
  return plan;
}

test("two Portents with a new use between turns keep the live decisions and all three recorded dice", () => {
  const { scenario, current } = journey(false, "portent", "turn", "portent", "turn");
  const plan = reverse(current, "rewind");
  expect(plan.keptFields).toContainEqual({ entityId: 100, key: "wizard/arcane/usedThisTurn" });
  expect(scenario.fields(scenario.apply(current, plan))).toEqual(scenario.fields(current));
  const older = journey(false, "portent", "turn", "portent").current;
  expect(reverse(older, "undo").wizards.size).toBe(0);
  expect(reverse(journey(false, "portent", "turn", "build").current, "undo").wizards.size).toBe(0);
});

test("a second cast cannot supply the first spell’s Beast, effect link or grant", () => {
  const { scenario, current } = journey(true, "cast", "end", "cast");
  const plan = reverse(current, "rewind", 1);
  const before = scenario.apply({ ...current, state: plan.restored }, plan);
  scenario.check(before);
  expect(scenario.fields(before)["100/wizard/arcane/form"]).toEqual([1, "Wolf 1", true]);
  expect(scenario.fields(before)["100/pool/slot:4"]).toEqual({ spent: 1, at: 1 });
  const snapshot = current.wizards!.get(100)!.snapshot.values().next().value!;
  snapshot.beasts.delete(1);
  const missing = reverse(current, "rewind", 1);
  const restored = scenario.apply({ ...current, state: missing.restored }, missing);
  scenario.check(restored);
  expect(scenario.fields(restored)["100/wizard/arcane/form"]).toBeUndefined();
  expect(restored.state.entityStates[0]).toMatchObject({ tempHp: 0, isConcentrating: false });
  expect(restored.state.effects?.applications).toEqual([]);
});

test("a tie transfers control of the grant before an expiry even when there is no public HP delta", () => {
  const { current } = journey(true, "cast", "replace", "end");
  const [, replace, end] = current.history;
  expect(previewReversal(current, "undo", replace.operationId)).toMatchObject({
    ok: false, reason: "dependency", blockerId: end.operationId,
  });
  expect(current.state.entityStates[0].tempHp).toBe(11);
  expect(reverse(current, "rewind", 1).restored.entityStates[0].tempHp).toBe(11);
});
