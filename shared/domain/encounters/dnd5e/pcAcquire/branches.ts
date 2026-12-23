import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeatureChoice, PcOriginCustom, PcOriginRef, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { pcLegacyChoiceCategory, type PcTrainingCategory, pcTypedTraining } from "../pcTraining.js";
import { type PcAcquireContext, storedAnswers } from "./origins.js";

// ─── Exclusive packages (14b) ─────────────────────────────────────────────────
// A group of alternatives (`metadata.groups`: Haunted One's Survivor or a Dark Gift, House Agent's thirteen houses) is
// one question, `branch.<groupId>`, answered with an alternative's ID and stored with the owner's other answers. Only
// the selected alternative's grants and choices are in the plan; none is while the question is open. A linked pick of
// one visible target (Rewarded's PHB Lucky) comes with its alternative and is not asked again. An alternative whose
// linked pick has no visible target (the PHB feat not imported, or hidden from players) is not offered: when none is,
// the question stays open with nothing to pick, for the player to set aside.

export const isCastingAbilityChoice = (choice: PcCatalogChoice) => choice.kind === "ability" && choice.context === "spellcasting";

/** The destination of one finite value of a choice: its typed category, else the choice's own (design §2). */
export function valueCategory(choice: PcCatalogChoice, value: Pick<PcCatalogValue, "value" | "category">): PcTrainingCategory | undefined {
  return pcTypedTraining(value)?.category ?? (value.category === undefined ? pcLegacyChoiceCategory(choice) : undefined);
}

/** Whether every value of a proficiency choice is a tool (a typed tool pool, or an older choice named for tools). */
const isToolValues = (choice: PcCatalogChoice) => choice.kind === "proficiency"
  && (choice.values.length === 0 ? pcLegacyChoiceCategory(choice) === "tool" : choice.values.every(value => valueCategory(choice, value) === "tool"));

/** A background's choice of tools: its training list is tools, or it is typed under a tool-like key ("Choose 1 musical instrument"). */
export const isPcToolChoice = (choice: PcCatalogChoice) => isToolValues(choice)
  || (choice.kind === "manual" && (choice.training ? choice.training.kind === "tool" : /tool|instrument|gaming|kit/i.test(choice.key)));

/**
 * As many skills and tools as a background grants, fixed and chosen: what Other proficiencies replaces, so
 * its custom lists hold as many (two skills and one tool for a typed background, which has no entry).
 */
export function pcBackgroundGrantCounts(option: PcCatalogOptionDetail | undefined, answers: readonly PcFeatureChoice[] = []): { skills: number; tools: number } {
  if (!option) return { skills: 2, tools: 1 };
  // Only one alternative of a group is held (14b-R5): the selected one counts, else the largest while none is chosen.
  const selected = pcSelectedBranches(option, answers);
  const count = (kind: "skill" | "tool", member: (entry: Branched) => boolean) =>
    (option.metadata.proficiencies ?? []).filter(entry => entry.kind === kind && member(entry)).length
    + option.choices.filter(choice => member(choice) && (kind === "skill" ? choice.kind === "skill" : isPcToolChoice(choice)))
      .reduce((sum, choice) => sum + ("count" in choice ? choice.count : 1), 0);
  const total = (kind: "skill" | "tool") => count(kind, entry => entry.branch === undefined)
    + (option.metadata.groups ?? []).reduce((sum, group) => {
      const of = (alternativeId: string) => count(kind, entry => entry.branch?.groupId === group.id && entry.branch.alternativeId === alternativeId);
      const picked = selected.get(group.id);
      return sum + (picked !== undefined ? of(picked) : Math.max(0, ...group.alternatives.map(alternative => of(alternative.id))));
    }, 0);
  return { skills: total("skill"), tools: total("tool") };
}

/**
 * Why a Compendium background's custom part cannot replace its standard part, or undefined: a part saved
 * blank or short would take the standard part away with nothing in its place (p4e-R2). Only a part that
 * changed from the stored one is checked, so a later change to the background refuses no unrelated save.
 */
export function pcCustomPartIssue(
  custom: PcOriginCustom, stored: PcOriginCustom | undefined, option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[] = [],
): { part: "abilities" | "skills" | "tools"; message: string } | undefined {
  const changed = (part: "abilities" | "skills" | "tools") => custom[part] !== undefined && JSON.stringify(custom[part]) !== JSON.stringify(stored?.[part]);
  if (changed("abilities") && custom.abilities?.length === 0) return { part: "abilities", message: "Place the increases, or turn Any ability off." };
  const counts = pcBackgroundGrantCounts(option, answers);
  for (const part of ["skills", "tools"] as const) {
    const count = counts[part];
    if (changed(part) && custom[part]?.length !== count) {
      return { part, message: `Choose ${count} ${part === "skills" ? (count === 1 ? "skill" : "skills") : (count === 1 ? "tool" : "tools")}, as many as the background grants, or turn Other proficiencies off.` };
    }
  }
  return undefined;
}

