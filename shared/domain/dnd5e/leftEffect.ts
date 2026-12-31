import type { EffectPreset } from "../../DTO/effects/types.js";
import { lyingRules, type LastingEffect } from "./useRules.js";

/** How it ends, in words, since an effect that no use is behind says nothing as it ends. */
const endingText = ({ endsWithoutTempHp, losesTempHp, afterwards }: LastingEffect) => [
  endsWithoutTempHp && "Ends when its Temporary HP are gone.", losesTempHp && "What is left of its Temporary HP goes when this ends.",
  afterwards && `At the end: ${afterwards}`].filter(Boolean).join(" ");

/**
 * What a use leaves on a creature, for one of the variants. Without `variant` the preset offers them all. Nothing when the
 * use leaves no effect or has no such variant.
 */
export function leftPreset({ name, category, concentration }: { name: string; category: string; concentration: boolean },
  effect: LastingEffect | undefined, key?: string): EffectPreset | undefined {
  if (!effect) return undefined;
  const { variants, ...rules } = lyingRules(effect);
  const ending = endingText(effect);
  const base = { name, category, ...rules, ...(ending && { reminders: [...rules.reminders ?? [], { context: "active" as const, text: ending }] }), concentration };
  if (key === undefined) return { ...base, ...(variants && { variants }) };
  const variant = variants?.find(entry => entry.key === key);
  return variant && { ...base, name: variant.name === name ? name : `${name}: ${variant.name}`, ...variant.rules };
}
