import type { PcCatalogBranch, PcCatalogChoice, PcCatalogMetadata, PcCatalogOptionDetail, PcCatalogSpellcasting, PcCatalogSuggestion } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcBuild, PcClass, PcFeature, PcFeatureChoice, PcOriginRef, PcSpell, PcSpellId, PcSpellSource } from "shared/DTO/pcSheets/types.js";
import { isPcBookChoice, type PcGrantSpell, pcSlotRank, pcSpellKey, pcSpellMarks, pcSpellPool, pcWithSpellPool } from "../pcSpellGrants.js";
import { classCasting } from "../pcClassRules.js";
import { isPcMasteryChoice } from "../pcMastery.js";
import { PC_LIMITS } from "../pcSheet.js";
import { pcTypedAnswer } from "../pcTraining.js";
import { inSelected, isCastingAbilityChoice, PC_BRANCH_CHOICE, pcSelectedBranches } from "./branches.js";
import { abilityOf, CLASS_KINDS, owningClass, type PcAcquireContext, pcCatalogOrigin, pcOriginAt, same, selectionsOf } from "./origins.js";

// ─── Class rules ──────────────────────────────────────────────────────────────

/** Whether a class gets spells at some level, whatever its level now. */
export const isCaster = (entry: PcClass) => classCasting({ ...entry, level: PC_LIMITS.level }).maxSpellLevel >= 0;
export const withoutSubclass = (entry: PcClass): PcClass => ({ ...entry, subclass: undefined });

/** A build saved before class rules, such as a Fighter that casts because its subclass is named Eldritch Knight. */
export const castsBySubclassName = (entry: PcClass) => !entry.rules && isCaster(entry) && !isCaster(withoutSubclass(entry));

export function hasRules(entry: PcClass, block: "spellcasting" | "subclassSpellcasting", spellcasting: PcCatalogSpellcasting | undefined): boolean {
  if (block === "spellcasting") {
    return entry.rules ? !spellcasting || entry.rules.spellcasting !== undefined : !spellcasting && castsBySubclassName(entry);
  }
  // A rules block switches off the class-name tables, so a subclass never adds one to a class that casts by name.
  return entry.rules?.subclassSpellcasting !== undefined || (!entry.rules && isCaster(withoutSubclass(entry)));
}

/** The class block also carries the class's own capabilities: Arcane Recovery (06) and Unarmored Movement (08). */
export function withRules(
  entry: PcClass, block: "spellcasting" | "subclassSpellcasting", spellcasting: PcCatalogSpellcasting | undefined,
  { arcaneRecovery, unarmoredMovementByLevel }: Pick<PcCatalogMetadata, "arcaneRecovery" | "unarmoredMovementByLevel"> = {},
): PcClass {
  const rules = { ...entry.rules };
  if (spellcasting) rules[block] = spellcasting;
  else delete rules[block];
  if (block === "spellcasting") {
    if (arcaneRecovery) rules.arcaneRecovery = true;
    else delete rules.arcaneRecovery;
    if (unarmoredMovementByLevel) rules.unarmoredMovementByLevel = [...unarmoredMovementByLevel];
    else delete rules.unarmoredMovementByLevel;
  }
  return { ...entry, rules };
}
export const selectedCastingChoice = (option: PcCatalogOptionDetail, selected: ReadonlyMap<string, string>) =>
  option.choices.find(choice => isCastingAbilityChoice(choice) && inSelected(selected)(choice));

export type SpellOffer = Pick<PcCatalogSuggestion, "spellGrant" | "mode" | "level">;
export const spellGroup = (option: PcCatalogOptionDetail, offer: SpellOffer) =>
  option.metadata.spellGroups?.find(group => group.id === offer.spellGrant?.groupId);

// The owner holds this mark. A pick's key includes the choice and spell ID.
// A suggestion's key includes the spell and printing. Gates and payments can change on refresh.
export function spellLine(key: string, { spellGrant, branch }: PcGrantSpell) {
  return spellGrant ? pcSpellKey(key, spellGrant.groupId, branch?.groupId, branch?.alternativeId) : pcSpellKey(key);
}

/** The lists the character's classes cast from, as a Level stop picks them (`classSpellAsk`): what `ownList` reads. */
export function pcCastingListIds({ classes }: Pick<PcBuild, "classes">): number[] {
  return classes.flatMap(({ rules, origin, subclass }) => {
    const { spellcasting, subclassSpellcasting } = rules ?? {};
    if (!spellcasting && !subclassSpellcasting) return [];
    const own = spellcasting !== undefined && spellcasting.progression !== "none";
    const id = own || !subclassSpellcasting ? origin.catalogId : subclass?.catalogId;
    return id === undefined ? [] : [id];
  });
}

