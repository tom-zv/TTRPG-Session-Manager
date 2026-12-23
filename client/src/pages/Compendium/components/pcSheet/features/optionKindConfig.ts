import type { PcCatalogKind, PcCatalogMetadata, PcCatalogOptionSummary, PcCatalogQuery } from "shared/DTO/pcCatalog/types.js";
import { CATALOG_KIND_LABELS } from "./buildChanges.js";
import { familyName } from "./familyNames.js";

type OptionFilter = keyof Pick<PcCatalogQuery, "q" | "edition" | "source" | "kind" | "level" | "family" | "parentId">;

const commonFilters = ["q", "edition", "source"] as const;
const featureFilters = [...commonFilters, "parentId", "level"] as const;
const optionalFeatureFilters = [...featureFilters, "family"] as const;
const allFilters = [...optionalFeatureFilters, "kind"] as const;

const filtersByKind: Record<PcCatalogKind, readonly OptionFilter[]> = {
  class: commonFilters,
  subclass: commonFilters,
  species: commonFilters,
  lineage: commonFilters,
  background: commonFilters,
  feat: [...commonFilters, "family"],
  classFeature: featureFilters,
  subclassFeature: featureFilters,
  optionalFeature: optionalFeatureFilters,
};

export function visibleFiltersForKind(kind?: PcCatalogKind | ""): readonly OptionFilter[] {
  return kind ? filtersByKind[kind] : allFilters;
}

/** Drop hidden user filters. Apply a caller's pinned subclass or lineage parent after this step. */
export function sanitizeQueryForKind(query: PcCatalogQuery): PcCatalogQuery {
  const filters = visibleFiltersForKind(query.kind);
  const sanitized = { ...query };
  if (!filters.includes("parentId")) delete sanitized.parentId;
  if (!filters.includes("level")) delete sanitized.level;
  if (!filters.includes("family")) delete sanitized.family;
  return sanitized;
}

/** Metadata on detail results can enrich the same subtitle used for search summaries. */
export function formatOptionMeta(
  option: PcCatalogOptionSummary & { metadata?: PcCatalogMetadata },
  fixedKind?: PcCatalogKind | "",
): string {
  const fields = fixedKind === option.kind ? [] : [CATALOG_KIND_LABELS[option.kind]];
  const { kind, parent, level, families, source, edition } = option;
  switch (kind) {
    case "class": {
      const hitDie = option.metadata?.hitDie;
      if (hitDie) fields.push(`${hitDie.count === 1 ? "" : hitDie.count}d${hitDie.faces} Hit Die`);
      break;
    }
    case "feat":
      if (families?.length) fields.push(families.map(familyName).join(", "));
      break;
    // A class can offer another class's subclasses, so a subclass names its class too.
    case "subclass":
      if (parent) fields.push(parent.name);
      break;
    case "classFeature":
    case "subclassFeature":
    case "optionalFeature":
      if (parent) fields.push(parent.name);
      if (level !== undefined) fields.push(`Level ${level}`);
      break;
  }
  return [...fields, source, edition].filter(Boolean).join(" · ");
}
