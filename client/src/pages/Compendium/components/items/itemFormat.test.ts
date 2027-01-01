import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import { spellAttackBonus, weaponBonus } from "shared/domain/dnd5e/statChange.js";
import { expect, test } from "vitest";
import { describeEffect, describeEffectWithRequirement, formatItemType, joinRolls } from "./itemFormat.js";
import { blankEffectForm, effectToForm, formToEffects } from "./editor/model/effects.js";

test("a magic variant without a printed rarity says so, and a single item keeps the word magic", () => {
  expect(formatItemType({ kind: "family", rarity: "unknown (magic)" })).toBe("Magic variant, rarity not stated");
  expect(formatItemType({ kind: "concrete", category: "other", rarity: "unknown (magic)" })).toBe("Other, unknown (magic)");
});

test("an effect limited to a wielder says so, and keeps the limit through an edit", () => {
  const effect = { ...spellAttackBonus(2), wielder: { classes: ["Cleric", "Paladin"], alignment: "evil" } } as const;
  const stored = { ...effect, wielder: { ...effect.wielder, classes: [...effect.wielder.classes] } };
  expect(describeEffectWithRequirement(stored, true)).toBe("+2 to spell attack rolls for an evil Cleric or Paladin while attuned");
  expect(formToEffects({ ...effectToForm(stored), bonus: "3" })).toEqual([{ ...stored, amount: 3 }]);
});

test("the two rolls of a magic weapon are one line to read and a row each to keep", () => {
  const form = { ...blankEffectForm("attack"), attackBonus: "+1", damageBonus: "1" };
  expect(formToEffects(form)).toEqual(weaponBonus(1));
  expect(joinRolls(weaponBonus(1).map(row => ({ text: describeEffect(row) })))).toEqual([{ text: "+1 to attack and damage rolls" }]);
  expect(joinRolls(weaponBonus(1, 2).map(row => ({ text: describeEffect(row) })))).toHaveLength(2);
});

test("dice with a type and a condition read as they are written, and an edit keeps what the form does not show", () => {
  const ablaze = { kind: "add", to: "damage", amount: { count: 2, sides: 6 }, type: "fire", only: { with: ["this"] }, when: "while ablaze" } satisfies ItemEffect;
  expect(describeEffect(ablaze)).toBe("+2d6 Fire damage, while ablaze");
  expect(formToEffects({ ...effectToForm(ablaze), damageBonus: "1d6", when: "" })).toEqual([{ ...ablaze, amount: { count: 1, sides: 6 }, when: undefined }].map(row => { const { when: _, ...rest } = row; return rest; }));
  const bow = { kind: "add", to: "damage", amount: { of: "cha" }, types: ["cold", "fire"], only: { with: ["rangedWeapon"] } } satisfies ItemEffect;
  expect(formToEffects(effectToForm(bow))).toEqual([bow]);
});