/** A spell pick may inherit its branch without repeating it on the choice itself. */
export function pcChoiceBranch(option: PcCatalogOptionDetail, choice: PcCatalogChoice) {
  return choice.branch ?? (choice.kind === "spell" ? spellGroup(option, choice)?.branch : undefined);
}

export function spellOffered(option: PcCatalogOptionDetail, offer: SpellOffer, selected: ReadonlyMap<string, string>, context: PcAcquireContext, limit: number) {
  const group = spellGroup(option, offer);
  if (offer.mode === "expanded" || (offer.spellGrant && (!group || !inSelected(selected)(group)))) return false;
  if (offer.spellGrant?.terms?.kind === "resource" && !owningClass(option, context)) return false;
  const basis = offer.spellGrant?.levelBasis;
  const level = basis === "classLevel" ? context.classLevel ?? owningClass(option, context)?.level ?? 0
    : basis === "characterLevel" ? context.characterLevel : basis === "slotLevel" ? pcSlotRank(context.build.classes) : limit;
  return offer.level === undefined || offer.level <= level;
}

export function groupAbility(option: PcCatalogOptionDetail, answers: PcFeatureChoice[], group: NonNullable<PcCatalogMetadata["spellGroups"]>[number]) {
  const choice = option.choices.find(entry => entry.key === group.abilityChoiceKey && isCastingAbilityChoice(entry));
  return group.ability ?? (choice && abilityOf(selectionsOf(choice, answers)[0]?.key));
}

/** The ability of a spell source that follows no class. */
export function castingAbility(option: PcCatalogOptionDetail, selections: PcFeatureChoice[], choice: PcCatalogChoice | undefined): PcAbility | undefined {
  const selected = pcSelectedBranches(option, selections);
  const groups = option.metadata.spellGroups?.filter(inSelected(selected));
  if (groups?.length === 1 && (groups[0].ability || groups[0].abilityChoiceKey)) return groupAbility(option, selections, groups[0]);
  const fixed = option.metadata.spellcasting?.ability ?? abilityOf(option.metadata.spellcastingAbility);
  return fixed ?? (choice && abilityOf(selectionsOf(choice, selections)[0]?.key));
}

/**
 * Whether a held feature's stored choice is answered. An answer to its spellcasting ability that never reached the
 * feature's own spell source (made before the answer, so without an ability) is not: it is asked again, and the
 * answer then sets the source's ability (P7-origin-R1).
 */
export function pcFeatureChoiceAnswered(build: PcBuild, option: PcCatalogOptionDetail, feature: PcFeature, choice: PcCatalogChoice): boolean {
  const stored = feature.choices.find(entry => entry.key === choice.key);
  if (!stored) return false;
  // A typed training answer is answered by its count of real, distinct values, not by any stored pick (09-R6).
  if (choice.kind === "manual" && choice.training) {
    const texts = stored.selections.flatMap(pick => (pick.label || pick.key).split(/\r?\n/));
    return pcTypedAnswer(choice.training.kind, texts, choice.training.count).entries.length >= choice.training.count;
  }
  if (choice.kind === "spell") return stored.selections.length >= choice.count;
  // A weapon mastery award, as its plan judges it: by the distinct offered kinds it holds (09-R3).
  if (isPcMasteryChoice(choice)) return new Set(stored.selections.map(pick => pick.key).filter(key => choice.values.some(value => value.value === key))).size >= choice.count;
  if (!isCastingAbilityChoice(choice)) return true;
  return !build.spellSources.some(source => ownSource(option, `feature:${feature.id}`)(source) && source.ability === undefined);
}

/**
 * The spells a package's spell choice never takes, by lower-case name (Q72). In a group of exactly two packages, where
 * the choice's package names no spell and the other names its spells and asks for none, the choice is that grant's
 * "if you already know it, a different spell" (Cold Caster's Ray of Frost, Light Bringer's Light): the named spell,
 * in any printing, is not offered there. Any other shape excludes nothing.
 */
