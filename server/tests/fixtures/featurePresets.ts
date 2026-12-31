import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { buildPack } from "../../src/imports/5etools/encounterEffects/features.js";
import { castSpell } from "./bookSpells.js";

export const pack = buildPack([], castSpell);

/** The library's effect of a feature as a table applies it. */
export function apply(name: string, variantKey?: string, sourceDC?: number) {
  const preset = pack.effects.find(entry => entry.preset.name === name)?.preset;
  const result = resolveEffectSnapshot(preset, { variantKey, context: { sourceDC } });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}
