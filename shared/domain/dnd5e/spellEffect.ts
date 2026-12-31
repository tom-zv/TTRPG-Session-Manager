import type { EffectOffer } from "../../DTO/effects/library.js";
import type { EffectPreset } from "../../DTO/effects/types.js";
import type { SpellCast, SpellEffect } from "./spellCast.js";

interface EffectSpell {
  name: string;
  level: number;
  concentration: boolean;
  cast: SpellCast;
}

/** What a spell's effect becomes when it is cast at this level. */
export function atCastLevel(preset: EffectPreset, bySlot: SpellEffect["bySlot"] = [], castLevel: number): EffectPreset {
  const { duration = preset.duration, concentration = preset.concentration } = bySlot.filter(({ from }) => from <= castLevel).at(-1) ?? {};
  return { ...preset, duration, concentration };
}

/** An offered effect as it is applied. A spell's is at its own level unless a slot was chosen. */
export const offeredPreset = (offer: EffectOffer, castLevel?: number): EffectPreset =>
  offer.kind === "spell" && castLevel !== undefined ? atCastLevel(offer.preset, offer.bySlot, castLevel) : offer.preset;

/**
 * What a spell leaves on a creature, for a slot level and one of its variants. Without `variant` the preset offers them all.
 * Nothing when the spell leaves no effect or has no such variant.
 */
export function spellEffectPreset(
  { name, level, concentration, cast: { effect } }: EffectSpell,
  { castLevel = level, variant: key }: { castLevel?: number; variant?: string } = {},
): EffectPreset | undefined {
  if (!effect) return undefined;
  const { bySlot, variants, ...rules } = effect;
  const base = atCastLevel({ name, category: "Spell", ...rules, concentration }, bySlot, castLevel);
  if (key === undefined) return { ...base, ...(variants && { variants }) };
  const variant = variants?.find(entry => entry.key === key);
  return variant && { ...base, name: `${name}: ${variant.name}`, ...variant.rules };
}
