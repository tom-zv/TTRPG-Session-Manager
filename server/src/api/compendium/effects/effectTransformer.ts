import { effectSourceRecord, type EffectMaker, type LibraryEffect, type SpellOffer } from "shared/DTO/effects/library.js";
import type { EffectPreset, EffectSource } from "shared/DTO/effects/types.js";
import { validateSpellCast } from "shared/domain/dnd5e/spellCast.js";
import { spellEffectPreset } from "shared/domain/dnd5e/spellEffect.js";
import type { SpellEffectRow } from "../spells/spellModel.js";
import { spellOrigin } from "../spells/spellTransformer.js";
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

/** Who made it, unless nobody owns it. */
export const effectMaker = ({ owner_id: id, owner_name: name, owner_is_gm }: EffectRow): EffectMaker | undefined =>
  id === null || name === null ? undefined : { id, name, ...(owner_is_gm && { isGm: true as const }) };

export function toLibraryEffect(
  row: EffectRow, viewer: EffectViewer, preset: EffectPreset, basedOn?: LibraryEffect["basedOn"],
): LibraryEffect {
  // Only resolve the already authorized projection, never row.preset.sources.
  const sourceLinks = preset.sources?.map(effectSourceRecord);
  const maker = effectMaker(row);
  const homebrew = row.owner_id !== null;
  return {
    kind: "library", id: row.id, revision: row.revision, preset, ...(maker && { maker }),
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
        hidden: Boolean(row.campaign_hidden ?? row.is_hidden),
        ...(row.availability === "listed"
          ? { campaignIds: (row.campaign_ids ?? []).sort((a, b) => a - b) }
          : { libraryHidden: Boolean(row.is_hidden), ...(row.campaign_hidden !== null && { overridden: true }) }),
      },
    }),
  };
}

/** Nothing for a stored effect that the format no longer allows. The spell's own page reports that one. */
export function toSpellOffer(row: SpellEffectRow): SpellOffer | undefined {
  const cast = validateSpellCast({ steps: [], effect: row.effect });
  const preset = cast.ok ? spellEffectPreset({ ...row, cast: cast.value }) : undefined;
  if (!cast.ok || !preset) return undefined;
  const { bySlot } = cast.value.effect!;
  return { kind: "spell", id: row.id, revision: row.revision, origin: spellOrigin(row), source: row.source, level: row.level, preset, ...(bySlot && { bySlot }) };
}