export function pcSiblingNamedSpells(option: Pick<PcCatalogOptionDetail, "metadata" | "choices">, choice: PcCatalogChoice): ReadonlySet<string> {
  const branch = choice.kind === "spell" ? choice.branch : undefined;
  const group = branch && option.metadata.groups?.find(entry => entry.id === branch.groupId);
  if (!branch || group?.alternatives.length !== 2) return new Set();
  const packages = (own: boolean) => new Set((option.metadata.spellGroups ?? [])
    .filter(entry => entry.branch?.groupId === branch.groupId && (entry.branch.alternativeId === branch.alternativeId) === own).map(entry => entry.id));
  const named = (ids: Set<string>) => (option.metadata.spellSuggestions ?? [])
    .filter(spell => spell.mode !== "expanded" && spell.spellGrant && ids.has(spell.spellGrant.groupId));
  const asks = option.choices.some(entry => entry.kind === "spell" && entry.branch?.groupId === branch.groupId && entry.branch.alternativeId !== branch.alternativeId);
  if (asks || named(packages(true)).length > 0) return new Set();
  return new Set(named(packages(false)).map(spell => spell.name.toLowerCase()));
}

/**
 * The two packages of a grant that reads "if you already know it, a different spell" (`pcSiblingNamedSpells`): the one
 * that names the spell and the one that asks for another. Undefined for any other shape.
 */
export function pcSubstitutePackages(option: Pick<PcCatalogOptionDetail, "metadata" | "choices">) {
  for (const choice of option.choices) {
    const names = pcSiblingNamedSpells(option, choice);
    if (names.size === 0) continue;
    const { groupId, alternativeId } = choice.branch!;
    const named = option.metadata.groups!.find(group => group.id === groupId)!.alternatives.find(entry => entry.id !== alternativeId)!;
    return { groupId, named: named.id, other: alternativeId, names };
  }
  return undefined;
}

/**
 * The mark's package. A school's named cantrip is marked with none, as one granted before the grant had packages was:
 * which package is answered later never removes it (`pcReplacedCopy`).
 */
export function pcGivenBranch(option: Pick<PcCatalogOptionDetail, "metadata" | "choices">, owner: PcOriginRef, branch: PcCatalogBranch | undefined) {
  if (!branch || !owner.startsWith("subclass:")) return branch;
  const packages = pcSubstitutePackages(option);
  return packages?.groupId === branch.groupId && packages.named === branch.alternativeId ? undefined : branch;
}

/** The local copies of the named cantrip a school gave: marked by no choice or package, and no level or award's pick. */
export function pcGivenCopy(option: Pick<PcCatalogOptionDetail, "metadata" | "choices">, build: PcBuild, owner: PcOriginRef | undefined): PcSpellId[] {
  const packages = owner?.startsWith("subclass:") ? pcSubstitutePackages(option) : undefined;
  if (!packages) return [];
  const ids = new Set(pcSpellMarks(pcOriginAt(build, owner!))
    .filter(mark => !mark.choice && !mark.branch && !["level", "fixed", "book"].includes(mark.line)).map(mark => mark.id));
  return build.spellSources.flatMap(source => source.spells.flatMap(spell => ids.has(spell.id) && packages.names.has(spell.name.toLowerCase()) ? [spell.id] : []));
}

/** That copy once a pick of the substitute is held: besides the school going, the only thing that removes it. */
export function pcReplacedCopy(option: PcCatalogOptionDetail, build: PcBuild, owner: PcOriginRef): PcSpellId[] {
  const given = pcGivenCopy(option, build, owner);
  if (given.length === 0) return [];
  const { groupId, other } = pcSubstitutePackages(option)!;
  const origin = pcOriginAt(build, owner)!;
  const answers = origin.choices ?? [];
  if (pcSelectedBranches(option, answers).get(groupId) !== other) return [];
  const spells = build.spellSources.flatMap(source => source.spells);
  const branch = pcSpellKey(`${PC_BRANCH_CHOICE}${groupId}`, other);
  const picked = pcSpellMarks(origin).some(mark => mark.branch === branch && answers.some(answer => pcSpellKey(answer.key) === mark.choice
    && answer.selections.some(pick => spells.some(spell => spell.id === mark.id && spell.spellId === pick.spellId))));
  return picked ? given : [];
}

/**
 * The package the rules give: the one asking for a different spell when something other than this owner holds the named
 * spell, in any printing, else the one that names it. What the owner granted itself is never evidence. `also` names spells
 * the same save takes that the build does not hold yet.
 */
export function pcDefaultPackage(
  option: Pick<PcCatalogOptionDetail, "metadata" | "choices">, build: PcBuild, owner: PcOriginRef | undefined, also: readonly string[] = [],
): { key: string; groupId: string; alternativeId: string; substitute: boolean } | undefined {
  const packages = pcSubstitutePackages(option);
  if (!packages) return undefined;
  const own = new Set(owner ? pcSpellMarks(pcOriginAt(build, owner)).map(mark => mark.id) : []);
  const held = [...build.spellSources.flatMap(source => source.spells.flatMap(spell => own.has(spell.id) ? [] : spell.name)), ...also]
    .some(name => packages.names.has(name.toLowerCase()));
  const { groupId, named, other } = packages;
  return { key: `${PC_BRANCH_CHOICE}${groupId}`, groupId, alternativeId: held ? other : named, substitute: held };
}

