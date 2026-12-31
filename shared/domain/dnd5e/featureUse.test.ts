import { expect, test } from "vitest";
import { printedNeeds, validateFeatureUses, type FeatureUse } from "./featureUse.js";
import { validateSpellCast } from "./spellCast.js";

const heal = { key: "mend", name: "Mend", timing: "bonus action", cost: { pool: "breath", amount: 2 }, endsConcentration: true,
  steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "heal", amount: { printed: true } }] }] } satisfies FeatureUse;
const leaves = { key: "lift", name: "Lift", steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }],
  effect: { duration: { kind: "manual" }, shows: "printed", losesTempHp: true, afterwards: "They fall." } } satisfies FeatureUse;
const paths = (...uses: unknown[]) => {
  const checked = validateFeatureUses(uses, "uses");
  return checked.ok ? [] : checked.issues.map(issue => issue.path);
};
const amount = (value: object) => ({ ...heal, steps: [{ ...heal.steps[0], results: [{ on: "always", kind: "heal", amount: value }] }] });

test("a use has the format of a spell's cast, a price and the printed number", () => {
  expect(paths(heal, leaves)).toEqual([]);
  expect([printedNeeds(heal), printedNeeds(leaves).dice]).toEqual([{ dice: true, dc: false, attack: false }, true]);
  const strike: FeatureUse = { ...leaves, steps: [{ targets: { who: "affected" }, test: { kind: "save", ability: "con" }, results: [] }] };
  expect(printedNeeds(strike).dc).toBe(true);
});

test("what belongs to one kind of owner alone is refused for the other", () => {
  expect(paths(amount({ flat: { base: 1, perLevel: 1 } }))).toEqual(["uses.0.steps.0.results.0.amount.flat.perLevel"]);
  expect(paths(amount({ dice: { base: 1, sides: 6 }, modifier: true }))).toEqual(["uses.0.steps.0.results.0.amount.modifier"]);
  expect(paths({ ...leaves, effect: { ...leaves.effect, bySlot: [{ from: 3 }] } })).toEqual(["uses.0.effect.bySlot"]);
  expect(paths({ ...leaves, effect: { ...leaves.effect, variants: [{ key: "a", name: "A", rules: { concentration: false } }] } })).toEqual(["uses.0.effect.variants.0.rules.concentration"]);
  const spell = validateSpellCast({ steps: heal.steps, effect: leaves.effect });
  expect(spell.ok ? [] : spell.issues.map(issue => issue.path)).toEqual(["steps.0.results.0.amount.printed", "effect.shows"]);
});

test("a price, a key and a printed number are whole, and no two uses share a key", () => {
  expect(paths({ ...heal, cost: { pool: "breath", amount: 0 } })).toEqual(["uses.0.cost.amount"]);
  expect(paths({ ...heal, key: "Not a key" })).toEqual(["uses.0.key"]);
  expect(paths({ ...heal, timing: "other" })).toEqual(["uses.0.timing"]);
  expect(paths(amount({ printed: true, flat: { base: 1 } }))).toEqual(["uses.0.steps.0.results.0.amount"]);
  expect(paths(heal, { ...leaves, key: heal.key })).toEqual(["uses.1.key"]);
  expect(paths({ ...heal, steps: leaves.steps })).toEqual(["uses.0.steps.0.results.0"]);
  expect(paths()).toEqual(["uses"]);
});

test("what comes later needs an effect that the use itself leaves", () => {
  const later = { ...heal.steps[0], when: ["ends"] };
  expect(paths({ ...heal, steps: [later] })).toEqual(["uses.0.steps.0.when"]);
  expect(paths({ ...leaves, steps: [later] })).toEqual(["uses.0.steps.0.when", "uses.0.effect.afterwards"]);
  expect(paths({ ...leaves, steps: [...leaves.steps, later] })).toEqual([]);
  expect(paths({ key: "talk", name: "Talk", steps: [], note: "Ask one question." })).toEqual([]);
});
