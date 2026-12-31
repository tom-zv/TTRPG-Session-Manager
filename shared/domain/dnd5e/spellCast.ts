import type { EffectDuration } from "../../DTO/effects/types.js";
import { at, list, object, oneOf, optional, when, whole, type Check } from "../shapeChecks.js";
import type { WriteValidation } from "../writeValidation.js";
import { engineIssues, rulesFormat, type LastingEffect, type LastingRules, type UseRules } from "./useRules.js";

/**
 * What casting a spell does and what it leaves: `dnd5e.spells.cast_rules`. The import derives it, and homebrew uses the
 * same fields. Beside the format of every use it says what grows with the slot.
 */
export interface SpellCast extends UseRules {
  effect?: SpellEffect;
}

/** Whether it takes concentration is the spell's own field. */
export interface SpellEffect extends LastingEffect {
  variants?: { key: string; name: string; rules: LastingRules & NoConcentration }[];
  /** What a higher slot changes, from that slot level up to the next entry. */
  bySlot?: ({ from: number; duration?: EffectDuration } & NoConcentration)[];
}

/** Only switches it off. */
interface NoConcentration { concentration?: false }

const off = optional(oneOf(false));
const bands = list(object({ from: whole(2), duration: optional(() => []), concentration: off }), 1, 8);
const bySlot: Check = (value, path) => {
  const issues = bands(value, path);
  if (issues.length > 0) return issues;
  const rows = value as NonNullable<SpellEffect["bySlot"]>;
  return rows.flatMap(({ from, duration }, index) => [
    ...when(from <= 9 && (index === 0 || from > rows[index - 1].from), at(at(path, index), "from"), "Expected rising slot levels up to 9."),
    ...engineIssues({ duration }, at(path, index)),
  ]);
};

const { fields, fit } = rulesFormat({
  growing: { perLevel: optional(whole(1)) }, amount: { modifier: optional(oneOf(true)) }, effect: { bySlot: optional(bySlot) }, variantRules: { concentration: off },
});
const cast = object(fields, fit);

/** Refuses any field, kind or combination the format does not name, and reports every problem by input path. */
export function validateSpellCast(input: unknown, path = ""): WriteValidation<SpellCast> {
  const issues = cast(input, path);
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: input as SpellCast };
}
