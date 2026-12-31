import type { EffectPreset } from "../../DTO/effects/types.js";
import type { SpellCast } from "./spellCast.js";

interface EffectSpell {
  name: string;
  level: number;
  concentration: boolean;
  cast: SpellCast;
}

/**
 * What a spell leaves on a creature, for a slot level and one of its variants. Without `variant` the preset offers them all.
 * Nothing when the spell leaves no effect or has no such variant.
 */
export function spellEffectPreset(
  { name, level, concentration, cast: { effect } }: EffectSpell,
  { castLevel = level, variant: key }: { castLevel?: number; variant?: string } = {},
): EffectPreset | undefined {
  if (!effect) return undefined;
  const { bySlot = [], variants, ...rules } = effect;
  const band = bySlot.filter(({ from }) => from <= castLevel).at(-1);
  const base: EffectPreset = {
    name, category: "Spell", ...rules, duration: band?.duration ?? rules.duration, concentration: band?.concentration ?? concentration,
  };
  if (key === undefined) return { ...base, ...(variants && { variants }) };
  const variant = variants?.find(entry => entry.key === key);
  return variant && { ...base, name: `${name}: ${variant.name}`, ...variant.rules };
}
