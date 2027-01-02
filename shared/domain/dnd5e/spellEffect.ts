import type { PcCastTerms } from "../../DTO/pcCatalog/types.js";
import type { EffectOffer } from "../../DTO/effects/library.js";
import type { EffectEnding, EffectPreset } from "../../DTO/effects/types.js";
import type { SpellCast, SpellEffect } from "./spellCast.js";
import { leftPreset } from "./leftEffect.js";
import type { UseRules } from "./useRules.js";
import { atSlot, growsBySlot } from "./settledEffect.js";

interface EffectSpell {
  name: string;
  level: number;
  concentration: boolean;
  cast: SpellCast;
}

/** What a spell's effect becomes when it is cast at this level. */
function atCastLevel<T extends Pick<EffectPreset, "duration" | "concentration" | "changes" | "variants">>(preset: T, bySlot: SpellEffect["bySlot"] = [], castLevel: number): T {
  const { duration = preset.duration, concentration = preset.concentration } = bySlot.filter(({ from }) => from <= castLevel).at(-1) ?? {};
  return { ...atSlot(preset, castLevel), duration, concentration };
}

/** An offered effect as it is applied. A spell's is at its own level unless a slot was chosen. */
export const offeredPreset = (offer: EffectOffer, castLevel?: number): EffectPreset =>
  offer.kind !== "spell" ? offer.preset : castLevel === undefined ? atSlot(offer.preset, offer.level) : atCastLevel(offer.preset, offer.bySlot, castLevel);

/** Whether the slot decides anything about an offered effect. */
export const asksForSlot = (offer: EffectOffer | undefined): offer is Extract<EffectOffer, { kind: "spell" }> =>
  offer?.kind === "spell" && (!!offer.bySlot?.length || growsBySlot(offer.preset));

/** The spell's own rules as one slot casts it: with that slot's duration, and whether it takes concentration then. */
export function castAt({ concentration, cast }: Pick<EffectSpell, "concentration" | "cast">, castLevel: number): { rules: SpellCast; concentration: boolean } {
  if (!cast.effect) return { rules: cast, concentration };
  const { bySlot, ...effect } = cast.effect;
  const { concentration: holds, ...left } = atCastLevel({ ...effect, concentration }, bySlot, castLevel);
  return { rules: { ...cast, effect: left }, concentration: holds };
}

/** What ends a cast that lasts a minute without concentration. */
export const BRIEF_ENDINGS = ["sourceIncapacitated", "sourceDead"] as const satisfies EffectEnding[];
/** Its rules. One that is a `minute` alone ends by nothing more. */
export const briefly = (rules: UseRules, brief: NonNullable<PcCastTerms["brief"]>): UseRules => !rules.effect ? rules : { ...rules, effect: { ...rules.effect, duration: { kind: "minutes", count: 1, anchor: "source", boundary: "start" },
  ...(brief === true && { endsWhen: [...new Set([...rules.effect.endsWhen ?? [], ...BRIEF_ENDINGS])] }) } };

/** With the highest number of every die in place of a roll. */
export const highest = (rules: UseRules): UseRules => ({ ...rules, steps: rules.steps.map(step => ({ ...step, results: step.results.map(result => {
  if (!("amount" in result) || typeof result.amount !== "object" || !result.amount.dice) return result;
  const { dice: { base, sides, perLevel = 0 }, flat, ...amount } = result.amount, more = perLevel * sides + (flat?.perLevel ?? 0);
  return { ...result, amount: { ...amount, flat: { base: base * sides + (flat?.base ?? 0), ...(more && { perLevel: more }) } } };
}) })) });

/**
 * What a spell leaves on a creature, for a slot level and one of its variants. Without `castLevel` its numbers by slot stay
 * open until a slot is known (`offeredPreset`). Without `variant` the preset offers them all. Nothing when the spell leaves no
 * effect or has no such variant.
 */
export function spellEffectPreset(spell: EffectSpell, { castLevel, variant }: { castLevel?: number; variant?: string } = {}): EffectPreset | undefined {
  const { rules, concentration } = castLevel === undefined ? { rules: spell.cast, concentration: spell.concentration } : castAt(spell, castLevel);
  return leftPreset({ name: spell.name, category: "Spell", concentration }, rules.effect, variant);
}
