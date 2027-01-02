import type { PcCatalogBranch, PcCatalogChoice, PcCatalogMetadata, PcCatalogOptionDetail, PcCatalogSpellcasting, PcCatalogSuggestion, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcBuild, PcClass, PcClassId, PcFeature, PcFeatureChoice, PcOriginRef, PcSpell, PcSpellId, PcSpellSource } from "shared/DTO/pcSheets/types.js";
import { isPcBookChoice, PC_SPELL_MARK, type PcGrantSpell, pcSlotRank, pcSpellKey, pcSpellMarks, pcSpellPool, pcWithSpellPool } from "../pcSpellGrants.js";
import { classCasting, hasArcaneRecovery } from "../pcClassRules.js";
import { isPcMasteryChoice } from "../pcMastery.js";
import { PC_LIMITS } from "../pcSheet.js";
import { isPcTrainingCategory, pcHoldsTraining, pcTypedAnswer, pcTypedTraining } from "../pcTraining.js";
import { inSelected, isCastingAbilityChoice, isPcBranchChoice, PC_BRANCH_CHOICE, pcSelectedBranches } from "./branches.js";
import { abilityOf, CLASS_KINDS, ownerFeature, owningClass, type PcAcquireContext, pcCatalogOrigin, pcOriginAt, pcTrainingOwners, same, selectionsOf, updateOwnerOrigin } from "./origins.js";

// ─── Class rules ──────────────────────────────────────────────────────────────

/** Whether a class gets spells at some level, whatever its level now. */
export const isCaster = (entry: PcClass) => classCasting({ ...entry, level: PC_LIMITS.level }).maxSpellLevel >= 0;

