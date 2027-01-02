import { expect, test } from "vitest";
import { castIssue, printedNeeds, termsOfUse, validateFeatureUses, type FeatureUse } from "./featureUse.js";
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

const touch = { key: "touch", name: "Touch", cost: { pool: "breath", per: { hp: 1, condition: 5 } }, steps: [{ targets: { who: "self" }, test: null,
  results: [{ on: "always", kind: "heal", amount: "byHand" }, { on: "always", kind: "end", conditions: ["poisoned"] }] }] } satisfies FeatureUse;

test("a price follows from what the use has, or is one amount", () => {
  expect(paths(touch)).toEqual([]);
  expect(paths({ ...touch, cost: { pool: "breath", amount: 1, per: { hp: 1 } } })).toEqual(["uses.0.cost"]);
  expect(paths({ ...touch, cost: { pool: "breath" } })).toEqual(["uses.0.cost"]);
  expect(paths({ ...touch, cost: { pool: "breath", per: {} } })).toEqual(["uses.0.cost.per"]);
  expect(paths({ ...heal, cost: { pool: "breath", per: { hp: 1, condition: 1 } } })).toEqual(["uses.0.cost.per.condition"]);
  // What it does later cannot pay for its start.
  const later = { ...leaves, steps: [...leaves.steps, { when: ["targetTurnStart"], targets: { who: "affected" }, test: null, results: touch.steps[0].results }] };
  expect(paths({ ...later, cost: { pool: "breath", amount: 1 } })).toEqual([]);
  expect(paths({ ...later, cost: touch.cost })).toEqual(["uses.0.cost.per.hp", "uses.0.cost.per.condition"]);
});

test("an extra leaves the turn, the later moments and the end to its use, and can reach whom that landed on", () => {
  const extra = { key: "sear", name: "Sear", with: "turn", steps: [{ targets: { who: "affected" }, test: null, results: [{ on: "always", kind: "heal", amount: "byHand" }] }] };
  expect(paths(extra)).toEqual([]);
  expect(paths({ ...extra, with: undefined })).not.toEqual([]);
  expect(paths({ ...extra, with: "sear" })).toEqual(["uses.0.with"]);
  expect(paths({ ...extra, timing: "action", limit: "turn", cost: { pool: "breath", amount: 1 } })).toEqual(["uses.0.timing", "uses.0.cost", "uses.0.limit"]);
  expect(paths({ ...leaves, with: "turn" })).toEqual(["uses.0.effect.afterwards", "uses.0.effect.losesTempHp"]);
});

test("a use can take a spell slot, beside its counter or in its place, and only then grows with the slot", () => {
  const growing = (more: object) => ({ ...amount({ dice: { base: 2, sides: 8, perLevel: 1, most: 5 } }), cost: undefined, ...more }), here = "uses.0.steps.0.results.0.amount.dice.perLevel", cost = { pool: "breath", amount: 1 };
  const bare = { ...heal, cost: undefined };
  const pact = { kind: "pact" }, high = { kind: "slot", level: 3 };
  expect(paths(growing({ slot: pact }))).toEqual([]);
  expect(paths(growing({ slot: high, cost }))).toEqual([]);
  expect(paths(growing({}))).toEqual([here]);
  expect(paths(growing({ slot: { ...high, either: true }, cost }))).toEqual([here]);
  expect(paths({ ...bare, slot: { ...high, either: true }, cost })).toEqual([]);
  expect(paths({ ...bare, slot: { ...high, either: true } })).toEqual(["uses.0.slot.either"]);
  for (const slot of [{ kind: "slot" }, { ...pact, level: 2 }, { ...pact, exact: true }]) expect(paths({ ...bare, slot })).toEqual(["uses.0.slot"]);
  expect(paths({ ...bare, slot: high, steps: [{ ...heal.steps[0], targets: { who: "creatures", count: { base: 1, perLevel: 1 } } }] })).toEqual(["uses.0.steps.0.targets.count"]);
  expect([{ slot: pact, cost }, { slot: { ...high, either: true }, cost }, { slot: { kind: "slot", level: 1 } }, { slot: { ...high, exact: true } }].map(more => termsOfUse({ ...bare, ...more } as FeatureUse)))
    .toEqual([["1 of breath and a Pact Magic slot"], ["1 of breath or a level 3+ spell slot"], ["a spell slot"], ["a level 3 spell slot"]]);
});