/** Whether the option's spells belong to its class's own spell source. */
export function castsWithClass(option: PcCatalogOptionDetail, entry: PcClass | undefined): entry is PcClass {
  if (!entry || !CLASS_KINDS.includes(option.kind)) return false;
  if (option.choices.some(isPcBookChoice)) return true;
  const { spellcasting } = option.metadata;
  const block = option.kind === "class" ? "spellcasting" : option.kind === "subclass" ? "subclassSpellcasting" : undefined;
  return isCaster(block && !hasRules(entry, block, spellcasting) && (spellcasting || block === "spellcasting") ? withRules(entry, block, spellcasting) : entry);
}

export const ownSource = (option: PcCatalogOptionDetail, owner: PcOriginRef | undefined) => (source: PcSpellSource) =>
  source.origin.catalogId === option.id && source.classId === undefined
  && (owner?.startsWith("feature:") ? `feature:${source.featureId}` === owner : source.featureId === undefined);

/**
 * The spell sources that hold a class's own spells. Without a linked one, that is the source made
 * before class links existed or left by a removed class, which is linked once the plan is applied.
 */
export function pcClassSpellSources(build: PcBuild, entry: PcClass): PcSpellSource[] {
  const linked = build.spellSources.filter(source => source.classId === entry.id && !source.featureId);
  if (linked.length > 0) return linked;
  const unlinked = build.spellSources.find(({ classId, featureId, origin }) => classId === undefined && featureId === undefined
    && [entry.origin, entry.subclass].some(link => link && (origin.catalogId !== undefined
      ? origin.catalogId === link.catalogId : same(origin.name, link.name))));
  return unlinked ? [unlinked] : [];
}

/** The converter reserves this choice for EFA's Potent Dragonmark. Look up held feats by ID, never by display name. */
export function pcDragonmarkSources(option: PcCatalogOptionDetail, build: PcBuild): number[] {
  if (option.kind !== "feat" || !option.choices.some(choice => choice.key === "dragonmark-ability")) return [];
  return [...new Set(build.features.flatMap(feature => feature.source.catalogId !== option.id && feature.source.catalogId !== undefined
    && feature.category === "feat" ? [feature.source.catalogId] : []))];
}

export function dragonmarkAbility({ build, options }: PcAcquireContext): PcAbility | undefined {
  const abilities = new Set<PcAbility | undefined>();
  for (const feature of build.features) {
    const mark = feature.source.catalogId === undefined ? undefined : options?.get(feature.source.catalogId);
    if (mark?.kind !== "feat" || !mark.families?.includes("D")) continue;
    const choice = selectedCastingChoice(mark, pcSelectedBranches(mark, feature.choices));
    abilities.add(castingAbility(mark, feature.choices, choice));
  }
  return abilities.size === 1 ? [...abilities][0] : undefined;
}

export function grantedSpell(spell: Omit<PcSpell, "availability">, offer: PcGrantSpell, source: PcSpellSource, entry?: PcClass): PcSpell {
  const learned = spell.level === 0 || (offer.mode === "known" && source.classId !== undefined && entry && classCasting(entry).knowsSpells);
  const withSlot = offer.spellGrant?.withSlot ?? (offer.spellGrant?.daily || offer.mode === "innate" ? false : undefined);
  return {
    ...spell, availability: learned ? "learned" : "alwaysPrepared",
    ...(withSlot !== undefined ? { withSlot } : {}),
    ...(source.classId && offer.ability ? { ability: offer.ability } : {}),
  };
}

/** Set the payment on a fresh local copy, both for a confirmed line and for explicit refresh. */
export function bindSpell(
  build: PcBuild, owner: PcOriginRef, option: PcCatalogOptionDetail, spell: PcSpell, line: string, offer: PcGrantSpell, entry?: PcClass,
): PcBuild {
  const terms = offer.spellGrant?.terms;
  const pool = pcSpellPool(owner, pcCatalogOrigin(option), spell, line, offer);
  if (pool) {
    spell.freeUsePoolId = pool.id;
    if (terms?.kind === "limited") spell.binding = { ...terms, poolId: pool.id, withSlot: spell.withSlot === true };
    return pcWithSpellPool(build, pool);
  }
  if (terms?.kind === "resource" && entry) spell.binding = { ...terms, classId: entry.id };
  if (terms?.kind === "ritual" || terms?.kind === "chain") spell.binding = terms;
  return build;
}
