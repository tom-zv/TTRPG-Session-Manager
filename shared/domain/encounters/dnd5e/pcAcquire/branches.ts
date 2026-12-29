import type { PcCatalogChoice, PcCatalogKind, PcCatalogOptionDetail, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeatureChoice, PcOriginCustom, PcOriginRef, PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { demonHunterSubclass } from "../pcSubclasses.js";
import { pcLegacyChoiceCategory, type PcTrainingCategory, pcTypedTraining } from "../pcTraining.js";
import { isClassFeatureKind, type PcAcquireContext, storedAnswers } from "./origins.js";

// ─── Exclusive packages (14b) ─────────────────────────────────────────────────
// A group of alternatives (`metadata.groups`: Haunted One's Survivor or a Dark Gift, House Agent's thirteen houses) is
// one question, `branch.<groupId>`, answered with an alternative's ID and stored with the owner's other answers. Only
// the selected alternative's grants and choices are in the plan; none is while the question is open. A linked pick of
// one visible target (Rewarded's PHB Lucky) comes with its alternative and is not asked again. An alternative whose
// linked pick has no visible target (the PHB feat not imported, or hidden from players) is not offered: when none is,
// the question stays open with nothing to pick, for the player to set aside.
// A group with a `printed` alternative (a class feature or its optional replacement) asks only while a replacement can
// be taken: else the printed one is held without a question. While the saved answer is another one, the question stays.
// A target that a campaign hides is left out of its alternative.

export const isCastingAbilityChoice = (choice: PcCatalogChoice) => choice.kind === "ability" && choice.context === "spellcasting";

/** The destination of one finite value of a choice: its typed category, else the choice's own (design §2). */
export function valueCategory(choice: PcCatalogChoice, value: Pick<PcCatalogValue, "value" | "category">): PcTrainingCategory | undefined {
  return pcTypedTraining(value)?.category ?? (value.category === undefined ? pcLegacyChoiceCategory(choice) : undefined);
}

/** Whether every value of a proficiency choice is a tool (a typed tool pool, or an older choice named for tools). */
const isToolValues = (choice: PcCatalogChoice) => choice.kind === "proficiency"
  && (choice.values.length === 0 ? pcLegacyChoiceCategory(choice) === "tool" : choice.values.every(value => valueCategory(choice, value) === "tool"));

/** A choice asked only in place of a fixed grant the character already holds. */
export const isPcSubstituteChoice = (choice: PcCatalogChoice) => choice.kind === "proficiency" && choice.substituteFor !== undefined;

/** A background's choice of tools: its training list is tools, or it is typed under a tool-like key ("Choose 1 musical instrument"). */
export const isPcToolChoice = (choice: PcCatalogChoice) => isToolValues(choice)
  || (choice.kind === "manual" && (choice.training ? choice.training.kind === "tool" : /tool|instrument|gaming|kit/i.test(choice.key)));

/** The skills or tools the matching grants and choices of an option give together. */
const trainingCount = (option: PcCatalogOptionDetail, kind: "skill" | "tool", member: (entry: Branched) => boolean) =>
  (option.metadata.proficiencies ?? []).filter(entry => entry.kind === kind && member(entry)).length
  // A substitute for a fixed grant is that grant taken another way, not one more.
  + option.choices.filter(choice => member(choice) && !isPcSubstituteChoice(choice) && (kind === "skill" ? choice.kind === "skill" : isPcToolChoice(choice)))
    .reduce((sum, choice) => sum + ("count" in choice ? choice.count : 1), 0);

/**
 * As many skills and tools as a background grants, fixed and chosen: what Other proficiencies replaces, so
 * its custom lists hold as many (two skills and one tool for a typed background, which has no entry).
 */
export function pcBackgroundGrantCounts(option: PcCatalogOptionDetail | undefined, answers: readonly PcFeatureChoice[] = []): { skills: number; tools: number } {
  if (!option) return { skills: 2, tools: 1 };
  // Only one alternative of a group is held (14b-R5): the selected one counts, else the largest while none is chosen.
  const selected = pcSelectedBranches(option, answers);
  const total = (kind: "skill" | "tool") => trainingCount(option, kind, entry => entry.branch === undefined)
    + (option.metadata.groups ?? []).reduce((sum, group) => {
      const of = (alternativeId: string) => trainingCount(option, kind, entry => entry.branch?.groupId === group.id && entry.branch.alternativeId === alternativeId);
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
    || (custom.skills !== undefined && (choice.kind === "skill"
      || (choice.kind === "proficiency" && isPcSubstituteChoice(choice) && choice.values.every(value => valueCategory(choice, value) === "skill"))))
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
    ...metadata.walkingSpeeds ?? [], ...metadata.senseEffects ?? [], ...metadata.armorBonus ? [metadata.armorBonus] : [], ...metadata.attackBonus ? [metadata.attackBonus] : [], ...metadata.resources ?? [],
    ...metadata.saveSwaps ?? [],
    ...[...Object.values(metadata.speedBranches ?? {}), ...Object.values(metadata.unarmedBranches ?? {}), ...metadata.speedBonus?.branches ?? []].map(branch => ({ branch })),
  ].filter(of).length;
  return { choices: option.choices.filter(of), fixed };
}

/**
 * An alternative can be taken when it holds something, or says it holds nothing the sheet calculates (`textOnly`), and
 * each of its linked picks has enough visible targets.
 */
function branchAvailable(option: PcCatalogOptionDetail, groupId: string, alternativeId: string): boolean {
  const { choices: held, fixed } = branchMembers(option, groupId, alternativeId);
  const group = option.metadata.groups?.find(entry => entry.id === groupId);
  // A later improvement of a feature that is hidden does not take the feature away.
  const choices = group?.printed === undefined ? held : held.filter(choice => choice.level === group.level);
  const textOnly = group?.alternatives.find(entry => entry.id === alternativeId)?.textOnly;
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

/**
 * The questions an option's groups ask, one per group, offering the alternatives that can be taken. `answers`: the owner's,
 * so a saved replacement that cannot be taken now can still be given up for the printed side.
 */
export function pcBranchChoices(option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[] = []): PcCatalogChoice[] {
  const replaced = (group: Group) => answers.some(answer => answer.key === `${PC_BRANCH_CHOICE}${group.id}`
    && answer.selections[0] !== undefined && answer.selections[0].key !== group.printed);
  const selected = pcSelectedBranches(option, answers);
  return (option.metadata.groups ?? []).filter(group => !turnedOff(group, selected) && (!printedAlone(option, group) || replaced(group))).map(group => {
    const values = group.alternatives.filter(alternative => branchAvailable(option, group.id, alternative.id)).map(alternative => {
      // A feat package is named by its feat, as the player sees it; a house or a family pick by its own label.
      const { choices, fixed } = branchMembers(option, group.id, alternative.id);
      // Two or more picks are a package with its own name (an armor model's parts).
      const named = group.printed === undefined && fixed === 0 && choices.length === 1 && choices.every(choice => autoPicked(choice) && choice.count === 1)
        ? choices.flatMap(choice => visibleTargets(choice as LinkedChoice).map(target => target.name)).join(" and ") : undefined;
      return { value: alternative.id, label: named || alternative.label, ...(alternative.level !== undefined ? { level: alternative.level } : {}) };
    });
    const level = pcBranchLevel(option, group);
    return {
      kind: "proficiency" as const, key: `${PC_BRANCH_CHOICE}${group.id}`, count: 1, values, ...(level !== undefined ? { level } : {}),
      ...(group.allowances ? { allowances: group.allowances } : {}),
      // The printed feature's own questions often share its name: this one says it is between the feature and its replacement.
      label: values.length > 0 ? group.printed === undefined ? group.label : `${group.label} or its replacement` : noneAvailable(group.label),
    };
  });
}

type Group = NonNullable<PcCatalogOptionDetail["metadata"]["groups"]>[number];

/** The Demon Hunter is fixed at 1, but the column belongs to its level 3 spells, even on older imports. */
export const pcBranchLevel = (option: PcCatalogOptionDetail, group: Group) =>
  group.id === "spell-package" && demonHunterSubclass(option) ? 3 : group.level;

/** Whether another group's answer turns this question off (`unless`): it is not asked and selects nothing. */
const turnedOff = ({ unless }: Group, selected: ReadonlyMap<string, string>) =>
  unless !== undefined && selected.get(unless.groupId) === unless.alternativeId;

/** Kinds whose questions a class feature's owner answers by class level, not character level. */
export const PC_CLASS_OPTION_KINDS: readonly PcCatalogKind[] = ["class", "subclass", "classFeature", "subclassFeature"];

/**
 * The owner's answers whose question is still asked, the same array when all are: without a group's answer that another
 * answer turns off (`unless`) and, for a class's or its feature's option at a `classLevel` it was lowered to, one asked
 * above that level. The answers that complete a dropped or replaced one go too. A save drops them, and what they gave goes with them.
 */
export function pcAskedAnswers(option: PcCatalogOptionDetail, answers: PcFeatureChoice[], classLevel?: number): PcFeatureChoice[] {
  const selected = pcSelectedBranches(option, answers);
  const above = classLevel !== undefined && PC_CLASS_OPTION_KINDS.includes(option.kind) ? classLevel : Infinity;
  const off = new Set((option.metadata.groups ?? []).filter(group => turnedOff(group, selected) || (pcBranchLevel(option, group) ?? 0) > above).map(group => group.id));
  // Potent Stone also opens new answers to the original level 3 question. Undo releases
  // their acquired senses and training alongside the separate level 10 question.
  if (option.metadata.wizardRule === "stone") {
    for (const group of option.metadata.groups ?? []) {
      const held = group.alternatives.find(row => row.id === selected.get(group.id));
      if (held?.level !== undefined && held.level > above) off.add(group.id);
    }
  }
  const gone = new Set([...[...off].map(id => `${PC_BRANCH_CHOICE}${id}`), ...option.choices.flatMap(({ key, kind, branch }) => {
    if (!branch) return [];
    // The text that completed an alternative says nothing once the answer is another one.
    const answer = selected.get(branch.groupId);
    return off.has(branch.groupId) || (kind === "manual" && answer !== undefined && answer !== branch.alternativeId) ? key : [];
  })]);
  return answers.some(answer => gone.has(answer.key)) ? answers.filter(answer => !gone.has(answer.key)) : answers;
}

/** Whether the group's printed alternative has no replacement to be asked about: none can be taken here. */
const printedAlone = (option: PcCatalogOptionDetail, group: Group) => group.printed !== undefined
  && !group.alternatives.some(alternative => alternative.id !== group.printed && branchAvailable(option, group.id, alternative.id));

/** Whether the choice belongs to a printed-or-replacement group: its picks come with the alternative and are never asked. */
export const isPcPrintedPairChoice = (option: PcCatalogOptionDetail, choice: Branched) =>
  option.metadata.groups?.some(group => group.printed !== undefined && group.id === choice.branch?.groupId) ?? false;

/** Whether the key is the question of a printed feature or its replacement. */
export const isPcPrintedPairQuestion = (option: PcCatalogOptionDetail, key: string) =>
  option.metadata.groups?.some(group => group.printed !== undefined && key === `${PC_BRANCH_CHOICE}${group.id}`) ?? false;

/**
 * Whether a copy the character holds from before the choice can be its pick: a printed pair's, and a class feature's pick
 * of other class features from a list (an armor model).
 */
export const pcAdoptsHeld = (option: PcCatalogOptionDetail, choice: PcCatalogChoice): choice is LinkedChoice => isLinkedChoice(choice)
  && (isPcPrintedPairChoice(option, choice)
    || (choice.kind === "catalog" && isClassFeatureKind(option.kind) && choice.options.every(target => isClassFeatureKind(target.kind))));

/**
 * Whether a background's custom parts stand in for everything each alternative of a group holds (14b-R6): Another feat
 * for a feat package. Its question is not asked and none of it is planned. A group whose alternatives give different
 * numbers of skills or tools (House Agent's houses) is still asked under Other proficiencies: the package chosen sets the
 * custom quotas (14b-R5). One that always gives as many (Urban Bounty Hunter's pairs) decides nothing there.
 */
function groupReplacedByCustom(option: PcCatalogOptionDetail, groupId: string, custom: PcOriginCustom | undefined): boolean {
  if (!custom) return false;
  const inGroup = (entry: Branched) => entry.branch?.groupId === groupId;
  const { metadata } = option;
  const proficiencies = (metadata.proficiencies ?? []).filter(inGroup);
  const increases = (metadata.abilityIncreases ?? []).filter(inGroup);
  const choices = option.choices.filter(inGroup);
  if ([...metadata.defenses ?? [], ...metadata.spellGroups ?? []].some(inGroup)) return false;
  const alternatives = metadata.groups?.find(group => group.id === groupId)?.alternatives ?? [];
  if ((["skill", "tool"] as const).some(kind => new Set(alternatives.map(({ id }) =>
    trainingCount(option, kind, entry => inGroup(entry) && entry.branch?.alternativeId === id))).size > 1)) return false;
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

/** A choice of the option by key: its own, or the question one of its groups asks (`pcBranchChoices`). */
export function pcChoiceDefinition(option: PcCatalogOptionDetail, key: string, answers?: readonly PcFeatureChoice[]): PcCatalogChoice | undefined {
  return option.choices.find(choice => choice.key === key)
    ?? (isPcBranchChoice(key) ? pcBranchChoices(option, answers).find(choice => choice.key === key) : undefined);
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
    else if (printedAlone(option, group)) selected.set(group.id, group.printed!);
  }
  for (const group of option.metadata.groups ?? []) if (turnedOff(group, selected)) selected.delete(group.id);
  return selected;
}

/** The alternatives of a group that the player completes with typed text (an open row of a printed table). */
const typedAlternatives = (option: PcCatalogOptionDetail, groupId: string) =>
  new Set(option.choices.flatMap(({ kind, branch }) => kind === "manual" && branch?.groupId === groupId ? branch.alternativeId : []));

/**
 * The alternatives a group's question leaves out: those the groups it shares its list with (`except`, `list`) hold. Of a
 * `list`, one completed with typed text can be held by several.
 */
export function pcHeldElsewhere(option: PcCatalogOptionDetail, groupId: string, selected: ReadonlyMap<string, string>): Set<string> {
  const groups = option.metadata.groups ?? [];
  const { except, list } = groups.find(group => group.id === groupId) ?? {};
  const shared = list === undefined ? undefined : typedAlternatives(option, groupId);
  return new Set(groups.filter(group => group.id !== groupId && (group.id === except || group.except === groupId || (shared && group.list === list)))
    .flatMap(group => selected.get(group.id) ?? []).filter(id => !shared?.has(id)));
}

const typedName = (answer: PcFeatureChoice | undefined) =>
  answer?.selections.map(({ label }) => label.trim().replace(/\s+/g, " ").toLowerCase()).join("\n") || undefined;

/** The typed answers of one `list` that name what another of the option's typed answers names, by key. */
export function pcRepeatedNames(option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[]): Set<string> {
  const selected = pcSelectedBranches(option, answers);
  const held = (option.metadata.groups ?? []).flatMap(({ id, list }) => list === undefined ? [] : option.choices.flatMap(choice => {
    const name = choice.kind === "manual" && choice.branch?.groupId === id && inSelected(selected)(choice)
      ? typedName(answers.find(answer => answer.key === choice.key)) : undefined;
    return name ? [{ key: choice.key, name: `${list} ${name}` }] : [];
  }));
  return new Set(held.filter(entry => held.some(other => other !== entry && other.name === entry.name)).map(entry => entry.key));
}

/**
 * What the answers of the character's other options hold of the list this question chooses from (`list`, `distinct`): the
 * alternatives by ID, or for the text that completes one, the names typed there in lower case. Undefined: it shares none.
 */
export function pcListedElsewhere(option: PcCatalogOptionDetail, choice: PcCatalogChoice, others: readonly PcFeatureChoice[]): Set<string> | undefined {
  const question = isPcBranchChoice(choice.key);
  if (!question && choice.kind !== "manual") return undefined;
  const groupId = question ? choice.key.slice(PC_BRANCH_CHOICE.length) : choice.branch?.groupId;
  const group = option.metadata.groups?.find(entry => entry.id === groupId);
  if (!group || (!group.distinct && group.list === undefined)) return undefined;
  const same = ({ key }: PcFeatureChoice) => key === choice.key
    || (group.list !== undefined && key.startsWith(`${question ? PC_BRANCH_CHOICE : ""}${group.list}-`));
  const held = others.filter(same);
  if (!question) return new Set(held.flatMap(answer => typedName(answer) ?? []));
  const completed = new Set(option.choices.flatMap(({ branch }) => branch && branch.groupId === groupId ? [branch.alternativeId] : []));
  return new Set(held.flatMap(({ selections }) => selections.map(pick => pick.key)).filter(id => !completed.has(id)));
}

/** Whether a typed answer names one of these (`pcListedElsewhere`). */
export const pcNamesListed = (text: string, names: ReadonlySet<number | string>) =>
  names.has(typedName({ key: "", selections: [{ key: "", label: text }] }) ?? "");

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