test("the terms of a use are said in a few words", () => {
  expect(termsOfUse({ ...touch, limit: "turn", replaces: "old-touch" })).toEqual(["1 for each Hit Point, 5 for each condition of breath", "once per turn", "replaces old touch"]);
});

test("an amount can add numbers of its holder to dice, a number or the printed dice, each once and only for a feature", () => {
  const plus = (...added: object[]) => ({ plus: added }), here = "uses.0.steps.0.results.0.amount";
  expect(paths(amount(plus({ of: "classLevel", times: 4 }, { of: "cha" })))).toEqual([]);
  expect(paths(amount({ printed: true, ...plus({ of: "classLevel", times: 0.5 }) }))).toEqual([]);
  expect(paths(amount({ dice: { base: 1, sides: 6 }, flat: { base: 5 }, ...plus({ of: "proficiency" }) }))).toEqual([]);
  expect(paths(amount({ printed: true, dice: { base: 1, sides: 6 }, ...plus({ of: "wis" }) }))).toEqual([here]);
  expect(paths(amount(plus()))).toEqual([`${here}.plus`]);
  expect(paths(amount(plus({ of: "wis" }, { of: "wis", times: 2 })))).toEqual([`${here}.plus.1`]);
  expect(paths(amount(plus({ of: "characterLevel" })))).toEqual([`${here}.plus.0.of`]);
  for (const times of [0, 1, 0.25, 1.5, 21]) expect(paths(amount(plus({ of: "classLevel", times })))).toEqual([`${here}.plus.0.times`]);
  const spell = validateSpellCast({ steps: amount(plus({ of: "classLevel" })).steps });
  expect(spell.ok ? [] : spell.issues.map(issue => issue.path)).toEqual(["steps.0.results.0.amount.plus"]);
  // Known before anybody enters it, so it can be paid for by the Hit Point.
  expect(paths({ ...amount(plus({ of: "classLevel" })), cost: { pool: "breath", per: { hp: 1 } } })).toEqual([]);
});

test("only what a number of its holder is added to has a minimum, which is 1 and a feature's alone", () => {
  const here = "uses.0.steps.0.results.0.amount";
  for (const more of [{}, { printed: true }, { dice: { base: 1, sides: 6 } }]) expect(paths(amount({ ...more, plus: [{ of: "cha" }], atLeast: 1 }))).toEqual([]);
  expect(paths(amount({ flat: { base: 5 }, atLeast: 1 }))).toEqual([`${here}.atLeast`]);
  expect(paths(amount({ plus: [{ of: "cha" }], atLeast: 2 }))).toEqual([`${here}.atLeast`]);
  const spell = validateSpellCast({ steps: amount({ flat: { base: 5 }, atLeast: 1 }).steps });
  expect(spell.ok ? [] : spell.issues.map(issue => issue.path)).toEqual(["steps.0.results.0.amount.atLeast"]);
});

test("a minimum total of one can floor printed or explicit dice, without a second minimum", () => {
  const path = "uses.0.steps.0.results.0.amount.minimumTotal";
  for (const roll of [{ printed: true }, { dice: { base: 1, sides: 8 } }]) {
    const value = { ...roll, plus: [{ of: "wis" }], minimumTotal: 1 };
    expect(paths(amount(value))).toEqual([]);
    expect(paths(amount({ ...value, atLeast: 1 }))).toEqual([path]);
  }
  expect(paths(amount({ flat: { base: 3 }, minimumTotal: 1 }))).toEqual([path]);
  expect(paths(amount({ printed: true, minimumTotal: 2 }))).toEqual([path]);
});

test("its effect can be held by concentration, which an extra leaves to the use it goes with", () => {
  const held = { key: "veil", name: "Veil", steps: leaves.steps, effect: { duration: { kind: "manual" } }, concentration: true } satisfies FeatureUse;
  expect([paths(held), termsOfUse(held)]).toEqual([[], ["Concentration"]]);
  expect(paths({ ...held, with: "turn" })).toEqual(["uses.0.concentration"]);
});

