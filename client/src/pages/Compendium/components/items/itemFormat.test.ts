import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import { CHANGE_HOSTS, startChange } from "shared/domain/dnd5e/changeForm.js";
import { spellAttackBonus, statChangeTexts, weaponBonus, type StatChange } from "shared/domain/dnd5e/statChange.js";
import { expect, test } from "vitest";
import { describeEffectWithRequirement, effectLines, formatItemType } from "./itemFormat.js";
import { blankEffectForm, effectToForm, formToEffects } from "./editor/model/effects.js";

test("a magic variant without a printed rarity says so, and a single item keeps the word magic", () => {
  expect(formatItemType({ kind: "family", rarity: "unknown (magic)" })).toBe("Magic variant, rarity not stated");
  expect(formatItemType({ kind: "concrete", category: "other", rarity: "unknown (magic)" })).toBe("Other, unknown (magic)");
});

test("an effect limited to a wielder says so, and keeps the limit through an edit", () => {
  const stored = { ...spellAttackBonus(2), wielder: { classes: ["Cleric", "Paladin"], alignment: "evil" } } satisfies ItemEffect;
  expect(describeEffectWithRequirement(stored, true)).toBe("Attack +2 with a spell for an evil Cleric or Paladin while attuned");
  const form = effectToForm(stored);
  expect(formToEffects({ ...form, row: { ...form.row, amount: 3 } })).toEqual([{ ...stored, amount: 3 }]);
});

test("damage of one type for each copy says so and stays so through an edit, for as long as there are types to choose from", () => {
  const stored = { kind: "add", to: "damage", amount: 1, types: ["cold", "fire"], fixed: true } satisfies ItemEffect;
  expect(describeEffectWithRequirement(stored, true)).toBe("Damage +1 Cold or Fire, one of them for each copy while attuned");
  const form = effectToForm(stored), plain: typeof form.row = { ...form.row, type: "fire" };
  delete plain.types;
  expect(formToEffects({ ...form, row: { ...form.row, amount: 3 } })).toEqual([{ ...stored, amount: 3 }]);
  expect(formToEffects({ ...form, row: plain })).toEqual([{ kind: "add", to: "damage", amount: 1, type: "fire" }]);
});

test("the two rolls of a magic weapon are made in one go, one line to read and a row each to keep", () => {
  const row = startChange("attack", CHANGE_HOSTS.carried);
  expect(formToEffects({ ...blankEffectForm(), row, damageToo: true })).toEqual(weaponBonus(1));
  expect(statChangeTexts(weaponBonus(1))).toEqual(["Attack and damage +1 with this weapon"]);
  expect(statChangeTexts(weaponBonus(1, 2))).toEqual(["Attack +1 with this weapon", "Damage +2 with this weapon"]);
});

test("the two rolls of one bonus stay two lines when they do not count at the same time", () => {
  const [attack, damage] = weaponBonus(1);
  expect(effectLines([attack, damage], false)).toEqual([{ text: "Attack and damage +1 with this weapon", when: "while equipped" }]);
  expect(effectLines([attack, { ...damage, requires: "attuned" }], false)).toEqual([
    { text: "Attack +1 with this weapon", when: "while equipped" }, { text: "Damage +1 with this weapon", when: "while attuned" }]);
  const from = (to: "attack" | "damage", level: number): StatChange => ({ kind: "add", to, amount: { by: "classLevel", steps: [[level, 1]] } });
  expect(statChangeTexts([from("attack", 1), from("damage", 5)])).toEqual(["Attack +1", "Damage +1 from level 5"]);
  expect(statChangeTexts([from("attack", 5), from("damage", 5)])).toEqual(["Attack and damage +1 from level 5"]);
});

test.each<[string, StatChange]>([
  ["+1d6 to ability checks", { kind: "add", to: "check", amount: { count: 1, sides: 6 } }],
  ["Initiative + Wisdom modifier (at least 0)", { kind: "add", to: "initiative", amount: { of: "wis" }, positive: true }],
  ["Saves +2 from cover", { kind: "add", to: "save", amount: 2, group: "cover" }],
  ["Dex Saves +2 within 30 ft from cover", { kind: "add", to: "save", amount: 2, group: "cover", reach: 30, only: { abilities: ["dex"] } }],
  ["Damage +1d4 from a slot of level 3 (+2d4 from a slot of level 5)", { kind: "add", to: "damage", amount: { by: "slot", steps: [[3, { count: 1, sides: 4 }], [5, { count: 2, sides: 4 }]] } }],
])("the line says all that limits it: %s", (text, row) => expect(statChangeTexts([row])).toEqual([text]));

test("a row that is still being typed never breaks a text, whoever writes it", () => {
  const drafts = [{ kind: "add", to: "ac" }, { kind: "add", to: "damage", amount: { by: "classLevel", steps: [[1, undefined]] } }, { kind: "add", to: "save", amount: { ask: "" } },
    { kind: "add", to: "attack", amount: 1, only: { with: undefined } }, { kind: "base", to: "ac", base: undefined, abilities: ["dex"] }, { kind: "gives", to: "speed", mode: "fly" }, { kind: "add" }];
  expect(drafts.map(row => statChangeTexts([row as unknown as StatChange, { kind: "add", to: "ac", amount: 2 }]))).toEqual(drafts.map(() => ["AC +2", "Unfinished change"]));
  // A hidden name can leave a longer one behind, and a GM's list has its own types.
  expect(statChangeTexts([{ kind: "add", to: "ac", amount: 1, when: "x".repeat(140) }, { kind: "defense", mode: "resist", value: "sonic" }])).toEqual([`AC +1, ${"x".repeat(140)}`, "Resistance to Sonic damage"]);
});

test.each<ItemEffect>([
  { kind: "add", to: "damage", amount: { of: "cha" }, types: ["cold", "fire"], only: { with: ["rangedWeapon"] }, requires: "carried" },
  { kind: "add", to: "ac", amount: 1, reach: 10, group: "cover" }, { kind: "times", to: "speed", by: 2, only: { modes: ["walk"] } },
  { kind: "abilityScore", ability: "str", mode: "bonus", value: 2, max: 20 }, { kind: "defense", mode: "resist", value: "fire" },
  { kind: "spell", name: "Light", timing: "bonus action", cost: { kind: "perRest", uses: 2, rest: "dawn" } },
])("an effect that is opened and not changed is the same effect: %j", effect => {
  expect(formToEffects(effectToForm(effect))).toEqual([effect]);
});
