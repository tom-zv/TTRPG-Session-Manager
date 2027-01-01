import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import { CHANGE_HOSTS, startChange } from "shared/domain/dnd5e/changeForm.js";
import { spellAttackBonus, statChangeTexts, weaponBonus } from "shared/domain/dnd5e/statChange.js";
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
});

test.each<ItemEffect>([
  { kind: "add", to: "damage", amount: { of: "cha" }, types: ["cold", "fire"], only: { with: ["rangedWeapon"] }, requires: "carried" },
  { kind: "add", to: "ac", amount: 1, reach: 10, group: "cover" }, { kind: "times", to: "speed", by: 2, only: { modes: ["walk"] } },
  { kind: "abilityScore", ability: "str", mode: "bonus", value: 2, max: 20 }, { kind: "defense", mode: "resist", value: "fire" },
  { kind: "spell", name: "Light", timing: "bonus action", cost: { kind: "perRest", uses: 2, rest: "dawn" } },
])("an effect that is opened and not changed is the same effect: %j", effect => {
  expect(formToEffects(effectToForm(effect))).toEqual([effect]);
});