export function hasRules(entry: PcClass, block: "spellcasting" | "subclassSpellcasting", spellcasting: PcCatalogSpellcasting | undefined): boolean {
  if (block === "spellcasting") {
    return !!entry.rules && (!spellcasting || entry.rules.spellcasting !== undefined);
  }
  // A subclass snapshot would suppress an explicit class preset.
  return entry.rules?.subclassSpellcasting !== undefined || (!entry.rules && isCaster(entry));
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

/** The catalog option a class casts by: its own, or its subclass's where only that one casts. */
export function pcCastingOptionId({ rules, origin, subclass }: PcClass): number | undefined {
  const { spellcasting, subclassSpellcasting } = rules ?? {};
  if (!spellcasting && !subclassSpellcasting) return undefined;
  const own = spellcasting !== undefined && spellcasting.progression !== "none";
  return own || !subclassSpellcasting ? origin.catalogId : subclass?.catalogId;
}

/** The lists the character's classes cast from, as a Level stop picks them (`classSpellAsk`): what `ownList` reads. */
export function pcCastingListIds({ classes }: Pick<PcBuild, "classes">): number[] {
  return classes.flatMap(entry => pcCastingOptionId(entry) ?? []);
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
  // A casting ability question, or the feat's own increase: an increase kept or worth no point still names its ability.
  // A group with both casts with its fixed ability until the question is answered.
  const choice = option.choices.find(entry => entry.key === group.abilityChoiceKey && entry.kind === "ability" && entry.count === 1);
  return (choice && abilityOf(selectionsOf(choice, answers)[0]?.key)) ?? group.ability;
}

/** The ability of a spell source that follows no class. */
export function castingAbility(option: PcCatalogOptionDetail, selections: PcFeatureChoice[], choice: PcCatalogChoice | undefined): PcAbility | undefined {
  const selected = pcSelectedBranches(option, selections);
  const groups = option.metadata.spellGroups?.filter(inSelected(selected));
  if (groups?.length === 1 && (groups[0].ability || groups[0].abilityChoiceKey)) return groupAbility(option, selections, groups[0]);
  const fixed = option.metadata.spellcasting?.ability ?? abilityOf(option.metadata.spellcastingAbility);
  return fixed ?? (choice && abilityOf(selectionsOf(choice, selections)[0]?.key));
}

/** The kinds answered by picks: a stored answer short of them reopens its chooser with the picks it still holds. */
export const PC_PICKED_CHOICES = new Set<PcCatalogChoice["kind"]>(["skill", "proficiency", "expertise", "feat", "optionalFeature", "spell", "lineage", "variant", "catalog"]);

/** A spell picked from a list, whose copy the answer gave: an exchange releases it and links the new one to the same grant. */
export const isPcExchangeableSpell = (choice: PcCatalogChoice) => choice.kind === "spell" && !choice.filter.known && !choice.key.includes("-expanded-");

/**
 * Training picked from a list, which the answer alone gave. A substitute hangs on what it replaces, and a mastery is no
 * training. Nor is the question of a package, which can ask more once it is answered.
 */
export const isPcTrainingPick = (choice: PcCatalogChoice) => (choice.kind === "skill" || choice.kind === "proficiency" && !choice.substituteFor)
  && !isPcMasteryChoice(choice) && !isPcBranchChoice(choice.key);

/**
 * Old fixed spells an owner holds that a newer catalog revision turned into single-pick spell choices:
 * - `spell.` marks without a choice matching `startsAs` choices (TCE Aberrant Mind and Clockwork Soul), and
 * - class `effect.spell.fixed.` marks matching single-pick innate slotless choices when `fixedUnlocks` moved to
 *   choices (2024 and Warcraft Warlock Mystic Arcanum).
 * Between import and Update they keep those choices from reopening; on Update they are adopted in place with their
 * existing local IDs and edits.
 */
export function pcAdoptedSpellChoices(
  build: PcBuild, ref: PcOriginRef | undefined, option: PcCatalogOptionDetail,
): { choice: Extract<PcCatalogChoice, { kind: "spell" }>; mark: ReturnType<typeof pcSpellMarks>[number]; spell: PcSpell }[] {
  if (!ref) return [];
  const origin = pcOriginAt(build, ref);
  if (!origin) return [];
  const allMarks = pcSpellMarks(origin).filter(mark => !mark.choice && !mark.branch);
  const fixedMarks = allMarks.filter(mark => mark.mark.startsWith(PC_SPELL_MARK) && mark.line !== "book");
  const classFixedMarks = option.kind === "class" && !option.metadata.spellcasting?.fixedUnlocks?.length
    ? allMarks.filter(mark => mark.line === "fixed") : [];
  if (fixedMarks.length === 0 && classFixedMarks.length === 0) return [];
  const listed = new Set((option.metadata.spellSuggestions ?? []).map(entry => entry.name.trim().toLowerCase()));
  const spellsById = new Map(build.spellSources.flatMap(source => source.spells.map(spell => [spell.id, spell] as const)));
  const answered = new Set((ownerFeature(build, ref)?.choices ?? origin.choices ?? [])
    .filter(answer => answer.selections.length > 0).map(answer => answer.key));
  const used = new Set<PcSpellId>();
  const adopted: { choice: Extract<PcCatalogChoice, { kind: "spell" }>; mark: ReturnType<typeof pcSpellMarks>[number]; spell: PcSpell }[] = [];
  for (const choice of option.choices) {
    if (choice.kind !== "spell" || choice.count !== 1 || answered.has(choice.key)) continue;
    let match: ReturnType<typeof pcSpellMarks>[number] | undefined;
    if (choice.startsAs) {
      const targetName = choice.startsAs.name.trim().toLowerCase();
      match = fixedMarks.find(mark => {
        if (used.has(mark.id)) return false;
        const spell = spellsById.get(mark.id);
        if (!spell || listed.has(spell.name.trim().toLowerCase())) return false;
        return same(spell.name, targetName)
          && (!choice.filter.levels?.length || choice.filter.levels.includes(spell.level));
      });
    } else if (classFixedMarks.length > 0 && choice.mode === "innate" && choice.spellGrant?.withSlot === false
      && choice.level !== undefined && choice.filter.levels?.length === 1) {
      match = classFixedMarks.find(mark => {
        if (used.has(mark.id) || mark.level !== choice.level) return false;
        const spell = spellsById.get(mark.id);
        return spell !== undefined && spell.level === choice.filter.levels![0];
      });
    }
    if (!match) continue;
    used.add(match.id);
    adopted.push({ choice, mark: match, spell: spellsById.get(match.id)! });
  }
  return adopted;
}

/**
 * The picks of a stored answer the character still holds. A lost option leaves the answer itself
 * (`pcWithoutLostPicks`), but an Expertise pick stays listed after its proficiency goes, with no rank to show for it.
 */
export function pcHeldPicks(build: PcBuild, choice: PcCatalogChoice, answer: PcFeatureChoice): PcFeatureChoice["selections"] {
  if (choice.kind !== "expertise" && answer.rank !== "expertise") return answer.selections;
  return answer.selections.filter(pick => {
    // A pick names its destination (`tool:lute`), or is one of the choice's own values, a skill where it says nothing else.
    const typed = pcTypedTraining({ value: pick.key, category: pick.key.split(":")[0] as PcCatalogValue["category"] });
    const value = "values" in choice ? choice.values.find(entry => typeof entry !== "number" && typeof entry !== "string" && entry.value === pick.key) : undefined;
    const named = typeof value === "object" && "category" in value ? value.category : undefined;
    const category = typed?.category ?? named ?? (choice.kind === "proficiency" ? undefined : "skill");
    return category === undefined || !isPcTrainingCategory(category) || pcHoldsTraining(build, category, typed?.key ?? pick.key);
  });
}

/** Whether a stored answer fills its choice: every weight placed, the text given, or all its picks still held. */
export const pcAnswerFills = (build: PcBuild, choice: PcCatalogChoice, answer: PcFeatureChoice) => choice.kind === "weightedAbility"
  ? answer.selections.length > 0 && answer.selections.length === (answer.distribution?.length ?? answer.selections.length)
  : choice.kind === "manual" ? answer.selections.length > 0 : pcHeldPicks(build, choice, answer).length >= choice.count;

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
  // A weapon mastery award, as its plan judges it: by the distinct offered kinds it holds (09-R3).
  if (isPcMasteryChoice(choice)) return new Set(stored.selections.map(pick => pick.key).filter(key => choice.values.some(value => value.value === key))).size >= choice.count;
  if (!pcAnswerFills(build, choice, stored)) return false;
  if (!isCastingAbilityChoice(choice)) return true;
  return !build.spellSources.some(source => ownSource(option, `feature:${feature.id}`)(source) && source.ability === undefined);
}

