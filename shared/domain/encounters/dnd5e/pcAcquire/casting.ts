import type { PcCatalogChoice, PcCatalogMetadata, PcCatalogOptionDetail, PcCatalogSpellcasting, PcCatalogSuggestion } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcBuild, PcClass, PcFeature, PcFeatureChoice, PcOriginRef, PcSpell, PcSpellSource } from "shared/DTO/pcSheets/types.js";
import { isPcBookChoice, type PcGrantSpell, pcSlotRank, pcSpellKey, pcSpellPool, pcWithSpellPool } from "../pcSpellGrants.js";
import { classCasting } from "../pcClassRules.js";
import { isPcMasteryChoice } from "../pcMastery.js";
import { PC_LIMITS } from "../pcSheet.js";
import { pcTypedAnswer } from "../pcTraining.js";
import { inSelected, isCastingAbilityChoice, pcSelectedBranches } from "./branches.js";
import { abilityOf, CLASS_KINDS, owningClass, type PcAcquireContext, pcCatalogOrigin, same, selectionsOf } from "./origins.js";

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
