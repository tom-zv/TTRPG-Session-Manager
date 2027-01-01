import { describe, expect, test } from "vitest";
import { validateSpellCast, type SpellCast, type SpellEffect } from "shared/domain/dnd5e/spellCast.js";
import type { Amount, UseStep } from "shared/domain/dnd5e/useRules.js";
import { validateFeatureUses, type FeatureUse } from "shared/domain/dnd5e/featureUse.js";
import { effectDuration, formToStep, placeEffect, placeStep, removeEffect, STEP_SHAPES, stepToForm } from "./rulesForm.js";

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
}, {
  when: ["trigger"], part: "slow",
  targets: { who: "affected" },
  test: null,
  results: [{ on: "always", kind: "end", own: true }, { on: "always", kind: "effect", variant: "numb", if: "it is still slowed" }],
}];
const note = "Equal dice leap.";
const cast: SpellCast = { steps, effect, note };

const by = (duration = "") => ({ duration, validate: validateSpellCast });

describe("a step in its form", () => {
  test.each([0, 1, 2, 3])("comes back as it was stored (step %i)", index => {
    expect(placeStep(cast, index, stepToForm(steps[index]), by())).toEqual({ ok: true, rules: cast });
  });

  test("asks for no part and ends no effect of its own once it is not a later one", () => {
    const placed = placeStep(cast, 3, { ...stepToForm(steps[3]), when: ["cast"] }, by());
    expect(placed.ok && placed.rules.steps[3]).toEqual({ targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "end" }, steps[3].results[1]] });
  });

  test("is refused when it never happens", () => {
    expect(placeStep(cast, 0, { ...stepToForm(steps[0]), when: [] }, by())).toMatchObject({ ok: false, issues: [{ path: "when", message: "Choose at least one." }] });
  });

  test.each<[string, Partial<typeof STEP_SHAPES.save.results[0]>, string]>([
    ["no roll", {}, "results.0.amount"],
    ["a roll nobody can read", { amount: "8d" }, "results.0.amount"],
    ["another die for each level", { amount: "8d6", growth: "1d8" }, "results.0.amount.dice.perLevel"],
    ["words for each level", { amount: "20", growth: "some" }, "results.0.amount.flat.perLevel"],
  ])("is refused at its field for %s", (_, patch, path) => {
    const form = { ...STEP_SHAPES.save, results: [{ ...STEP_SHAPES.save.results[0], damageTypes: ["fire"], ...patch }] };
    expect(placeStep({ steps: [] }, 0, form, by())).toMatchObject({ ok: false, issues: expect.arrayContaining([expect.objectContaining({ path })]) });
  });
});

test("a step that leaves an effect starts one as long as the spell, and removing the effect takes what needs it", () => {
  const placed = placeStep({ steps: [] }, 0, STEP_SHAPES.effect, by("Concentration, up to 1 hour"));
  expect(placed).toMatchObject({ rules: { effect: { duration: { kind: "minutes", count: 60 } } } });
  expect(effectDuration("Until dispelled")).toEqual({ kind: "manual" });
  expect(removeEffect(cast)).toEqual({ steps: [{ ...steps[0], results: [steps[0].results[0]] }, steps[2]], note });
});

test("a step that left a removed part of the effect lets the table pick", () => {
  const placed = placeEffect(cast, { ...effect, variants: [effect.variants![1]] }, validateSpellCast);
  expect(placed).toMatchObject({ ok: true, rules: { note, steps: [{ results: [{}, { on: "resisted", kind: "effect" }] }, {}, {}, { results: [{ own: true }, { variant: "numb" }] }] } });
  expect(placed.ok && placed.rules.steps[0].results[1]).not.toHaveProperty("variant");
  expect(placed.ok && placed.rules.steps[3]).not.toHaveProperty("part");
});

test("the printed number of a feature is a word in its form, and only a feature has one", () => {
  const use: FeatureUse = { key: "mend", name: "Mend", steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: { printed: true } }] }] };
  const form = stepToForm(use.steps[0]);
  expect(form.results[0].amount).toBe("printed");
  const validate = (rules: object) => {
    const checked = validateFeatureUses([{ ...use, ...rules }]);
    return checked.ok ? { ok: true as const, value: checked.value[0] } : checked;
  };
  expect(placeStep(use, 0, form, { duration: "", validate })).toEqual({ ok: true, rules: use });
  expect(placeStep({ steps: use.steps }, 0, form, by())).toMatchObject({ ok: false, issues: [{ path: "results.0.amount.printed" }] });
});

const healing = (text: string) => formToStep({ ...STEP_SHAPES.healing, results: [{ ...STEP_SHAPES.healing.results[0], amount: text }] });

test.each(["(at least 1) (minimum total 1)", "(minimum total 1) (at least 1)"])("two minimums reach feature validation in either order: %s", suffix => {
  const step = healing(`1d8 + Wisdom ${suffix}`);
  const checked = validateFeatureUses([{ key: "mend", name: "Mend", steps: [step] }]);
  expect(checked).toMatchObject({ ok: false, issues: [{ message: "A rolled total can have one minimum." }] });
});

test.each<[string, Amount, string]>([
  ["Level", { plus: [{ of: "classLevel" }] }, "class level"],
  ["1d8 + half level", { dice: { base: 1, sides: 8 }, plus: [{ of: "classLevel", times: 0.5 }] }, "1d8 + half class level"],
  ["5 + 4x level + con", { flat: { base: 5 }, plus: [{ of: "classLevel", times: 4 }, { of: "con" }] }, "5 + 4 × class level + Constitution modifier"],
  ["printed + Wisdom mod + proficiency", { printed: true, plus: [{ of: "wis" }, { of: "proficiency" }] }, "printed + Wisdom modifier + Proficiency Bonus"],
  ["cha, at least 1", { plus: [{ of: "cha" }], atLeast: 1 }, "Charisma modifier (at least 1)"],
  ["1d8 + Wis (minimum total 1)", { dice: { base: 1, sides: 8 }, plus: [{ of: "wis" }], minimumTotal: 1 }, "1d8 + Wisdom modifier (minimum total 1)"],
  ["1d6 + Con (At least 1)", { dice: { base: 1, sides: 6 }, plus: [{ of: "con" }], atLeast: 1 }, "1d6 + Constitution modifier (at least 1)"],
])("a feature's amount is read as typed, and comes back from its own words: %s", (typed, amount, shown) => {
  const step = healing(typed);
  expect(step.results).toEqual([{ on: "always", kind: "heal", amount }]);
  const text = stepToForm(step).results[0].amount;
  expect(text).toBe(shown);
  expect(healing(text)).toEqual(step);
});

test.each(["half fighter", "character level", "level, at least 2"])("an amount with an unknown number in it is not read: %s", typed => {
  const step = healing(typed);
  expect(step.results).toEqual([{ on: "always", kind: "heal", amount: {} }]);
  expect(stepToForm(step).results[0].amount).toBe("0");
});
