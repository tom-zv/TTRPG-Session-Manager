import type { PcCatalogChoice, PcCatalogEdition, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeature, PcOrigin } from "shared/DTO/pcSheets/types.js";
import { ABILITY_KEYS } from "../playerCharacter.js";
import { isCastingAbilityChoice } from "./branches.js";
import { pcOffersLineage, pcSpeciesLineageIds } from "./lineage.js";
import { pcPickAncestors } from "./origins.js";

// ─── One package of increases ─────────────────────────────────────────────────
// A character takes the ability increases of one origin. A background that gives them is that origin, and an older
// species' increases are then ignored. A background that prints none (`metadata.owes`) asks for +2/+1 or +1/+1/+1 when
// the species prints none either, or under the 2024 rules, which also have it ask for an Origin feat. The answers are the
// background's custom parts. The previews, the open decisions, the plans and the save all read the rule from here.

type Options = ReadonlyMap<number, PcCatalogOptionDetail>;

/** What a background can owe: a part it does not print itself. */
export type PcOwedPart = NonNullable<PcCatalogOptionDetail["metadata"]["owes"]>[number];

export interface PcOriginPackage {
  /**
   * Which origin gives the increases. `question`: neither does, and the background asks for them. `unknown`: an origin
   * is missing, typed, or cannot be read, or its entry does not say what it owes, so nothing is asked or left out.
   */
  increases: "background" | "species" | "question" | "unknown";
  /** The owed parts the background asks now, answered or not. */
  asks: Readonly<Record<PcOwedPart, boolean>>;
}

/** A choice of ability increases, by its kind. */
export const isPcIncreaseChoice = (choice: PcCatalogChoice) =>
  choice.kind === "weightedAbility" || (choice.kind === "ability" && !isCastingAbilityChoice(choice));

/** Whether an option prints increases of its own, fixed or chosen. */
export const pcPrintsIncreases = (option: PcCatalogOptionDetail) =>
  (option.metadata.abilityIncreases?.length ?? 0) > 0 || option.choices.some(isPcIncreaseChoice);

/** Whether the background prints nothing for this part, so an answer to it replaces nothing and is no customization. */
export const pcOwesPart = (background: PcCatalogOptionDetail | undefined, part: PcOwedPart) => background?.metadata.owes?.includes(part) === true;

/** The mark of an applied increase: `fixed.<ability>` or `choice.<key>.<ability>`. */
export const isPcIncreaseMark = (mark: string) =>
  (mark.startsWith("fixed.") || mark.startsWith("choice.")) && ABILITY_KEYS.some(ability => mark.endsWith(`.${ability}`));

/**
 * Whether a feature was taken as a choice of the species, or as a lineage picked in its lineage. Those links all answer one
 * choice key, as `pcSelectedLineages` follows them. What a species' feat was asked (Magic Initiate's Cleric) is that feat's.
 */
export function pcIsChosenTrait(build: Pick<PcBuild, "features">, feature: PcFeature): boolean {
  const chain = [feature, ...pcPickAncestors(build, feature)];
  const root = chain.at(-1)?.from;
  return root?.ref === "species" && chain.every(({ from }) => from?.choice === root.choice);
}

/** The linked features that may be a lineage of the species. Only their options tell (`pcHeldLineages`). */
const lineageCandidates = (build: PcBuild): PcFeature[] => {
  const answers = new Set((build.species?.choices ?? []).flatMap(choice => choice.selections.map(pick => pick.catalogId)));
  return build.features.filter(feature => feature.source.catalogId !== undefined
    && (pcIsChosenTrait(build, feature) || answers.has(feature.source.catalogId) || feature.source.applied?.some(isPcIncreaseMark)));
};

/**
 * The held lineages of the species: features whose option is a lineage, taken as a choice of the species or belonging to
 * it in the catalog. The category is the player's to edit and says nothing. One whose option is not in `options` is left out.
 */
export function pcHeldLineages(build: PcBuild, options: Options): PcFeature[] {
  const species = optionOf(build.species, options);
  return lineageCandidates(build).filter(feature => {
    const option = optionOf(feature.source, options);
    return option?.kind === "lineage" && (pcIsChosenTrait(build, feature) || (species !== undefined && (option.parent?.id === species.id || pcOffersLineage(species, option.id))));
  });
}

const optionOf = (origin: PcOrigin | undefined, options: Options) => origin?.catalogId === undefined ? undefined : options.get(origin.catalogId);

const startingClass = (build: PcBuild) => build.classes.find(entry => entry.id === build.startingClassId) ?? build.classes[0];

