import type { LibraryEffect } from "shared/DTO/effects/library.js";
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

export function toLibraryEffect(row: EffectRow, viewer: EffectViewer, preset: EffectPreset): LibraryEffect {
  const base = { id: row.id, revision: row.revision, preset };
  if (row.owner_id !== null) {
    return row.owner_id === viewer.userId
      ? { ...base, origin: "personal", sharedHere: row.campaign_hidden !== null }
      : { ...base, origin: "shared" };
  }
  return {
    ...base,
    origin: row.official ? "builtIn" : "catalog",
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
