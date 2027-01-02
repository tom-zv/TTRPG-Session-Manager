import { randomUUID } from "node:crypto";
import { changeMysticSpells } from "./pcMonkSpells.js";
import { repeatedClass } from "./pcClassPrintings.js";
import type { PoolConnection } from "mysql2/promise";
import { ValidationError } from "src/api/HttpErrors.js";
import type {
  PcAbility, PcAcquireEntity, PcAcquireLine, PcAcquireRequest, PcBuild, PcBuildOrigin, PcBuildSave, PcClass, PcClassId, PcFeatureChoice,
  PcFeatureChoiceSelection, PcFeature, PcFieldIssue, PcOrigin, PcOriginRef, PcPoolDefinition, PcSpell, PcSpellId, PcSpellSource,
} from "shared/DTO/pcSheets/types.js";
import type { PcCatalogChoice, PcCatalogKind, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { PC_LIMITS, pcCustomIncreaseIssue } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { holdsDemonHunter } from "shared/domain/encounters/dnd5e/pcClassPrintings.js";
import { pcSubclassLenders, pcTakesSubclass } from "shared/domain/encounters/dnd5e/pcSubclasses.js";
import { druidCircleIssue } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { readRangerPrintings } from "./pcSheetModel.js";
import { OLD_SPECIALIZATION_CHOICE } from "shared/domain/encounters/dnd5e/pcBeastSpell.js";
import { mistyWandererGrant } from "./pcRangerGrants.js";
import { pcLendsFeature } from "./pcLentFeatures.js";
import { buildSpellLookup, resolveSpell } from "shared/domain/dnd5e/spell.js";
import {
  isPcBuildOriginRef, isPcOriginKind, ownerFeature, pcAcquireOwner, pcFamilyPickIds, pcFitsFamily, pcTrainingOwnerIds, pcTrainingOwners, pcOriginAt,
  pcCatalogOrigin as originOf, pcCatalogParagraphs as sectionParagraphs, pcIsAcquiredText, pcWithOriginAnswers, type PcAcquireContext, type PcTrainingOwner,
  pcLinksOwnOrigin, pcOwningClassId, pcPickedFrom, pcSameOriginText, pcWithoutOriginAnswers, selectionsOf, updateOwnerOrigin, pcReachedLevel,
  isPcOriginText, pcBuildOrigins, parsePcOriginRef,
} from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import {
  PC_AWARD_MARK, PC_CLAIM_MARK, PC_REPLACED_MARK, isPcOwnershipMark, pcClaimedTraining, pcPriorTraining, pcTrainingMark,
  pcGrantMarks, pcUnownedLines, pcLineMark, pcTypedSpeedMark, pcWithOwnershipMarks, pcWithReleasedLines, PC_ASIDE_MARK, pcAsideMark,
  pcAsideOf, pcObsoleteGrantMarks, pcPriorRanks, pcWithShareMarks, pcWithOptionMarks, pcWithCarriedRanks,
  PC_OWN_MARK, PC_PRIOR_MARK, PC_SHARE_MARK, pcLineOwnership, pcWithOwnMarks, pcWithSoleGrants,
  pcWithoutOwnerMarks, PC_RANK_MARK, fixedLineKey, isPcLeftOut, pcLeftOutMark, pcLeftOutOf, pcLeftOutSpellMark, pcLeftOutSpellOf, pcTurnedDownMark,
} from "shared/domain/encounters/dnd5e/pcAcquire/marks.js";
import { pcSettledOriginTexts, pcWithoutLostOriginTexts, type PcTextOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/originText.js";
import { pcWithFeatureMarks } from "shared/domain/encounters/dnd5e/pcAcquire/pools.js";
import {
  pcAdoptsHeld, pcBranchLevel, pcCustomPartIssue, isPcBranchChoice, pcChoiceDefinition, pcHeldElsewhere, pcReplacedByCustom, pcSelectedBranches, pcAskedAnswers, pcRepeatedNames,
} from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import { pcFollowedPackages, pcFollowedPicks, pcFollowers } from "shared/domain/encounters/dnd5e/pcAcquire/follows.js";
import { PC_SPECIES_SPELLS, pcLineageChain, pcParentGrants, pcResourceGrant, pcSpeciesLineageIds, replacedMark } from "shared/domain/encounters/dnd5e/pcAcquire/lineage.js";
import {
  pcCastingListIds, pcClassSpellSources, PC_NAMED_SPELL_LABEL, pcSiblingNamedSpells, pcHeldFeatSources, PC_INITIATE_ABILITY, pcSameListPicks, pcChoiceBranch,
  pcBookPickRows, pcSpellbookClass, pcSpellbookIds, pcSpellPickOwnerIds, spellLine,
} from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { pcIgnoredIncreases, pcOriginPackageIds } from "shared/domain/encounters/dnd5e/pcAcquire/originPackage.js";
import { pcReplacesClassFeature } from "shared/domain/encounters/dnd5e/pcAcquire/classReplacements.js";
import { pcProgressionGrantIds, pcWithoutLostPicks } from "shared/domain/encounters/dnd5e/pcAcquire/grants.js";
import { pcDefenseValue, pcReconcileTraits, pcTraitsThroughLevel } from "shared/domain/encounters/dnd5e/pcAcquire/traits.js";
import {
  pcAbilityAward, pcAppliedIncreases, pcAbilityIssue, pcReleaseAbilityAnswers, type PcScoreDecrease,
} from "shared/domain/encounters/dnd5e/pcAcquire/scores.js";
import { pcLostIncreaseIds } from "shared/domain/encounters/dnd5e/pcAcquire/savedIncreases.js";
import { pcDoubledSkills, pcGrantedPackages, pcInitiateAbilities, pcWithUpgradeRanks, substitutePrimary } from "shared/domain/encounters/dnd5e/pcAcquire/choices.js";
import { pcTrainingClaims, type PcTrainingClaims, resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { pcHeldLanguageChoice, pcLanguageChoice } from "shared/domain/encounters/dnd5e/pcAcquire/languages.js";
import {
  pcDisplacedFeatures, pcGivenUpCopies, pcGoneFeatures, pcPickedSpeedOwnerIds, pcReleasePickedSpeeds, pcWithLineageReplacement, pcWithoutDisplacedBranches, pcWithoutPickedFeatures,
} from "shared/domain/encounters/dnd5e/pcAcquire/replacements.js";
import {
  applyPcBackgroundCustom, NO_OTHER_GRANTS, sameBackground, pcBackgroundCustomTakes, pcOtherGrantIds, pcOtherGrants, type PcOtherGrants,
} from "shared/domain/encounters/dnd5e/pcAcquire/background.js";
import { applyAcquireLines } from "shared/domain/encounters/dnd5e/pcAcquire/apply.js";
import { pcDeletedSharedFeats, pcFeatsLosingOwner, pcHeirOptionIds, pcPrintingOrigin, pcWithHandedOverFeats, pcWithoutAward, pcWithoutDeletedFeatPicks } from "shared/domain/encounters/dnd5e/pcAcquire/sharedFeats.js";
import {
  answersThroughLevel, pcLostFeaturePicks, pcWithoutLostAwards, pcWithoutLostFeaturePicks, pcWithoutReleasedTraining, pcWithRestoredTraining,
} from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { pcSpellListOwners } from "shared/domain/encounters/dnd5e/pcSpellLists.js";
import { pcCoveredPreparations, pcPreparationGrant } from "shared/domain/encounters/dnd5e/pcClassPreparations.js";
import { mysticPreparations } from "shared/domain/encounters/dnd5e/pcMonk/mysticSpells.js";
import { PC_SPELL_POOL, isPcBookChoice, pcBookChoiceOwns, pcBookRankFits, pcOccupiedSpellPlaces, pcSpellMark, pcSpellMarks, pcSpellMatchesStartsAs, pcSpellPlaces, pcSpellPool, pcWithSpellPool, type PcGrantSpell, type PcStartsAsMode } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { isPcMasteryAnswer, isPcMasteryChoice, pcMasteryIssue, pcMasteryOwnerIds, pcWithMasteryMarks } from "shared/domain/encounters/dnd5e/pcMastery.js";
import { kenseiIssue } from "shared/domain/encounters/dnd5e/pcMonk/kensei.js";
import {
  pcFixedIdentity, pcHoldsTraining, pcLegacyChoiceCategory, pcTrainingIdentity, pcTypedFallback, pcTypedTraining, type PcTrainingCategory, pcPickLabelIdentity } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { isPcMissingLine, pcRemovedByHand, pcReviewLines, pcReviewOptionIds } from "shared/domain/encounters/dnd5e/pcAcquire/turnedDown.js";
import { playerOptionRecord } from "src/api/compendium/pcCatalog/playerOptionRecord.js";
import { findAssignablePcOption, readPcCatalogOption, readPcGrantLinks, readPcPrintings, readVisiblePcOptionIds } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { repeatedPrinting } from "./spellPrintings.js";
import { fetchListOptionIds, fetchSpellById, fetchSpellRefIndex, type SpellWithTags } from "src/api/compendium/spells/spellModel.js";
import { expandedSpellIds } from "src/api/compendium/spells/spellService.js";
import { pcSlotOwners, pcSlotTableChange, pcWithSlotTable } from "shared/domain/encounters/dnd5e/pcAcquire/slotTables.js";
import { sameJson } from "shared/domain/sameJson.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import { findGrantSpell, originSpellLines, takenSpellLines } from "./pcGrantSpells.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";
import { linkScope, redactSelection, typedOrigin, type LinkScope } from "./pcSheetView.js";

// ─── Catalog references ───────────────────────────────────────────────────────

/** Every baseline rank the stored owners carry: the last claim's release gives it back, whoever carries it (15-R9). */
const storedRanks = (stored: PcBuild) => pcPriorRanks(pcTrainingOwners(stored).map(owner => owner.origin));
const buildIssue = (path: string, message: string) => new ValidationError("Invalid character build.", [{ path, message }]);

const LINKED_CHOICES: readonly PcCatalogChoice["kind"][] = ["lineage", "variant", "catalog", "feat", "optionalFeature"];
const CLASS_OPTION_KINDS: readonly PcCatalogKind[] = ["class", "subclass", "classFeature", "subclassFeature"];
const linked = (selection: PcFeatureChoiceSelection) => selection.catalogId !== undefined || selection.spellId !== undefined;

/** A compendium spell against a catalog spell filter. */
export function spellFits(filter: Extract<PcCatalogChoice, { kind: "spell" }>["filter"], found: SpellWithTags): boolean {
  const lower = (value: string) => value.split("|")[0].trim().toLowerCase();
  const tagged = (type: string) => new Set(found.tags.filter(tag => tag.tag_type === type).map(tag => lower(tag.tag)));
  const { spell } = found;
  if (filter.levels?.length && !filter.levels.includes(spell.level)) return false;
  if (filter.schools?.length && !filter.schools.some(school => school === spell.school)) return false;
  if (filter.classes?.length && !filter.classes.some(name => tagged("class").has(lower(name)))) return false;
  if (filter.sources?.length && !filter.sources.some(source => lower(source) === lower(spell.source))) return false;
  if (filter.damageTypes?.length && !filter.damageTypes.some(type => tagged("damage").has(lower(type)))) return false;
  if (filter.ritual && !spell.ritual) return false;
  if (filter.castingUnit && spell.casting_unit !== filter.castingUnit) return false;
  if (filter.names?.length && !filter.names.some(name => lower(name) === lower(spell.name))) return false;
  return true;
}

/** Whether a spell fits a choice's filter or matches its printed starting answer (`mode`: exact book, PHB -> XPHB fallback, or any official printing for a held answer). */
function spellFitsChoice(choice: Extract<PcCatalogChoice, { kind: "spell" }>, found: SpellWithTags, mode: PcStartsAsMode = "fallback"): boolean {
  if (spellFits(choice.filter, found)) return true;
  return pcSpellMatchesStartsAs(choice, {
    name: found.spell.name, source: found.spell.source, level: found.spell.level, importKey: found.spell.import_key,
  }, mode);
}

/**
 * Why a new answer to a group's question, or the text that completes one, cannot be taken: the question or the alternative
 * opens at a later level, or another question with the same list has that answer or names the same thing.
 * `whole`: `answers` is the owner's whole list (Edit choices), so a stored answer it leaves out is cleared and takes nothing.
 */
function groupAnswerIssue(
  option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[], stored: readonly PcFeatureChoice[], total: number, classLevel: number | undefined, whole = false,
): { at: number; field: string; message: string } | undefined {
  if (!option.metadata.groups?.length) return undefined;
  const kept = whole ? [] : stored;
  const selected = pcSelectedBranches(option, answers, kept);
  const repeated = pcRepeatedNames(option, [...answers, ...kept.filter(old => !answers.some(answer => answer.key === old.key))]);
  for (const [at, answer] of answers.entries()) {
    const picked = answer.selections[0];
    if (!picked) continue;
    const held = stored.find(old => old.key === answer.key)?.selections[0];
    if (repeated.has(answer.key) && held?.label !== picked.label) return { at, field: "selections.0.label", message: "Another choice of this option already names this." };
    const group = option.metadata.groups.find(candidate => answer.key === `branch.${candidate.id}`);
    if (!group || held?.key === picked.key) continue;
    const reached = CLASS_OPTION_KINDS.includes(option.kind) ? classLevel ?? total : total;
    const level = pcBranchLevel(option, group);
    if (level !== undefined && level > reached) return { at, field: "key", message: `The character answers this at level ${level}.` };
    const opens = group.alternatives.find(alternative => alternative.id === picked.key)?.level;
    if (opens !== undefined && opens > (classLevel ?? total)) return { at, field: "selections.0.key", message: `The character can choose this from level ${opens}.` };
    if (pcHeldElsewhere(option, group.id, selected).has(picked.key)) return { at, field: "selections.0.key", message: "Another choice of this option already has this answer." };
  }
  return undefined;
}

const textParagraphs = (value: string): string[] => value.split(/\n\s*\n/).map(text => text.trim()).filter(text => text.length > 0);

const TRAINING_CHOICES: readonly PcCatalogChoice["kind"][] = ["skill", "expertise", "proficiency"];

/**
 * Why typed answers cannot be a fallback's training (design §2, 02-R12): more than it grants, or one that is not a real
 * value of its destination. The same rule for a feature's answers and an origin's `choice.<key>.<text>` marks.
 */
function typedFallbackIssue(training: { kind: PcTrainingCategory; count: number }, texts: readonly string[]): { at?: number; message: string } | undefined {
  if (texts.length > training.count) return { message: `Choose at most ${training.count}.` };
  const at = texts.findIndex(text => !pcTypedFallback(training.kind, text, PC_LIMITS.label));
  if (at < 0) return undefined;
  return { at, message: training.kind === "skill" ? "Type a skill's name." : training.kind === "save" ? "Type an ability's name." : `Type the ${training.kind}'s name.` };
}

/**
 * The training a dropped answer's picks stood for (`pcTrainingMark`), from their keys: a typed one names its destination,
 * a plain one the destination the server recorded when it accepted the answer (`category`, 02-R15), else its choice's
 * (a skill, or a skill's Expertise). A typed pick's label counts too where it names something else (`pcPickLabelIdentity`). Lines the owner marked as not its own stand for nothing.
 */
function answerTraining(answer: PcFeatureChoice, definition: PcCatalogChoice | undefined, origin: PcOrigin): string[] {
  // A weapon mastery answer's `weapon:` picks never gave training (catalog-effects-gaps 06), even once the catalog has
  // removed its choice: the owner's `mastery.` mark says what it was (06-R1).
  if (isPcMasteryChoice(definition) || isPcMasteryAnswer(origin, answer.key)) return [];
  const prior = pcPriorTraining(origin);
  return answer.selections.flatMap(pick => {
    if (/^(resistances|immunities|conditionImmunities|vulnerabilities):/.test(pick.key)) return [];
    if ([...prior].some(mark => mark.endsWith(`:choice.${answer.key}.${pick.key}`))) return [];
    const typed = /^(skill|tool|language|weapon|armor|save):(.+)$/.exec(pick.key);
    const expertise = answer.rank === "expertise" || definition?.kind === "expertise";
    const category = answer.category ?? (definition ? pcLegacyChoiceCategory(definition) : expertise ? "skill" : undefined);
    const identity = typed ? pcTrainingIdentity(typed[1] as PcTrainingCategory, typed[2]) : category ? pcTrainingIdentity(category, pick.key) : undefined;
    if (!identity) return [];
    const labelled = pcPickLabelIdentity(pick);
    return expertise && (identity.startsWith("skill:") || identity.startsWith("tool:")) ? [`expertise.${identity}`]
      : [identity, ...labelled ? [labelled] : []];
  });
}

/** Whether a choice of the option is a substitute for one of its fixed grants (policy 1, 15). */
const isSubstitute = (option: PcCatalogOptionDetail, key: string) =>
  option.choices.some(choice => choice.key === key && choice.kind === "proficiency" && choice.substituteFor !== undefined);

/**
 * The first pick of the owner's substitute answers (`answers`, as merged) that names a value another substitute pick names
 * (15-R6). The stored picks (`taken`) count first, so the new or changed pick is the one refused; two stored picks that
 * share a value are not this save's to refuse.
 */
function sharedSubstitute(option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[], taken: readonly PcFeatureChoice[]): { key: string; at: number } | undefined {
  const picks = answers.flatMap(answer => {
    const definition = option.choices.find(choice => choice.key === answer.key);
    if (definition?.kind !== "proficiency" || definition.substituteFor === undefined) return [];
    return answer.selections.flatMap((pick, at) => {
      const value = definition.values.find(entry => entry.value === pick.key);
      const typed = value && pcTypedTraining(value);
      const kept = taken.some(old => old.key === answer.key && old.selections.some(held => held.key === pick.key));
      return typed ? [{ key: answer.key, at, identity: pcTrainingIdentity(typed.category, typed.key), kept }] : [];
    });
  });
  const seen = new Set<string>();
  for (const pick of [...picks.filter(entry => entry.kept), ...picks.filter(entry => !entry.kept)]) {
    if (seen.has(pick.identity) && !pick.kept) return pick;
    seen.add(pick.identity);
  }
  return undefined;
}

/**
 * Some picks of a held answer, with the choice they are judged on. A weighted answer's distribution becomes the weights of
 * these picks, and the choice offers it while one of its own distributions has a place for each of them.
 */
function weightedPart(definition: PcCatalogChoice, answer: PcFeatureChoice): [PcCatalogChoice, PcFeatureChoice] {
  const weights = answer.selections.flatMap(pick => pick.weight ?? []);
  if (definition.kind !== "weightedAbility" || weights.length !== answer.selections.length) return [definition, answer];
  const holds = definition.distributions.some(distribution => {
    const free = [...distribution];
    return weights.every(weight => {
      const at = free.indexOf(weight);
      if (at >= 0) free.splice(at, 1);
      return at >= 0;
    });
  });
  return [{ ...definition, distributions: holds ? [weights] : [] }, { ...answer, distribution: weights }];
}

/** A compendium spell as a character acquires it, with its text. */
export function acquiredSpell({ spell, tags }: SpellWithTags): Omit<PcSpell, "id" | "availability"> {
  const components = [spell.comp_v ? "V" : "", spell.comp_s ? "S" : "", spell.comp_m ? (spell.material ? `M (${spell.material})` : "M") : ""];
  const cost = [spell.material_cost_cp ? `worth ${spell.material_cost_cp / 100} GP` : "", spell.material_consumed ? "consumed" : ""];
  const clip = (parts: string[]) => parts.filter(Boolean).join(", ").slice(0, PC_LIMITS.label);
  const materialCost = clip(cost);
  return {
    name: spell.name, source: spell.source, spellId: spell.id, level: spell.level, ...(spell.ritual ? { ritual: true } : {}),
    ...(spell.import_key && !spell.locally_edited ? { magic: {
      school: spell.school, castingUnit: spell.casting_unit,
      ...(spell.range_feet !== null ? { rangeFeet: spell.range_feet } : {}),
      damage: tags.filter(tag => tag.tag_type === "damage").map(tag => tag.tag),
      ...(tags.some(tag => tag.tag_type === "attack") && { attack: true as const }),
      ...(tags.some(tag => tag.tag_type === "save") && { save: true as const }),
      ...(tags.some(tag => tag.tag_type === "condition" && tag.tag.toLowerCase() === "charmed") && { charm: true as const }),
    } } : {}),
    details: {
      castingTime: spell.casting_time, range: spell.range_text, duration: spell.duration, components: clip(components),
      ...(spell.concentration ? { concentration: true } : {}), ...(materialCost ? { materialCost } : {}),
      paragraphs: textParagraphs(spell.description), ...(spell.higher_levels ? { higherLevels: textParagraphs(spell.higher_levels) } : {}),
    },
  };
}

/** Catalog payments belong to the accepted local spell copy. A normal build save can remove
 * that copy or edit its notes, but cannot move the grant, redirect its use or raise its capacity. */
function withStoredSpells(build: PcBuild, stored: PcBuild | null): PcBuild {
  const owned = new Set(stored && pcTrainingOwners(stored).flatMap(owner => pcSpellMarks(owner.origin).map(mark => mark.id)));
  const granted = new Map(stored?.spellSources.flatMap(source => source.spells.filter(spell => owned.has(spell.id))
    .map(spell => [spell.id, { source, spell }] as const)));
  const allowances = new Map(stored?.pools.filter(pool => pool.id.startsWith(PC_SPELL_POOL)).map(pool => [pool.id, pool]));
  const spellSources = build.spellSources.map((source, index) => {
    const path = `build.spellSources.${index}`;
    const spells = source.spells.map((spell, at) => {
      const previous = granted.get(spell.id);
      if (!previous) {
        if (spell.binding) throw buildIssue(`${path}.spells.${at}.binding`, "Casting terms can only be assigned by a spell grant.");
        if (spell.castLevel !== undefined) throw buildIssue(`${path}.spells.${at}.castLevel`, "Casting terms can only be assigned by a spell grant.");
        if (spell.castTerms) throw buildIssue(`${path}.spells.${at}.castTerms`, "Casting terms can only be assigned by a spell grant.");
        if (spell.freeUsePoolId?.startsWith(PC_SPELL_POOL)) throw buildIssue(`${path}.spells.${at}.freeUsePoolId`, "This use belongs to another spell.");
        return spell;
      }
      const old = previous.source;
      if (old.id !== source.id || old.classId !== source.classId || old.featureId !== source.featureId
        || old.origin.catalogId !== source.origin.catalogId || spell.spellId !== previous.spell.spellId) {
        throw buildIssue(`${path}.spells.${at}`, "A granted spell must stay on its own source.");
      }
      // Replay even slotless and repeatable grants. Only explicit origin refresh can change their terms.
      const { note, attackOverride, dcOverride } = spell;
      return { ...previous.spell, note, attackOverride, dcOverride };
    });
    const held = stored?.spellSources.find(row => row.id === source.id);
    if (!held || !held.spells.some(spell => owned.has(spell.id))) return { ...source, spells };
    return { ...source, spells, ability: held.ability, ritualFromSpellbook: held.ritualFromSpellbook };
  });
  // Substitute in place so an unchanged save never moves an allowance past a later counter.
  const pools = build.pools.map(pool => {
    if (!pool.id.startsWith(PC_SPELL_POOL)) return pool;
    const held = allowances.get(pool.id);
    if (!held) throw buildIssue("build.pools", "This use is assigned by a spell grant.");
    allowances.delete(pool.id);
    return held;
  });
  // The final reconciliation retires omitted allowances only after their last grant goes.
  return { ...build, spellSources, pools: [...pools, ...allowances.values()] };
}

/** The targets picked more than once. */
const repeatedTargets = (selections: readonly PcFeatureChoiceSelection[]): Set<number> => new Set(selections.flatMap(({ catalogId }, at) =>
  catalogId !== undefined && selections.findIndex(other => other.catalogId === catalogId) !== at ? [catalogId] : []));

/** Linked picks get server-owned keys (`pick-<n>`), so a redacted pick never shows its target's ID. `taken`: keys not to give again. */
function withPickKeys(selections: PcFeatureChoiceSelection[], taken: readonly string[] = []): PcFeatureChoiceSelection[] {
  const used = new Set([...taken, ...selections.map(selection => selection.key).filter(key => key !== "")]);
  let next = 0;
  return selections.map(selection => {
    if (selection.key !== "") return selection;
    do next += 1; while (used.has(`pick-${next}`));
    used.add(`pick-${next}`);
    return { ...selection, key: `pick-${next}` };
  });
}

function withoutSourceText(feature: PcFeature): PcFeature {
  const next = { ...feature };
  delete next.sourceParagraphs;
  return next;
}

/**
 * A held catalog feature's text. The acquired text is server-owned: a save that marks its text as custom
 * (`sourceParagraphs`) keeps the acquired text beside it, and any other save gets the acquired text.
 */
function withFeatureText(feature: PcFeature, previous: PcFeature): PcFeature {
  const acquired = previous.sourceParagraphs ?? previous.paragraphs;
  return feature.sourceParagraphs && !pcIsAcquiredText(feature.paragraphs, acquired)
    ? { ...feature, sourceParagraphs: acquired }
    : { ...withoutSourceText(feature), paragraphs: acquired };
}

/**
 * A catalog class or subclass keeps the rules the server copied from its option, whatever the request
 * says; a newly linked one gets them through its acquire plan. A custom one keeps its typed rules.
 */
function withOwnedRules(entry: PcClass, previous: PcClass | undefined): PcClass {
  const block = (key: "spellcasting" | "subclassSpellcasting", origin: PcOrigin | undefined, before: PcOrigin | undefined) => {
    if (!origin) return undefined;
    if (origin.catalogId === undefined) return entry.rules?.[key];
    return before?.catalogId === origin.catalogId ? previous?.rules?.[key] : undefined;
  };
  const spellcasting = block("spellcasting", entry.origin, previous?.origin);
  const subclassSpellcasting = block("subclassSpellcasting", entry.subclass, previous?.subclass);
  // The class's own capabilities (Arcane Recovery, Unarmored Movement) follow the class block.
  const capability = <K extends "arcaneRecovery" | "unarmoredMovementByLevel">(key: K) => entry.origin.catalogId === undefined ? entry.rules?.[key]
    : previous?.origin.catalogId === entry.origin.catalogId ? previous.rules?.[key] : undefined;
  const arcaneRecovery = capability("arcaneRecovery");
  const unarmoredMovementByLevel = capability("unarmoredMovementByLevel");
  const ruled = entry.origin.catalogId === undefined ? entry.rules !== undefined
    : previous?.origin.catalogId === entry.origin.catalogId && previous.rules !== undefined;
  const next = { ...entry };
  delete next.rules;
  return ruled || subclassSpellcasting
    ? { ...next, rules: {
      ...(spellcasting ? { spellcasting } : {}), ...(subclassSpellcasting ? { subclassSpellcasting } : {}), ...(arcaneRecovery ? { arcaneRecovery } : {}),
      ...(unarmoredMovementByLevel ? { unarmoredMovementByLevel } : {}),
    } }
    : next;
}

/** Records a newly linked species' or lineage's walking speed when the character already has it. */
function withEqualWalkMark<T extends PcOrigin>(origin: T, detail: PcCatalogOptionDetail, entity: PcAcquireEntity | undefined): T {
  const walk = detail.metadata.speeds?.walk;
  if (walk === undefined || entity?.speeds.walk !== walk) return origin;
  const mark = `speed.walk.${walk}`;
  const kept = (origin.applied ?? []).filter(entry => !entry.startsWith("speed.walk."));
  return { ...origin, applied: [...kept, mark] };
}

/** A catalog pool's scaling comes from its option. A request can drop it, which makes the pool manual. */
function withOwnedScaling(pool: PcPoolDefinition, previous: PcPoolDefinition | undefined): PcPoolDefinition {
  const next = { ...pool };
  delete next.resourceKey;
  if (pool.source.catalogId === undefined) return next;
  delete next.scaling;
  const held = previous?.source.catalogId === pool.source.catalogId ? previous : undefined;
  return {
    ...next, ...(held?.resourceKey !== undefined ? { resourceKey: held.resourceKey } : {}),
    ...(pool.scaling && held?.scaling ? { scaling: held.scaling } : {}),
  };
}

/**
 * `custom` with an `aside.` mark on its background for each package pick the stored build owned and Another feat, turned
 * on by this save for the same background, displaced (17-R1–R3): the slot and the exact target, the only evidence a
 * later reset restores from (`BuildResolver.restoredPackageFeat`). A copy the player edited stays theirs and is no pick.
 * Only a copy `before` (the build the customization ran on) still held is displaced: one the save removed directly was
 * released (`withoutLostPackages`, 17-R5).
 */
function withAsidePicks(
  stored: PcBuild | null, before: PcBuild, custom: { build: PcBuild; entity: PcAcquireEntity },
): { build: PcBuild; entity: PcAcquireEntity } {
  const background = custom.build.background;
  if (background?.catalogId === undefined || stored?.background?.catalogId !== background.catalogId) return custom;
  if (background.custom?.feat === undefined || stored.background.custom?.feat !== undefined) return custom;
  const left = new Set(custom.build.features.map(feature => feature.id));
  const held = new Set(before.features.map(feature => feature.id));
  const marks = stored.features.flatMap(feature => feature.from?.ref === "background" && feature.source.catalogId !== undefined
    && held.has(feature.id) && !left.has(feature.id)
    ? [pcAsideMark(feature.from.choice, feature.source.catalogId)] : []);
  if (marks.length === 0) return custom;
  const applied = [...new Set([...background.applied ?? [], ...marks])];
  return { ...custom, build: { ...custom.build, background: { ...background, applied } } };
}

/**
 * Resolves new or changed catalog references in the requested campaign with player visibility
 * (also for GMs), saving the approved catalog text. An unchanged reference, choice or selection
 * keeps the snapshot stored with the character, so catalog edits and reimports never rewrite
 * acquired choices or text. A redacted stored link sent back unchanged keeps its stored link. An
 * unassignable option or spell (hidden, out of campaign, wrong kind, filtered out or missing) is a
 * 400 on its path.
 */
export class BuildResolver {
  private readonly cache = new Map<number, Promise<PcCatalogOptionDetail | null>>();
  private readonly owned = new Map<number, Promise<PcCatalogOptionDetail | null>>();
  private readonly records = new Map<PcCatalogOptionDetail, Promise<PcCatalogOptionDetail>>();
  private scope: LinkScope = { options: new Map(), spells: new Set() };
  /** Whether `scope` is the viewer's, read by a build save (`build`). */
  private scoped = false;
  /** The stored build of the save or command being resolved (`useStored`): which acquisitions are new. */
  private stored: PcBuild | null | undefined;
  private storedClaims: Promise<PcTrainingClaims | undefined> | undefined;
  /** Training this save's acquisitions applied (`pcTrainingMark`), and the owners they acquired into. */
  private readonly appliedTraining = new Set<string>();
  private readonly acquired = new Set<PcOriginRef>();
  /** The `known` picks judged new or changed in this save: their spell must outlive its reconciliation. */
  private readonly knownPicks: { owner: number; key: string; spellId: number; book?: PcClassId; path: string }[] = [];
  private readonly expandedPicks: { classId: PcClassId; level: number; picks: { spellId: number; path: string }[] }[] = [];
  /** One distribution per answer across all requests in this save, even when an earlier request created the feat. */
  private readonly awarded = new Map<PcOriginRef, Map<string, PcFeatureChoice>>();
  /** One alternative per owner's group across all requests in this save (14b-R4), by `<owner> <groupId>`. */
  private readonly branches = new Map<string, string>();
  /** One answer per owner's substitute slot across all requests in this save (15-R5), by `<owner> <choice key>`. */
  private readonly substitutes = new Map<string, PcFeatureChoice>();
  /** The granted spell lines this save asked for that the campaign cannot use, by owner: left out and marked (`leftOutMarks`). */
  private readonly skippedSpells = new Map<PcOriginRef, Set<string>>();
  /** Answers with a repeated option, by option and answer as sent: a later request of this save that sends the same one names the same picks. */
  private readonly repeats = new Map<string, PcFeatureChoice>();

  constructor(private readonly connection: PoolConnection, private readonly viewer: PcSheetViewer) {}

  option(optionId: number): Promise<PcCatalogOptionDetail | null> {
    let found = this.cache.get(optionId);
    if (!found) {
      found = findAssignablePcOption({ campaignId: this.viewer.campaignId, optionId }, this.connection);
      this.cache.set(optionId, found);
    }
    return found;
  }

  /**
   * The option with every choice its groups hold, hidden targets included (marked): which alternative a held pick
   * belongs to, when the campaign hides its target now (14b-R1). Read only for that, never sent to the viewer.
   */
  private branchDetail(option: PcCatalogOptionDetail): Promise<PcCatalogOptionDetail> {
    if (!option.metadata.groups?.length) return Promise.resolve(option);
    return this.ownedDetail(option.id).then(detail => detail ?? option);
  }

  /**
   * An option as the campaign holds it, hidden or not: the server's evidence for what a held copy of it applied, so
   * its removal gives back its points even when the campaign hides it now (14b-R12). Read only to reconcile an owner the
   * character holds, never to assign it, and never sent to the viewer.
   */
  ownedDetail(optionId: number): Promise<PcCatalogOptionDetail | null> {
    let found = this.owned.get(optionId);
    if (!found) {
      found = readPcCatalogOption({ campaignId: this.viewer.campaignId, optionId, includeHidden: true }, this.connection);
      this.owned.set(optionId, found);
    }
    return found;
  }

  /** The player's option with each target's printings as the server knows them. Nothing else of the hidden read. */
  private async withEveryPrinting(option: PcCatalogOptionDetail): Promise<PcCatalogOptionDetail> {
    if (!option.choices.some(choice => "options" in choice)) return option;
    const printings = new Map((await this.ownedDetail(option.id))?.choices.flatMap(choice => "options" in choice
      ? choice.options.flatMap(target => target.printings ? [[target.id, target.printings] as const] : []) : []));
    if (!printings.size) return option;
    return { ...option, choices: option.choices.map(choice => "options" in choice
      ? { ...choice, options: choice.options.map(target => printings.has(target.id) ? { ...target, printings: printings.get(target.id)! } : target) }
      : choice) };
  }

  /**
   * The option as a player reads it (`playerOptionRecord`), also for a GM: every text of it that a message says or the
   * sheet stores comes from here. A spell it does not name is said nowhere.
   */
  private said(option: PcCatalogOptionDetail): Promise<PcCatalogOptionDetail> {
    let found = this.records.get(option);
    if (!found) {
      found = playerOptionRecord(this.connection, this.viewer.campaignId, option);
      this.records.set(option, found);
    }
    return found;
  }

  /**
   * `state` without what the owner's displaced alternatives gave (`pcWithoutDisplacedBranches`), judged against the
   * option with its hidden targets: a switched package's answers and picks and a pick given anew. An explicit refresh
   * (`retarget`) also gives up a selected package's own pick whose target the option no longer names (14b-R1); an
   * acquisition gives up the other copies of each package pick it takes (`accepted`, Q54), and a save that takes none
   * keeps its acquired copy. Each removed copy gives back its points by its option's full detail (R12), less the save's
   * `decrease`.
   */
  async withoutDisplaced(
    state: { build: PcBuild; entity: PcAcquireEntity }, owner: PcOriginRef, option: PcCatalogOptionDetail,
    selections: readonly PcFeatureChoice[] = [], decrease?: PcScoreDecrease,
    { retarget = true, accepted }: { retarget?: boolean; accepted?: ReadonlyMap<string, ReadonlySet<number>> } = {},
  ): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    // Replacing a linked answer can displace a feature even outside a package.
    const refreshed = retarget && owner.startsWith("feature:");
    if (!option.metadata.groups?.length && !selections.length && !refreshed) return state;
    const full = refreshed ? await this.ownedDetail(option.id) ?? option : await this.branchDetail(option);
    const selected = pcSelectedBranches(full, selections, ownerFeature(state.build, owner)?.choices ?? pcOriginAt(state.build, owner)?.choices ?? []);
    const options = await this.pickDetails(state.build, pcDisplacedFeatures(state.build, owner, full, selected, selections, retarget, accepted));
    return pcWithoutDisplacedBranches(state, owner, full, selected, { answers: selections, options, decrease, full: retarget, accepted });
  }

  /**
   * `state` without the stored answers to questions no longer asked (`pcAskedAnswers`), and what they gave: one another
   * answer turns off, and a class feature's one above the level its class was lowered to from `before`.
   */
  async askedAnswers(before: PcBuild | null, state: { build: PcBuild; entity: PcAcquireEntity }): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    const lowered = new Map(state.build.classes.flatMap(entry => {
      const held = before?.classes.find(candidate => candidate.id === entry.id);
      return held && held.level > entry.level ? [[entry.id, entry.level] as const] : [];
    }));
    let changed = false;
    const asked = async <T extends { choices?: PcFeatureChoice[] }>(owner: T, catalogId: number | undefined, level?: number): Promise<T> => {
      if (catalogId === undefined || !owner.choices?.some(answer => isPcBranchChoice(answer.key))) return owner;
      const option = await this.ownedDetail(catalogId);
      const choices = option ? pcAskedAnswers(option, owner.choices, level) : owner.choices;
      if (choices === owner.choices) return owner;
      changed = true;
      return { ...owner, choices };
    };
    const build: PcBuild = { ...state.build, classes: [], features: [] };
    for (const entry of state.build.classes) {
      build.classes.push({
        ...entry, origin: await asked(entry.origin, entry.origin.catalogId),
        ...(entry.subclass ? { subclass: await asked(entry.subclass, entry.subclass.catalogId) } : {}),
      });
    }
    for (const feature of state.build.features) {
      build.features.push(await asked(feature, feature.source.catalogId, feature.classId && lowered.get(feature.classId)));
    }
    if (build.species) build.species = await asked(build.species, build.species.catalogId);
    if (build.background) build.background = await asked(build.background, build.background.catalogId);
    return changed ? pcReconcileTraits(state.build, { build, entity: state.entity }) : state;
  }

  /** `state` without the speeds of the picked features `before` held and it does not: dropped with the build itself, no acquisition releases them. */
  async releasedSpeeds(before: PcBuild | null, state: { build: PcBuild; entity: PcAcquireEntity }): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    const ids = before ? pcPickedSpeedOwnerIds(state.build, pcGoneFeatures(before, state.build)) : [];
    if (!before || ids.length === 0) return state;
    const read = await Promise.all(ids.map(id => this.ownedDetail(id)));
    const entity = pcReleasePickedSpeeds(before, state, new Map(read.flatMap(option => option ? [[option.id, option] as const] : [])));
    return entity === state.entity ? state : { ...state, entity };
  }

  /** The options of these features and of the ones held for their picks, hidden ones included: what they gave is released by them. */
  private async pickDetails(build: PcBuild, features: readonly PcFeature[]): Promise<Map<number, PcCatalogOptionDetail>> {
    const options = new Map<number, PcCatalogOptionDetail>();
    const gone = features.flatMap(feature => [feature, ...pcPickedFrom(build, feature.id).gone]);
    for (const id of [...gone.map(({ source }) => source.catalogId), ...pcPickedSpeedOwnerIds(build, gone), ...pcHeirOptionIds(build, features)]) {
      const detail = id === undefined ? null : await this.ownedDetail(id);
      if (detail) options.set(detail.id, detail);
    }
    return options;
  }

  /** Clearing an earlier choice reopens only answers that followed it. Leave independent answers
   * and hidden features alone. The ordinary lost-pick and package passes release their grants. */
  private async withoutClearedFollowers(stored: PcBuild, build: PcBuild): Promise<PcBuild> {
    for (const was of stored.features) {
      if (was.source.catalogId === undefined || !was.choices.length) continue;
      const now = build.features.find(feature => feature.id === was.id && feature.source.catalogId === was.source.catalogId);
      if (!now || !was.choices.some(old => !now.choices.some(answer => answer.key === old.key))) continue;
      const option = await this.option(was.source.catalogId);
      if (!option) continue;
      for (const follower of pcFollowers(option, build, now.classId)) {
        const detail = await this.option(follower.source.catalogId!);
        if (!detail) continue;
        const priorPicks = pcFollowedPicks(detail, stored, follower.classId);
        const picks = pcFollowedPicks(detail, build, follower.classId);
        const priorPackages = pcFollowedPackages(detail, stored, follower.classId);
        const packages = pcFollowedPackages(detail, build, follower.classId);
        const choices = follower.choices.filter(({ key, selections }) => {
          const target = priorPicks.get(key);
          if (target) return picks.has(key) || target.id !== selections[0]?.catalogId;
          const alternative = priorPackages.get(key);
          return !alternative || packages.has(key) || alternative.key !== selections[0]?.key;
        });
        if (choices.length !== follower.choices.length) {
          build = { ...build, features: build.features.map(feature => feature === follower ? { ...feature, choices } : feature) };
        }
      }
    }
    return build;
  }

  /** The options, hidden targets included, of the features whose package question `build` answers otherwise than `stored`. */
  private async repackaged(stored: PcBuild, build: PcBuild): Promise<Map<number, PcCatalogOptionDetail>> {
    const options = new Map<number, PcCatalogOptionDetail>();
    const packages = (feature: PcFeature) => feature.choices.filter(answer => isPcBranchChoice(answer.key));
    for (const was of stored.features) {
      const now = build.features.find(feature => feature.id === was.id);
      if (was.source.catalogId === undefined || !now || sameJson(packages(was), packages(now))) continue;
      const detail = await this.ownedDetail(was.source.catalogId);
      if (detail) options.set(detail.id, detail);
    }
    return options;
  }

  /** `state`, a refresh of `stored`, without the features held for the class feature picks it dropped, and the points they gave. */
  async withoutLostFeaturePicks(stored: PcBuild, state: { build: PcBuild; entity: PcAcquireEntity }): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    const lost = pcLostFeaturePicks(stored, state.build);
    return lost.length ? pcReconcileTraits(state.build, pcWithoutPickedFeatures(state, lost, await this.pickDetails(state.build, lost))) : state;
  }

  async require(optionId: number, path: string, kinds?: readonly PcCatalogKind[]): Promise<PcCatalogOptionDetail> {
    const detail = await this.option(optionId);
    if (!detail || (kinds && !kinds.includes(detail.kind))) throw buildIssue(path, "The option is not available.");
    return detail;
  }

  /** The classes whose subclasses the class also offers. */
  private async lenders(classOptionId: number): Promise<number[]> {
    return pcSubclassLenders((await this.ownedDetail(classOptionId))?.references);
  }

  /** Whether this viewer's sheet leaves out a held link to the option. */
  isHidden(optionId: number): boolean {
    return this.scoped && !this.scope.options.has(optionId);
  }

  /** The stored origin when the request repeats its redacted form (same text, link out of scope). */
  private restore(origin: PcOrigin, previous: PcOrigin | undefined): PcOrigin {
    return origin.catalogId === undefined && previous?.catalogId !== undefined && !this.scope.options.has(previous.catalogId)
      && pcSameOriginText(origin, previous) ? previous : origin;
  }

  /**
   * A stored linked selection, only where the request repeats exactly the redacted form this viewer
   * reads (same key, label, paragraphs and weight; the out-of-scope link removed). Any other
   * selection is a new or changed pick and is validated as one: a changed label without a link is
   * refused, never replaced by the stored pick.
   */
  private restoreChoices(choices: PcFeatureChoice[], previous: PcFeatureChoice[] | undefined): PcFeatureChoice[] {
    return choices.map(choice => {
      const stored = previous?.find(entry => entry.key === choice.key);
      if (!stored) return choice;
      return {
        ...choice,
        selections: choice.selections.map(selection => linked(selection)
          ? selection
          : stored.selections.find(entry => entry.key === selection.key && linked(entry)
            && sameJson(redactSelection(entry, this.scope), selection)) ?? selection),
      };
    });
  }

  async origin(origin: PcOrigin, previous: PcOrigin | undefined, path: string, kinds?: readonly PcCatalogKind[]): Promise<PcOrigin> {
    const requested = this.restore(origin, previous);
    // A background's custom parts are the player's, as sent (`validatePcBuild` checks them, `backgroundCustom` applies them).
    const custom = (resolved: PcOrigin): PcOrigin => {
      const next = { ...resolved };
      delete next.custom;
      return origin.custom ? { ...next, custom: origin.custom } : next;
    };
    if (requested.catalogId === undefined) return custom(typedOrigin(requested));
    // The marks the request carries (a typed answer of the origin's own `manual` choice, besides the
    // increases already applied) are kept; the rest of the origin is the stored or the option's. Training ownership
    // marks are server-owned (design §1, 02-R2): a request neither adds one nor drops a stored one; only the server
    // writes them, on acquisition and Undo.
    const stored = previous?.catalogId !== undefined && previous.catalogId === requested.catalogId ? previous.applied ?? [] : [];
    const kept = (resolved: PcOrigin): PcOrigin => {
      if (requested.applied === undefined) return custom(resolved);
      const own = [...new Set(requested.applied.filter(mark => !isPcOwnershipMark(mark)))];
      // Marks sent back unchanged keep the stored order, so an unchanged save writes nothing.
      const applied = sameJson(own, stored.filter(mark => !isPcOwnershipMark(mark))) ? stored
        : [...new Set([...own, ...stored.filter(isPcOwnershipMark)])];
      return custom({ ...resolved, applied });
    };
    if (previous?.catalogId === requested.catalogId) return kept(previous);
    const linked = originOf(await this.require(requested.catalogId, `${path}.catalogId`, kinds));
    return kept(linked);
  }

  /**
   * A class, subclass, species or background, which stores the answers to its choices (10-r7). They are server-owned: a
   * held link keeps the stored ones whatever the request says, and a newly linked one starts with none.
   */
  async buildOrigin(origin: PcBuildOrigin, previous: PcBuildOrigin | undefined, path: string, kinds: readonly PcCatalogKind[]): Promise<PcBuildOrigin> {
    const resolved = await this.origin(origin, previous, path, kinds);
    const { catalogId } = resolved;
    if (catalogId === undefined) return typedOrigin(resolved);
    const held = previous?.catalogId === catalogId ? previous : undefined;
    await this.typedMarks(resolved, held, path);
    // A newly linked one holds its option's attunement limit at once, request or not (15-R1).
    const detail = held ? null : await this.option(catalogId);
    return { ...detail ? pcWithOptionMarks(resolved, detail) : resolved, catalogId, choices: held?.catalogId !== undefined ? held.choices : [] };
  }

  /**
   * An origin's new typed answers (`choice.<key>.<text>` marks) to its option's typed fallbacks are checked as a
   * feature's answers are (02-R12): count and real values. A mark of any other choice stays a note.
   */
  private async typedMarks(origin: PcOrigin, held: PcOrigin | undefined, path: string): Promise<void> {
    const stored = new Set(held?.applied ?? []);
    const marks = origin.applied ?? [];
    if (origin.catalogId === undefined || !marks.some(mark => mark.startsWith("choice.") && !stored.has(mark))) return;
    const option = await this.option(origin.catalogId);
    for (const choice of option?.choices ?? []) {
      if (choice.kind !== "manual" || !choice.training) continue;
      const prefix = `choice.${choice.key}.`;
      const answered = marks.filter(mark => mark.startsWith(prefix));
      if (answered.every(mark => stored.has(mark))) continue;
      const wrong = typedFallbackIssue(choice.training, answered.map(mark => mark.slice(prefix.length)));
      if (wrong) throw buildIssue(`${path}.applied`, `${choice.label}: ${wrong.message}`);
    }
  }

  /**
   * The background's custom parts, applied once against the stored build (`applyPcBackgroundCustom`): before
   * the save's acquire lines, as the client's preview applies them. Their rule (+2/+1 or +1/+1/+1 on different
   * abilities, a feat of the build) is refused on its path.
   */
  async backgroundCustom(
    stored: PcBuild | null, state: { build: PcBuild; entity: PcAcquireEntity }, drafted: readonly PcFeatureChoice[] = [],
  ): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    const background = state.build.background;
    const custom = background?.custom;
    if (!custom && !stored?.background?.custom) return state;
    const wrong = custom?.abilities && pcCustomIncreaseIssue(custom.abilities);
    if (wrong) throw buildIssue("build.background.custom.abilities", wrong);
    if (custom?.feat !== undefined && !state.build.features.some(feature => feature.id === custom.feat && feature.category === "feat")) {
      throw buildIssue("build.background.custom.feat", "Change this feat at Origin: Background › Customize.");
    }
    const option = background?.catalogId !== undefined && custom ? await this.option(background.catalogId) : null;
    // The quotas follow the package the background selects (14b-R5): one this save's acquisition answers (`drafted`,
    // judged there), else the stored one.
    const packages = drafted.filter(answer => isPcBranchChoice(answer.key));
    const short = option && custom && pcCustomPartIssue(custom, stored?.background?.catalogId === option.id ? stored.background.custom : undefined, option,
      [...packages, ...background?.choices ?? []]);
    if (short) throw buildIssue(`build.background.custom.${short.part}`, short.message);
    // A skill or tool the build's other sources still give stays when a part goes (p4e-R3): they are read only then.
    const others = pcBackgroundCustomTakes(stored, state.build) ? await this.otherGrants(state.build) : NO_OTHER_GRANTS;
    const going = state.build.features.filter(feature => feature.category === "feat");
    const applied = applyPcBackgroundCustom(stored, state.build, state.entity, option ?? undefined, others, await this.heirOptions(state.build, going));
    return this.restoredPackageFeat(stored, withAsidePicks(stored, state.build, applied));
  }

  /**
   * A custom increase this save places or raises stops at 20, as the standard one does. `counted` is the score it is
   * judged against (`pcCountedScore`): the held one, moved only by what the request typed. One the background leaves at
   * or below that is left alone, above 20 too.
   */
  refuseCustomOverCap(stored: PcBuild | null, build: PcBuild, counted: (ability: PcAbility) => number, scores: PcAcquireEntity["abilityScores"]): void {
    const was = sameBackground(stored?.background, build.background) ? stored?.background?.custom?.abilities ?? [] : [];
    const over = build.background?.custom?.abilities?.some(({ ability, amount }) => scores[ability] > 20 && scores[ability] > counted(ability)
      && !was.some(entry => entry.ability === ability && entry.amount === amount));
    if (over) throw buildIssue("build.background.custom.abilities", "The increase cannot take a score above 20.");
  }

  /**
   * The same background giving up its Another feat (switched off, or Reset to standard) takes back here exactly the
   * package picks it set aside (13-F003, 17-R1–R3): each `aside.` mark the server wrote from the owned copy Another feat
   * displaced names its slot and target. The client's restore line is built from the player's catalog, which leaves out a
   * feat the campaign hides now, and it carries no explicit pick's answer. A pick is restored only while the package
   * that slot belongs to is still selected, its stored answer (if any) still names the target and the catalog still offers
   * that target there, read with every target as its removal is (14b-R12). A fixed grant, a retargeted slot or anything
   * without a mark is left to the normal visible acquisition. A restore line the save also sends finds the copy held, so
   * one is kept. The marks go once Another feat does. Nothing of the option reaches the viewer but the saved feature.
   */
  private async restoredPackageFeat(
    stored: PcBuild | null, state: { build: PcBuild; entity: PcAcquireEntity },
  ): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    const background = state.build.background;
    const catalogId = background?.catalogId;
    if (catalogId === undefined || stored?.background?.catalogId !== catalogId) return state;
    if (stored.background.custom?.feat === undefined || background?.custom?.feat !== undefined) return state;
    const aside = (background?.applied ?? []).flatMap(mark => pcAsideOf(mark) ?? []);
    if (aside.length === 0) return state;
    const applied = (background?.applied ?? []).filter(mark => !mark.startsWith(PC_ASIDE_MARK));
    const kept: PcBuildOrigin = { ...background!, applied };
    if (applied.length === 0) delete kept.applied;
    const cleared = { ...state, build: { ...state.build, background: kept } };
    const held = await this.ownedDetail(catalogId);
    if (!held) return cleared;
    // A pick whose target the campaign hides now is still the package's: its choice is read with every target.
    const whole: PcCatalogOptionDetail = { ...held, choices: held.choices.map(choice => "options" in choice
      ? { ...choice, options: choice.options.map(({ hidden: _hidden, ...target }) => target) } as PcCatalogChoice : choice) };
    const answers = kept.choices ?? [];
    const selected = pcSelectedBranches(whole, [], answers);
    const evidenced = new Map<string, PcCatalogChoice>();
    for (const { key, id } of aside) {
      const choice = whole.choices.find(entry => entry.key === key);
      if (!choice?.branch || selected.get(choice.branch.groupId) !== choice.branch.alternativeId) continue;
      // An explicit pick is still the stored answer of its slot; an automatic one (no answer) only a listed target.
      const answer = answers.find(entry => entry.key === key);
      if (answer ? !answer.selections.some(pick => pick.catalogId === id) : !("options" in choice)) continue;
      if ("options" in choice ? !choice.options.some(target => target.id === id) : choice.kind !== "feat" && choice.kind !== "optionalFeature") continue;
      evidenced.set(`${catalogId}:feature:choice.${key}.${id}`, choice);
    }
    if (evidenced.size === 0) return cleared;
    // The stored answers replay an explicit pick; an automatic one is the slot's only target.
    const context = { build: cleared.build, entity: cleared.entity, characterLevel: Math.max(1, pcTotalLevel(cleared.build)), selections: answers };
    const lines = resolveAcquirePlan(whole, context).lines.filter(line => evidenced.has(line.key) && line.apply?.kind === "feature" && !line.alreadyPresent);
    const options = new Map<number, PcCatalogOptionDetail>();
    for (const { key, apply } of lines) {
      const detail = apply?.kind === "feature" ? await this.ownedDetail(apply.optionId) : null;
      // A filtered slot still takes its target as the catalog stands, as a new pick of it would (`choice` above).
      const choice = evidenced.get(key);
      const fits = detail !== null && (!choice || "options" in choice || choice.kind !== "feat" && choice.kind !== "optionalFeature" || pcFitsFamily(choice, detail));
      if (detail && fits) options.set(detail.id, detail);
    }
    const restored = lines.filter(({ apply }) => apply?.kind === "feature" && options.has(apply.optionId));
    if (restored.length === 0) return cleared;
    return applyAcquireLines(whole, context, restored, {
      options, spells: new Map(), recordAwards: true, newId: prefix => `${prefix}-${randomUUID()}`, stored: this.stored,
    });
  }

  /** What the build's held sources other than its background give in skills and tools (`pcOtherGrants`). */
  private async otherGrants(build: PcBuild): Promise<PcOtherGrants> {
    const ids = pcOtherGrantIds(build);
    const read = await Promise.all(ids.map(async id => [id, await this.option(id)] as const));
    return pcOtherGrants(build, new Map(read.flatMap(([id, option]) => option ? [[id, option] as const] : [])));
  }

  /** The ordinary draft already carries its level picks on the class source. Only a replay
   * of this award's own local copy may name a spell already there. */
  private async checkBookPicks(
    option: PcCatalogOptionDetail, entry: PcClass, build: PcBuild, answers: PcFeatureChoice[], added: PcAcquireLine[], path: string,
  ) {
    const sources = pcClassSpellSources(build, entry);
    const [source] = sources;
    const held = this.stored && pcClassSpellSources(this.stored, entry)[0];
    const marks = pcSpellMarks(entry.subclass);
    const pages = [...held?.spells ?? [], ...source?.spells ?? []];
    const taken = new Set(pages.map(spell => spell.spellId));
    const additions = new Map<number, string>();
    for (const [index, answer] of answers.entries()) {
      if (!isPcBookChoice(pcChoiceDefinition(option, answer.key))) continue;
      for (const [at, pick] of answer.selections.entries()) {
        const field = `${path}.selections.${index}.selections.${at}.spellId`;
        if (pick.spellId !== undefined && pcBookChoiceOwns(marks, sources, answer.key, pick.spellId)) continue;
        if (sources.length > 1 || (held && source?.id !== held.id) || (source && source.origin.catalogId !== entry.origin.catalogId)) {
          throw buildIssue(field, "Choose spells on the class's own source.");
        }
        if (taken.has(pick.spellId)) throw buildIssue(field, "This spell is already in the book. Choose another.");
        if (!added.some(({ apply }) => apply?.kind === "spell" && apply.spell.choice === answer.key && apply.spell.spellId === pick.spellId)) {
          throw buildIssue(field, "Confirm the spellbook addition with its answer.");
        }
        taken.add(pick.spellId);
        if (pick.spellId !== undefined) additions.set(pick.spellId, field);
      }
    }
    const same = await repeatedPrinting(this.connection, this.viewer.campaignId,
      pages.filter(row => !row.binding && row.availability === "preparable").flatMap(row => row.spellId ?? []), [...additions.keys()]);
    if (same !== undefined) throw buildIssue(additions.get(same)!, "Another printing of this spell is already in the book.");
  }

  /**
   * Checks `filter.classList`: the spell must belong to the spell list of the class that owns this choice
   * (`option.id` for a class, or the owning class entry's `origin.catalogId`), never another class of a multiclass build.
   */
  private async onClassList(
    choice: Extract<PcCatalogChoice, { kind: "spell" }>, option: PcCatalogOptionDetail, found: SpellWithTags, entry?: PcClass,
  ): Promise<boolean> {
    if (!choice.filter.classList) return true;
    const list = option.kind === "class" ? option.id : entry?.origin.catalogId;
    if (!list) return false;
    return (await fetchListOptionIds(this.connection, { isGm: false, campaignId: this.viewer.campaignId }, { spellId: found.spell.id })).includes(list);
  }

  /**
   * The filter parts read from the character rather than the spell: `known` takes a spell the build holds on any
   * source, `ownList` one on the casting list of one of its classes, `inSpellbook` one in the book of `caster`, the class
   * the choice follows.
   */
  private async fitsCharacter(
    filter: Extract<PcCatalogChoice, { kind: "spell" }>["filter"], found: SpellWithTags, build: PcBuild, caster: PcClass | undefined,
  ): Promise<boolean> {
    if (filter.known && !build.spellSources.some(source => source.spells.some(spell => spell.spellId === found.spell.id))) return false;
    if (filter.inSpellbook && !pcSpellbookIds(build, caster).has(found.spell.id)) return false;
    if (!filter.ownList) return true;
    const lists = await fetchListOptionIds(this.connection, { isGm: false, campaignId: this.viewer.campaignId }, { spellId: found.spell.id });
    return pcCastingListIds(build).some(id => lists.includes(id));
  }

  /**
   * Refuses a new or changed `known` or `inSpellbook` pick whose spell the finished `build` no longer holds there: it was judged against the
   * submitted build, and the save's own reconciliation can remove that copy. An answer the save dropped is not judged.
   */
  refuseLostKnownPicks(build: PcBuild): void {
    const held = new Set(build.spellSources.flatMap(source => source.spells.map(spell => spell.spellId)));
    const owners = pcTrainingOwners(build);
    const holds = ({ spellId, book }: { spellId: number; book?: PcClassId }) => book === undefined ? held.has(spellId)
      : pcSpellbookIds(build, build.classes.find(entry => entry.id === book)).has(spellId);
    const lost = this.knownPicks.find(pick => !holds(pick) && owners.some(({ origin, selections }) =>
      origin.catalogId === pick.owner && selections.some(answer =>
        answer.key === pick.key && answer.selections.some(selection => selection.spellId === pick.spellId))));
    if (lost) throw buildIssue(lost.path, "The spell is not available.");
  }

  /**
   * One new or changed answer against the option's current choice definition. `owner`: the option the choice is
   * on, whose outright grants its progression picks cannot take again (`pcProgressionGrantIds`). `build`: the character
   * a new pick is judged against (`fitsCharacter`). A refresh gives none, so a saved pick is not judged on it again.
   * `classId`: the class the option's owner follows, where the save names it.
   */
  private async choice(
    definition: PcCatalogChoice, choice: PcFeatureChoice, stored: PcFeatureChoice | undefined, at: string, owner: PcCatalogOptionDetail,
    entry?: PcClass, build?: PcBuild, classId?: PcClassId, heldAnswer = false,
  ): Promise<PcFeatureChoice> {
    const issue = (path: string, message: string) => buildIssue(`${at}.${path}`, message);
    // A selection the character already holds keeps its acquired snapshot.
    const kept = (selection: PcFeatureChoiceSelection) => stored?.selections.find(entry => sameJson(entry, selection));
    // A group's question takes exactly one of the alternatives it offers now (14b).
    if (isPcBranchChoice(definition.key)) {
      const [selection, ...more] = choice.selections;
      if (!selection || more.length > 0 || choice.distribution !== undefined) throw issue("selections", "Choose one.");
      const value = "values" in definition ? definition.values.find(entry => entry.value === selection.key) : undefined;
      if (!value || linked(selection) || selection.weight !== undefined) throw issue("selections.0.key", "Not one of this choice's values.");
      return { key: choice.key, selections: [kept(selection) ?? { key: value.value, label: value.label }] };
    }
    if (definition.kind !== "weightedAbility" && choice.distribution !== undefined) {
      throw issue("distribution", "Only a weighted ability choice takes a distribution.");
    }
    const count = definition.kind === "manual" ? PC_LIMITS.entries
      : definition.kind === "weightedAbility" ? choice.distribution?.length ?? 0 : definition.count;
    if (definition.kind === "weightedAbility" ? !choice.distribution || count === 0 || choice.selections.length !== count : choice.selections.length > count) {
      throw issue("selections", definition.kind === "weightedAbility" ? `Choose ${count} different abilities.` : `Choose at most ${count}.`);
    }

    switch (definition.kind) {
      case "ability":
      case "skill":
      case "expertise":
      case "proficiency":
      case "weightedAbility": {
        const weights = definition.kind === "weightedAbility" ? choice.distribution : undefined;
        if (weights && definition.kind === "weightedAbility" && !definition.distributions.some(entry => sameJson(entry, weights))) {
          throw issue("distribution", "Not one of this choice's distributions.");
        }
        let untyped = false;
        const selections = choice.selections.map((selection, s): PcFeatureChoiceSelection => {
          const value = definition.values.find(entry => entry.value === selection.key);
          if (!value || linked(selection)) throw issue(`selections.${s}.key`, "Not one of this choice's values.");
          const weight = weights?.[s];
          if (selection.weight !== weight) {
            throw issue(`selections.${s}.weight`, weight === undefined ? "Only a weighted ability choice takes weights." : `Expected the weight ${weight}.`);
          }
          untyped ||= !pcTypedTraining(value) && !pcDefenseValue(value);
          return kept(selection) ?? { key: value.value, label: value.label, ...(weight !== undefined ? { weight } : {}) };
        });
        // An untyped skill or proficiency pick records the destination it is accepted into (02-R15); Expertise has its rank.
        const category = definition.kind === "ability" && definition.linkedSave ? "save"
          : untyped && (definition.kind === "skill" || definition.kind === "proficiency") ? pcLegacyChoiceCategory(definition) : undefined;
        return {
          key: choice.key, ...(weights ? { distribution: [...weights] } : {}),
          // An upgrading skill pick keeps its rank while it stays the same pick; the acquisition gives a new one its rank.
          ...(definition.kind === "expertise" || (definition.kind === "skill" && definition.upgrade && stored?.rank
            && selections.every(selection => stored.selections.some(entry => entry.key === selection.key))) ? { rank: "expertise" as const } : {}),
          ...(category ? { category } : {}), selections,
        };
      }
      case "spell": {
        const selections: PcFeatureChoiceSelection[] = [];
        for (const [s, selection] of choice.selections.entries()) {
          const held = kept(selection);
          if (held) {
            selections.push(held);
            continue;
          }
          const found = selection.spellId === undefined || selection.catalogId !== undefined || selection.weight !== undefined ? null
            : await fetchSpellById(this.connection, selection.spellId, { isGm: false, campaignId: this.viewer.campaignId });
          const caster = build && pcSpellbookClass(build, owner, classId);
          const ownerClass = entry ?? (build && classId ? build.classes.find(row => row.id === classId) : undefined);
          if (!found || !await this.spellFitsChoice(definition, found, heldAnswer)
            || !await this.onClassList(definition, owner, found, ownerClass)
            || (build && !await this.fitsCharacter(definition.filter, found, build, caster))) {
            throw issue(`selections.${s}.spellId`, "The spell is not available.");
          }
          if (isPcBookChoice(definition)) {
            const list = entry?.origin.catalogId;
            if (!entry || !list || entry.subclass?.catalogId !== owner.id || !owner.parent || !pcTakesSubclass(list, await this.lenders(list), owner.parent.id)
              || !pcBookRankFits(entry, definition, found.spell.level)
              || !(await fetchListOptionIds(this.connection, { isGm: false, campaignId: this.viewer.campaignId }, { spellId: found.spell.id })).includes(list)) {
              throw issue(`selections.${s}.spellId`, "The spell is not available for this class award.");
            }
          }
          // A spell the campaign cannot use is not the reason given, in no other printing either: the refusal would name it.
          if (pcSiblingNamedSpells(await this.said(owner), definition).has(found.spell.name.toLowerCase())) {
            throw issue(`selections.${s}.spellId`, `${owner.name} grants ${found.spell.name} in its other package: choose a different spell.`);
          }
          if (definition.branch?.groupId === "granted-cantrip" && entry && build
            && !stored?.selections.some(pick => pick.spellId === found.spell.id)) {
            // The Illusionist's extra cantrip must be different even when both editions are on the list.
            const known = pcClassSpellSources(build, entry).flatMap(source => source.spells
              .filter(spell => !spell.level).flatMap(spell => spell.spellId ?? []));
            if (known.includes(found.spell.id)
              || await repeatedPrinting(this.connection, this.viewer.campaignId, known, [found.spell.id]) !== undefined) {
              throw issue(`selections.${s}.spellId`, "Choose a different cantrip for this class.");
            }
          }
          if (build && (definition.filter.known || definition.filter.inSpellbook)) {
            const book = definition.filter.inSpellbook && caster?.id;
            this.knownPicks.push({ owner: owner.id, key: choice.key, spellId: found.spell.id, ...(book ? { book } : {}), path: `${at}.selections.${s}.spellId` });
          }
          selections.push({ key: "", label: found.spell.name, paragraphs: textParagraphs(found.spell.description), spellId: found.spell.id });
        }
        if (new Set(selections.map(selection => selection.spellId)).size !== selections.length) throw issue("selections", "A selection is repeated.");
        const retained = new Set(stored?.selections.map(pick => pick.spellId));
        const keptIds = selections.filter(pick => retained.has(pick.spellId)).flatMap(pick => pick.spellId ?? []);
        const addedIds = selections.filter(pick => !retained.has(pick.spellId)).flatMap(pick => pick.spellId ?? []);
        if (await repeatedPrinting(this.connection, this.viewer.campaignId, keptIds, addedIds) !== undefined) {
          throw issue("selections", "Choose only one printing of each spell.");
        }
        return { key: choice.key, selections: withPickKeys(selections) };
      }
      case "manual": {
        const at = choice.selections.findIndex(selection => linked(selection) || selection.weight !== undefined);
        if (at >= 0) throw issue(`selections.${at}`, "A manual choice takes text only.");
        // A typed fallback is training in its destination: as many answers as it grants, each a real value there.
        const wrong = definition.training && typedFallbackIssue(definition.training, choice.selections.map(selection => selection.label || selection.key));
        if (wrong) throw issue(wrong.at === undefined ? "selections" : `selections.${wrong.at}.label`, wrong.message);
        return { key: choice.key, selections: choice.selections };
      }
      default: {
        if (!LINKED_CHOICES.includes(definition.kind)) throw issue("key", "Unsupported choice.");
        // A save adds two new copies of a repeatable option in two requests with the same answer: it is resolved once.
        const sent = `${owner.id} ${JSON.stringify(choice)}`;
        const resolved = this.repeats.get(sent);
        if (resolved) return resolved;
        const granted = pcProgressionGrantIds(owner, definition);
        const selections: PcFeatureChoiceSelection[] = [];
        for (const [s, selection] of choice.selections.entries()) {
          const held = kept(selection);
          if (held) {
            selections.push(held);
            continue;
          }
          const picked = selection.catalogId === undefined || selection.spellId !== undefined || selection.weight !== undefined ? null
            : await this.option(selection.catalogId);
          const fits = picked !== null && ("options" in definition
            ? definition.options.some(option => option.id === picked.id)
            : (definition.kind === "feat" || definition.kind === "optionalFeature") && pcFitsFamily(definition, picked));
          if (!picked || !fits) throw issue(`selections.${s}.catalogId`, "The option is not available.");
          if (granted.has(picked.id)) throw issue(`selections.${s}.catalogId`, `${owner.name} grants ${picked.name} already: choose another.`);
          selections.push({ key: "", label: picked.name, paragraphs: sectionParagraphs(picked), catalogId: picked.id });
        }
        const repeated = repeatedTargets(selections);
        for (const id of repeated) {
          const copies = selections.filter(selection => selection.catalogId === id);
          if (copies.some(copy => copy.key === "") && !(await this.option(id))?.metadata.repeatable) throw issue("selections", "A selection is repeated.");
        }
        // The key of a copy given up is not given to a new one: the feature held for it goes.
        const held = repeatedTargets(stored?.selections ?? []);
        const answer = { key: choice.key, selections: withPickKeys(selections, stored?.selections.flatMap(({ key, catalogId }) => held.has(catalogId!) ? [key] : [])) };
        if (repeated.size || held.size) this.repeats.set(sent, answer);
        return answer;
      }
    }
  }

  private async choices(
    detail: PcCatalogOptionDetail, choices: PcFeatureChoice[], stored: PcFeatureChoice[], path: string, build: PcBuild, entry?: PcClass, classId = entry?.id, whole = false,
  ): Promise<PcFeatureChoice[]> {
    const resolved: PcFeatureChoice[] = [];
    for (const [index, choice] of choices.entries()) {
      const at = `${path}.${index}`;
      if (resolved.some(entry => entry.key === choice.key)) throw buildIssue(`${at}.key`, "Unknown or repeated choice.");
      const previous = stored.find(entry => entry.key === choice.key);
      // An unchanged answer stays as acquired, even if a reimport changed or removed its definition.
      if (previous && sameJson(previous, choice)) {
        resolved.push(previous);
        continue;
      }
      // With the answers this request gives: one of them can turn a question back on (`unless`). `whole`: they are the
      // owner's whole list (Edit choices), so a stored answer left out turns nothing off. The stored answer to this question
      // counts all the same: a replacement taken before it was hidden can still be given up for the printed side.
      const definition = pcChoiceDefinition(isPcBranchChoice(choice.key) ? await this.said(detail) : detail, choice.key, [...choices, ...whole ? previous ? [previous] : [] : stored]);
      if (!definition) throw buildIssue(`${at}.key`, "Unknown or repeated choice.");
      const keys = choice.selections.map(selection => selection.key);
      if (new Set(keys).size !== keys.length) throw buildIssue(`${at}.selections`, "A selection is repeated.");
      const offered = pcLanguageChoice(definition, detail, { build, classId, persisted: stored }, entry ?? build.classes.find(row => row.id === classId));
      resolved.push(await this.choice(offered, choice, previous, at, detail, entry, build, classId));
    }
    return resolved;
  }

  /** A feature with the choice it was acquired for, which is server-owned: the stored one, never the request's. */
  async feature(
    feature: PcFeature, previous: PcFeature | undefined, path: string, build: PcBuild, entity?: PcAcquireEntity,
  ): Promise<PcFeature> {
    const resolved = await this.featureLinks(feature, previous, path, build, entity);
    const next = { ...resolved };
    delete next.from;
    // The pick it was acquired for stays only while it links the same option: one relinked is no longer that pick (14b-R8).
    return previous?.from && resolved.source.catalogId === previous.source.catalogId ? { ...next, from: previous.from } : next;
  }

  private async featureLinks(
    feature: PcFeature, previous: PcFeature | undefined, path: string, build: PcBuild, entity?: PcAcquireEntity,
  ): Promise<PcFeature> {
    const source = this.restore(feature.source, previous?.source);
    const choices = this.restoreChoices(feature.choices, previous?.choices);
    const catalogId = source.catalogId;
    if (catalogId === undefined) {
      const at = choices.findIndex(choice => choice.distribution !== undefined
        || choice.selections.some(selection => linked(selection) || selection.weight !== undefined));
      if (at >= 0) throw buildIssue(`${path}.choices.${at}`, "Only a catalog feature's choices link or weigh selections.");
      return { ...feature, source: typedOrigin(source), choices };
    }
    const sameSource = previous?.source.catalogId === catalogId;
    if (sameSource && sameJson(previous.choices, choices)) {
      return { ...withFeatureText(feature, previous), source: previous.source, choices: previous.choices };
    }
    // A new reference, or new choices on an existing one, needs the option to be assignable now.
    const detail = await this.require(catalogId, `${path}.source.catalogId`);
    const held = sameSource ? previous.choices : [];
    const resolved = await this.choices(detail, choices, held, `${path}.choices`, build, undefined, feature.classId, true);
    const refused = groupAnswerIssue(detail, resolved, held, Math.max(1, pcTotalLevel(build)), build.classes.find(entry => entry.id === feature.classId)?.level, true);
    if (refused) throw buildIssue(`${path}.choices.${refused.at}.${refused.field}`, refused.message);
    return sameSource
      ? { ...withFeatureText(feature, previous), source: previous.source, choices: resolved }
      : {
        ...withoutSourceText(feature),
        name: detail.name,
        // A direct Compendium add can have no acquire request of its own. The build's own species or background keeps its
        // effects itself, so an entry with its text takes none.
        source: pcLinksOwnOrigin(build, detail.id) ? originOf(detail) : pcWithFeatureMarks(detail.kind === "lineage" ? withEqualWalkMark(originOf(detail), detail, entity) : originOf(detail), detail),
        paragraphs: sectionParagraphs(detail),
        choices: resolved,
      };
  }

  /**
   * The choice a held pick is judged on. A pick the choice leaves out only for its printing stays: its source filter is not
   * asked, and a listed target of the same kind and name in another book stands for it. The list is read with its hidden
   * targets, as evidence only: they are never offered or named.
   */
  private async heldDefinition(definition: PcCatalogChoice, option: PcCatalogOptionDetail, picks: readonly PcFeatureChoiceSelection[]): Promise<PcCatalogChoice> {
    switch (definition.kind) {
      case "proficiency":
        return pcHeldLanguageChoice(definition, option, picks);
      case "feat":
      case "optionalFeature":
        return { ...definition, filter: { families: definition.filter.families } };
      case "spell": {
        const filter = { ...definition.filter };
        delete filter.sources;
        return { ...definition, filter };
      }
      case "lineage":
      case "variant":
      case "catalog": {
        const { options } = definition;
        const others = picks.flatMap(({ catalogId }) => catalogId === undefined || options.some(target => target.id === catalogId) ? [] : [catalogId]);
        if (others.length === 0) return definition;
        const full = (await this.ownedDetail(option.id))?.choices.find(entry => entry.key === definition.key);
        const named = full && "options" in full ? full.options : options;
        const reprinted: typeof options = [];
        for (const id of others) {
          const held = await this.option(id);
          if (held && named.some(target => target.kind === held.kind && target.source !== held.source
            && target.name.trim().toLowerCase() === held.name.trim().toLowerCase())) reprinted.push(held);
        }
        return { ...definition, options: [...options, ...reprinted] };
      }
      default:
        return definition;
    }
  }

  /**
   * The picks a choice offers only as another printing, as the import names them: a listed target's, or for a family
   * choice one that still fits the family (a 2024 style feat for the 2014 optional feature, and back). They stay.
   */
  private async reprintedPicks(
    definition: PcCatalogChoice, picks: readonly PcFeatureChoiceSelection[],
  ): Promise<Set<PcFeatureChoiceSelection>> {
    const reprinted = new Set<PcFeatureChoiceSelection>();
    for (const pick of picks) {
      const { catalogId } = pick;
      if (catalogId === undefined) continue;
      if ("options" in definition) {
        if (definition.options.every(target => target.id !== catalogId) && definition.options.some(target => target.printings?.includes(catalogId))) reprinted.add(pick);
      } else if (definition.kind === "feat" || definition.kind === "optionalFeature") {
        const family = { ...definition, filter: { families: definition.filter.families } };
        const held = await this.option(catalogId);
        if (!held || pcFitsFamily(family, held)) continue;
        for (const id of (await readPcPrintings(this.connection, [catalogId])).get(catalogId) ?? []) {
          const other = await this.option(id);
          if (other && pcFitsFamily(family, other)) reprinted.add(pick);
        }
      }
    }
    return reprinted;
  }

  /** The held feats an option reads, by ID: those this viewer's campaign shows, or with `owned` also the hidden ones. */
  async heldFeats(option: PcCatalogOptionDetail, build: PcBuild, owned = false): Promise<Map<number, PcCatalogOptionDetail>> {
    const options = new Map<number, PcCatalogOptionDetail>();
    for (const id of pcHeldFeatSources(option, build)) {
      const detail = owned ? await this.ownedDetail(id) : await this.option(id);
      if (detail) options.set(id, detail);
    }
    return options;
  }

  /**
   * The saved build with each feat's spell slot paying for the feats held now (C14-4-R2): one taken, changed or removed after
   * the feat counts from this save on. The table of one it replaced goes and the new one's comes, less the spells the
   * campaign does not have. Nothing changes while one of them cannot be read.
   */
  async slotFeats({ build, entity }: { build: PcBuild; entity: PcAcquireEntity }): Promise<PcBuild> {
    let next = build;
    for (const { ref, optionId } of pcSlotOwners(build)) {
      const option = await this.ownedDetail(optionId);
      if (!option) continue;
      const options = await this.heldFeats(option, next, true);
      const change = pcSlotTableChange(next, ref, option, options);
      if (!change) continue;
      const spells = new Map<string, Omit<PcSpell, "id" | "availability">>();
      for (const { key, apply } of change.lines) {
        const found = apply?.kind === "spell" ? await this.grantSpell(option, apply.spell) : null;
        if (found) spells.set(key, acquiredSpell(found));
      }
      next = pcWithSlotTable(change, entity, options, spells, prefix => `${prefix}-${randomUUID()}`);
    }
    return next;
  }

  /**
   * A refreshed feat that casts with another held feat's ability takes it where only one can be meant, so its spells keep
   * their numbers when the catalog replaces the question it asked before. An answer it holds stays.
   */
  async withFollowedAbility(option: PcCatalogOptionDetail, build: PcBuild, featureId: PcFeature["id"] | undefined, choices: PcFeatureChoice[]): Promise<PcFeatureChoice[]> {
    const question = option.choices.find(choice => choice.key === PC_INITIATE_ABILITY);
    if (question?.kind !== "ability") return choices;
    const held = choices.find(choice => choice.key === question.key)?.selections[0]?.key;
    const options = await this.heldFeats(option, build);
    const abilities = pcInitiateAbilities(option, { build, options, featureId, selections: choices, characterLevel: 1 });
    // An answer the followed feats still allow stays; with several allowed, the player chooses.
    const value = abilities?.size === 1 && (held === undefined || !abilities.has(held))
      ? question.values.find(entry => abilities.has(entry.value)) : undefined;
    return value
      ? [...choices.filter(choice => choice.key !== question.key), { key: question.key, selections: [{ key: value.value, label: value.label }] }]
      : choices;
  }

  /**
   * A held owner's answers against the option as it is now (design §1). The picks of an answer are judged one by one,
   * whatever its kind: the ones that still fit stay, in order and within the count, and only the others go and are
   * reported, which reopens their slots (02-R16). A pick left out only for its printing fits (`heldDefinition`), and one
   * the campaign hides at the moment cannot be judged, so both stay. `dropped`: each answer's picks that went.
   */
  async fitChoices(
    detail: PcCatalogOptionDetail, stored: PcFeatureChoice[], entry?: PcClass,
  ): Promise<{ choices: PcFeatureChoice[]; issues: PcFieldIssue[]; dropped: PcFeatureChoice[] }> {
    const choices: PcFeatureChoice[] = [];
    const issues: PcFieldIssue[] = [];
    const dropped: PcFeatureChoice[] = [];
    for (const choice of stored) {
      // A package answer stays while its alternative does, even when the campaign hides that package's targets now (14b-R1).
      if (isPcBranchChoice(choice.key)) {
        const group = (await this.said(await this.branchDetail(detail))).metadata.groups?.find(entry => `branch.${entry.id}` === choice.key);
        const picked = group?.alternatives.find(alternative => alternative.id === choice.selections[0]?.key);
        if (picked) {
          // A label stored while the package's spell was not to be named is the option's own again once it can be.
          choices.push(choice.selections[0].label === PC_NAMED_SPELL_LABEL && picked.label !== PC_NAMED_SPELL_LABEL
            ? { ...choice, selections: [{ ...choice.selections[0], label: picked.label }] } : choice);
          continue;
        }
        // The specialization an earlier Build asked for has no effect, and Update keeps it as it was.
        if (!group && choice.key === OLD_SPECIALIZATION_CHOICE && (await readRangerPrintings(this.connection)).petSpecialization === detail.id) {
          choices.push(choice);
          continue;
        }
        dropped.push(choice);
        issues.push({ field: `choices.${choice.key}`, message: `${group?.label ?? "A choice"} no longer fits and was removed: ${choice.selections.map(selection => selection.label).join(", ") || "no selection"}.` });
        continue;
      }
      const judged: PcFeatureChoiceSelection[] = [];
      for (const selection of choice.selections) {
        const hidden = selection.catalogId !== undefined ? !await this.option(selection.catalogId)
          : selection.spellId !== undefined && !await this.spell(selection.spellId);
        if (!hidden) judged.push(selection);
      }
      const definition = pcChoiceDefinition(detail, choice.key);
      const branch = definition && pcChoiceBranch(detail, definition);
      const inactive = branch && pcSelectedBranches(detail, stored).get(branch.groupId) !== branch.alternativeId;
      const judge = definition && await this.heldDefinition(definition, detail, judged);
      const reprinted = definition ? await this.reprintedPicks(definition, judged) : new Set<PcFeatureChoiceSelection>();
      const fit = async (selections: PcFeatureChoiceSelection[]) => {
        try {
          const asked = selections.filter(selection => !reprinted.has(selection));
          await this.choice(...weightedPart(judge!, { ...choice, selections: asked }), undefined, choice.key, detail, entry, undefined, undefined, true);
          return true;
        } catch (error) {
          if (!(error instanceof ValidationError)) throw error;
          return false;
        }
      };
      // The picks that stay: all when the answer fits or cannot be judged, else the fitting ones.
      const hidden = judged.length < choice.selections.length;
      let keep: PcFeatureChoiceSelection[] | undefined;
      if (inactive || (definition?.kind === "spell" && definition.mode === "expanded")) keep = undefined;
      else if (!definition) keep = hidden ? choice.selections : undefined;
      else if ((judged.length === 0 && hidden) || await fit(judged)) keep = choice.selections;
      else {
        const kept: PcFeatureChoiceSelection[] = [];
        for (const selection of judged) if (await fit([...kept, selection])) kept.push(selection);
        if (kept.length > 0 || hidden) keep = choice.selections.filter(selection => !judged.includes(selection) || kept.includes(selection));
      }
      const gone = keep ? choice.selections.filter(selection => !keep.includes(selection)) : choice.selections;
      if (keep && gone.length === 0) {
        choices.push(choice);
        continue;
      }
      if (keep) choices.push(weightedPart(definition!, { ...choice, selections: keep })[1]);
      dropped.push({ ...choice, selections: gone });
      issues.push({
        field: `choices.${choice.key}`,
        message: `${(definition && pcChoiceDefinition(await this.said(detail), choice.key))?.label ?? "A choice"} no longer fits and was removed: ${gone.map(selection => selection.label).join(", ") || "no selection"}.`,
      });
    }
    return { choices, issues, dropped };
  }

  /** The original ordinary row can be held from a previous preparation or written by hand. A new
   * list preparation must still fit the current catalog. A book is its own source for preparation. */
  async checkLevelPreparations(build: PcBuild, classId: PcClassId, spellIds: number[]) {
    const entry = build.classes.find(candidate => candidate.id === classId);
    const listId = entry && pcCastingListIds({ classes: [entry] })[0];
    if (!entry || !listId) throw buildIssue("levelPreparation", "Choose spells for the class gaining this level.");
    if (classCasting(entry).book) return;
    const record = build.levels?.at(-1);
    const viewer = { isGm: false, campaignId: this.viewer.campaignId };
    for (const [index, spellId] of spellIds.entries()) {
      if (record?.spells.includes(spellId)) continue; // levelSpells already checks new acquisitions.
      const path = `levelPreparation.spellIds.${index}`;
      const spell = await this.spell(spellId);
      if (!spell || !spell.spell.level || spell.spell.level > classCasting(entry).maxSpellLevel) {
        throw buildIssue(path, "Choose a visible spell of a level this class can prepare.");
      }
      if (!(await fetchListOptionIds(this.connection, viewer, { spellId })).includes(listId)) {
        this.expandedPicks.push({ classId, level: entry.level, picks: [{ spellId, path }] });
      }
    }
  }

  /** Check only new picks. Losing an expansion leaves earlier class spells on their original source. */
  async refuseLostExpandedPicks(build: PcBuild): Promise<void> {
    const viewer = { isGm: false, campaignId: this.viewer.campaignId };
    for (const { classId, level, picks } of this.expandedPicks) {
      const entry = build.classes.find(row => row.id === classId);
      const listId = entry && pcCastingListIds({ classes: [entry] })[0];
      const ids = entry && listId
        ? await expandedSpellIds(this.connection, viewer, listId, pcSpellListOwners(build, { ...entry, level })) : [];
      const lost = picks.find(pick => !ids.includes(pick.spellId));
      if (lost) throw buildIssue(lost.path, "This spell is not available for this class level.");
    }
  }

  /** The rows these builds hold from picks of a spellbook (Spell Mastery): never a second copy of a spell written in it. */
  private async bookPickRows(builds: PcBuild[]): Promise<Set<PcSpellId>> {
    const ids = [...new Set(builds.flatMap(pcSpellPickOwnerIds))];
    const options = new Map(await Promise.all(ids.map(async id => [id, await this.ownedDetail(id)] as const)));
    return new Set(builds.flatMap(build => [...pcBookPickRows(build, id => options.get(id))]));
  }

  /** Resolve new class picks at the class level reached by that record, independently of feature copies. */
  async levelSpells(input: PcBuild, entity: PcAcquireEntity, prepared: readonly PcSpellId[]): Promise<PcBuild> {
    // The locked play state supplies existing preparations. Reserve new picks across records in this save too.
    const previous = this.stored;
    const occupied = new Set(previous ? mysticPreparations(previous, prepared) : prepared);
    let build = input;
    const known = new Set(previous?.spellSources.flatMap(source => source.spells.map(spell => spell.id)));
    const viewer = { isGm: false, campaignId: this.viewer.campaignId };
    let fromBook: Set<PcSpellId> | undefined;
    for (const entry of input.classes) {
      const { spellcasting, subclassSpellcasting } = entry.rules ?? {};
      const [listId] = pcCastingListIds({ classes: [entry] });
      const records = input.levels?.filter(row => row.classId === entry.id) ?? [];
      const old = previous?.levels?.filter(row => row.classId === entry.id) ?? [];
      const source = input.spellSources.find(row => row.classId === entry.id && !row.featureId);
      const held = previous?.spellSources.find(row => row.classId === entry.id && !row.featureId);
      const added = new Map<string, PcSpell>();
      const marks: string[] = [];
      const heldSpells = [...held?.spells ?? []];
      const place = pcSpellPlaces(input, entry);
      // What a known caster's class choices put on the source in this save: it takes its places at the award's level.
      const grantLevels = new Map([entry.origin, entry.subclass, ...input.features.filter(row => row.classId === entry.id).map(row => row.source)]
        .flatMap(origin => pcSpellMarks(origin).map(mark => [mark.id, mark.level] as const)));
      const awards = classCasting(entry).knowsSpells ? pcSpellMarks(entry.origin).filter(mark => mark.choice) : [];
      for (const [index, record] of records.entries()) {
        const path = `build.levels.${record.level - 1}.spells`;
        const earlier = old.find(row => row.level === record.level);
        if (earlier && listId) {
          if (!sameJson(earlier.spells, record.spells)) throw buildIssue(path, "A saved level cannot acquire new spells.");
          continue;
        }
        if (!record.spells.length) continue;
        if (!spellcasting && !subclassSpellcasting) {
          if (entry.origin.catalogId && (await this.option(entry.origin.catalogId))?.metadata.spellcasting) {
            throw buildIssue(path, "Acquire the class's casting rules first.");
          }
          continue;
        }
        if (!listId) continue; // A class written by hand keeps its manual list.
        if (!source || (held && source.id !== held.id) || (source.origin.catalogId !== entry.origin.catalogId && source.origin.catalogId !== listId)
          || input.spellSources.filter(row => row.classId === entry.id && !row.featureId).length !== 1) {
          throw buildIssue(path, "Choose spells on the class's own source.");
        }
        const level = index + 1;
        const picks: { spellId: number; path: string }[] = [];
        const casting = classCasting({ ...entry, level });
        const fixed = new Map(casting.fixed?.unlocks.filter(row => row.level === level).map(row => [row.spellLevel, row.count]));
        const taken = [...heldSpells, ...source.spells.filter(spell => !heldSpells.some(other => other.id === spell.id)
          && awards.some(mark => mark.id === spell.id && mark.level <= level))];
        let cantrips = (casting.cantripLimit ?? 0) - taken.filter(spell => place(spell) === "cantrip").length;
        const modifiers = Object.fromEntries(Object.entries(entity.abilityScores).map(([key, score]) => [key, scoreModifier(score)])) as Record<PcAbility, number>;
        // A subclass can start granting an earlier preparation at this very stop. Count only
        // the awards reached on this record, never a later stop in a multi-level save.
        const grants = casting.book || casting.knowsSpells ? [] : source.spells.filter(spell =>
          pcPreparationGrant(spell) && (grantLevels.get(spell.id) ?? 0) <= level);
        const covered = pcCoveredPreparations([...taken.filter(spell => !pcPreparationGrant(spell)), ...grants]);
        let ordinary = casting.book?.additions ?? (casting.preparedLimit(modifiers) ?? 0)
          - pcOccupiedSpellPlaces(casting, taken, place, occupied, covered);
        const pickRows = fromBook ??= await this.bookPickRows([input, ...previous ? [previous] : []]);
        const occupiedIds = taken.filter(spell => !pickRows.has(spell.id) && !spell.binding && spell.availability !== "alwaysPrepared"
          && (spell.level === 0 || casting.book || casting.knowsSpells || occupied.has(spell.id))).flatMap(spell => spell.spellId ?? []);
        occupiedIds.push(...grants.flatMap(spell => spell.spellId ?? []));
        const ordinaryIds: number[] = [];
        const copies = (spells: PcSpell[], spellId: number) => spells.filter(spell => spell.spellId === spellId && !pickRows.has(spell.id));
        for (const [at, spellId] of record.spells.entries()) {
          const invalid = () => buildIssue(`${path}.${at}`, "This spell is not available for this class level.");
          const [pick, ...duplicates] = copies(source.spells, spellId);
          if (!pick || duplicates.length || known.has(pick.id) || copies(heldSpells, spellId).length
            || pcTrainingOwners(input).some(owner => pcSpellMarks(owner.origin).some(mark => mark.id === pick.id))) throw invalid();
          const found = await this.spell(spellId);
          if (!found || found.spell.level !== pick.level) throw invalid();
          const rank = found.spell.level;
          const special = pick.availability === "alwaysPrepared" || pick.withSlot === false;
          if (!(await fetchListOptionIds(this.connection, viewer, { spellId })).includes(listId)) {
            if (special) throw invalid();
            picks.push({ spellId, path: `${path}.${at}` });
          }
          if (special) {
            const remaining = fixed.get(rank) ?? 0;
            if (!remaining || pick.availability !== "alwaysPrepared" || pick.withSlot !== false) throw invalid();
            fixed.set(rank, remaining - 1);
          } else if (rank === 0) {
            if (--cantrips < 0) throw invalid();
          } else if (--ordinary < 0 || rank > casting.maxSpellLevel || (casting.book && !casting.book.allowLowerLevels && rank < casting.maxSpellLevel)) {
            throw invalid();
          }
          const spell: PcSpell = {
            ...acquiredSpell(found), id: pick.id,
            availability: special ? "alwaysPrepared" : rank === 0 || (casting.knowsSpells && !casting.book) ? "learned" : "preparable",
            ...(casting.book && rank > 0 && !special ? { inSpellbook: true } : {}),
          };
          if (special) {
            const pool = pcSpellPool(`class:${entry.id}`, source.origin, spell, `fixed.${level}`)!;
            build = pcWithSpellPool(build, pool);
            spell.withSlot = false;
            spell.freeUsePoolId = pool.id;
          }
          if (!special) ordinaryIds.push(spellId);
          marks.push(pcSpellMark(spell.id, special ? "fixed" : "level", level, "classLevel"));
          added.set(spell.id, spell);
          heldSpells.push(spell);
          if (spell.availability === "preparable") occupied.add(spell.id);
        }
        const same = await repeatedPrinting(this.connection, this.viewer.campaignId, occupiedIds, ordinaryIds);
        if (same !== undefined) throw buildIssue(path, "Choose only one printing of each class spell.");
        if (picks.length) this.expandedPicks.push({ classId: entry.id, level, picks });
      }
      if (!source || !marks.length) continue;
      build = {
        ...build,
        classes: build.classes.map(row => row !== entry ? row : {
          ...entry, origin: { ...entry.origin, applied: [...entry.origin.applied ?? [], ...marks] },
        }),
        spellSources: build.spellSources.map(row => row !== source ? row : {
          ...source, ...(classCasting(entry).book ? { ritualFromSpellbook: true } : {}),
          spells: source.spells.map(spell => added.get(spell.id) ?? spell),
        }),
      };
    }
    return build;
  }

  async mysticChanges(build: PcBuild, requests: PcBuildSave["mysticReplacements"]) {
    const viewer = { isGm: false, campaignId: this.viewer.campaignId };
    return changeMysticSpells(this.stored, build, requests, async (spellId, listId) => {
      const found = await this.spell(spellId);
      if (found && (await fetchListOptionIds(this.connection, viewer, { spellId })).includes(listId)) return acquiredSpell(found);
    });
  }

  private spell(id: number): Promise<SpellWithTags | null> {
    return fetchSpellById(this.connection, id, { isGm: false, campaignId: this.viewer.campaignId });
  }

  /**
   * Whether `found` fits a spell choice. A held answer (`held = true`, e.g. on Update) keeps `startsAs` in any official
   * printing of the same name and level. A new pick uses the strict rule: exact book first, and XPHB only while the
   * exact PHB printing is not visible in this campaign.
   */
  private async spellFitsChoice(choice: Extract<PcCatalogChoice, { kind: "spell" }>, found: SpellWithTags, held = false): Promise<boolean> {
    if (held) return spellFitsChoice(choice, found, "held");
    if (spellFitsChoice(choice, found, "exact")) return true;
    if (!choice.startsAs || !spellFitsChoice(choice, found, "fallback")) return false;
    const lookup = await this.spellLookup([choice.startsAs]);
    const exact = resolveSpell(lookup, choice.startsAs);
    return !(exact && await this.spell(exact.id));
  }

  /** A refreshed owner's plan with its fitted answers, read against the current catalog; undefined when `ref` is no such owner. */
  private refreshedLines(state: { build: PcBuild; entity: PcAcquireEntity }, ref: PcOriginRef, option: PcCatalogOptionDetail): PcAcquireLine[] | undefined {
    const owner = pcTrainingOwners(state.build).find(entry => entry.ref === ref);
    if (!owner) return undefined;
    // Compare even a dormant parent grant to the new printing. Its lineage still suppresses
    // it in the real build, but clearing the lineage may restore that accepted grant.
    const species = state.build.species;
    const build = ref === "species" && species?.applied
      ? { ...state.build, species: { ...species, applied: species.applied.filter(mark => !mark.startsWith(PC_REPLACED_MARK)) } }
      : state.build;
    return resolveAcquirePlan(option, {
      build, entity: state.entity, ...owner, characterLevel: Math.max(1, pcTotalLevel(build)), answered: true,
    }).lines;
  }

  /** Judge only this refreshed owner's old claims against the fitted answers and current catalog. */
  refreshTraits(stored: PcBuild, state: { build: PcBuild; entity: PcAcquireEntity }, ref: PcOriginRef, option: PcCatalogOptionDetail) {
    const lines = this.refreshedLines(state, ref, option);
    return lines ? pcReconcileTraits(stored, state, { ref, lines }) : state;
  }

  private async spellLookup(refs: { name: string }[]) {
    return buildSpellLookup(await fetchSpellRefIndex(this.connection, [...new Set(refs.map(ref => ref.name))]));
  }

  private grantSpell(option: PcCatalogOptionDetail, spell: PcGrantSpell): Promise<SpellWithTags | null> {
    return findGrantSpell(this.connection, this.viewer.campaignId, option, spell);
  }

  /**
   * Links new sheet spells to the compendium spell they name, so they follow a rename. A held spell
   * keeps its link. A new link must name a spell this viewer can read.
   */
  private async linkSpells(sources: PcSpellSource[], stored: PcBuild | null): Promise<PcSpellSource[]> {
    const held = new Map(stored?.spellSources.flatMap(source => source.spells).map(spell => [spell.id, spell]));
    const heldIds = new Set([...held.values()].map(spell => spell.spellId));
    const viewer = { isGm: this.viewer.isGm, campaignId: this.viewer.campaignId };
    const isSame = (spell: PcSpell) => {
      const previous = held.get(spell.id);
      return previous !== undefined && previous.name === spell.name && previous.source === spell.source;
    };
    const unlinked = sources.flatMap(source => source.spells)
      .filter(spell => spell.spellId === undefined && spell.source !== undefined && !isSame(spell));
    const lookup = unlinked.length ? await this.spellLookup(unlinked) : undefined;
    const linkedSources: PcSpellSource[] = [];
    for (const [s, source] of sources.entries()) {
      const spells: PcSpell[] = [];
      for (const [index, spell] of source.spells.entries()) {
        let spellId = spell.spellId;
        if (spellId !== undefined) {
          if (!heldIds.has(spellId) && !await fetchSpellById(this.connection, spellId, viewer)) {
            throw buildIssue(`build.spellSources.${s}.spells.${index}.spellId`, "The spell is not available.");
          }
        } else if (isSame(spell)) spellId = held.get(spell.id)?.spellId;
        else if (spell.source !== undefined) {
          const match = lookup && resolveSpell(lookup, spell)?.id;
          if (match !== undefined && await fetchSpellById(this.connection, match, viewer)) spellId = match;
        }
        const linked = { ...spell, ...(spellId === undefined ? {} : { spellId }) };
        // A build edit cannot assign a school or turn a bonus action into a Mastery pick.
        const old = held.get(spell.id);
        delete linked.magic;
        if (old?.magic && old.spellId === spellId && old.level === spell.level && isSame(spell)) linked.magic = old.magic;
        spells.push(linked);
      }
      linkedSources.push({ ...source, spells });
    }
    return linkedSources;
  }

  /** The increases a species or lineage leaves to the background, with the entries the rule reads added to `options`. */
  private async ignoredIncreases(option: PcCatalogOptionDetail, build: PcBuild, owner: PcOriginRef | undefined, options: Map<number, PcCatalogOptionDetail>) {
    if (option.kind !== "species" && option.kind !== "lineage") return undefined;
    for (const id of pcOriginPackageIds(build)) {
      const detail = await this.ownedDetail(id);
      if (detail) options.set(id, detail);
    }
    return pcIgnoredIncreases(option, build, options, owner && pcOriginAt(build, owner)?.applied);
  }

  /**
   * Applies the confirmed lines of one option's acquire plan. The plan is resolved here from the option
   * a player of the campaign sees, so a request can only pick from what the option grants. A refused
   * key, option or owner is a 400 on its path.
   */
  async acquire(
    state: { build: PcBuild; entity: PcAcquireEntity }, request: PcAcquireRequest, path: string, movedLevel?: number, decrease?: PcScoreDecrease,
  ): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    const issue = (field: string, message: string) => buildIssue(path ? `${path}.${field}` : field, message);
    const { classId, featureId, keys } = request;
    // Every printing of a held feat counts as held, one the campaign hides too: it is not given a second time.
    const option = await this.withEveryPrinting(await this.require(request.optionId, path ? `${path}.optionId` : "originRef"));
    let { build } = state;
    const entry = build.classes.find(candidate => candidate.id === classId);
    if (classId !== undefined && !entry) throw issue("classId", "Unknown class.");
    if (request.classLevel !== undefined && (!entry || request.classLevel > entry.level)) {
      throw issue("classLevel", "The character has not reached this class level.");
    }
    const owner = pcAcquireOwner(option, { build, classId, featureId });
    // The subclass can take a class feature's place (WoW p. 35). A player who cannot see it still sends what the class
    // prints: that is left out, and nothing is said of the subclass.
    const subclass = entry?.subclass?.catalogId === undefined ? null : await this.ownedDetail(entry.subclass.catalogId);
    if (!owner && option.kind === "classFeature" && pcReplacesClassFeature(subclass ?? undefined, option)) return state;
    if (!owner && isPcOriginKind(option.kind)) {
      throw issue(option.kind === "class" || option.kind === "subclass" ? "classId" : "optionId", `The character does not have this ${option.kind}.`);
    }
    if (!owner && featureId !== undefined) throw issue("featureId", "The character does not have this feature.");
    const options = new Map<number, PcCatalogOptionDetail>();
    if (option.kind === "class" && subclass) options.set(subclass.id, subclass);
    const replacedKeys = new Set((option.kind === "class" ? option.references : [])
      .filter(({ option: target, level }) => pcReplacesClassFeature(subclass ?? undefined, { ...target, level: level ?? target.level }))
      .map(reference => `${option.id}:feature:${reference.option.id}`));
    // A species' increases give way to its background's by the real entries, a hidden one included. A client that could
    // not read them sends the increases it was offered: they are left out, and the rest is saved.
    const ignored = await this.ignoredIncreases(option, build, owner, options);
    if (ignored) {
      const asked = (answer: PcFeatureChoice) => !option.choices.some(choice => choice.key === answer.key && ignored.choice(choice));
      if (request.selections) request = { ...request, selections: request.selections.filter(asked) };
      build = { ...build, features: build.features.map(feature => `feature:${feature.id}` === owner && !feature.choices.every(asked)
        ? { ...feature, choices: feature.choices.filter(asked) } : feature) };
    }

    let selections: PcFeatureChoice[] | undefined;
    let entity = state.entity;
    if (request.selections) {
      const feature = build.features.find(candidate => `feature:${candidate.id}` === owner);
      const stored = feature?.choices ?? (isPcBuildOriginRef(owner) ? pcOriginAt(build, owner)?.choices : undefined) ?? [];
      // A stored pick sent back in the redacted form this viewer reads keeps its stored link.
      selections = await this.choices(option, this.restoreChoices(request.selections, stored), stored, path ? `${path}.selections` : "selections", build, entry, feature?.classId ?? classId);
      // An answer belongs to the package its group selects, as merged with the stored answers: a pick of another is refused (14b).
      const selected = pcSelectedBranches(option, selections, stored);
      const stray = selections.findIndex(answer => {
        const choice = option.choices.find(choice => choice.key === answer.key);
        const branch = choice && pcChoiceBranch(option, choice);
        return branch !== undefined && selected.get(branch.groupId) !== branch.alternativeId;
      });
      if (stray >= 0) {
        const at = request.selections.findIndex(answer => answer.key === selections![stray].key);
        throw issue(`selections.${at}.key`, "Choose this option's package first.");
      }
      // A question asked at a later level is not answered yet, and two questions with one list never take the same answer.
      const total = Math.max(1, build.classes.reduce((sum, candidate) => sum + candidate.level, 0));
      const refused = groupAnswerIssue(option, selections, stored, total, request.classLevel ?? entry?.level);
      if (refused) throw issue(`selections.${refused.at}.${refused.field}`, refused.message);
      // Two requests of one save may not select different alternatives of a group (14b-R4); the same one again is fine.
      for (const [groupId, alternativeId] of selected) {
        const answered = selections.some(answer => answer.key === `branch.${groupId}`);
        const earlier = owner && this.branches.get(`${owner} ${groupId}`);
        if (answered && earlier !== undefined && earlier !== alternativeId) {
          throw issue(`selections.${request.selections.findIndex(answer => answer.key === `branch.${groupId}`)}.key`, "Choose one package for this save.");
        }
        if (owner && answered) this.branches.set(`${owner} ${groupId}`, alternativeId);
      }
      const givenUp = owner ? pcGivenUpCopies(build, owner, selections) : [];
      if (givenUp.length > 0) ({ build, entity } = pcWithoutPickedFeatures({ build, entity }, givenUp, await this.pickDetails(build, givenUp), decrease));
      if (feature) {
        const answered = new Map([...feature.choices, ...selections].map(choice => [choice.key, choice]));
        selections = [...answered.values()];
        build = { ...build, features: build.features.map(candidate => candidate.id === feature.id ? { ...candidate, choices: [...answered.values()] } : candidate) };
        // A class feature's pick answered anew gives up the feature held for the old one, as an origin's does below, and a
        // package answered anew the counters of the one it leaves (the armor model's). A copy held from before the
        // question is taken as its pick.
        if (owner && (option.metadata.groups || option.choices.some(choice => pcAdoptsHeld(option, choice))
          || build.features.some(entry => entry.from?.ref === owner))) {
          ({ build, entity } = await this.withoutDisplaced({ build, entity }, owner, option, selections, decrease, { retarget: false }));
        }
      } else if (isPcBuildOriginRef(owner)) {
        // A class's, subclass's, species' or background's answers are stored on it, per choice key (10-r7). A package
        // switched gives up the answers and picks of the one it replaces, and a pick given anew its previous one, by the
        // removal rules, its points less the save's decrease (14b-R1, R2, Q39).
        ({ build, entity } = await this.withoutDisplaced({ build: pcWithOriginAnswers(build, owner, selections), entity }, owner, option, selections, decrease, { retarget: false }));
      }
    }

    // One answer per owner's substitute slot across the save (15-R5): a later request may repeat it, never change it.
    const sentSubstitutes = (request.selections ?? []).flatMap((sent, at) => {
      const answer = isSubstitute(option, sent.key) ? selections?.find(entry => entry.key === sent.key) : undefined;
      return answer ? [{ at, answer }] : [];
    });
    for (const { at, answer } of owner ? sentSubstitutes : []) {
      const earlier = this.substitutes.get(`${owner} ${answer.key}`);
      if (earlier && !sameJson(earlier.selections.map(pick => pick.key), answer.selections.map(pick => pick.key))) {
        throw issue(`selections.${at}.selections`, "Give one answer to this choice in a save.");
      }
    }

    const taken = this.takenAnswers(option, owner);
    const featureAt = owner?.startsWith("feature:") ? build.features.findIndex(candidate => `feature:${candidate.id}` === owner) : -1;
    const answers = featureAt >= 0 ? build.features[featureAt].choices : selections ?? [];
    // A feat its background granted takes only the packages that background's text leaves open; a held one stays.
    const background = option.kind === "feat" && option.metadata.groups ? build.background?.catalogId : undefined;
    const granter = background === undefined ? null : await this.option(background);
    if (granter) options.set(granter.id, granter);
    // A feat that follows another held one takes its list and its casting ability.
    for (const id of pcHeldFeatSources(option, build)) {
      const detail = await this.option(id);
      if (detail) options.set(id, detail);
    }
    const reading = { build, options, classId, featureId, selections, characterLevel: 1 };
    const packages = pcGrantedPackages(option, reading);
    const abilities = pcInitiateAbilities(option, reading);
    const followed = pcFollowedPicks(option, build, ownerFeature(build, owner)?.classId ?? classId);
    const packaged = pcFollowedPackages(option, build, ownerFeature(build, owner)?.classId ?? classId);
    const closed = answers.findIndex(answer => {
      const target = followed.get(answer.key);
      const picked = answer.selections[0]?.catalogId;
      if (target && picked !== undefined) return picked !== target.id && !taken.some(old => old.key === answer.key && old.selections[0]?.catalogId === picked);
      const given = answer.selections[0]?.key ?? "";
      const alternative = packaged.get(answer.key);
      const refused = isPcBranchChoice(answer.key) ? (packages && !packages.includes(given)) || (alternative && alternative.key !== given)
        : answer.key === PC_INITIATE_ABILITY && abilities && !abilities.has(given);
      return refused && !taken.some(old => old.key === answer.key && old.selections[0]?.key === given);
    });
    if (closed >= 0) {
      const sent = request.selections?.findIndex(answer => answer.key === answers[closed].key) ?? -1;
      throw sent >= 0 ? issue(`selections.${sent}.selections.0.key`, "Not one of this choice's values.") : issue("selections", "Not one of this choice's values.");
    }
    for (const answer of answers) {
      const at = request.selections?.findIndex(sent => sent.key === answer.key) ?? -1;
      const others = pcSameListPicks(option, answer.key, answers);
      const held = taken.find(old => old.key === answer.key)?.selections.map(pick => pick.spellId);
      const repeated = answer.selections.findIndex(({ spellId }) => spellId !== undefined && others.has(spellId) && !held?.includes(spellId));
      if (repeated >= 0) throw issue(at >= 0 ? `selections.${at}.selections.${repeated}.key` : "selections", "Another choice of this option already has this spell.");
    }
    const awards = answers.filter(answer => pcAbilityAward(option, answer.key));
    const previous = owner && this.awarded.get(owner);
    const changed = awards.filter(answer => {
      const earlier = previous?.get(answer.key);
      if (earlier && !sameJson(earlier, answer)) throw issue("selections", "Choose one distribution per award.");
      return !earlier && !taken.some(old => sameJson(old, answer));
    });
    if (owner && changed.length) {
      const replaced = taken.filter(old => changed.some(answer => old.key === answer.key));
      const origin = pcOriginAt(build, owner);
      if (origin && replaced.length) ({ build, entity } = pcReleaseAbilityAnswers({ build, entity }, owner, origin, option, replaced));
    }
    // A species plan reads the lineage picked or held, to leave out the grants it replaces (14b).
    for (const id of option.kind === "species" ? pcSpeciesLineageIds(option, build, selections) : []) {
      const detail = await this.option(id);
      if (detail) options.set(id, detail);
    }
    // A feat's or optional feature's family pick becomes a feature only when a player can see it and it still fits.
    for (const id of pcFamilyPickIds(option, answers)) {
      const detail = await this.option(id);
      if (detail) options.set(id, detail);
    }
    const held = await Promise.all(pcTrainingOwnerIds(build).map(async id => [id, await this.ownedDetail(id)] as const));
    const context: PcAcquireContext & { entity: PcAcquireEntity } = {
      build, entity, options, classId, classLevel: request.classLevel, featureId, selections,
      persisted: taken, taking: this.takes(option, owner), doubled: pcDoubledSkills(build, new Map(held.flatMap(([id, detail]) => detail ? [[id, detail] as const] : []))),
      characterLevel: Math.max(1, build.classes.reduce((sum, candidate) => sum + candidate.level, 0)),
    };
    const { lines } = resolveAcquirePlan(option, context);
    // Every new training pick must make a line (design §2, 02-R6): an answer sent with the request, or one a new or
    // changed feature carries itself. A feature's answers are judged as merged, whatever subset the request sends (an
    // empty or partial list, 02-R14). A pick the stored character already took for this option was judged then.
    const sentAt = state.build.features.findIndex(candidate => `feature:${candidate.id}` === owner);
    const carried = sentAt >= 0 ? state.build.features[sentAt].choices : [];
    const answerPath = (c: number, at: number) => {
      const sent = request.selections?.findIndex(choice => choice.key === answers[c].key) ?? -1;
      return sent >= 0 ? `${path ? `${path}.` : ""}selections.${sent}.selections.${at}.key`
        : `build.features.${sentAt}.choices.${carried.findIndex(choice => choice.key === answers[c].key)}.selections.${at}.key`;
    };
    this.refuseUnmade(option, answers, taken, lines, answerPath);
    // Two substitute slots never name one value, a kept pick included (15-R6): judged on the answers as merged.
    const merged = isPcBuildOriginRef(owner) ? pcOriginAt(build, owner)?.choices ?? [] : answers;
    const shared = sharedSubstitute(option, merged, taken);
    if (shared) {
      const sent = request.selections?.findIndex(choice => choice.key === shared.key) ?? -1;
      throw buildIssue(sent >= 0 ? `${path ? `${path}.` : ""}selections.${sent}.selections.${shared.at}.key`
        : `build.features.${sentAt}.choices.${carried.findIndex(choice => choice.key === shared.key)}.selections.${shared.at}.key`, "The character cannot take this value now.");
    }
    const confirmed = new Map<string, string>();
    for (const [index, key] of keys.entries()) {
      const line = lines.find(candidate => candidate.key === key);
      if (!line && ignored && key.startsWith(`${option.id}:abilityIncrease:`)) continue;
      if (!line && replacedKeys.has(key)) continue;
      if (!line) throw issue(`keys.${index}`, "The option does not grant this.");
      if (!line.apply && !line.alreadyPresent) {
        throw issue(`keys.${index}`, line.unticked === "class" ? "Choose the class this belongs to." : "Answer the choice first.");
      }
      confirmed.set(key, `keys.${index}`);
    }
    if (!owner && !isPcOriginKind(option.kind) && keys.length > 0 && !confirmed.has(`${option.id}:feature:${option.id}`)) {
      throw issue("keys", "Add the feature itself first.");
    }

    const added = lines.filter(line => confirmed.has(line.key) && !line.alreadyPresent);
    if (entry && selections && option.choices.some(isPcBookChoice)) {
      if (featureId) throw issue("featureId", "Choose the subclass on its class.");
      await this.checkBookPicks(option, entry, build, selections, added, path);
    }
    if (added.some(line => line.kind === "spell" || line.kind === "spellSource")) {
      const feature = build.features.find(candidate => `feature:${candidate.id}` === owner);
      if (feature?.classId && classId && feature.classId !== classId) throw issue("classId", "Choose the feature's owning class.");
      const caster = build.classes.find(candidate => candidate.id === (feature?.classId ?? classId));
      const casterId = caster?.origin.catalogId;
      const lenders = (option.kind === "subclass" || option.kind === "classFeature") && casterId !== undefined ? await this.lenders(casterId) : [];
      const printed = option.kind === "subclassFeature" ? await readRangerPrintings(this.connection) : undefined;
      const misty = printed && (option.id === printed.misty || option.id === printed.revisedMisty);
      const selected = misty && caster?.subclass?.catalogId ? await this.option(caster.subclass.catalogId)
        : option.kind === "subclass" ? option : undefined;
      // A pre-existing Demon Hunter loan progresses only on the very same locked class and subclass.
      if (selected?.parent && caster && casterId && selected.parent.id !== casterId
        && holdsDemonHunter(caster, await this.ownedDetail(casterId))
        && !this.stored?.classes.some(prior => prior.id === caster.id && prior.origin.catalogId === casterId
          && prior.subclass?.catalogId === selected.id)) {
        throw issue("classId", "This spell grant belongs to another class.");
      }
      if (misty) {
        if (!caster || !casterId || !selected || !mistyWandererGrant(printed, caster, await this.ownedDetail(casterId),
          selected, option, request.classLevel)) {
          throw issue("classId", "This spell grant belongs to another class.");
        }
      } else if (CLASS_OPTION_KINDS.includes(option.kind) && option.parent && caster
        && !(casterId !== undefined && pcTakesSubclass(casterId, lenders, option.parent.id)) && option.parent.id !== caster.subclass?.catalogId
        && !(option.kind === "subclassFeature" && caster.subclass?.catalogId !== undefined && await pcLendsFeature(
          await this.ownedDetail(caster.subclass.catalogId), option.id, Math.min(caster.level, request.classLevel ?? caster.level), id => this.ownedDetail(id)))) {
        throw issue("classId", "This spell grant belongs to another class.");
      }
    }
    // Taking a package pick's target replaces the owner's other copies of that pick, by the accepted line and its
    // choice, whether or not the request repeats the answer (Q54).
    const accepted = owner ? this.acceptedPicks(option, lines, added) : new Map<string, Set<number>>();
    if (owner && accepted.size > 0) {
      ({ build: context.build, entity: context.entity } = await this.withoutDisplaced(
        { build: context.build, entity: context.entity }, owner, option, selections ?? [], decrease, { retarget: false, accepted },
      ));
    }
    const wrong = pcAbilityIssue(option, changed, lines, new Set(keys), context.entity.abilityScores);
    if (wrong) throw issue("keys", wrong.message);
    const spells = new Map<string, Omit<PcSpell, "id" | "availability">>();
    const skipped: string[] = [];
    for (const { key, apply } of added) {
      const at = confirmed.get(key)!;
      if (apply?.kind === "feature") options.set(apply.optionId, await this.require(apply.optionId, path ? `${path}.${at}` : at));
      if (apply?.kind === "spell") {
        const { spell } = apply;
        const found = await this.grantSpell(option, spell);
        // The client cannot tell that a spell the option grants outright is hidden, outside the campaign or missing: it is
        // left out and nothing says so. A spell the player picks was offered to them, so another one is refused.
        if (!found && spell.choice === undefined) {
          skipped.push(spellLine(key, spell));
          continue;
        }
        const choice = option.choices.find(choice => choice.key === spell.choice);
        const heldPick = spell.choice !== undefined && spell.spellId !== undefined
          && taken.some(answer => answer.key === spell.choice && answer.selections.some(pick => pick.spellId === spell.spellId));
        const ownerClassId = ownerFeature(context.build, owner)?.classId ?? classId;
        const ownerClass = ownerClassId !== undefined ? context.build.classes.find(row => row.id === ownerClassId) : undefined;
        if (!found || (choice?.kind === "spell" && (!await this.spellFitsChoice(choice, found, heldPick)
          || !await this.onClassList(choice, option, found, ownerClass)
          || !await this.fitsCharacter(choice.filter, found, context.build, pcSpellbookClass(context.build, option, ownerClassId))
          || pcSiblingNamedSpells(await this.said(option), choice).has(found.spell.name.toLowerCase())))) {
          throw issue(at, "The spell is not available.");
        }
        spells.set(key, acquiredSpell(found));
      }
    }
    // The lines this acquisition decides that its owner does not own: held as the character's own, or declined (`prior.`).
    const decided = this.decided(option, owner, classId, taken);
    const claimed = await this.claimed();
    const prior = [...pcUnownedLines(lines, new Set(added.map(line => line.key)), decided, claimed), ...await this.typedSpeeds(lines, context.build, option, decided)];
    // A move can grant a feature on an earlier record. Eligibility still uses the full character level.
    const applied = applyAcquireLines(option, movedLevel ? { ...context, characterLevel: movedLevel } : context,
      added.filter(line => line.apply?.kind !== "spell" || spells.has(line.key)), { options, spells, recordAwards: true, newId: prefix => `${prefix}-${randomUUID()}`, stored: this.stored }, prior);
    // A held value this acquisition now owns again (a reopened pick taken anew) is its line's, not a `claim.` mark's (Q39).
    const reclaimed = lines.filter(line => line.alreadyPresent && pcTrainingMark(line.apply) !== undefined && decided(line) && !prior.includes(line));
    if (owner && reclaimed.length > 0) applied.build = pcWithOwnershipMarks(applied.build, owner, [], reclaimed);
    // A rank whose proficiency line was left out (or not held) is refused, not dropped (02-R6).
    const raised = added.find(({ apply }) => apply?.kind === "skill" && apply.rank === "expertise" && applied.build.skills[apply.skill]?.rank !== "expertise");
    if (raised) throw issue(confirmed.get(raised.key)!, "Choose a skill the character is proficient in.");
    const tool = added.find(({ apply }) => apply?.kind === "training" && apply.rank === "expertise"
      && !(applied.build.toolExpertise ?? []).some(name => pcTrainingIdentity("tool", name) === pcTrainingIdentity("tool", apply.value)));
    if (tool) throw issue(confirmed.get(tool.key)!, "Choose a tool the character is proficient with.");
    added.forEach(line => {
      const identity = pcTrainingMark(line.apply);
      if (identity !== undefined) this.appliedTraining.add(identity);
    });
    if (awards.length) {
      const ref = owner ?? pcAcquireOwner(option, { build: applied.build });
      if (ref) {
        const recorded = previous ?? new Map<string, PcFeatureChoice>();
        awards.forEach(answer => recorded.set(answer.key, answer));
        this.awarded.set(ref, recorded);
      }
    }
    if (owner) this.acquired.add(owner);
    // The feature this acquisition made of its own option is acquired. A feature it granted is settled after the save's
    // acquisitions unless a request of its own acquires it (15-R2): what the character held or declined is not its own.
    const before = new Set(build.features.map(feature => feature.id));
    const made = applied.build.features.filter(feature => !before.has(feature.id) && feature.source.catalogId === option.id);
    made.forEach(feature => this.acquired.add(`feature:${feature.id}`));
    const ref = owner ?? (made.length > 0 ? `feature:${made[0].id}` as const : undefined);
    if (ref) applied.build = pcWithUpgradeRanks(applied.build, ref, option, added);
    if (ref && skipped.length > 0) this.skippedSpells.set(ref, new Set([...this.skippedSpells.get(ref) ?? [], ...skipped]));
    if (ref) sentSubstitutes.forEach(({ answer }) => this.substitutes.set(`${ref} ${answer.key}`, answer));
    // A held fixed grant another owner gives is this owner's second claim: recorded for a later refresh (Q57).
    if (ref) applied.build = pcWithOwnMarks(pcWithShareMarks(applied.build, ref, option, reclaimed), ref, [...added, ...reclaimed]);
    // Its new mastery picks against every other one the character holds by now, this save's earlier ones included (design §5).
    if (ref) {
      await this.refuseMastery(applied.build, candidate => candidate === ref, ({ key, at }) => {
        const sent = request.selections?.findIndex(choice => choice.key === key) ?? -1;
        return sent >= 0 ? `${path ? `${path}.` : ""}selections.${sent}.selections.${at}.key` : undefined;
      });
    }
    return applied;
  }

  /**
   * Refuses the first new mastery pick of the owners `only` names that its award does not offer, that its owner has not
   * reached (a class's by its own class level, whatever the other classes add) or whose weapon kind another mastery pick
   * of the character holds (`pcMasteryIssue`, design §5). Every owner is read as the campaign holds it, hidden or not, so
   * a hidden owner's kind counts without being named. `at` gives the request path of a pick, else its build path is used.
   */
  private async refuseMastery(
    build: PcBuild, only: (ref: PcOriginRef) => boolean, at: (issue: { ref: PcOriginRef; key: string; at: number }) => string | undefined = () => undefined,
  ): Promise<void> {
    const issue = kenseiIssue(build, only) ?? pcMasteryIssue(build, await this.masteryOptions(build), this.stored, only);
    if (!issue) return;
    const { ref, key } = issue;
    const answers = (owner: PcBuildOrigin | undefined) => owner?.catalogId !== undefined ? owner.choices : [];
    const feature = build.features.findIndex(candidate => `feature:${candidate.id}` === ref);
    const entry = build.classes.findIndex(candidate => ref === `class:${candidate.id}` || ref === `subclass:${candidate.id}`);
    const where = feature >= 0 ? { base: `build.features.${feature}.choices`, list: build.features[feature].choices }
      : entry >= 0 && ref.startsWith("subclass:") ? { base: `build.classes.${entry}.subclass.choices`, list: answers(build.classes[entry].subclass) }
        : { base: `build.classes.${entry}.origin.choices`, list: answers(build.classes[entry]?.origin) };
    throw buildIssue(at(issue) ?? `${where.base}.${where.list.findIndex(answer => answer.key === key)}.selections.${issue.at}.key`, issue.message);
  }

  /** The options of the build's owners that hold answers, as the campaign holds them, hidden or not (`ownedDetail`). */
  private async masteryOptions(build: PcBuild): Promise<Map<number, PcCatalogOptionDetail>> {
    const read = await Promise.all(pcMasteryOwnerIds(build).map(async id => [id, await this.ownedDetail(id)] as const));
    return new Map(read.flatMap(([id, detail]) => detail ? [[id, detail] as const] : []));
  }

  /**
   * An option as the campaign holds it, hidden or not, with only its mastery awards: what a lowered level takes from an
   * owner the campaign now hides (06-R5, R6). Read only to trim the held answers, never sent to the viewer.
   */
  async masteryAwards(optionId: number): Promise<PcCatalogOptionDetail | undefined> {
    const detail = await this.ownedDetail(optionId);
    return detail ? { ...detail, choices: detail.choices.filter(isPcMasteryChoice) } : undefined;
  }

  /**
   * The package picks an origin's acquisition takes (`added`), by choice key, each with every target the plan names for
   * that choice now (`lines`, held or added): the copies of it the owner may keep.
   */
  private acceptedPicks(option: PcCatalogOptionDetail, lines: readonly PcAcquireLine[], added: readonly PcAcquireLine[]): Map<string, Set<number>> {
    const prefix = `${option.id}:feature:choice.`;
    const pickOf = (line: PcAcquireLine) => {
      const { apply, key } = line;
      if (apply?.kind !== "feature" || !key.startsWith(prefix) || !key.endsWith(`.${apply.optionId}`)) return undefined;
      const choice = key.slice(prefix.length, key.length - `.${apply.optionId}`.length);
      return option.choices.find(entry => entry.key === choice)?.branch === undefined ? undefined : { choice, target: apply.optionId };
    };
    const taken = new Set(added.flatMap(line => pickOf(line)?.choice ?? []));
    const accepted = new Map<string, Set<number>>();
    for (const line of lines) {
      const pick = pickOf(line);
      if (!pick || !taken.has(pick.choice)) continue;
      accepted.set(pick.choice, (accepted.get(pick.choice) ?? new Set()).add(pick.target));
    }
    return accepted;
  }

  /**
   * Refuses a new training answer whose pick made no line (`lines`): an ineligible value, a rank without its proficiency,
   * a substitute not asked for, a fabricated key. `taken`: the stored answers, already judged when they were taken.
   */
  private refuseUnmade(
    option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[], taken: readonly PcFeatureChoice[], lines: readonly PcAcquireLine[],
    at: (choice: number, pick: number) => string,
  ): void {
    for (const [c, answer] of answers.entries()) {
      const definition = option.choices.find(choice => choice.key === answer.key);
      if (definition?.kind === "spell" && !definition.filter.known) {
        const invalid = answer.selections.findIndex(pick => !taken.some(old => old.key === answer.key && old.selections.some(selected => selected.spellId === pick.spellId))
          && !lines.some(({ apply }) => apply?.kind === "spell" && apply.spell.choice === answer.key && apply.spell.spellId === pick.spellId));
        if (invalid >= 0) throw buildIssue(at(c, invalid), "This spell is not available for this package or level.");
        continue;
      }
      // A mastery pick makes no line: `refuseMastery` judges it.
      if (!definition || !TRAINING_CHOICES.includes(definition.kind) || isPcMasteryChoice(definition)) continue;
      const accepted = new Set(taken.find(choice => choice.key === answer.key)?.selections.map(pick => pick.key));
      const made = (pick: PcFeatureChoiceSelection) => accepted.has(pick.key) || lines.some(line => line.key.endsWith(`:choice.${answer.key}.${pick.key}`)
        || line.key.endsWith(`:choice.${answer.key}.${pick.key}.expertise`));
      const p = answer.selections.findIndex(pick => !made(pick));
      if (p < 0) continue;
      const value = "values" in definition ? definition.values.find(entry => entry.value === answer.selections[p].key) : undefined;
      const tool = value !== undefined && pcTypedTraining(value)?.category === "tool";
      throw buildIssue(at(c, p), definition.kind !== "expertise" ? "The character cannot take this value now."
        : tool ? "Choose a tool the character is proficient with." : "Choose a skill the character is proficient in.");
    }
  }

  /**
   * Which of an owner's plan lines this save decides (02-R1, R3): every line of an owner new to the stored character,
   * a line arriving above the level the stored character had reached, and a pick of an answer the stored character had
   * not given. The rest were decided when they came.
   */
  private decided(option: PcCatalogOptionDetail, owner: PcOriginRef | undefined, classId: PcClassId | undefined, taken: readonly PcFeatureChoice[]) {
    const stored = this.stored;
    const held = owner && stored ? pcOriginAt(stored, owner) : undefined;
    if (!stored || !owner || held?.catalogId !== option.id) return () => true;
    const entry = classId !== undefined ? stored.classes.find(candidate => candidate.id === classId) : undefined;
    const reached = CLASS_OPTION_KINDS.includes(option.kind) && entry ? entry.level : pcTotalLevel(stored);
    // A line the stored owner's plan did not have arrives now: a newly selected alternative's fixed grant (14b-R3).
    const before = option.metadata.groups?.length ? new Set(resolveAcquirePlan(option, {
      build: stored, characterLevel: Math.max(1, pcTotalLevel(stored)), classId, selections: held.choices ?? [], answered: true,
    }).lines.map(line => line.key)) : undefined;
    return (line: PcAcquireLine) => {
      if (line.level !== undefined && line.level > reached) return true;
      if (before && !before.has(line.key)) return true;
      const choice = /:choice\.(.+)$/.exec(line.key)?.[1];
      if (choice === undefined) return false;
      return !taken.some(answer => answer.selections.some(pick => choice === `${answer.key}.${pick.key}` || choice === `${answer.key}.${pick.key}.expertise`));
    };
  }

  /**
   * The climb, swim and fly speeds this save decides that the player typed: on the sheet already, and named by no other
   * option the character holds, or only by ones that found them typed too. Each stays when its new owner goes.
   */
  private async typedSpeeds(lines: readonly PcAcquireLine[], build: PcBuild, option: PcCatalogOptionDetail, decided: (line: PcAcquireLine) => boolean): Promise<PcAcquireLine[]> {
    const held = lines.filter(line => line.alreadyPresent && line.apply?.kind === "speed" && !("relativeTo" in line.apply) && !line.apply.branch
      && line.apply.mode !== "walk" && decided(line));
    if (!held.length) return [];
    const others = pcTrainingOwners(build).filter(({ origin }) => origin.catalogId !== undefined && origin.catalogId !== option.id);
    const details = await Promise.all(others.map(({ origin }) => this.ownedDetail(origin.catalogId!)));
    return held.filter(({ apply }) => apply?.kind === "speed" && details.every((detail, at) => detail
      && (detail.metadata.speeds?.[apply.mode] === undefined || others[at].origin.applied?.includes(pcTypedSpeedMark(apply.mode)))));
  }

  /** What the stored character's owners surely gave (`pcTrainingClaims`) and what this save applied so far: a held value they gave is not the character's own. */
  private async claimed(): Promise<ReadonlySet<string>> {
    this.storedClaims ??= this.stored ? this.claimsOf(this.stored) : Promise.resolve(undefined);
    const claims = await this.storedClaims;
    return new Set([...claims?.certain ?? [], ...this.appliedTraining]);
  }

  /**
   * `build` with the links its owners' options grant that this campaign cannot use recorded on them (`pcLeftOutMark`),
   * so the sheet offers Update once one is available. A save adds those of the levels it newly reaches, and of a newly
   * linked origin all the reached ones. An Update of `updated` records that origin's afresh. A link already held as a
   * feature is not recorded, so a feature deleted by hand is not offered again.
   */
  async leftOutMarks(stored: PcBuild | null, build: PcBuild, updated?: PcOriginRef): Promise<PcBuild> {
    const held = new Set(build.features.flatMap(feature => feature.source.catalogId ?? []));
    // The entry that shows a species' or background's text gives nothing, and a mark would make it an owner.
    const texts = new Set<string>(build.features.filter(feature => isPcOriginText(build, feature)).map(feature => `feature:${feature.id}`));
    let next = build;
    for (const { ref, origin } of pcBuildOrigins(build)) {
      const { kind } = parsePcOriginRef(ref);
      if (origin.catalogId === undefined || kind === "pool" || kind === "spellSource" || texts.has(ref)) continue;
      // An Update judges the owner it updated and the ones it added.
      if (updated && ref !== updated && stored && pcOriginAt(stored, ref)?.catalogId === origin.catalogId) continue;
      const option = await this.option(origin.catalogId);
      if (!option) continue;
      const before = stored && pcOriginAt(stored, ref)?.catalogId === origin.catalogId ? stored : undefined;
      const reached = pcReachedLevel(build, ref, option.kind);
      const past = updated || !before ? undefined : pcReachedLevel(before, ref, option.kind);
      const entry = kind === "class" ? build.classes.find(candidate => `class:${candidate.id}` === ref) : undefined;
      const subclass = entry?.subclass?.catalogId === undefined ? undefined : await this.ownedDetail(entry.subclass.catalogId);
      const links = past !== undefined && reached <= past ? [] : (await readPcGrantLinks(option.id, this.connection)).filter(({ target, level }) =>
        (level === undefined ? past === undefined : level <= reached && (past === undefined || level > past))
        && !held.has(target.id) && !(target.kind === "feat" && kind === "background" && build.background?.custom?.feat !== undefined)
        && !pcReplacesClassFeature(subclass ?? undefined, { ...target, level: level ?? target.level }));
      const usable = await readVisiblePcOptionIds({ campaignId: this.viewer.campaignId, optionIds: links.map(link => link.target.id) }, this.connection);
      const spells = await this.leftOutSpells(option, ref, build, updated ? undefined : before);
      const marks = [...links.filter(link => !usable.has(link.target.id)).map(link => pcLeftOutMark(link.level, link.target.id)), ...spells.marks];
      const applied = origin.applied ?? [];
      // What this save newly grants is judged anew: a mark from the last time its level was reached no longer counts.
      const kept = applied.filter(mark => {
        if (past === undefined) return !isPcLeftOut(mark);
        const link = pcLeftOutOf(mark);
        if (link) return link.level <= past || link.level > reached;
        const line = pcLeftOutSpellOf(mark);
        return line === undefined || !spells.granted.has(line);
      });
      const all = [...kept, ...marks.filter(mark => !kept.includes(mark))];
      if (sameJson(all, applied)) continue;
      next = updateOwnerOrigin(next, ref, current => {
        const changed = { ...current, applied: all };
        if (all.length === 0) delete (changed as PcOrigin).applied;
        return changed;
      });
    }
    return next;
  }

  /**
   * The fixed spells `build` newly grants an owner (all of them for one not held in `stored`) or this save asked for, by the
   * line of their spell mark, and the marks for those of them the campaign cannot use. One that waits for the player to
   * tick it counts only when asked for: an Update keeps its earlier mark.
   */
  private async leftOutSpells(option: PcCatalogOptionDetail, ref: PcOriginRef, build: PcBuild, stored: PcBuild | undefined) {
    const lines = (of: PcBuild) => originSpellLines(this.connection, this.viewer.campaignId, of, ref, option);
    const seen = new Set(stored ? (await lines(stored)).map(entry => entry.line) : []);
    const taken = takenSpellLines(build, ref);
    const asked = this.skippedSpells.get(ref);
    const marked = new Set(stored ? [] : pcOriginAt(build, ref)?.applied);
    const granted = new Set<string>();
    const marks: string[] = [];
    for (const { line, spell, waits } of await lines(build)) {
      if (!asked?.has(line) && (waits ? !marked.has(pcLeftOutSpellMark(line)) : seen.has(line))) continue;
      granted.add(line);
      if (!taken.has(line) && !await this.grantSpell(option, spell)) marks.push(pcLeftOutSpellMark(line));
    }
    return { granted, marks };
  }

  /**
   * `build` with the plan lines the player turned down recorded on their owners (`pcTurnedDownMark`): one missing after the
   * save that linked its owner or reached its level, or after an Update of `updated`, and one a save took away by hand. One
   * that was missing before and is not marked is due, and one the campaign cannot use has its own mark (`leftOutMarks`).
   */
  async turnedDownMarks(stored: PcBuild | null, { build, entity }: { build: PcBuild; entity: PcAcquireEntity }, updated?: PcOriginRef): Promise<PcBuild> {
    const removedByHand = stored && !updated ? pcRemovedByHand(stored, build) : undefined;
    let next = build;
    for (const { ref, origin, classId } of pcTrainingOwners(build)) {
      const option = origin.catalogId === undefined ? null : await this.option(origin.catalogId);
      if (!option) continue;
      const before = stored && pcOriginAt(stored, ref)?.catalogId === option.id ? stored : undefined;
      const lines = pcReviewLines(option, ref, { build, entity, options: await this.reviewOptions(option, ref, build) });
      const missing = lines.filter(line => isPcMissingLine(option, line));
      let down: readonly PcAcquireLine[] = [];
      if (ref === updated || !before) down = missing;
      else if (!updated && missing.length > 0) {
        const held = pcTrainingOwners(before).find(owner => owner.ref === ref);
        const was = new Map(resolveAcquirePlan(option, {
          build: before, ...held, characterLevel: Math.max(1, pcTotalLevel(before)), answered: true, options: await this.reviewOptions(option, ref, before),
        }).lines.map(line => [line.key, line]));
        const decided = this.decided(option, ref, classId, this.takenAnswers(option, ref));
        const byHand = removedByHand?.(option, ref, missing.filter(({ key }) => was.get(key)?.alreadyPresent)) ?? [];
        // A spell can come with a slot level, which its line does not carry.
        down = missing.filter(line => decided(line) || (line.kind === "spell" && !was.has(line.key)) || byHand.includes(line));
      }
      const marks: string[] = [];
      for (const { key, apply } of down) {
        if (apply?.kind !== "spell" || await this.grantSpell(option, apply.spell)) marks.push(pcTurnedDownMark(key));
      }
      const present = new Set(lines.flatMap(line => line.alreadyPresent ? [pcTurnedDownMark(line.key)] : []));
      const applied = origin.applied ?? [];
      const all = [...new Set([...applied.filter(mark => !present.has(mark)), ...marks])];
      if (sameJson(all, applied)) continue;
      next = updateOwnerOrigin(next, ref, current => {
        const changed = { ...current, applied: all };
        if (all.length === 0) delete (changed as PcOrigin).applied;
        return changed;
      });
    }
    return next;
  }

  /** The options `pcReviewLines` reads. A hidden subclass or lineage still takes the place of what it replaces. */
  private async reviewOptions(option: PcCatalogOptionDetail, ref: PcOriginRef, build: PcBuild): Promise<Map<number, PcCatalogOptionDetail>> {
    const options = new Map<number, PcCatalogOptionDetail>();
    for (const id of pcReviewOptionIds(option, ref, build)) {
      const detail = await (option.kind === "class" || option.kind === "species" ? this.ownedDetail(id) : this.option(id));
      if (detail) options.set(id, detail);
    }
    return options;
  }

  /**
   * The training a build's owners (or only some) claim, as their options read now, hidden or not (`ownedDetail`: server
   * evidence of what a held owner gives, 15-R8); undefined when one of them cannot be read.
   */
  async claimsOf(build: PcBuild, only?: (owner: PcTrainingOwner) => boolean): Promise<PcTrainingClaims | undefined> {
    const claims = await this.readClaims(build, only);
    return claims.incomplete ? undefined : claims;
  }

  private async readClaims(build: PcBuild, only?: (owner: PcTrainingOwner) => boolean): Promise<PcTrainingClaims> {
    const read = await Promise.all(pcTrainingOwnerIds(build).map(async id => [id, await this.ownedDetail(id)] as const));
    return pcTrainingClaims(build, new Map(read.flatMap(([id, option]) => option ? [[id, option] as const] : [])), only);
  }

  /**
   * After a save's acquisitions: an owner this save linked, levelled or answered without acquiring anything records the
   * lines it does not own as an acquisition would (02-R1), so a later removal keeps what the character held and what it
   * declined. Its new training answers are judged as an acquisition's are (02-R6).
   */
  async settleOwners(state: { build: PcBuild; entity: PcAcquireEntity }): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    let { build } = state;
    const characterLevel = Math.max(1, pcTotalLevel(build));
    // Mastery picks an owner holds without an acquisition this save (a feat's answers sent with the build), judged once the
    // save's acquisitions are in, so a pick of one kind in a request and in the build collide either way (design §5).
    await this.refuseMastery(build, ref => !this.acquired.has(ref));
    const claimed = await this.claimed();
    for (const { ref, origin, classId, featureId, selections } of pcTrainingOwners(build)) {
      if (origin.catalogId === undefined || this.acquired.has(ref)) continue;
      const option = await this.option(origin.catalogId);
      if (!option) continue;
      const taken = this.takenAnswers(option, ref);
      const decided = this.decided(option, ref, classId, taken);
      const { lines } = resolveAcquirePlan(option, { build, entity: state.entity, characterLevel, classId, featureId, selections, persisted: taken, taking: this.takes(option, ref) });
      if (featureId !== undefined) {
        const at = build.features.findIndex(feature => feature.id === featureId);
        this.refuseUnmade(option, selections, taken, lines, (c, p) => `build.features.${at}.choices.${c}.selections.${p}.key`);
        const shared = sharedSubstitute(option, selections, taken);
        if (shared) {
          throw buildIssue(`build.features.${at}.choices.${selections.findIndex(answer => answer.key === shared.key)}.selections.${shared.at}.key`, "The character cannot take this value now.");
        }
        const changed = selections.filter(answer => !taken.some(old => sameJson(old, answer)));
        const wrong = pcAbilityIssue(option, changed, lines, new Set());
        if (wrong) throw buildIssue(`build.features.${at}.choices`, wrong.message);
      }
      const unowned = [...pcUnownedLines(lines, new Set(), decided, claimed), ...await this.typedSpeeds(lines, build, option, decided)];
      if (unowned.length > 0) build = pcWithOwnershipMarks(build, ref, unowned);
      // A held fixed grant another owner gives is this owner's second claim, as in `acquire` (Q57).
      const shared = lines.filter(line => line.alreadyPresent && pcTrainingMark(line.apply) !== undefined && decided(line) && !unowned.includes(line));
      build = pcWithOwnMarks(pcWithShareMarks(build, ref, option, shared), ref, shared);
    }
    // Each held mastery answer is marked as one, so its picks never read as training once its choice is gone (06-R1).
    build = pcWithMasteryMarks(build, await this.masteryOptions(build));
    return { ...state, build };
  }

  /**
   * The build without the training an owner or answer this save dropped gave, unless another owner still claims it
   * (design §1, 02-R5): a feature removed or a pick changed outside a change plan, which settles its own. Nothing goes
   * while an owner on either side cannot be read, and never a value the dropped owner may not have given.
   */
  async released(stored: PcBuild | null, build: PcBuild): Promise<PcBuild> {
    if (!stored) return build;
    // Only an owner the save dropped, relinked, answered differently, lowered or replaced a grant of releases anything: a manual edit that
    // changes what a held owner's plan offers (its substitute's trigger) takes nothing else away.
    const now = pcTrainingOwners(build);
    const replaced = (owner: PcTrainingOwner) => (owner.origin.applied ?? []).flatMap(mark => replacedMark(mark)?.id ?? []).sort();
    const changed = (owner: PcTrainingOwner) => {
      const next = now.find(candidate => candidate.ref === owner.ref);
      const level = (b: PcBuild) => owner.classId === undefined ? undefined : b.classes.find(entry => entry.id === owner.classId)?.level;
      return !next || next.origin.catalogId !== owner.origin.catalogId || !sameJson(next.selections, owner.selections) || level(build) !== level(stored)
        || !sameJson(replaced(next), replaced(owner));
    };
    if (!pcTrainingOwners(stored).some(changed)) return build;
    const [was, claims] = [await this.claimsOf(stored, changed), await this.claimsOf(build)];
    if (!was || !claims) return build;
    // A save or skill a released grant raised from half goes back to half, whichever owner carries the baseline (15-R9, R11).
    const ranks = storedRanks(stored);
    const next = pcWithoutReleasedTraining(build, [...was.certain].filter(identity => !claims.identities.has(identity)), claims.identities, ranks, claims.upgraded);
    // What a changed owner gave that an owner hidden from this viewer still claims stays as stored: the viewer's change
    // plan could not see that claim (15-R8). Nothing is disclosed: the value simply stays.
    const hidden = (owner: PcTrainingOwner) => owner.origin.catalogId !== undefined && !this.scope.options.has(owner.origin.catalogId);
    if (!this.scoped || !pcTrainingOwners(next).some(hidden)) return next;
    const kept = await this.claimsOf(next, hidden);
    return kept ? pcWithRestoredTraining(next, stored, [...was.identities].filter(identity => kept.identities.has(identity))) : next;
  }

  /**
   * After a refresh dropped answers that no longer fit: the training they and any line the option no longer has gave,
   * unless another owner claims it (02-R5).
   */
  async releasedByRefresh(stored: PcBuild, build: PcBuild, origin: PcOrigin, dropped: readonly PcFeatureChoice[], option: PcCatalogOptionDetail): Promise<PcBuild> {
    const [was, now] = [await this.claimsOf(stored), await this.claimsOf(build)];
    if (!now) return build;
    const fromAnswers = dropped.flatMap(answer => answerTraining(answer, option.choices.find(choice => choice.key === answer.key), origin));
    const fromLines = was ? [...was.certain].filter(identity => !now.identities.has(identity)) : [];
    return pcWithoutReleasedTraining(build, [...fromAnswers, ...fromLines], now.identities, storedRanks(stored), now.upgraded);
  }

  /**
   * After a refresh of `ref`: the fixed grants the owner gave itself (`grant.` marks) or accepted as a second claim
   * (`share.` marks, Q57) that its option no longer has go, with the training they gave unless another owner claims it
   * (15-R4), whether or not an answer was dropped. A value the character held as its own before the grant has neither
   * mark and stays. A baseline rank the owner carries names a value it
   * claimed (`carriedRanks`), also as a second claimant with no grant mark: one the refreshed option no longer claims
   * goes the same way, back to that baseline (15-R9). Nothing goes while an owner cannot be read.
   */
  async releasedObsoleteGrants(stored: PcBuild, build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail): Promise<PcBuild> {
    const held = pcOriginAt(stored, ref);
    const obsolete = pcObsoleteGrantMarks(held, option);
    const carried = [...pcPriorRanks([held]).keys()];
    if (obsolete.length === 0 && carried.length === 0) return build;
    const next = pcWithoutOwnerMarks(build, ref, new Set(obsolete.map(({ mark }) => mark)));
    const [claims, own] = [await this.claimsOf(next), await this.claimsOf(next, owner => owner.ref === ref)];
    if (!claims || !own) return build;
    const lost = carried.filter(identity => !own.identities.has(identity));
    return pcWithoutReleasedTraining(next, [...obsolete.map(({ identity }) => identity), ...lost], claims.identities, storedRanks(stored), claims.upgraded);
  }

  /**
   * After a refresh of `ref`: what its earlier revision left uncertain (`pcLineOwnership`) is settled against the option as
   * it is now, as an acquisition decides its lines. Training the character holds that no owner surely gave is its own
   * (`prior.`), and so is a new line it does not hold: Update leaves that out unless the player ticks it, which gives it.
   * Training another owner or a `dropped` answer of this one gave is this owner's claim too. The marks of lines the option
   * no longer has go, and a line the owner gave under a grant ID that changed is marked again.
   */
  async settleUpdated(
    stored: PcBuild, state: { build: PcBuild; entity: PcAcquireEntity }, ref: PcOriginRef, option: PcCatalogOptionDetail, dropped: readonly PcFeatureChoice[],
  ): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    const held = pcOriginAt(stored, ref);
    const lines = this.refreshedLines(state, ref, option)?.filter(line => pcTrainingMark(line.apply) !== undefined);
    if (!held || !lines) return state;
    const claims = await this.readClaims(stored);
    const given = new Set([
      ...claims.certain, ...dropped.flatMap(answer => answerTraining(answer, option.choices.find(choice => choice.key === answer.key), held)),
    ]);
    const uncertain = new Set(lines.filter(line => pcLineOwnership(held, option, line) === "uncertain"));
    // A held fixed grant with a substitute, of an owner saved before `own.` marks existed, is its own only when no other
    // owner's option gives it at all: `prior.` or `share.` would ask the substitute of an owner that is not owed one
    // (C14-3-R1). Another owner that old has no marks either, or an Update's `prior.`, so both count as a source (R12), and
    // so does a pick of a value the character held already (R14).
    const priors = (origin: PcOrigin) => new Set((origin.applied ?? []).filter(mark => mark.startsWith(PC_PRIOR_MARK)));
    const unsettled = pcTrainingOwners(stored).reduce((build, owner) => pcWithoutOwnerMarks(build, owner.ref, priors(owner.origin)), stored);
    const others = await this.readClaims(unsettled, owner => owner.ref !== ref);
    const primaries = new Set(option.choices.flatMap(choice => {
      const primary = choice.kind === "proficiency" && choice.substituteFor ? substitutePrimary(option, choice.substituteFor) : undefined;
      return primary ? [fixedLineKey(option, primary)] : [];
    }));
    const itsOwn = new Set(lines.filter(line => uncertain.has(line) && line.alreadyPresent && primaries.has(line.key)
      && !others.identities.has(pcTrainingMark(line.apply) ?? "")));
    const unowned = pcUnownedLines(lines, new Set(), line => uncertain.has(line) && !itsOwn.has(line), given);
    const owned = lines.filter(line => line.alreadyPresent && !unowned.includes(line) && pcLineOwnership(held, option, line) !== "none");
    const current = new Set(lines.map(line => `${PC_OWN_MARK}${pcLineMark(line.key)}`));
    const gone = new Set((held.applied ?? []).filter(mark => mark.startsWith(PC_OWN_MARK) && !current.has(mark)));
    const build = pcWithOwnershipMarks(pcWithoutOwnerMarks(state.build, ref, gone), ref, unowned);
    return { ...state, build: pcWithOwnMarks(pcWithShareMarks(build, ref, option, owned.filter(line => uncertain.has(line) && !itsOwn.has(line))), ref, owned) };
  }

  /**
   * The saved build with the question of a duplicate closed once the duplicate is gone (C14-6-R2): an owner that accepted a
   * fixed grant as a second claim (`share.`) and has not answered its substitute gave it itself (`grant.`) when no other
   * owner, hidden or not, claims the value any more. An answered substitute stays, with its mark (15-R3). Nothing changes
   * while an owner cannot be read.
   */
  async soleGrants(build: PcBuild): Promise<PcBuild> {
    let next = build;
    for (const { ref, origin, selections } of pcTrainingOwners(build)) {
      if (origin.catalogId === undefined || !origin.applied?.some(mark => mark.startsWith(PC_SHARE_MARK))) continue;
      const option = await this.ownedDetail(origin.catalogId);
      if (!option) continue;
      const unanswered = new Set(option.choices.flatMap(choice => choice.kind === "proficiency" && choice.substituteFor
        && selectionsOf(choice, selections).length === 0 ? [choice.substituteFor] : []));
      const shared = pcGrantMarks(option).filter(({ share, grant }) => unanswered.has(grant.grantId!) && origin.applied!.includes(share)
        && pcHoldsTraining(build, grant.kind, grant.value || grant.label));
      if (shared.length === 0) continue;
      const [own, others] = [await this.claimsOf(build, owner => owner.ref === ref), await this.claimsOf(build, owner => owner.ref !== ref)];
      if (!own || !others) continue;
      next = pcWithSoleGrants(next, ref, shared.filter(({ grant }) => {
        const identity = pcFixedIdentity(grant);
        return own.identities.has(identity) && !others.identities.has(identity);
      }));
    }
    return next;
  }

  /**
   * The saved build with each baseline rank (`rank.` mark) on an owner that still claims its value, as the end of a save
   * or refresh leaves it (15-R9, `pcWithCarriedRanks`): an owner that left or lost the grant hands it to a surviving
   * claimant, hidden or not, and a baseline whose value is no longer held at proficiency, or that no owner claims, goes.
   * A claimant the viewer sees is preferred. Nothing moves while an owner cannot be read.
   */
  async carriedRanks(stored: PcBuild | null, build: PcBuild): Promise<PcBuild> {
    const marked = (b: PcBuild | null) => !!b && pcTrainingOwners(b).some(owner => owner.origin.applied?.some(mark => mark.startsWith(PC_RANK_MARK)));
    if (!marked(stored) && !marked(build)) return build;
    const claims = new Map<PcOriginRef, ReadonlySet<string>>();
    for (const { ref } of pcTrainingOwners(build)) {
      const own = await this.claimsOf(build, owner => owner.ref === ref);
      if (!own) return build;
      claims.set(ref, own.identities);
    }
    const visible = (owner: PcTrainingOwner) => !this.scoped || owner.origin.catalogId === undefined || this.scope.options.has(owner.origin.catalogId);
    return pcWithCarriedRanks(stored, build, claims, visible);
  }

  /**
   * What a save that sends the stored background with every mark, answer and custom part cleared gives up of it, judged
   * per contribution (02-R17–R19, 02-Q3). It releases a standard increase whose ability the request lowers (`decrease`), a
   * fixed grant whose value the request no longer holds, a feature recorded as coming from it (`from.ref`), and a training
   * line it owns whose value the stored build held and the request does not. An unrelated edit or a feature the
   * background merely references releases nothing.
   * - `"retake"`: the change plan's retake. It releases something and keeps nothing the background gave (custom parts
   *   always go whole), so the background is taken anew.
   * - Otherwise the stored background less what it released (Q39, `pcWithReleasedLines`): a released pick reopens its
   *   slot, released fixed training is declined, and every other answer and mark (a retained grant's among them) stays.
   */
  async backgroundRelease(
    stored: PcBuild, requested: PcBuild, decrease: PcScoreDecrease, owed: PcScoreDecrease = new Map(),
  ): Promise<"retake" | PcBuildOrigin | undefined> {
    const held = stored.background;
    if (!held) return undefined;
    if (held.custom) return "retake";
    let [released, kept] = [false, false];
    const gives = (up: boolean) => {
      if (up) released = true;
      else kept = true;
      return up;
    };
    const marks = new Set<string>();
    const lines: PcAcquireLine[] = [];
    const option = held.catalogId === undefined ? null : await this.option(held.catalogId);
    const applied = new Set(held.applied ?? []);
    // The request's lowering of an ability stands for the increase, and each point of it for one increase only (14-R1).
    // A lowering short of the increase releases it whole: the rest is `owed`, for the caller to take (14b-R10).
    for (const { mark, ability, amount } of option ? pcAppliedIncreases(held, held.choices ?? [], option) : []) {
      // One its maximum left without points lowers nothing: the answer's others tell what the request gave up.
      if (amount === 0) continue;
      // A penalty goes the other way: a raise stands for it.
      const lowered = decrease.get(ability) ?? 0;
      if (!gives(lowered * amount > 0)) continue;
      marks.add(mark);
      const taken = amount < 0 ? Math.max(amount, lowered) : Math.min(amount, lowered);
      decrease.set(ability, lowered - taken);
      if (amount !== taken) owed.set(ability, (owed.get(ability) ?? 0) + amount - taken);
    }
    for (const { mark, share, grant } of option ? pcGrantMarks(option) : []) {
      for (const held of [mark, share]) {
        if (applied.has(held) && gives(!pcHoldsTraining(requested, grant.kind, grant.value || grant.label))) marks.add(held);
      }
    }
    const now = new Set(requested.features.map(feature => feature.id));
    stored.features.filter(feature => feature.from?.ref === "background").forEach(feature => gives(!now.has(feature.id)));
    // A build holds a training identity when releasing it would change the build. A skill's proficiency is released with
    // its Expertise, which alone of the two may stay set by hand (15-R11), so a skill at Expertise still reads as held.
    const holds = (build: PcBuild, identity: string) =>
      pcWithoutReleasedTraining(build, identity.startsWith("skill:") ? [identity, `expertise.${identity}`] : [identity], new Set()) !== build;
    // A proficiency the background still claims apart from its answers (Q39) is judged as the line it came from.
    for (const identity of pcClaimedTraining(held)) {
      if (holds(stored, identity) && gives(!holds(requested, identity))) marks.add(`${PC_CLAIM_MARK}${identity}`);
    }
    const retained: PcAcquireLine[] = [];
    if (option) {
      const { lines: plan } = resolveAcquirePlan(option, { build: stored, characterLevel: Math.max(1, pcTotalLevel(stored)), selections: held.choices ?? [], answered: true });
      // Rank and proficiency are judged apart: a pick that gives up only its Expertise keeps its proficiency (02-R21, R22).
      for (const line of plan) {
        const identity = pcTrainingMark(line.apply);
        if (identity === undefined || pcLineOwnership(held, option, line) !== "owned" || !holds(stored, identity)) continue;
        (gives(!holds(requested, identity)) ? lines : retained).push(line);
      }
    }
    if (!released) return held;
    return kept ? pcWithReleasedLines(held, { lines, marks, retained, option }) : "retake";
  }

  /**
   * The options that say what `after` lost of the increases of `before`, for the shared release (`pcReleaseSavedIncreases`): each
   * owner is read as the campaign holds it, hidden or not (server-only evidence, 14b-R13).
   */
  async lostIncreaseOptions(before: PcBuild | null, after: PcBuild): Promise<ReadonlyMap<number, PcCatalogOptionDetail>> {
    const read = await Promise.all((before ? pcLostIncreaseIds(before, after) : []).map(id => this.ownedDetail(id)));
    return new Map(read.flatMap(option => option ? [[option.id, option] as const] : []));
  }

  /**
   * The species' replaced marks matched to the lineage chain the build holds now (`pcWithLineageReplacement`): a lineage
   * taken gives back what it replaces, one that went restores it. With `stored`, only when the save changed the species
   * or its chain: an unchanged save keeps what was acquired, whatever the catalog says now; an explicit refresh passes
   * none (14b-R9). Nothing changes while an option cannot be read.
   */
  async lineageReplacement(state: { build: PcBuild; entity: PcAcquireEntity }, stored?: PcBuild | null): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    const speciesId = state.build.species?.catalogId;
    if (speciesId === undefined) return state;
    const species = await this.option(speciesId);
    if (species?.kind !== "species") return state;
    const ids = pcSpeciesLineageIds(species, state.build);
    if (stored !== undefined && stored?.species?.catalogId === speciesId && sameJson(pcSpeciesLineageIds(species, stored), ids)) return state;
    const options = new Map<number, PcCatalogOptionDetail>();
    for (const id of ids) {
      const lineage = await this.option(id);
      if (lineage) options.set(id, lineage);
    }
    const chain = pcLineageChain(species, ids, options);
    if (!chain.known) return state;
    return pcWithLineageReplacement(await this.withReturnedPackages(state, species, chain.details), species, chain.details);
  }

  /**
   * The build with one copy of its species' and background's printed text (`pcSettledOriginTexts`), as the players of the
   * campaign read it. Which lineage is held is judged with every target, hidden ones included: none is offered or named.
   */
  async originTexts(build: PcBuild, stored: PcBuild | null, asked: { updated?: PcTextOrigin; missing?: boolean } = {}): Promise<PcBuild> {
    const options = new Map<number, PcCatalogOptionDetail>();
    for (const origin of [build.species, build.background]) {
      const held = origin?.catalogId === undefined ? null : await this.ownedDetail(origin.catalogId);
      if (held) options.set(held.id, { ...held, sections: (await this.option(held.id))?.sections ?? [] });
    }
    return pcSettledOriginTexts(stored, build, options, { newId: () => `feature-${randomUUID()}` as PcFeature["id"], ...asked });
  }

  /**
   * `state` with the species' spells, counters and fixed training its marks say were replaced and its `lineages` no longer replace, given
   * back as an acquisition of the species adds them. The save that took the lineage off cannot name them itself when the
   * lineage is hidden from the player.
   */
  private async withReturnedPackages(
    state: { build: PcBuild; entity: PcAcquireEntity }, species: PcCatalogOptionDetail, lineages: readonly PcCatalogOptionDetail[],
  ): Promise<{ build: PcBuild; entity: PcAcquireEntity }> {
    const now = new Set(lineages.flatMap(lineage => lineage.metadata.replacesParentGrants ?? []));
    const back = new Set((state.build.species?.applied ?? []).flatMap(mark => replacedMark(mark)?.id ?? []).filter(id => !now.has(id)));
    const { lines } = resolveAcquirePlan(species, {
      build: state.build, entity: state.entity, characterLevel: Math.max(1, pcTotalLevel(state.build)),
      selections: state.build.species?.choices ?? [], options: new Map(lineages.map(lineage => [lineage.id, lineage])),
    });
    const training = new Set(pcParentGrants(species).proficiencies.filter(({ id }) => back.has(id)).map(({ entry }) => fixedLineKey(species, entry)));
    const keys: string[] = [];
    for (const { key, kind, apply, alreadyPresent } of lines) {
      if (!apply || alreadyPresent) continue;
      // A spell the campaign hides or no longer has stays out: it must not refuse the save.
      const returns = training.has(key) || (apply.kind === "pool" ? back.has(pcResourceGrant(apply.resource.key))
        : back.has(PC_SPECIES_SPELLS) && (kind === "spellSource" || (apply.kind === "spell" && await this.grantSpell(species, apply.spell) !== null)));
      if (returns) keys.push(key);
    }
    return keys.length > 0 ? this.acquire(state, { optionId: species.id, keys }, "build.species") : state;
  }

  /** The answers the stored character holds for this option at this owner: none outside a build save or for a new owner. */
  /** Whether this save takes the option: the stored owner did not hold it. */
  private takes(option: PcCatalogOptionDetail, owner: PcOriginRef | undefined): boolean {
    return !this.stored || owner === undefined || pcOriginAt(this.stored, owner)?.catalogId !== option.id;
  }

  private takenAnswers(option: PcCatalogOptionDetail, owner: PcOriginRef | undefined): readonly PcFeatureChoice[] {
    if (!this.stored || owner === undefined) return [];
    if (owner.startsWith("feature:")) {
      const feature = this.stored.features.find(candidate => `feature:${candidate.id}` === owner);
      return feature?.source.catalogId === option.id ? feature.choices : [];
    }
    const origin = isPcBuildOriginRef(owner) ? pcOriginAt(this.stored, owner) : undefined;
    return origin?.catalogId === option.id ? origin.choices ?? [] : [];
  }

  /** The stored character a save or command starts from: which acquisitions are new and what its owners claim. */
  useStored(stored: PcBuild | null): void {
    this.stored = stored;
    this.storedClaims = undefined;
    this.appliedTraining.clear();
    this.acquired.clear();
    this.awarded.clear();
    this.branches.clear();
    this.substitutes.clear();
  }

  async build(build: PcBuild, stored: PcBuild | null, entity?: PcAcquireEntity): Promise<PcBuild> {
    this.scope = await linkScope(this.connection, stored, this.viewer);
    this.scoped = true;
    this.useStored(stored);
    const byId = <T extends { id: string }>(list: readonly T[] | undefined, id: string) => list?.find(entry => entry.id === id);
    const classes = [];
    for (const [index, entry] of build.classes.entries()) {
      const previous = byId(stored?.classes, entry.id);
      const path = `build.classes.${index}`;
      classes.push(withOwnedRules({
        ...entry,
        origin: await this.buildOrigin(entry.origin, previous?.origin, `${path}.origin`, ["class"]),
        ...(entry.subclass ? { subclass: await this.buildOrigin(entry.subclass, previous?.subclass, `${path}.subclass`, ["subclass"]) } : {}),
      }, previous));
      const resolved = classes[index];
      // A redacted subclass looks fixed in the preview. Only the server can identify an old loan on Undo.
      const held = previous?.subclass?.catalogId;
      const parent = resolved.origin.catalogId;
      if (held && previous.level >= 3 && resolved.level < 3 && resolved.subclass?.catalogId === held
        && parent && parent === previous.origin.catalogId && holdsDemonHunter(resolved, await this.ownedDetail(parent))) {
        const loan = await this.ownedDetail(held);
        if (loan?.parent && loan.parent.id !== parent) {
          delete resolved.subclass;
          delete resolved.rules?.subclassSpellcasting;
        }
      }
      const circle = resolved.subclass?.catalogId;
      if (circle !== undefined && circle !== previous?.subclass?.catalogId) {
        const issue = druidCircleIssue(resolved, await this.option(circle));
        if (issue) throw buildIssue(`${path}.subclass`, issue);
      }
    }
    const duplicate = await repeatedClass(classes, stored?.classes ?? [], id => this.option(id));
    if (duplicate) throw buildIssue(`build.classes.${duplicate.index}.origin.catalogId`, duplicate.name === "Artificer"
      ? "Continue the existing Artificer. Both books describe the same class."
      : `Continue the existing ${duplicate.name} instead of adding a second printing.`);
    const features = [];
    for (const [index, feature] of build.features.entries()) {
      const previous = byId(stored?.features, feature.id);
      // The character the picks are judged against holds the classes as resolved, with the server's rules.
      const resolved = await this.feature(feature, previous, `build.features.${index}`, { ...build, classes }, entity);
      // A Compendium add with its own class (none named) and no acquire request of its own follows the one class holding its
      // parent, as an acquisition records it, so its costs link that class's pools (13-F001).
      const catalogId = resolved.source.catalogId;
      const detail = resolved.classId === undefined && catalogId !== undefined && previous?.source.catalogId !== catalogId ? await this.option(catalogId) : null;
      const classId = detail ? pcOwningClassId(detail, { ...build, classes }) : undefined;
      features.push(classId ? { ...resolved, classId } : resolved);
    }
    const spellSources = [];
    for (const [index, source] of build.spellSources.entries()) {
      const previous = byId(stored?.spellSources, source.id);
      // A player detaching a hidden list cannot identify every granted row. Replay the
      // original link until locked reconciliation removes those rows and detaches the rest.
      if (previous?.featureId && !byId(features, previous.featureId)
        && source.featureId === undefined && source.classId === undefined && source.origin.catalogId === undefined) {
        const owner = byId(stored?.features, previous.featureId);
        if (owner?.source.catalogId !== undefined && !this.scope.options.has(owner.source.catalogId) && pcSpellMarks(owner.source).length) {
          spellSources.push({ ...source, featureId: previous.featureId, origin: previous.origin });
          continue;
        }
      }
      spellSources.push({ ...source, origin: await this.origin(source.origin, previous?.origin, `build.spellSources.${index}.origin`) });
    }
    const pools = [];
    for (const [index, pool] of build.pools.entries()) {
      const previous = byId(stored?.pools, pool.id);
      pools.push(withOwnedScaling({ ...pool, source: await this.origin(pool.source, previous?.source, `build.pools.${index}.source`) }, previous));
    }
    let species = build.species ? await this.buildOrigin(build.species, stored?.species, "build.species", ["species"]) : undefined;
    if (species?.catalogId !== undefined && stored?.species?.catalogId !== species.catalogId) {
      const detail = await this.option(species.catalogId);
      if (detail?.kind === "species") species = withEqualWalkMark(species, detail, entity);
    }
    let resolved: PcBuild = {
      ...build,
      classes,
      ...(species ? { species } : {}),
      ...(build.background ? { background: await this.buildOrigin(build.background, stored?.background, "build.background", ["background"]) } : {}),
      features,
      spellSources: await this.linkSpells(spellSources, stored),
      pools,
    };
    if (stored) {
      // First, so the text of an origin that went is never read as an owner of what that origin gave.
      resolved = pcWithoutLostOriginTexts(stored, resolved);
      [stored, resolved] = await this.handedOver(stored, resolved);
      // Restore the player's unchanged links first. Before stripping a lost choice link or
      // detaching a removed class, settle only actual awards the player could not resolve.
      const hidden = new Set(stored.features.filter(({ id, source, from }) => source.catalogId !== undefined
        && (from || source.applied?.some(mark => mark.startsWith(PC_AWARD_MARK)))
        && !this.scope.options.has(source.catalogId)
        && resolved.features.some(row => row.id === id && row.source.catalogId === source.catalogId && !row.sourceParagraphs)).map(row => row.id));
      // A feat whose owner went can stay in the request: one the viewer could not see gave it, or may give it too
      // (`pcMayHaveUnseenHeir`). No other owner does.
      const ends = this.hidesOwner(resolved) ? () => true : (feat: PcFeature) => pcPrintingOrigin(feat) !== undefined;
      pcFeatsLosingOwner(stored, await this.loweredClasses(stored, resolved)).filter(feat => !feat.sourceParagraphs && ends(feat)).forEach(({ id }) => hidden.add(id));
      if (hidden.size) {
        const options = new Map<number, PcCatalogOptionDetail>();
        for (const id of new Set([...pcTrainingOwnerIds(stored), ...pcTrainingOwnerIds(resolved)])) {
          const detail = await this.ownedDetail(id);
          if (detail) options.set(id, detail);
        }
        resolved = pcWithoutLostAwards(stored, resolved, hidden, options);
      }
    }
    resolved = withStoredSpells(resolved, stored);
    // A class feature's pick goes with that feature and with its answer. The text it links is not needed to know so.
    if (stored) resolved = await this.releaseLostPicks(stored, resolved);
    // A feature acquired for a choice no longer answers it once that origin goes or links another option.
    const kept = (ref: NonNullable<PcFeature["from"]>["ref"]) => {
      const now = pcOriginAt(resolved, ref)?.catalogId;
      return now !== undefined && stored !== null && pcOriginAt(stored, ref)?.catalogId === now;
    };
    const linked: PcBuild = {
      ...resolved,
      features: resolved.features.map(feature => {
        // Nor does one keep the mark of the species or background that printed it once that is no longer the character's. An
        // unedited one still held is one the new origin prints too, so it is that one's.
        const printed = pcPrintingOrigin(feature);
        const owned = printed && stored?.[printed]?.catalogId !== undefined && !kept(printed)
          && (feature.sourceParagraphs || resolved[printed]?.catalogId === undefined) ? pcWithoutAward(feature) : feature;
        if (!owned.from || kept(owned.from.ref)) return owned;
        const next = { ...owned };
        delete next.from;
        return next;
      }),
    };
    // A pick whose feature or spell the save removed no longer answers its choice, which reopens (10r7-R1).
    if (!stored) return linked;
    const deleted = pcDeletedSharedFeats(stored, linked);
    const opened = pcWithoutDeletedFeatPicks(pcWithoutLostPicks(stored, linked), deleted, deleted.length ? await this.heirOptions(linked, deleted) : new Map());
    // Removing a picked feature reopens its parent's choice above, just like clearing it directly.
    const settled = await this.withoutLostPackages(stored, opened);
    const followed = await this.withoutClearedFollowers(stored, settled);
    return followed === settled ? settled : this.releaseLostPicks(settled, followed);
  }

  private async releaseLostPicks(stored: PcBuild, build: PcBuild): Promise<PcBuild> {
    const repackaged = await this.repackaged(stored, build);
    const lost = pcLostFeaturePicks(stored, build, repackaged);
    if (!lost.length) return build;
    return pcWithoutLostFeaturePicks(stored, build, new Map([...repackaged, ...await this.heirOptions(build, lost)]));
  }

  /** `stored` and `next` with a feat held once under the owner that still gives it (`pcWithHandedOverFeats`), hidden or not. */
  private async handedOver(stored: PcBuild, next: PcBuild): Promise<[PcBuild, PcBuild]> {
    const lowered = await this.loweredClasses(stored, next);
    const feats = pcFeatsLosingOwner(stored, lowered);
    if (!feats.length) return [stored, next];
    const handed = pcWithHandedOverFeats(stored, lowered, await this.heirOptions(next, feats));
    return [handed.stored, { ...handed.next, classes: next.classes }];
  }

  /**
   * `next` without the answers its lowered classes hold above their new level: held answers are server-owned, so a request
   * cannot say they went. A class the campaign hides now still loses the mastery picks of its lost levels, by its held detail
   * (06-R5), and the defenses it prints above them.
   */
  async loweredClasses(stored: PcBuild, next: PcBuild): Promise<PcBuild> {
    let changed = false;
    const classes = [];
    for (const entry of next.classes) {
      const held = stored.classes.find(candidate => candidate.id === entry.id);
      if (!held || held.level <= entry.level) {
        classes.push(entry);
        continue;
      }
      const retained = async (origin: PcBuildOrigin) => {
        if (origin.catalogId === undefined) return origin;
        const option = await this.option(origin.catalogId) ?? await this.masteryAwards(origin.catalogId);
        return answersThroughLevel(pcTraitsThroughLevel(origin, option, entry.level), option, entry.level);
      };
      changed = true;
      classes.push({ ...entry, origin: await retained(entry.origin), ...(entry.subclass ? { subclass: await retained(entry.subclass) } : {}) });
    }
    return changed ? { ...next, classes } : next;
  }

  /** Whether an owner of the build is hidden from this viewer. */
  private hidesOwner({ species, background, features }: PcBuild): boolean {
    return [species, background, ...features.map(({ source }) => source)].some(origin => origin?.catalogId !== undefined && !this.scope.options.has(origin.catalogId));
  }

  /** What tells who else gives these feats (`pcHeirOptionIds`), hidden options included. */
  private async heirOptions(build: PcBuild, feats: readonly PcFeature[]): Promise<Map<number, PcCatalogOptionDetail>> {
    const read = await Promise.all(pcHeirOptionIds(build, feats).map(id => this.ownedDetail(id)));
    return new Map(read.flatMap(option => option ? [[option.id, option] as const] : []));
  }

  /**
   * A package whose own pick the save gave up reopens its question (14b-R11, Q53): a feat the selected alternative made by
   * itself (no stored answer, `from` its choice) that the build no longer holds takes the owner's `branch.<groupId>` answer
   * with it, as a lost pick reopens its choice (10r7-R1). The owner's other answers and marks stay (Q39). Not while a
   * stored custom part stands in for the pick (Another feat keeps the standard answer for Reset), nor when the save selects
   * another alternative. A copy the save removes itself while turning Another feat on is released as well: the custom part
   * displaces only what it finds held (17-R5).
   */
  private async withoutLostPackages(stored: PcBuild, build: PcBuild): Promise<PcBuild> {
    let next = build;
    for (const { id, from, source } of stored.features) {
      if (!from || !isPcBuildOriginRef(from.ref) || build.features.some(entry => entry.id === id && entry.source.catalogId === source.catalogId)) continue;
      const origin = pcOriginAt(next, from.ref);
      if (origin?.catalogId === undefined || pcOriginAt(stored, from.ref)?.catalogId !== origin.catalogId) continue;
      const answers = (origin as PcBuildOrigin).choices ?? [];
      const option = await this.ownedDetail(origin.catalogId);
      const choice = option?.choices.find(entry => entry.key === from.choice);
      const branch = choice?.branch;
      if (!choice || !branch || !("options" in choice) || answers.some(answer => answer.key === choice.key)) continue;
      // A later improvement of a printed feature or its replacement goes with its level, and the answer stays.
      const group = option?.metadata.groups?.find(entry => entry.id === branch.groupId);
      if (group?.printed !== undefined && choice.level !== group.level) continue;
      const was = pcOriginAt(stored, from.ref) as PcBuildOrigin | undefined;
      if (was?.custom && pcReplacedByCustom(choice, was.custom)) continue;
      const key = `branch.${branch.groupId}`;
      if (answers.find(answer => answer.key === key)?.selections[0]?.key !== branch.alternativeId) continue;
      next = pcWithoutOriginAnswers(next, from.ref, new Set([key]));
    }
    return next;
  }
}
