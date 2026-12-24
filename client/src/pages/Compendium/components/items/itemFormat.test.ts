import { expect, test } from "vitest";
import { describeEffectWithRequirement, formatItemType } from "./itemFormat.js";
import { effectToForm, formToEffect } from "./editor/model/effects.js";

test("a magic variant without a printed rarity says so, and a single item keeps the word magic", () => {
  expect(formatItemType({ kind: "family", rarity: "unknown (magic)" })).toBe("Magic variant, rarity not stated");
  expect(formatItemType({ kind: "concrete", category: "other", rarity: "unknown (magic)" })).toBe("Other, unknown (magic)");
});

test("an effect limited to a wielder says so, and keeps the limit through an edit", () => {
  const effect = { kind: "spellAttack", bonus: 2, wielder: { classes: ["Cleric", "Paladin"], alignment: "evil" } } as const;
  const stored = { ...effect, wielder: { ...effect.wielder, classes: [...effect.wielder.classes] } };
  expect(describeEffectWithRequirement(stored, true)).toBe("+2 to spell attack rolls for an evil Cleric or Paladin while attuned");
  expect(formToEffect({ ...effectToForm(stored), bonus: "3" })).toEqual({ ...stored, bonus: 3 });
});
