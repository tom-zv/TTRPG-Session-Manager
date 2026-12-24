import type { PcCatalogLinkedOption, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeature, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { pcMayRepeat } from "../pcRepeats.js";
import { PC_AWARD_MARK } from "./marks.js";
import { pcOriginAt } from "./origins.js";

// ─── A feat two origins give ──────────────────────────────────────────────────
// A feat that cannot repeat is held once, so the Human's Tough is the Farmer's too. The copy names one of them; when that
// one goes, the other still gives the feat and takes the copy over.

/** What a species or background gives outright. */
export const GIVEN = new Set(["grant", "feature", "progression"]);

/** The answer or grant a copy was acquired for: its pick's owner, or the one its `award.` mark names. */
export const pcCopyOwner = ({ from, source }: Pick<PcFeature, "from" | "source">): string | undefined =>
  from?.ref ?? source.applied?.find(mark => mark.startsWith(PC_AWARD_MARK))?.slice(PC_AWARD_MARK.length);

/** The owner that takes a copy over: the choice it answers there, or none for a printed grant. */
export interface PcFeatHeir { ref: "species" | "background"; choice?: string }

/**
 * The species or background in `staying` that also gives `feature`, a held feat whose own owner goes: its stored answer names
 * the feat, or its option prints it. Not one with a copy of its own, nor a background whose Another feat stands for both.
 * `target` says whether the feat repeats; one that does has a copy per source and is never handed over.
 */
export function pcFeatHeir(
  build: PcBuild, feature: PcFeature, target: Pick<PcCatalogLinkedOption, "name" | "repeatable"> | undefined,
  staying: readonly PcFeatHeir["ref"][], options: ReadonlyMap<number, PcCatalogOptionDetail>,
): PcFeatHeir | undefined {
  const { catalogId } = feature.source;
  const owner = pcCopyOwner(feature);
  if (catalogId === undefined || owner === undefined || feature.category !== "feat" || feature.extra || !target || pcMayRepeat(target)) return undefined;
  const others = build.features.filter(entry => entry.id !== feature.id && entry.source.catalogId === catalogId);
  for (const ref of staying) {
    const origin = build[ref];
    if (origin?.catalogId === undefined || owner === ref || origin.custom?.feat !== undefined
      || others.some(entry => (pcCopyOwner(entry) ?? ref) === ref)) continue;
    const answer = origin.choices?.find(choice => choice.selections.some(pick => pick.catalogId === catalogId));
    if (answer) return { ref, choice: answer.key };
    const option = options.get(origin.catalogId);
    const offered = option?.choices.some(choice => "options" in choice && choice.options.some(entry => entry.id === catalogId));
    if (!offered && option?.references.some(({ relation, option: given }) => GIVEN.has(relation) && given.id === catalogId)) return { ref };
  }
  return undefined;
}

/** The copy as its new owner's, with its ID, answers and text. A level or class it was gained with was the old owner's. */
export function pcHandedOver(feature: PcFeature, { ref, choice }: PcFeatHeir): PcFeature {
  const applied = [...(feature.source.applied ?? []).filter(mark => !mark.startsWith(PC_AWARD_MARK)), ...(choice === undefined ? [PC_AWARD_MARK + ref] : [])];
  const next: PcFeature = { ...feature, source: { ...feature.source, applied } };
  if (!applied.length) delete next.source.applied;
  for (const field of ["from", "level", "acquiredAtLevel", "classId"] as const) delete next[field];
  return choice === undefined ? next : { ...next, from: { ref, choice } };
}

/**
 * `stored` and `next`, a save of it, with each such copy under its new owner on both sides, so the save compares it with
 * itself. A copy changes hands only when the save keeps it and its owner went or links another option.
 */
export function pcWithHandedOverFeats(
  stored: PcBuild, next: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>,
): { stored: PcBuild; next: PcBuild } {
  const unchanged = (ref: PcOriginRef) => pcOriginAt(next, ref)?.catalogId === pcOriginAt(stored, ref)?.catalogId;
  const staying = (["species", "background"] as const).filter(unchanged);
  for (const { id } of pcFeatsLosingOwner(stored, next)) {
    const held = stored.features.find(feature => feature.id === id)!;
    const detail = options.get(held.source.catalogId!);
    const heir = pcFeatHeir(stored, held, detail && { name: detail.name, repeatable: detail.metadata.repeatable }, staying, options);
    if (!heir) continue;
    const handed = (build: PcBuild): PcBuild => ({ ...build, features: build.features.map(feature => feature.id === id ? pcHandedOver(feature, heir) : feature) });
    [stored, next] = [handed(stored), handed(next)];
  }
  return { stored, next };
}

/** The held feats a save keeps whose owner it removes or links to another option. */
export function pcFeatsLosingOwner(stored: PcBuild, next: PcBuild): PcFeature[] {
  return stored.features.filter(feature => {
    const owner = pcCopyOwner(feature) as PcOriginRef | undefined;
    return owner !== undefined && feature.category === "feat" && feature.source.catalogId !== undefined
      && pcOriginAt(next, owner)?.catalogId !== pcOriginAt(stored, owner)?.catalogId
      && next.features.some(({ id, source }) => id === feature.id && source.catalogId === feature.source.catalogId);
  });
}
