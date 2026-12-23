import type { PcCatalogOptionDetail, PcCatalogProficiency } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcBuild, PcFeature, PcFeatureChoice } from "shared/DTO/pcSheets/types.js";
import { pcTrainingKey } from "../pcTraining.js";
import { PC_REPLACED_MARK } from "./marks.js";
import { abilityOf, type PcAcquireContext } from "./origins.js";

// ─── Lineage replacement (14b) ────────────────────────────────────────────────
// A lineage's `replacesParentGrants` names the species grants it overwrites (Draconblood: Dragonborn's STR +2; Fleet of
// Foot: Half-Elf's Skill Versatility). While the lineage is held or picked, the species plan leaves them out. The species
// records each with a server-owned `replaced.<id>` mark, `replaced.<id>=<points>` when it gave back points it had
// applied, so its plan, its claims and a change plan read the same thing without the lineage's detail. When the lineage
// goes, the marks go and the points come back; a replaced answer's picks were given up and its choice asks again.

/** The spells a species gives, as one grant: a lineage with other spells, or none, replaces them all (SCAG's Winged). */
export const PC_SPECIES_SPELLS = "species-spells";
/** The grant ID of a species' counter. */
export const pcResourceGrant = (key: string): string => `resource-${key}`;

/** The `refreshIssues` field of a benefit the lineage took from the species: its message is the benefit's name. */
export const PC_REPLACED_FIELD = "species.replaced";

/** A replaced mark's grant ID and the points it gave back. */
export function replacedMark(mark: string): { id: string; points?: number } | undefined {
  if (!mark.startsWith(PC_REPLACED_MARK)) return undefined;
  const [id, points] = mark.slice(PC_REPLACED_MARK.length).split("=");
  return { id, ...(points !== undefined && Number.isInteger(Number(points)) ? { points: Number(points) } : {}) };
}

/**
 * A species' fixed increases and proficiencies by grant ID: the catalog's own, else the one the importer gives a replaced
 * grant (`ability-str`, `skill-perception`, with `-2` on a repeat), so a parent imported without the IDs still matches.
 */
export function pcParentGrants(option: PcCatalogOptionDetail): {
  increases: { id: string; ability: PcAbility; amount: number }[]; proficiencies: { id: string; entry: PcCatalogProficiency }[];
} {
  const { abilityIncreases = [], proficiencies = [] } = option.metadata;
  const nth = <T>(list: readonly T[], index: number, sameAs: (entry: T) => boolean) => list.slice(0, index).filter(sameAs).length;
  const suffix = (repeat: number) => repeat ? `-${repeat + 1}` : "";
  return {
    increases: abilityIncreases.flatMap((entry, index) => {
      const ability = abilityOf(entry.ability);
      if (!ability) return [];
      const id = entry.grantId ?? `ability-${entry.ability}${suffix(nth(abilityIncreases, index, other => other.ability === entry.ability))}`;
      return [{ id, ability, amount: entry.amount }];
    }),
    proficiencies: proficiencies.map((entry, index) => ({
      id: entry.grantId ?? `${entry.kind}-${pcTrainingKey(entry.value)}${suffix(nth(proficiencies, index, other => other.kind === entry.kind && other.value === entry.value))}`,
      entry,
    })),
  };
}

/**
 * The lineages a species' plan reads, for their details: the one picked in `selections`, else the one its stored answer
 * names (the feature held for that answer), then the lineage answered on that lineage's feature (SCAG's Fleet of Foot
 * under Wood Elf Descent: a feature of its own, or only the answer on a character saved before it was one), and so on
 * while the build holds that one as a feature of its parent's pick too. A second feature held for the same choice is not the current one (14b-R8).
 */
export function pcSpeciesLineageIds(species: PcCatalogOptionDetail, build: PcBuild, selections?: readonly PcFeatureChoice[]): number[] {
  const choice = species.choices.find(entry => entry.kind === "lineage");
  return choice ? pcSelectedLineages(build, species.id, choice.key, selections).map(row => row.id) : [];
}

export const PC_LINEAGE_DEPTH = 4;

/** The linked feature carries the selected package. An explicit answer supersedes an older feature. */
export function pcSelectedLineages(
  build: Pick<PcBuild, "species" | "features">, speciesId: number, key: string, selections?: readonly PcFeatureChoice[],
): { id: number; feature?: PcFeature }[] {
  const origin = build.species?.catalogId === speciesId ? build.species : undefined;
  const answer = (answers: readonly PcFeatureChoice[] | undefined) => answers?.find(entry => entry.key === key)?.selections[0]?.catalogId;
  const picked = (ref: string, catalogId?: number) => build.features.find(feature => feature.from?.ref === ref && feature.from.choice === key
    && feature.source.catalogId !== undefined && (catalogId === undefined || feature.source.catalogId === catalogId));
  const direct = answer(selections) ?? answer(origin?.choices) ?? (origin ? picked("species")?.source.catalogId : undefined);
  if (direct === undefined) return [];
  let feature = origin ? picked("species", direct) : undefined;
  const chain = [{ id: direct, feature }];
  while (feature && chain.length < PC_LINEAGE_DEPTH) {
    const nested = answer(feature.choices);
    if (nested === undefined || chain.some(row => row.id === nested)) break;
    feature = picked(`feature:${feature.id}`, nested);
    chain.push({ id: nested, feature });
  }
  return chain;
}

export function pcOffersLineage(parent: PcCatalogOptionDetail, id: number, key?: string): boolean {
  return parent.choices.some(choice => choice.kind === "lineage" && (key === undefined || choice.key === key)
    && choice.options.some(target => target.id === id));
}

/**
 * The lineages of `ids` (`pcSpeciesLineageIds`) the species really holds, `known` when each one's detail is in `options`:
 * each must be a target of its parent's lineage choice, the species' for the first (14b-R8). A lineage relinked to
 * another species' ends the chain: it replaces nothing here.
 */
export function pcLineageChain(
  species: PcCatalogOptionDetail, ids: readonly number[], options: ReadonlyMap<number, PcCatalogOptionDetail> | undefined,
): { details: PcCatalogOptionDetail[]; known: boolean } {
  const details: PcCatalogOptionDetail[] = [];
  let parent = species;
  for (const id of ids) {
    const detail = options?.get(id);
    if (detail?.kind !== "lineage") return { details: [], known: false };
    if (!pcOffersLineage(parent, id)) break;
    details.push(detail);
    parent = detail;
  }
  return { details, known: true };
}

/** The lineages the species plan reads, `known` when each one's detail is in `options` (none: no lineage). */
export function speciesLineage(
  species: PcCatalogOptionDetail, { build, selections, options, lineages }: Pick<PcAcquireContext, "build" | "selections" | "options" | "lineages">,
): { details: PcCatalogOptionDetail[]; known: boolean } {
  return pcLineageChain(species, lineages ?? pcSpeciesLineageIds(species, build, selections), options);
}

/** The species grants and choices replaced for this plan: by its lineage when known, else by the species' marks. */
export function speciesReplaced(species: PcCatalogOptionDetail, context: Pick<PcAcquireContext, "build" | "selections" | "options" | "lineages">): Set<string> {
  const lineage = speciesLineage(species, context);
  if (lineage.known) return new Set(lineage.details.flatMap(detail => detail.metadata.replacesParentGrants ?? []));
  const origin = context.build.species?.catalogId === species.id ? context.build.species : undefined;
  return new Set((origin?.applied ?? []).flatMap(mark => replacedMark(mark)?.id ?? []));
}