/** The options the rule reads: the background, the species with what may be its lineages, and the starting class. */
export function pcOriginPackageIds(build: PcBuild): number[] {
  const ids = [build.background?.catalogId, build.species?.catalogId, startingClass(build)?.origin.catalogId,
    ...lineageCandidates(build).map(feature => feature.source.catalogId)];
  return [...new Set(ids.filter(id => id !== undefined))];
}

/**
 * Whether the character follows the 2024 rules: its starting class's edition, or the species' while it has no class. A
 * typed one has no edition. Undefined while the linked entry cannot be read.
 */
function follows2024(build: PcBuild, options: Options): boolean | undefined {
  const origin = startingClass(build)?.origin ?? build.species;
  if (!origin) return false;
  if (origin.catalogId === undefined) return origin.book === undefined ? false : undefined;
  const option = options.get(origin.catalogId);
  const edition: PcCatalogEdition | undefined = option?.edition;
  return option ? edition === "2024" : undefined;
}

/** Whether the species or its lineage prints increases. Undefined without a species that can be read, or before its lineage is picked. */
function speciesPrints(build: PcBuild, options: Options): boolean | undefined {
  const species = optionOf(build.species, options);
  if (!species) return undefined;
  if (pcPrintsIncreases(species)) return true;
  if (!species.choices.some(choice => choice.kind === "lineage")) return false;
  const lineages = pcSpeciesLineageIds(species, build).map(id => options.get(id));
  if (lineages.some(option => option && pcPrintsIncreases(option))) return true;
  return lineages.length > 0 && lineages.every(option => option !== undefined) ? false : undefined;
}

/** The rule for two origins taken now, whatever increases the character holds already. */
function freshSource(build: PcBuild, options: Options, custom: boolean): PcOriginPackage["increases"] {
  if (custom && build.background?.custom?.abilities?.length) return "background";
  const background = optionOf(build.background, options);
  if (!background) return "unknown";
  if (pcPrintsIncreases(background)) return "background";
  if (!pcOwesPart(background, "abilities")) return "unknown";
  const modern = follows2024(build, options);
  if (modern) return "question";
  const prints = speciesPrints(build, options);
  if (prints === false) return "question";
  return prints && modern === false ? "species" : "unknown";
}

/** Whether the species or a lineage of the build has applied increases. Undefined while only one that cannot be read may have. */
function speciesApplied(build: PcBuild, options: Options): boolean | undefined {
  const applied = (origin: PcOrigin | undefined) => origin?.applied?.some(isPcIncreaseMark) === true;
  if ([build.species, ...pcHeldLineages(build, options).map(feature => feature.source)].some(applied)) return true;
  return build.features.some(feature => pcIsChosenTrait(build, feature) && applied(feature.source) && !optionOf(feature.source, options)) ? undefined : false;
}

/**
 * Which origin of `build` gives its increases, from the options `pcOriginPackageIds` names. Increases the species applied
 * already count as the one package, so the question is not asked beside them.
 */
export function pcOriginPackage(build: PcBuild, options: Options): PcOriginPackage {
  const resolve = (custom: boolean) => {
    const source = freshSource(build, options, custom);
    if (source !== "question") return source;
    const applied = speciesApplied(build, options);
    return applied ? "species" : applied === false ? "question" : "unknown";
  };
  return {
    increases: resolve(true),
    asks: {
      abilities: resolve(false) === "question",
      feat: pcOwesPart(optionOf(build.background, options), "feat") && follows2024(build, options) === true,
    },
  };
}

/**
 * Whether a plan of `option` leaves out its increases, but for the ones its owner's `applied` marks already gave: the
 * species and its lineages give way to the background. The marks given before the rule stand until an origin changes.
 */
export function pcIgnoredIncreases(
  option: PcCatalogOptionDetail, build: PcBuild, options: Options | undefined, applied: readonly string[] = [],
): { fixed: (mark: string) => boolean; choice: (choice: PcCatalogChoice) => boolean } | undefined {
  if ((option.kind !== "species" && option.kind !== "lineage") || !pcPrintsIncreases(option) || !pcSpeciesGivesWay(build, options)) return undefined;
  return {
    fixed: mark => !applied.includes(mark),
    choice: choice => isPcIncreaseChoice(choice) && !applied.some(mark => mark.startsWith(`choice.${choice.key}.`)),
  };
}

/** Whether the species' increases give way to the background's, given or asked, for origins taken now. */
export function pcSpeciesGivesWay(build: PcBuild, options: Options | undefined): boolean {
  const source = options && freshSource(build, options, true);
  return source === "background" || source === "question";
}