type SpellPairOption = Pick<PcCatalogOptionDetail, "metadata" | "choices" | "spellPairs">;

/** What a package that names a spell is called where the spell's name is not said. */
export const PC_NAMED_SPELL_LABEL = "The spell this option names";

/**
 * The pairs of packages of a grant that reads "if you already know it, a different spell" (Q72): in a group of exactly two,
 * one names its spells and asks for none (`named`), the other names none and asks (`other`: Cold Caster, Light Bringer).
 * `names`: the named spells, by lower-case name. A player's record can lack a name, so it brings its pairs along (`spellPairs`).
 */
export function pcSpellPairs(option: SpellPairOption): { groupId: string; named: string; other: string; names: ReadonlySet<string> }[] {
  const { groups = [], spellGroups = [], spellSuggestions = [] } = option.metadata;
  const names = (groupId: string, alternativeId: string) => {
    const packages = new Set(spellGroups.filter(({ branch }) => branch?.groupId === groupId && branch.alternativeId === alternativeId).map(entry => entry.id));
    return new Set(spellSuggestions.filter(spell => spell.mode !== "expanded" && spell.spellGrant && packages.has(spell.spellGrant.groupId))
      .map(spell => spell.name.toLowerCase()));
  };
  if (option.spellPairs) return option.spellPairs.map(pair => ({ ...pair, names: names(pair.groupId, pair.named) }));
  const asks = (groupId: string, alternativeId: string) => option.choices.some(({ kind, branch }) =>
    kind === "spell" && branch?.groupId === groupId && branch.alternativeId === alternativeId);
  return groups.flatMap(({ id: groupId, alternatives }) => {
    if (alternatives.length !== 2) return [];
    const other = alternatives.find(entry => asks(groupId, entry.id));
    const named = alternatives.find(entry => entry !== other)!;
    if (!other || asks(groupId, named.id) || names(groupId, other.id).size > 0) return [];
    const own = names(groupId, named.id);
    return own.size > 0 ? [{ groupId, named: named.id, other: other.id, names: own }] : [];
  });
}

