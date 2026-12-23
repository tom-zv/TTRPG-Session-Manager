import { matches } from "./effectSuggestions.js";
import type { EffectMaker, EffectOrigin, EffectSourceKind, LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectPreset, EffectSource } from "shared/DTO/effects/types.js";
import { isShared, type EffectRow, type EffectViewer } from "./effectModel.js";

/** Descriptions and references may describe any linked source. Only expose them
 * when the viewer can read every link, including those on shared homebrew. */
export function projectPreset(preset: EffectPreset, visible: EffectSource[]): EffectPreset {
  if (!preset.sources || preset.sources.length === visible.length) return preset;
  const projected = structuredClone(preset);
  projected.sources = visible;
  delete projected.description;
  delete projected.reference;
  for (const variant of projected.variants ?? []) delete variant.rules.reference;
  return projected;
}

/** Where an effect comes from and, for homebrew, who made it. */
export function effectProvenance(row: EffectRow): { origin: EffectOrigin; maker?: EffectMaker } {
  if (row.owner_id === null && row.official) return { origin: row.locally_edited ? "edited" : "imported" };
  if (row.owner_id === null || row.owner_name === null) return { origin: "homebrew" };
  return { origin: "homebrew", maker: { id: row.owner_id, name: row.owner_name, ...(row.owner_is_gm && { isGm: true as const }) } };
}

export function toLibraryEffect(
  row: EffectRow, viewer: EffectViewer, preset: EffectPreset, basedOn?: LibraryEffect["basedOn"],
): LibraryEffect {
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
  const homebrew = row.owner_id !== null;
  return {
    id: row.id, revision: row.revision, preset, ...effectProvenance(row),
    ...(sourceLinks?.length && { sourceLinks }),
    ...(basedOn && { basedOn }),
    ...(viewer.isGm && viewer.campaignId !== null && {
      sharing: {
        ...(homebrew && { campaign: isShared(row) }),
        characterIds: [...row.character_ids ?? []].sort((a, b) => a - b),
      },
    }),
    ...(viewer.isGm && !homebrew && {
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
