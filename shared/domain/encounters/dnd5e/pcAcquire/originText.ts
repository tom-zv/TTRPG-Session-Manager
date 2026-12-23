import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeature, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import { isPcOriginText, PC_KIND_CATEGORY, pcCatalogOrigin, pcCatalogParagraphs, pcLinksOwnOrigin, same } from "./origins.js";
import { withoutFeature } from "./refresh.js";

// ─── The text of a species or background ──────────────────────────────────────
// A species and a background are held on the build itself, which keeps no text. A feature that links the same option
// shows it (`isPcOriginText`): one entry, that gives nothing. An imported lineage prints its species' traits again, so the
// save that takes one leaves its own feature as the copy. A homebrew lineage holds only what the GM wrote: both stay.
// The entry comes with a newly linked origin, an explicit update or the player asking for missing text, never by itself.

const TEXT_ORIGINS = ["species", "background"] as const;
export type PcTextOrigin = typeof TEXT_ORIGINS[number];

/** An entry whose text the player changed, once its origin is gone: text of their own, without the link. */
export function pcOwnOriginText(feature: PcFeature): PcFeature {
  const { name, book, page } = feature.source;
  const own: PcFeature = { ...feature, source: { name, ...(book !== undefined ? { book } : {}), ...(page !== undefined ? { page } : {}) } };
  delete own.sourceParagraphs;
  return own;
}

/** `build` without the text of a species or background `previous` held and it does not. */
export function pcWithoutLostOriginTexts(previous: PcBuild, build: PcBuild): PcBuild {
  let next = build;
  for (const feature of build.features) {
    const { catalogId } = feature.source;
    if (pcLinksOwnOrigin(build, catalogId) || !isPcOriginText(previous, feature)) continue;
    next = feature.sourceParagraphs
      ? { ...next, features: next.features.map(entry => entry === feature ? pcOwnOriginText(feature) : entry) }
      : withoutFeature(next, feature.id);
  }
  return next;
}

/**
 * Whether the build holds a lineage of this species as a feature, which prints the species' traits: not a homebrew one. A
 * player's read has no lineage choice while every lineage is hidden, so a pick for its key counts by itself.
 */
function holdsLineage(build: PcBuild | null, species: PcCatalogOptionDetail): boolean {
  if (build?.species?.catalogId !== species.id) return false;
  const choice = species.choices.find(entry => entry.kind === "lineage");
  const lineages = new Map(choice?.kind === "lineage" ? choice.options.map(option => [option.id, option.origin]) : []);
  return build.features.some(({ from, source }) => {
    const origin = lineages.get(source.catalogId ?? NaN);
    return origin ? origin !== "homebrew" : from?.ref === "species" && from.choice === (choice?.key ?? "lineage");
  });
}

const PLAIN_FIELDS = new Set<string>(["id", "name", "source", "category", "choices", "paragraphs"] satisfies (keyof PcFeature)[]);

/** Whether an entry is as `pcSettledOriginTexts` added it, with nothing of the player's in it or linked to it. */
const isUntouched = (build: PcBuild, feature: PcFeature) => feature.name === feature.source.name && feature.category === "species"
  && Object.entries(feature).every(([field, value]) => PLAIN_FIELDS.has(field) || value === undefined)
  && ![...build.attacks, ...build.spellSources].some(entry => entry.featureId === feature.id);

/**
 * `build`, a save of `previous`, with one copy of its species' and background's text. An origin linked now gets it, and so
 * does a species whose last lineage went, or the origin an explicit update names (`updated`). The save that takes a lineage
 * takes the held entry away, unless the player made it their own. A feature of that name the player typed stands for it.
 * `missing`: the player asked for what is not there, so an origin held all along gets it too.
 * `options`: the origins' details as the viewer's campaign offers them; one that is missing or hidden gets no text.
 */
export function pcSettledOriginTexts(
  previous: PcBuild | null, build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>,
  { newId, updated, missing }: { newId: () => PcFeatureId; updated?: PcTextOrigin; missing?: boolean },
): PcBuild {
  let next = build;
  for (const kind of TEXT_ORIGINS) {
    const option = options.get(build[kind]?.catalogId ?? NaN);
    if (option?.kind !== kind) continue;
    const linked = next.features.filter(feature => feature.source.catalogId === option.id);
    if (kind === "species" && holdsLineage(build, option)) {
      if (!previous || holdsLineage(previous, option)) continue;
      for (const feature of linked) {
        const held = previous.features.some(entry => entry.id === feature.id);
        if (held && isPcOriginText(build, feature) && isUntouched(build, feature)) next = withoutFeature(next, feature.id);
      }
      continue;
    }
    const due = missing || previous?.[kind]?.catalogId !== option.id || updated === kind || (kind === "species" && holdsLineage(previous, option));
    if (!due || linked.length > 0 || option.placement?.hidden || option.sections.length === 0
      || next.features.some(feature => feature.source.catalogId === undefined && same(feature.name, option.name))) continue;
    next = { ...next, features: [...next.features, {
      id: newId(), name: option.name, source: pcCatalogOrigin(option), category: PC_KIND_CATEGORY[kind], choices: [], paragraphs: pcCatalogParagraphs(option),
    }] };
  }
  return next;
}
