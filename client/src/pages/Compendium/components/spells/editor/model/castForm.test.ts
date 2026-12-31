import { describe, expect, test } from "vitest";
import type { SpellCast, SpellEffect } from "shared/domain/dnd5e/spellCast.js";
import type { UseStep } from "shared/domain/dnd5e/useRules.js";
import { effectDuration, placeEffect, placeStep, removeEffect, STEP_SHAPES, stepToForm } from "./castForm.js";

const effect: SpellEffect = {
  duration: { kind: "manual" },
  variants: [{ key: "slow", name: "Slow", rules: {} }, { key: "numb", name: "Numb", rules: {} }],
};
const steps: UseStep[] = [{
  targets: { who: "creatures", count: { base: 3, perLevel: 1 }, repeat: true, creatureTypes: ["beast"] },
  test: { kind: "attack", reach: "melee" },
  results: [
    { on: "landed", kind: "damage", damageTypes: ["fire", "cold"], amount: { dice: { base: 2, sides: 4 }, flat: { base: 4, perLevel: 5 }, modifier: true }, half: true },
    { on: "resisted", kind: "effect", variant: "slow" },
  ],
}, {
  when: ["cast", "targetTurnEnd"],
  targets: { who: "affected" },
  test: { kind: "hp", atMost: 100 },
  results: [{ on: "landed", kind: "life", becomes: "dead" }, { on: "always", kind: "end", conditions: ["prone", "stunned"], one: true }],
}, {
  targets: { who: "creatures", count: null },
  test: null,
  results: [
    { on: "always", kind: "heal", amount: "full" }, { on: "always", kind: "tempHp", amount: "byHand" },
    { on: "always", kind: "heal", amount: { flat: { base: 700 } }, shared: true },
    { on: "always", kind: "tempHp", amount: { dice: { base: 1, sides: 8, perLevel: 2 }, flat: { base: 0, perLevel: 5 } } },
  ],
}];
const note = "Equal dice leap.";
const cast: SpellCast = { steps, effect, note };

describe("a step in its form", () => {
  test.each([0, 1, 2])("comes back as it was stored (step %i)", index => {
    expect(placeStep(cast, index, stepToForm(steps[index]), "")).toEqual({ ok: true, cast });
  });

  test("is refused when it never happens", () => {
    expect(placeStep(cast, 0, { ...stepToForm(steps[0]), when: [] }, "")).toMatchObject({ ok: false, issues: [{ path: "when", message: "Choose at least one." }] });
  });

  test.each<[string, Partial<typeof STEP_SHAPES.save.results[0]>, string]>([
    ["no roll", {}, "results.0.amount"],
    ["a roll nobody can read", { amount: "8d" }, "results.0.amount"],
    ["another die for each level", { amount: "8d6", growth: "1d8" }, "results.0.amount.dice.perLevel"],
    ["words for each level", { amount: "20", growth: "some" }, "results.0.amount.flat.perLevel"],
  ])("is refused at its field for %s", (_, patch, path) => {
    const form = { ...STEP_SHAPES.save, results: [{ ...STEP_SHAPES.save.results[0], damageTypes: ["fire"], ...patch }] };
    expect(placeStep({ steps: [] }, 0, form, "")).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ path })]) });
  });
});

test("a step that leaves an effect starts one as long as the spell, and removing the effect takes what needs it", () => {
  const placed = placeStep({ steps: [] }, 0, STEP_SHAPES.effect, "Concentration, up to 1 hour");
  expect(placed).toMatchObject({ cast: { effect: { duration: { kind: "minutes", count: 60 } } } });
  expect(effectDuration("Until dispelled")).toEqual({ kind: "manual" });
  expect(removeEffect(cast)).toEqual({ steps: [{ ...steps[0], results: [steps[0].results[0]] }, steps[2]], note });
});

test("a step that left a removed part of the effect lets the table pick", () => {
  const placed = placeEffect(cast, { ...effect, variants: [effect.variants![1]] });
  expect(placed).toMatchObject({ ok: true, cast: { note, steps: [{ results: [{}, { on: "resisted", kind: "effect" }] }, {}, {}] } });
  expect(placed.ok && placed.cast.steps[0].results[1]).not.toHaveProperty("variant");
});