/** Whether a background's choice is one of the standard parts its custom parts replace (a present key replaces). */
export function pcReplacedByCustom(choice: PcCatalogChoice, custom: PcOriginCustom): boolean {
  return (custom.abilities !== undefined && (choice.kind === "weightedAbility" || (choice.kind === "ability" && !isCastingAbilityChoice(choice))))
    || (custom.feat !== undefined && (choice.kind === "feat" || (choice.kind === "catalog" && choice.options.every(target => target.kind === "feat"))))
    || (custom.skills !== undefined && choice.kind === "skill")
    || (custom.tools !== undefined && isPcToolChoice(choice));
}

export const PC_BRANCH_CHOICE = "branch.";
export const isPcBranchChoice = (key: string) => key.startsWith(PC_BRANCH_CHOICE);

export type Branched = { branch?: { groupId: string; alternativeId: string } };
const LINKED_KINDS = new Set<PcCatalogChoice["kind"]>(["lineage", "variant", "catalog"]);
type LinkedChoice = Extract<PcCatalogChoice, { kind: "lineage" | "variant" | "catalog" }>;
export const isLinkedChoice = (choice: PcCatalogChoice): choice is LinkedChoice => LINKED_KINDS.has(choice.kind);

/** The targets a player may take: a GM's read marks the hidden ones. */
export const visibleTargets = (choice: LinkedChoice) => choice.options.filter(target => !target.hidden);

/** The grants and choices one alternative holds. */
function branchMembers(option: PcCatalogOptionDetail, groupId: string, alternativeId: string): { choices: PcCatalogChoice[]; fixed: number } {
  const of = (entry: Branched) => entry.branch?.groupId === groupId && entry.branch.alternativeId === alternativeId;
  const { metadata } = option;
  const fixed = [
    ...metadata.proficiencies ?? [], ...metadata.abilityIncreases ?? [], ...metadata.defenses ?? [], ...metadata.spellGroups ?? [],
    ...metadata.walkingSpeeds ?? [], ...metadata.senseEffects ?? [], ...metadata.armorBonus ? [metadata.armorBonus] : [], ...metadata.resources ?? [],
    ...[...Object.values(metadata.speedBranches ?? {}), ...Object.values(metadata.unarmedBranches ?? {})].map(branch => ({ branch })),
  ].filter(of).length;
  return { choices: option.choices.filter(of), fixed };
}

/**
 * An alternative can be taken when it holds something, or says it holds nothing the sheet calculates (`textOnly`), and
 * each of its linked picks has enough visible targets.
 */
function branchAvailable(option: PcCatalogOptionDetail, groupId: string, alternativeId: string): boolean {
  const { choices, fixed } = branchMembers(option, groupId, alternativeId);
  const textOnly = option.metadata.groups?.find(group => group.id === groupId)?.alternatives.find(entry => entry.id === alternativeId)?.textOnly;
  return (choices.length > 0 || fixed > 0 || textOnly === true) && choices.every(choice => !isLinkedChoice(choice) || visibleTargets(choice).length >= choice.count);
}

/** The linked picks the alternative makes by itself: exactly as many visible targets as it asks. */
export const autoPicked = (choice: PcCatalogChoice): choice is LinkedChoice =>
  choice.branch !== undefined && isLinkedChoice(choice) && visibleTargets(choice).length === choice.count;

const noneAvailable = (label: string) => `${label}: none of its options is available here`;

/**
 * What a background says of a feat it prints and players cannot take here (`unavailableFeat`), or undefined. It asks
 * nothing: the feat is a grant, with no answer to store. Gone once the character links the feat (`held`), and while
 * Another feat stands in for it.
 */
export function pcUnavailableFeat(option: PcCatalogOptionDetail | undefined, { custom, held }: { custom?: PcOriginCustom; held?: boolean } = {}): string | undefined {
  return option?.unavailableFeat && !held && custom?.feat === undefined ? noneAvailable("Choose a feat") : undefined;
}

/** The questions an option's groups ask, one per group, offering the alternatives that can be taken. */
export function pcBranchChoices(option: PcCatalogOptionDetail): PcCatalogChoice[] {
  return (option.metadata.groups ?? []).map(group => {
    const values = group.alternatives.filter(alternative => branchAvailable(option, group.id, alternative.id)).map(alternative => {
      // A feat package is named by its feat, as the player sees it; a house or a family pick by its own label.
      const { choices, fixed } = branchMembers(option, group.id, alternative.id);
      const named = fixed === 0 && choices.length > 0 && choices.every(autoPicked)
        ? choices.flatMap(choice => visibleTargets(choice as LinkedChoice).map(target => target.name)).join(" and ") : undefined;
      return { value: alternative.id, label: named || alternative.label };
    });
    return {
      kind: "proficiency" as const, key: `${PC_BRANCH_CHOICE}${group.id}`, count: 1, values, ...(group.level !== undefined ? { level: group.level } : {}),
      label: values.length > 0 ? group.label : noneAvailable(group.label),
    };
  });
}

