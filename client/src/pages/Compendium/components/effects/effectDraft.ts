import { isProtectedEffectField, sourceProjection, type EffectPatch, type LibraryEffect } from "shared/DTO/effects/library.js";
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

// Access gains can restore hidden references that a stale replacement would erase.
export function protectedConflict(original: LibraryEffect, preset: EffectPreset, latest: LibraryEffect) {
  if (sourceProjection(original.preset) !== sourceProjection(latest.preset)) return true;
  if (original.revision === latest.revision) return false;
  // Another writer can unlink a hidden source, restoring references without changing visible IDs.
  const edits = changedFields(original.preset, preset);
  return Object.keys(changedFields(original.preset, latest.preset))
    .some(key => isProtectedEffectField(key) && Object.hasOwn(edits, key));
}

export function reapplyChanges(original: LibraryEffect, preset: EffectPreset, latest: LibraryEffect): EffectDraft {
  const merged = { ...latest.preset };
  const restricted = protectedConflict(original, preset, latest);
  for (const key of Object.keys(changedFields(original.preset, preset)) as (keyof EffectPreset)[]) {
    if (restricted && isProtectedEffectField(key)) continue;
    Object.assign(merged, { [key]: preset[key] });
  }
  return { original: latest, preset: merged };
}

export function replaceAt<T>(list: T[], index: number, value: T) {
  return list.map((entry, i) => i === index ? value : entry);
}
