import { matches } from "./effectSuggestions.js";
import type { EffectSourceKind, LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectPreset, EffectSource } from "shared/DTO/effects/types.js";
import type { EffectRow, EffectViewer } from "./effectModel.js";

/** Descriptions and references may describe any linked source. Only expose them
 * when the viewer can read every link, including those on a shared personal preset. */
export function projectPreset(preset: EffectPreset, visible: EffectSource[]): EffectPreset {
  if (!preset.sources || preset.sources.length === visible.length) return preset;
  const projected = structuredClone(preset);
  projected.sources = visible;
  delete projected.description;
  delete projected.reference;
  for (const variant of projected.variants ?? []) delete variant.rules.reference;
  return projected;
}

export function effectOrigin(row: EffectRow, viewer: EffectViewer): LibraryEffect["origin"] {
  if (row.owner_id !== null) return row.owner_id === viewer.userId ? "personal" : "shared";
  return row.official ? "builtIn" : "catalog";
}

export function toLibraryEffect(row: EffectRow, viewer: EffectViewer, preset: EffectPreset): LibraryEffect {
  // Only resolve the already authorized projection, never row.preset.sources.
  const sourceLinks = preset.sources?.map(source => {
    const bindings = row.metadata.sourceBindings?.filter(binding => matches(source, binding)) ?? [];
    if (bindings.length > 1) return null;
    if (bindings.length === 1) {
      const { kind, id } = bindings[0];
      return { kind, id };
    }
    const local = /^local:(spell|item|option|entity):([1-9]\d*)$/.exec(source.candidateId);
    return local ? { kind: local[1] as EffectSourceKind, id: Number(local[2]) } : null;
  });
  const origin = effectOrigin(row, viewer);
  const base = { id: row.id, revision: row.revision, preset, origin, ...(sourceLinks?.length && { sourceLinks }) };
  if (origin === "personal") return { ...base, sharedHere: row.campaign_hidden !== null };
  if (origin === "shared") return base;
  return {
    ...base,
    ...(viewer.isGm && {
      gm: {
        locallyEdited: Boolean(row.locally_edited),
        hidden: Boolean(row.campaign_hidden ?? row.is_hidden),
        ...(row.availability === "listed"
          ? { campaignIds: (row.campaign_ids ?? []).sort((a, b) => a - b) }
          : { libraryHidden: Boolean(row.is_hidden), ...(row.campaign_hidden !== null && { overridden: true }) }),
      },
    }),
  };
}