test("only an extra can always come with its use", () => {
  const extra = { key: "mind", name: "Mind", with: "turn", always: true, steps: leaves.steps, effect: { duration: { kind: "manual" } } } satisfies FeatureUse;
  expect([paths(extra), termsOfUse(extra)]).toEqual([[], ["always goes with turn"]]);
  expect(paths({ ...extra, with: undefined })).toContain("uses.0.always");
});

test("a use can be one at a time by a name, which needs an effect and is never an extra's", () => {
  const blessing = { key: "blessing", name: "Blessing", single: "blessing", steps: leaves.steps, effect: { duration: { kind: "manual" } } } satisfies FeatureUse;
  expect([paths(blessing), termsOfUse(blessing)]).toEqual([[], ["one at a time"]]);
  expect(paths({ ...blessing, single: "A Blessing" })).toEqual(["uses.0.single"]);
  expect(paths({ ...blessing, with: "turn" })).toEqual(["uses.0.single"]);
  expect(paths({ ...heal, single: "blessing" })).toEqual(["uses.0.single"]);
  expect(paths({ ...blessing, steps: [], onCast: "huntersMark" })).toContain("uses.0.single");
});

test("a use that casts a chosen spell leaves everything that happens to it, and keeps its limits beside it", () => {
  const plea = { key: "plea", name: "Plea", timing: "action", cost: { pool: "plea", amount: 1 }, steps: [], casts: { upTo: 5, noReaction: true, also: ["Wish"], terms: { noMaterials: true } } } satisfies FeatureUse;
  expect(paths(plea)).toEqual([]);
  expect(termsOfUse(plea)).toEqual(["1 of plea", "casts a spell of its class up to level 5, no Reaction, or Wish"]);
  expect(paths({ ...plea, steps: heal.steps })).toEqual(["uses.0.steps"]);
  expect(paths({ ...plea, concentration: true })).toContain("uses.0.concentration");
  expect(paths({ ...plea, cost: { pool: "plea", amount: 2 } })).toEqual(["uses.0.cost"]);
  expect(paths({ ...plea, casts: { ...plea.casts, terms: { takes: "action" } } })).toEqual(["uses.0.casts.terms.takes"]);
  const asks = (name: string, level: number, castingUnit: string, listed: boolean) => castIssue(plea.casts, { name, level, castingUnit }, listed);
  expect([asks("Raise Dead", 5, "hour", true), asks("Light", 0, "action", true), asks("Wish", 9, "action", false)]).toEqual([undefined, undefined, undefined]);
  expect([asks("Heal", 6, "action", true), asks("Fireball", 3, "action", false), asks("Shield", 1, "reaction", true)]).toEqual([
    "Heal is a level 6 spell. The limit is level 5.", "Fireball is not on the spell list of this class.", "Shield is cast as a Reaction, which this cannot do."]);
});

test("only a cast may charge by spell level and it has no separate steps or timing", () => {
  const price = { pool: "points", per: { level: 1 } };
  const choice = { key: "twin", name: "Twin", onCast: { group: "metamagic" }, steps: [], cost: price };
  expect(paths(choice)).toEqual([]);
  expect(paths({ ...choice, onCast: undefined })).toContain("uses.0.cost.per.level");
  expect(paths({ ...choice, timing: "action", steps: heal.steps })).toEqual(expect.arrayContaining(["uses.0.timing", "uses.0.steps"]));
  expect(paths({ ...choice, onCast: { takes: "reaction" } })).toContain("uses.0.onCast.takes");
  expect(paths({ key: "sculpt", name: "Sculpt Spells", steps: [], onCast: { school: "evocation", change: "sculpt" } })).toEqual([]);
  expect(paths({ key: "split", name: "Split Enchantment", steps: [], onCast: { school: "enchantment", slot: true, minLevel: 1, noAttackOrSave: true, change: "level" } })).toEqual([]);
  expect(paths({ key: "bad", name: "Bad", steps: [], onCast: { school: "mythic", minLevel: 0 } })).toEqual(["uses.0.onCast.school", "uses.0.onCast.minLevel"]);
});
