import type { EffectPatch, LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";

export type EffectDraft = { original?: LibraryEffect; preset: EffectPreset };

// Compare the projected values, including nested overrides. A field missing on both
// sides may still exist in storage. Only an explicit removal should send null.
export function changedFields(before: EffectPreset, after: EffectPreset): EffectPatch {
  const patch: EffectPatch = {};
  for (const key of Object.keys({ ...before, ...after }) as (keyof EffectPreset)[]) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      Object.assign(patch, { [key]: after[key] ?? null });
    }
  }
  return patch;
}

// Losing one link can also hide every description and reference, including variant
// references. Never carry these fields into the new projection from an older one.
export function lostSource(original: LibraryEffect, latest: LibraryEffect) {
  return original.preset.sources?.some(source => !latest.preset.sources?.some(next =>
    next.candidateId === source.candidateId && next.disambiguator === source.disambiguator));
}

export function reapplyChanges(original: LibraryEffect, preset: EffectPreset, latest: LibraryEffect): EffectDraft {
  const merged = { ...latest.preset };
  const restricted = lostSource(original, latest);
  for (const key of Object.keys(changedFields(original.preset, preset)) as (keyof EffectPreset)[]) {
    if (restricted && ["sources", "description", "reference", "variants"].includes(key)) continue;
    Object.assign(merged, { [key]: preset[key] });
  }
  return { original: latest, preset: merged };
}

export function replaceAt<T>(list: T[], index: number, value: T) {
  return list.map((entry, i) => i === index ? value : entry);
}