/**
 * Whether a background's custom parts stand in for everything each alternative of a group holds (14b-R6): Another feat
 * for a feat package. Its question is not asked and none of it is planned. A group of skills or tools (House Agent's
 * houses) is still asked under Other proficiencies: the package chosen sets the custom quotas (14b-R5).
 */
function groupReplacedByCustom(option: PcCatalogOptionDetail, groupId: string, custom: PcOriginCustom | undefined): boolean {
  if (!custom) return false;
  const inGroup = (entry: Branched) => entry.branch?.groupId === groupId;
  const { metadata } = option;
  const proficiencies = (metadata.proficiencies ?? []).filter(inGroup);
  const increases = (metadata.abilityIncreases ?? []).filter(inGroup);
  const choices = option.choices.filter(inGroup);
  if ([...metadata.defenses ?? [], ...metadata.spellGroups ?? []].some(inGroup)) return false;
  if (proficiencies.some(({ kind }) => kind === "skill" || kind === "tool") || choices.some(choice => choice.kind === "skill" || isPcToolChoice(choice))) return false;
  if (proficiencies.length + increases.length + choices.length === 0) return false;
  return proficiencies.every(({ kind }) => (kind === "skill" && custom.skills !== undefined) || (kind === "tool" && custom.tools !== undefined))
    && (increases.length === 0 || custom.abilities !== undefined)
    && choices.every(choice => pcReplacedByCustom(choice, custom));
}

/** Whether a background's custom parts stand in for this choice of it: its own (`pcReplacedByCustom`), or a group's question whose alternatives they replace whole. */
export function pcChoiceReplacedByCustom(option: PcCatalogOptionDetail, choice: PcCatalogChoice, custom: PcOriginCustom): boolean {
  return isPcBranchChoice(choice.key) ? groupReplacedByCustom(option, choice.key.slice(PC_BRANCH_CHOICE.length), custom) : pcReplacedByCustom(choice, custom);
}

/** Whether a grant or choice of the option is held by its answers: unbranched, or in its group's selected alternative (14b-R5). */
export const pcInSelectedBranch = (option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[]) => inSelected(pcSelectedBranches(option, answers));

/** A choice of the option by key: its own, or the question one of its groups asks. */
export function pcChoiceDefinition(option: PcCatalogOptionDetail, key: string): PcCatalogChoice | undefined {
  return option.choices.find(choice => choice.key === key)
    ?? (isPcBranchChoice(key) ? pcBranchChoices(option).find(choice => choice.key === key) : undefined);
}

/**
 * The alternative selected in each of the option's groups: the answer in `selections`, else the owner's stored one. An
 * answer naming no alternative of its group selects none.
 */
export function pcSelectedBranches(option: PcCatalogOptionDetail, selections: readonly PcFeatureChoice[], stored: readonly PcFeatureChoice[] = []): Map<string, string> {
  const selected = new Map<string, string>();
  for (const group of option.metadata.groups ?? []) {
    const key = `${PC_BRANCH_CHOICE}${group.id}`;
    const picked = (selections.find(answer => answer.key === key) ?? stored.find(answer => answer.key === key))?.selections[0]?.key;
    if (picked !== undefined && group.alternatives.some(alternative => alternative.id === picked)) selected.set(group.id, picked);
  }
  return selected;
}

/** The alternatives a group's question leaves out: those the groups it shares its list with (`except`) hold. */
export function pcHeldElsewhere(option: PcCatalogOptionDetail, groupId: string, selected: ReadonlyMap<string, string>): Set<string> {
  const groups = option.metadata.groups ?? [];
  const except = groups.find(group => group.id === groupId)?.except;
  return new Set(groups.filter(group => group.id !== groupId && (group.id === except || group.except === groupId))
    .flatMap(group => selected.get(group.id) ?? []));
}

/** The uses the option's owner holds from an alternative its answers do not select. One the player made manual is their own. */
export function pcDisplacedPools(build: PcBuild, owner: PcOriginRef, option: PcCatalogOptionDetail, selected: ReadonlyMap<string, string>): PcPoolDefinition[] {
  const keys = new Set((option.metadata.resources ?? []).filter(resource => !inSelected(selected)(resource)).map(({ key }) => key));
  if (keys.size === 0) return [];
  const linked = owner.startsWith("feature:") ? new Set(build.features.find(({ id }) => `feature:${id}` === owner)?.poolIds) : undefined;
  return build.pools.filter(pool => pool.scaling && pool.source.catalogId === option.id && pool.resourceKey !== undefined && keys.has(pool.resourceKey)
    && (!linked || linked.has(pool.id)));
}

/** Whether a grant or choice is in the plan: unbranched, or in its group's selected alternative. */
export const inSelected = (selected: ReadonlyMap<string, string>) => (entry: Branched) =>
  entry.branch === undefined || selected.get(entry.branch.groupId) === entry.branch.alternativeId;

/** The selected alternatives of the option as this plan reads them. */
export const selectedBranches = (option: PcCatalogOptionDetail, context: PcAcquireContext) =>
  pcSelectedBranches(option, context.selections ?? [], storedAnswers(option, context));