/** The spells a package's spell choice never takes, by lower-case name: in any printing, those its pair's other package names. */
export function pcSiblingNamedSpells(option: SpellPairOption, choice: PcCatalogChoice): ReadonlySet<string> {
  const branch = choice.kind === "spell" ? choice.branch : undefined;
  return pcSpellPairs(option).find(pair => pair.groupId === branch?.groupId && pair.other === branch.alternativeId)?.names ?? new Set();
}

/**
 * The spells an option's other choices took from the same printed list as this one, by spell ID: each pick from it is a
 * different one (BGG's runes, one at level 1, 9 and 17).
 */
export function pcSameListPicks(option: Pick<PcCatalogOptionDetail, "choices">, key: string, answers: readonly PcFeatureChoice[]): ReadonlySet<number> {
  const listOf = (id: string) => {
    const choice = option.choices.find(entry => entry.key === id);
    return choice?.kind === "spell" && choice.filter.names ? [...choice.filter.names].map(name => name.toLowerCase()).sort().join("|") : undefined;
  };
  const list = listOf(key);
  if (list === undefined) return new Set();
  return new Set(answers.flatMap(answer => answer.key !== key && listOf(answer.key) === list ? answer.selections.flatMap(pick => pick.spellId ?? []) : []));
}

/** The option's pair of packages (`pcSpellPairs`). Undefined for any other shape. */
export const pcSubstitutePackages = (option: SpellPairOption) => pcSpellPairs(option).at(0);

/**
 * The mark's package. A school's named cantrip is marked with none, as one granted before the grant had packages was:
 * which package is answered later never removes it (`pcReplacedCopy`).
 */
export function pcGivenBranch(option: SpellPairOption, owner: PcOriginRef, branch: PcCatalogBranch | undefined) {
  if (!branch || !owner.startsWith("subclass:")) return branch;
  const packages = pcSubstitutePackages(option);
  return packages?.groupId === branch.groupId && packages.named === branch.alternativeId ? undefined : branch;
}

