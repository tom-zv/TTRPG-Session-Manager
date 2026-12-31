import type { EffectOffer } from "../../DTO/effects/library.js";
import type { EffectPreset } from "../../DTO/effects/types.js";
import type { SpellCast, SpellEffect } from "./spellCast.js";
import { leftPreset } from "./leftEffect.js";

interface EffectSpell {
  name: string;
  level: number;
  concentration: boolean;
  cast: SpellCast;
}

/** What a spell's effect becomes when it is cast at this level. */
export function atCastLevel<T extends Pick<EffectPreset, "duration" | "concentration">>(preset: T, bySlot: SpellEffect["bySlot"] = [], castLevel: number): T {
  const { duration = preset.duration, concentration = preset.concentration } = bySlot.filter(({ from }) => from <= castLevel).at(-1) ?? {};
  return { ...preset, duration, concentration };
}

/** An offered effect as it is applied. A spell's is at its own level unless a slot was chosen. */
export const offeredPreset = (offer: EffectOffer, castLevel?: number): EffectPreset =>
  offer.kind === "spell" && castLevel !== undefined ? atCastLevel(offer.preset, offer.bySlot, castLevel) : offer.preset;

/** The spell's own rules as one slot casts it: with that slot's duration, and whether it takes concentration then. */
export function castAt({ concentration, cast }: Pick<EffectSpell, "concentration" | "cast">, castLevel: number): { rules: SpellCast; concentration: boolean } {
  if (!cast.effect) return { rules: cast, concentration };
  const { bySlot, ...effect } = cast.effect;
  const { concentration: holds, ...left } = atCastLevel({ ...effect, concentration }, bySlot, castLevel);
  return { rules: { ...cast, effect: left }, concentration: holds };
}

/**
 * What a spell leaves on a creature, for a slot level and one of its variants. Without `variant` the preset offers them all.
 * Nothing when the spell leaves no effect or has no such variant.
 */
export function spellEffectPreset(spell: EffectSpell, { castLevel = spell.level, variant }: { castLevel?: number; variant?: string } = {}): EffectPreset | undefined {
  const { rules, concentration } = castAt(spell, castLevel);
  return leftPreset({ name: spell.name, category: "Spell", concentration }, rules.effect, variant);
}