/** The local copies of the named cantrip a school gave: marked by no choice or package, and no level or award's pick. */
export function pcGivenCopy(option: SpellPairOption, build: PcBuild, owner: PcOriginRef | undefined): PcSpellId[] {
  const packages = owner?.startsWith("subclass:") ? pcSubstitutePackages(option) : undefined;
  if (!packages) return [];
  // A player's record can lack the name: the copy is then the school's one grant it does not list, of a level the other package asks.
  const asked = option.choices.flatMap(choice => choice.kind === "spell" && choice.branch?.groupId === packages.groupId ? choice.filter.levels ?? [] : []);
  const listed = new Set((option.metadata.spellSuggestions ?? []).map(({ name }) => name.toLowerCase()));
  const names = ({ name, level }: PcSpell) => packages.names.size > 0 ? packages.names.has(name.toLowerCase())
    : !listed.has(name.toLowerCase()) && (asked.length === 0 || asked.includes(level));
  const ids = new Set(pcSpellMarks(pcOriginAt(build, owner!))
    .filter(mark => !mark.choice && !mark.branch && !["level", "fixed", "book"].includes(mark.line)).map(mark => mark.id));
  return build.spellSources.flatMap(source => source.spells.flatMap(spell => ids.has(spell.id) && names(spell) ? [spell.id] : []));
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
  option: SpellPairOption, build: PcBuild, owner: PcOriginRef | undefined, also: readonly string[] = [],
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

/**
 * The class whose spellbook a choice's `inSpellbook` filter reads: the one named, else the one the held feature follows,
 * else the only one the option belongs to.
 */
export function pcSpellbookClass(build: PcBuild, option: { id?: number; parent?: { id: number } }, classId?: PcClassId): PcClass | undefined {
  const linked = classId ?? build.features.filter(feature => feature.source.catalogId !== undefined && feature.source.catalogId === option.id)
    .flatMap(feature => feature.classId ?? []).at(-1);
  if (linked !== undefined) return build.classes.find(entry => entry.id === linked);
  const owners = build.classes.filter(entry => option.parent !== undefined && [entry.origin.catalogId, entry.subclass?.catalogId].includes(option.parent.id));
  return owners.length === 1 ? owners[0] : undefined;
}

/** The Compendium spells written in that class's spellbook, never another class's. */
export const pcSpellbookIds = (build: PcBuild, entry: PcClass | undefined): Set<number> => new Set(entry
  ? pcClassSpellSources(build, entry).flatMap(source => source.spells.flatMap(spell => spell.inSpellbook ? spell.spellId ?? [] : [])) : []);

/** The options whose answers put spells on the sheet: what `pcBookPickRows` needs read. */
export const pcSpellPickOwnerIds = (build: PcBuild): number[] => [...new Set(pcTrainingOwners(build)
  .flatMap(({ origin }) => origin.catalogId !== undefined && pcSpellMarks(origin).some(mark => mark.choice) ? [origin.catalogId] : []))];

/**
 * The rows that picks from the spellbook (`inSpellbook`) added beside the book's own entries. Such a row is no ordinary copy
 * of its spell: the class can still write the spell in its book.
 */
export function pcBookPickRows(build: PcBuild, option: (id: number) => Pick<PcCatalogOptionDetail, "choices"> | null | undefined): Set<PcSpellId> {
  return new Set(pcTrainingOwners(build).flatMap(({ origin }) => {
    const choices = origin.catalogId === undefined ? [] : option(origin.catalogId)?.choices ?? [];
    const keys = new Set(choices.flatMap(choice => choice.kind === "spell" && choice.filter.inSpellbook ? [pcSpellKey(choice.key)] : []));
    return pcSpellMarks(origin).flatMap(mark => keys.has(mark.choice) ? [mark.id] : []);
  }));
}

/**
 * The converter reserves this choice for a feat that casts with another held feat's ability: a Magic Initiate (AU's Magic
 * Connoisseur), or the one feat its text names (the Robes, Outlands Envoy, Warlike Familiar). Stored answers use the key.
 */
export const PC_INITIATE_ABILITY = "initiate-ability";

/** The converter reserves this choice for an invocation taken outside a class (Eldritch Adept, TCE p79). One a class gives never asks it. */
export const PC_INVOCATION_ABILITY = "invocation-ability";
const followsInitiate = (option: PcCatalogOptionDetail) => option.kind === "feat" && option.choices.some(choice => choice.key === PC_INITIATE_ABILITY);

/**
 * The held feats an option's choices are read against: for EFA's Potent Dragonmark (its reserved choice) every other one,
 * for a feat that casts with another feat's ability those it links. Look them up by ID, never by display name.
 */
export function pcHeldFeatSources(option: PcCatalogOptionDetail, build: PcBuild): number[] {
  const linked = followsInitiate(option) ? new Set(option.references.map(reference => reference.option.id)) : undefined;
  if (!linked && (option.kind !== "feat" || !option.choices.some(choice => choice.key === "dragonmark-ability"))) return [];
  return [...new Set(build.features.flatMap(({ category, source: { catalogId } }) => catalogId !== undefined && catalogId !== option.id
    && category === "feat" && (!linked || linked.has(catalogId)) ? [catalogId] : []))];
}

/** The held feats that cast with the ability of one of these options, whose details are read. */
export const pcAbilityFollowers = (ids: ReadonlySet<number>, build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): PcFeature[] =>
  build.features.filter(({ source }) => {
    const option = source.catalogId === undefined ? undefined : options.get(source.catalogId);
    return option !== undefined && followsInitiate(option) && pcHeldFeatSources(option, build).some(id => ids.has(id));
  });

/** The held feats such a feat follows, each with its selected packages and the ability it casts with. */
function pcFollowedFeats(option: PcCatalogOptionDetail, { build, options }: PcAcquireContext) {
  if (!followsInitiate(option)) return [];
  const sources = new Set(pcHeldFeatSources(option, build));
  return build.features.flatMap(({ source, choices }) => {
    const held = source.catalogId !== undefined && sources.has(source.catalogId) ? options?.get(source.catalogId) : undefined;
    if (!held) return [];
    const selected = pcSelectedBranches(held, choices);
    return [{ held, selected, ability: castingAbility(held, choices, selectedCastingChoice(held, selected)) }];
  });
}

/** The abilities the feats a packageless follower names cast with. Empty while none is held or answered. */
export const pcFollowedAbilities = (option: PcCatalogOptionDetail, context: PcAcquireContext): Set<PcAbility> =>
  new Set(pcFollowedFeats(option, context).flatMap(({ ability }) => ability ?? []));

/**
 * The packages of a feat that follows a Magic Initiate which take their spells from the list of a held one, each with the
 * abilities those cast with. Undefined for any other option, and while no held one's list is known: every package is open.
 */
export function pcInitiatePackages(option: PcCatalogOptionDetail, context: PcAcquireContext): Map<string, Set<PcAbility>> | undefined {
  const lists = (detail: PcCatalogOptionDetail, open: (branch: PcCatalogBranch | undefined) => boolean) => new Set(detail.choices.flatMap(choice =>
    choice.kind === "spell" && open(pcChoiceBranch(detail, choice)) ? (choice.filter.classes ?? []).map(name => name.toLowerCase()) : []));
  const packages = new Map<string, Set<PcAbility>>();
  for (const { held, selected, ability } of pcFollowedFeats(option, context)) {
    const known = lists(held, branch => inSelected(selected)({ branch }));
    for (const { id } of option.metadata.groups?.flatMap(group => group.alternatives) ?? []) {
      if (![...lists(option, branch => branch?.alternativeId === id)].some(name => known.has(name))) continue;
      const abilities = packages.get(id) ?? new Set();
      if (ability) abilities.add(ability);
      packages.set(id, abilities);
    }
  }
  return packages.size > 0 ? packages : undefined;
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

/** The held feats of the family whose spells an option's spell slot pays for (`featSpellSlot`). */
export function pcSlotFeats(option: PcCatalogOptionDetail, { build, options }: PcAcquireContext): PcCatalogOptionDetail[] {
  const family = option.metadata.featSpellSlot?.family;
  if (family === undefined) return [];
  return build.features.flatMap(({ source }) => {
    const held = source.catalogId === undefined || source.catalogId === option.id ? undefined : options?.get(source.catalogId);
    return held?.kind === "feat" && held.families?.includes(family) ? [held] : [];
  });
}

/** Whether a class of the character has Spellcasting or Pact Magic: a list a feat's table can join. */
export const pcCastsSpells = ({ classes }: Pick<PcBuild, "classes">) => classes.some(entry => classCasting(entry).maxSpellLevel >= 0);

/**
 * The spells those feats add to a class spell list, which the option keeps always prepared, whatever the character's
 * slots reach. Only a character with Spellcasting or Pact Magic has a list to add them to.
 */
export function pcSlotFeatSpells(option: PcCatalogOptionDetail, context: PcAcquireContext) {
  if (!pcCastsSpells(context.build)) return [];
  return pcSlotFeats(option, context).flatMap(feat => (feat.metadata.spellSuggestions ?? []).filter(spell => spell.mode === "expanded")
    .map(({ name, source }) => ({
      spell: { name, source, mode: "prepared" as const },
      offer: { mode: "prepared" as const, spellGrant: { groupId: "featSpellSlot", withSlot: true } },
      detail: "slot." + pcSpellKey(feat.id, name.toLowerCase(), source.toLowerCase()),
    })));
}

/** A book table, recovery or a book already held identifies a spellbook. */
export function keepsSpellbook(entry: PcClass, source?: PcSpellSource): boolean {
  return classCasting(entry).book !== undefined || source?.ritualFromSpellbook === true || source?.spells.some(spell => spell.inSpellbook)
    || hasArcaneRecovery(entry);
}

export function grantedSpell(spell: Omit<PcSpell, "availability">, offer: PcGrantSpell, source: PcSpellSource, entry?: PcClass): PcSpell {
  // Only a class that keeps a spellbook writes in it: any other is granted the spell as usual.
  if (offer.spellGrant?.book && source.classId && entry && keepsSpellbook(entry, source)) {
    return { ...spell, availability: "preparable", inSpellbook: true };
  }
  const learned = spell.level === 0 || (offer.mode === "known" && source.classId !== undefined && entry && classCasting(entry).knowsSpells);
  const { terms } = offer.spellGrant ?? {};
  const whilePrepared = terms?.kind === "atWill" && terms.whilePrepared;
  const withSlot = offer.spellGrant?.withSlot ?? (offer.spellGrant?.daily || offer.mode === "innate" ? false : undefined);
  return {
    ...spell, availability: learned ? "learned" : whilePrepared ? "preparable" : "alwaysPrepared",
    ...(withSlot !== undefined ? { withSlot } : {}),
    ...(offer.spellGrant?.castLevel ? { castLevel: offer.spellGrant.castLevel } : {}),
    ...(offer.spellGrant?.castTerms ? { castTerms: offer.spellGrant.castTerms } : {}),
    ...(source.classId && offer.ability ? { ability: offer.ability } : {}),
  };
}

const SCION_PICK = "spells-1-innate-3-1";
export const SCION_LINE = pcSpellKey("dread-allegiance", "previous-pick");
export const pcIsDreadAllegiance = ({ source }: PcFeature) =>
  source.catalogId !== undefined && source.book === "FRHoF" && source.name === "Dread Allegiance";

/** Before the linked grant, an imported Scion picked the spell separately on the subclass. Only that mark
 * identifies the local copy to transfer on Update or release when taking a different allegiance first. */
export function pcReleaseScionPick(build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail) {
  if (option.origin !== "imported" || option.source !== "FRHoF") return undefined;
  const subclass = option.kind === "subclass" && option.name === "Scion of the Three" && !option.choices.some(choice => choice.key === SCION_PICK);
  const allegiance = option.kind === "subclassFeature" && option.metadata.spellGroups?.some(group => group.branch?.groupId === "dread-allegiance");
  if (!subclass && !allegiance) return undefined;
  // The subclass grants an intermediate feature. Older copies of its child can lack a class link.
  const scionId = subclass ? option.id : option.parent?.id;
  if (!scionId) return undefined;
  const entries = build.classes.filter(entry => entry.subclass?.catalogId === scionId);
  const linked = ownerFeature(build, ref)?.classId;
  const entry = entries.find(row => subclass ? ref === `subclass:${row.id}` : linked ? row.id === linked : entries.length === 1);
  if (!entry) return undefined;
  const mark = pcSpellMarks(entry.subclass).find(grant => grant.choice === pcSpellKey(SCION_PICK));
  if (!mark) return undefined;
  const candidates = build.features.filter(feature => pcIsDreadAllegiance(feature)
    && (feature.classId ? feature.classId === entry.id : entries.length === 1));
  const feature = candidates.length === 1 ? candidates[0] : undefined;
  const alternativeId = feature?.choices.find(answer => answer.key === "branch.dread-allegiance")?.selections[0]?.key;
  // Only the subclass itself can retire a pick without a unique, answered destination.
  const transfer = feature && alternativeId ? { feature, classId: entry.id, alternativeId } : undefined;
  if (!subclass && (!transfer || ref !== `feature:${transfer.feature.id}`)) return undefined;
  const next = updateOwnerOrigin(build, `subclass:${entry.id}`, origin => ({
    ...origin, choices: origin.choices?.filter(answer => answer.key !== SCION_PICK),
    applied: origin.applied?.filter(value => value !== mark.mark),
  }));
  return { next, transfer, id: mark.id };
}

/** Preserve edits on a retired pick as a separate manual copy. The old local ID leaves with the grant. */
export function pcEditedScionCantrip(spell: PcSpell): PcSpell {
  return spell.note || spell.attackOverride !== undefined || spell.dcOverride !== undefined
    ? { ...spell, id: `manual-${pcSpellKey(spell.id)}` as PcSpellId } : spell;
}

/** Retire only the marked row. A feature list can be about to receive the new cantrip, even if empty. */
export function pcRetireScionCantrip(build: PcBuild, id: PcSpellId): PcBuild {
  return { ...build, spellSources: build.spellSources.flatMap(source => {
    if (!source.spells.some(row => row.id === id)) return [source];
    const spells = source.spells.map(row => row.id === id ? pcEditedScionCantrip(row) : row).filter(row => row.id !== id);
    return spells.length || source.featureId ? [{ ...source, spells }] : [];
  }) };
}

/** Between Updates the transferred pick still belongs to the old god. Preserve its edits before
 * reconciliation drops that grant, even if the new cantrip was declined or is unavailable. */
export function pcRetireChangedScionPick(build: PcBuild, owner: PcOriginRef, selected: ReadonlyMap<string, string>): PcBuild {
  const god = selected.get("dread-allegiance");
  if (!god) return build;
  const pending = pcSpellMarks(pcOriginAt(build, owner)).find(mark => mark.line === SCION_LINE);
  return pending && pending.branch !== pcSpellKey("branch.dread-allegiance", god) ? pcRetireScionCantrip(build, pending.id) : build;
}

/** Set the payment on a fresh local copy, both for a confirmed line and for explicit refresh. */
export function bindSpell(
  build: PcBuild, owner: PcOriginRef, option: PcCatalogOptionDetail, spell: PcSpell, line: string, offer: PcGrantSpell, entry?: PcClass,
): PcBuild {
  // Before either Update the old pick is still on the subclass.
  if (offer.branch?.groupId === "dread-allegiance") {
    const old = pcReleaseScionPick(build, owner, option);
    if (old) return pcRetireScionCantrip(old.next, old.id);
  }
  const terms = offer.spellGrant?.terms;
  const choice = offer.choice === undefined ? undefined : option.choices.find(item => item.key === offer.choice);
  const single = choice?.kind === "spell" && choice.count === 1;
  const pool = pcSpellPool(owner, pcCatalogOrigin(option), spell, line, offer, single);
  if (pool) {
    spell.freeUsePoolId = pool.id;
    if (terms?.kind === "limited") spell.binding = { ...terms, poolId: pool.id, withSlot: spell.withSlot === true };
    if (terms?.kind === "pactSlot") spell.binding = { ...terms, poolId: pool.id };
    return pcWithSpellPool(build, pool);
  }
  if (terms?.kind === "resource" && entry) spell.binding = { ...terms, classId: entry.id };
  if (terms?.kind === "atWill") spell.binding = { ...terms, withSlot: spell.withSlot === true };
  if (terms?.kind === "ritual" || terms?.kind === "chain") spell.binding = terms;
  return build;
}
