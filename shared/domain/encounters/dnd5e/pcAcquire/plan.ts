import { poolLevelBonus, poolNeedsClass } from "../pcClassRules.js";
import { pcClassPoolReady } from "../pcClassPrintings.js";
import { runeOf } from "../pcPaladin/runes.js";
import type { PcCatalogChoice, PcCatalogKind, PcCatalogOptionDetail, PcCatalogProficiency, PcCatalogSuggestion, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcAcquireLine, PcAcquirePlan, PcBuild, PcFeatureChoice, PcBuildPatch, PcClassId, PcFeatureChoiceSelection, PcSkill } from "shared/DTO/pcSheets/types.js";
import { isPcBookChoice, pcBookChoiceOwns, type PcGrantSpell, pcSpellKey, pcSpellMarks } from "../pcSpellGrants.js";
import { ABILITY_KEYS } from "../playerCharacter.js";
import { isPcMasteryChoice } from "../pcMastery.js";
import { hasFavoredEnemyOffer } from "../pcRanger.js";
import { pcMayRepeat } from "../pcRepeats.js";
import { pcWalkingMark } from "../pcSheet.js";
import {
  PC_TRAINING_LISTS, pcFixedIdentity, pcHeldIdentity, pcHoldsExpertise, pcHoldsTraining, pcLegacyChoiceCategory, pcSaveOf, type PcTrainingCategory,
  pcTrainingIdentity, type PcTrainingList, pcTypedAnswer, pcTypedTraining, pcPickLabelIdentity,
} from "../pcTraining.js";
import {
  abilityOf, backgroundCustomOf, CLASS_KINDS, isPcOriginKind, isStartingClass, ownerFeature, owningClass, type PcAcquireContext, pcAcquireOwner,
  pcFitsFamily, pcGrantClassId, pcHeldCopy, pcOriginAt, pcPickDetail, pcPickIsFeature, type PcTrainingOwner, pcTrainingOwners, same, selectionsOf, storedAnswers,
} from "./origins.js";
import { PC_AWARD_MARK, PC_COPY_MARK, pcCappedPoints, pcClaimedTraining, pcLineOwnership, pcTrainingMark, pcPriorTraining } from "./marks.js";
import { keptSubstitute, pcAcquireChoices, pcExpertiseSkills, skillOf, substituteOpen, substitutePrimary, typedAnswers, pcUpgradeAnswers, type PcUpgradeAnswer } from "./choices.js";
import { castingAbility, castsWithClass, groupAbility, hasRules, ownSource, pcClassSpellSources, pcGivenCopy, pcSubstitutePackages, spellGroup, spellLine, type SpellOffer, spellOffered, pcSlotFeatSpells } from "./casting.js";
import { pcReplacesClassFeature } from "./classReplacements.js";
import { branchOfSpeed, pcDefenseValue, pcTraitLabel, readTrait, sameTrait, titleCase, type Trait } from "./traits.js";
import {
  autoPicked, type Branched, inSelected, isCastingAbilityChoice, isPcBranchChoice, isPcPrintedPairChoice, isLinkedChoice, pcAdoptsHeld, PC_BRANCH_CHOICE, pcChoiceDefinition, pcReplacedByCustom,
  selectedBranches, visibleTargets,
} from "./branches.js";
import { PC_SPECIES_SPELLS, pcParentGrants, pcResourceGrant, speciesReplaced } from "./lineage.js";
import { pcIgnoredIncreases } from "./originPackage.js";
import { pcAbilityAward, pcFittingPoints, pcWastingPlacements } from "./scores.js";
import { detachedElsewhere, isPoolOf, pcManualClassPool } from "./pools.js";
import { pcCopyOwner, pcHoldsSharedFeat } from "./sharedFeats.js";
import { prefersRevisedGrants } from "./revisedSpells.js";

// ─── Acquiring catalog options ────────────────────────────────────────────────
// A character keeps a snapshot of what it acquires. resolveAcquirePlan lists what one option adds to
// a build, for the client's preview and again on the server, which applies only the confirmed lines.
// refreshPcOrigin brings one held origin up to its option's current version.

const signed = (amount: number) => amount >= 0 ? `+${amount}` : String(amount);

/** What owners claim, by `pcTrainingMark` (`pcTrainingClaims`). */
export interface PcTrainingClaims {
  /** What an owner gives or may give: it keeps the value from going with another owner. */
  identities: Set<string>;
  /** What an owner surely gave: it may go with that owner. */
  certain: Set<string>;
  incomplete: boolean;
  /** The upgrade picks held at Expertise: each gives the proficiency itself once nothing else does. */
  upgraded: PcUpgradeAnswer[];
}

/**
 * The training the build's owners claim (design §1), by `pcTrainingMark` (`skill:perception`, `expertise.skill:stealth`,
 * `save:wis`, `tool:lute`): each linked owner's reached plan lines with its stored answers except the lines it marks
 * `prior.`, each owner's `claim.` marks, and a background's custom skills and tools. `only` limits the owners read. `incomplete` when an owner's
 * option is not in `options`.
 *
 * Two readings (`pcLineOwnership`): `identities` is what some owner may need, so it stays; `certain`, a part of it, is what
 * the owners surely gave, so it may go with them. They differ only where a record changed after its owner was taken.
 */
export function pcTrainingClaims(
  build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>, only?: (owner: PcTrainingOwner) => boolean,
): PcTrainingClaims {
  const identities = new Set<string>();
  const certain = new Set<string>();
  const claim = (identity: string) => {
    identities.add(identity);
    certain.add(identity);
  };
  let incomplete = false;
  const characterLevel = Math.max(1, build.classes.reduce((sum, entry) => sum + entry.level, 0));
  if (!only || (build.background && only(pcTrainingOwners(build).find(owner => owner.ref === "background")!))) {
    build.background?.custom?.skills?.forEach(skill => claim(`skill:${skill}`));
    build.background?.custom?.tools?.forEach(tool => claim(pcTrainingIdentity("tool", tool)));
  }
  for (const owner of pcTrainingOwners(build)) {
    const { origin, classId, featureId, selections } = owner;
    if (only && !only(owner)) continue;
    pcClaimedTraining(origin).forEach(claim);
    if (origin.catalogId === undefined) continue;
    const option = options.get(origin.catalogId);
    if (!option) {
      incomplete = true;
      continue;
    }
    const { lines } = resolveAcquirePlan(option, { build, characterLevel, classId, featureId, selections, answered: true });
    for (const line of lines) {
      const identity = pcTrainingMark(line.apply);
      const ownership = identity === undefined ? "none" : pcLineOwnership(origin, option, line);
      if (identity === undefined || ownership === "none") continue;
      if (ownership === "owned") claim(identity);
      else identities.add(identity);
    }
    // What a stored pick's label put on the sheet, where the pick's own ID names something else.
    for (const answer of selections) {
      for (const pick of answer.selections) {
        const labelled = pcPickLabelIdentity(pick);
        if (labelled && !pcPriorTraining(origin).has(`training:choice.${answer.key}.${pick.key}`)) claim(labelled);
      }
    }
  }
  return { identities, certain, incomplete, upgraded: pcUpgradeAnswers(build, options) };
}

/**
 * What an option adds to a build, in the order it is applied. A line the build already satisfies is
 * marked `alreadyPresent`, so levelling up is the same call with the next class level.
 */
export function resolveAcquirePlan(option: PcCatalogOptionDetail, context: PcAcquireContext): PcAcquirePlan {
  const { build, entity } = context;
  const { metadata } = option;
  const entry = owningClass(option, context);
  const classLevel = context.classLevel ?? entry?.level;
  const limit = CLASS_KINDS.includes(option.kind) && classLevel !== undefined ? classLevel : context.characterLevel;
  const reached = (level: number | undefined) => level === undefined || level <= limit;
  const owner = pcAcquireOwner(option, context);
  const held = ownerFeature(build, owner);
  const selections = context.selections ?? held?.choices ?? [];
  const spellAnswers = [...selections, ...storedAnswers(option, context)];
  /**
   * Whether a tool already at Expertise is there by this owner's own saved answer, which a replay counts again. One
   * that another owner's answer or grant raised is not raised twice.
   */
  const raisedHere = (choiceKey: string, pickKey: string, identity: string) => {
    const picks = (answer: PcFeatureChoice) => answer.selections.some(pick => pick.key === pickKey);
    return [...held?.choices ?? [], ...storedAnswers(option, context)].some(answer => answer.key === choiceKey && picks(answer))
      && !pcTrainingOwners(build).some(other => other.ref !== owner && (other.selections.some(answer => answer.rank === "expertise" && picks(answer))
        || other.origin.applied?.some(mark => mark.endsWith(`=expertise.${identity}`))));
  };
  const lines = new Map<string, PcAcquireLine>();
  const add = (kind: PcAcquireLine["kind"], detail: string, label: string, line: {
    apply?: PcBuildPatch; present?: boolean; unticked?: PcAcquireLine["unticked"]; level?: number;
  }) => {
    const key = `${option.id}:${kind}:${detail}`;
    if (lines.has(key)) return;
    lines.set(key, {
      key, kind, label, ...(line.apply ? { apply: line.apply } : {}), ...(line.level !== undefined ? { level: line.level } : {}),
      ...(line.present ? { alreadyPresent: true } : line.unticked ? { unticked: line.unticked } : {}),
    });
  };
  const choices = pcAcquireChoices(option, context);

  // A class or subclass plan counts its own class's copies, so another class's copy of a shared option
  // does not stand in for this one's. A copy without a class link counts for every class.
  const grantClass = isPcOriginKind(option.kind) ? entry?.id : held?.classId;
  // One that a save marked as added by hand counts only for the owner that gave it.
  const heldCount = (id: number, planClass: PcClassId | undefined) => build.features.filter(feature => feature.source.catalogId === id
    && (!feature.source.applied?.includes(PC_COPY_MARK) || feature.source.applied.includes(PC_AWARD_MARK + owner))
    && (planClass === undefined || feature.classId === undefined || feature.classId === planClass)).length;
  // A repeatable feat a species or background prints is its own copy, as a feat picked for one is: the Human's Magic
  // Initiate does not stand in for the Acolyte's. A copy without a known source counts for either. Any other feat is held
  // once, so the Human's Tough is the Farmer's too.
  const ownFeats = option.kind === "species" || option.kind === "background";
  const countOf = (target: { id: number; name: string; kind: PcCatalogKind; repeatable?: boolean }) => ownFeats && target.kind === "feat" && pcMayRepeat(target)
    ? build.features.filter(feature => feature.source.catalogId === target.id && (pcCopyOwner(feature) ?? owner) === owner).length
    : heldCount(target.id, pcGrantClassId(option.kind, target.kind, grantClass));
  const seen = new Map<number, number>();
  const pairTargets = new Set<number>();
  const addFeature = (target: { id: number; name: string; kind: PcCatalogKind; repeatable?: boolean; once?: boolean; printings?: number[] }, level: number | undefined, choice?: string, copy = 1) => {
    // A pick is released by its owner and choice. Another answer's copy cannot satisfy it.
    let detail: string;
    let present: boolean;
    if (choice !== undefined) {
      detail = pcPickDetail(choice, target.id, copy);
      // Another printing of the target held for this choice is the pick already.
      present = build.features.filter(({ source: { catalogId }, from }) => (catalogId === target.id
        || (catalogId !== undefined && target.printings?.includes(catalogId))) && from?.choice === choice && from.ref === owner).length >= copy
        // One feat for every species, background and feature that names it, unless it can repeat.
        || (target.once === true && (copy > 1 || pcHoldsSharedFeat(build, target.id)));
      // A printed feature or its replacement, or an armor model: a copy held from before it was a choice counts, so
      // none is added twice. So does the other pair's copy of an improvement both share.
      const definition = option.choices.find(entry => entry.key === choice);
      if (!present && copy === 1 && definition && pcAdoptsHeld(option, definition)) {
        present = pairTargets.has(target.id) || !!pcHeldCopy(build.features, target.id, pcGrantClassId(option.kind, target.kind, grantClass))
          || (isPcPrintedPairChoice(option, definition) && build.features.some(feature => feature.source.catalogId === target.id && feature.from?.ref === owner));
        pairTargets.add(target.id);
      }
    } else {
      const nth = (seen.get(target.id) ?? 0) + 1;
      seen.set(target.id, nth);
      detail = nth > 1 ? `${target.id}.${nth}` : String(target.id);
      present = countOf(target) >= nth;
    }
    add("feature", detail, target.name, {
      apply: { kind: "feature", optionId: target.id, name: target.name, optionKind: target.kind, ...(level !== undefined ? { level } : {}) },
      present, level,
    });
  };
  /** A feature's pick of another one the choice lists and shows, or takes by family. Its level is the choice's, else the parent's own. */
  const addFeaturePick = (choice: PcCatalogChoice, target: { id: number; name: string; kind: PcCatalogKind; hidden?: boolean; repeatable?: boolean; printings?: number[] }, copy?: number) => {
    if (target.hidden || target.id === option.id || !pcPickIsFeature(option.kind, target.kind)) return;
    addFeature({ ...target, once: target.kind === "feat" && !pcMayRepeat(target) }, choice.level ?? held?.level ?? option.level, choice.key, copy);
  };
  if (!isPcOriginKind(option.kind)) {
    add("feature", String(option.id), option.name, {
      apply: { kind: "feature", optionId: option.id, name: option.name, optionKind: option.kind, ...(option.level !== undefined ? { level: option.level } : {}) },
      present: owner !== undefined, level: option.level,
    });
  }

  if (option.kind === "class" && entry) {
    const rulesHeld = hasRules(entry, "spellcasting", metadata.spellcasting);
    if (metadata.hitDie) {
      const { faces } = metadata.hitDie;
      add("hitDie", "class", `Hit Die d${faces}`, { apply: { kind: "hitDie", hitDie: faces }, present: entry.hitDie === faces || rulesHeld });
    }
    add("classRules", "class", `${option.name} rules`, {
      apply: { kind: "classRules", block: "spellcasting", ...(metadata.spellcasting ? { spellcasting: metadata.spellcasting } : {}) }, present: rulesHeld,
    });
  }
  if (option.kind === "subclass" && entry && metadata.spellcasting) {
    add("classRules", "subclass", `${option.name} spellcasting`, {
      apply: { kind: "classRules", block: "subclassSpellcasting", spellcasting: metadata.spellcasting },
      present: hasRules(entry, "subclassSpellcasting", metadata.spellcasting),
    });
  }

  // Saving throws and full proficiencies come from the starting class only.
  const starting = isStartingClass(option, build, entry);
  // A saving throw names its exact code or ability, and keeps the level it arrives at, as every other line (02-R3, R12).
  const addSave = (value: string, detail = value, level?: number) => {
    const ability = pcSaveOf(value);
    if (ability) add("save", detail, `${ability.toUpperCase()} saving throws`, {
      apply: { kind: "save", ability }, present: ["proficient", "expertise"].includes(build.saves[ability]?.rank ?? ""), level,
    });
  };
  const addSkill = (value: string, detail = value, level?: number) => {
    const skill = skillOf(value);
    if (skill) add("skill", detail, titleCase(skill), {
      apply: { kind: "skill", skill }, present: ["proficient", "expertise"].includes(build.skills[skill]?.rank ?? ""), level,
    });
  };
  const addExpertise = (skill: PcSkill, detail: string, level?: number) => add("skill", detail, `${titleCase(skill)} Expertise`, {
    apply: { kind: "skill", skill, rank: "expertise" }, present: build.skills[skill]?.rank === "expertise", level,
  });
  /** `value` is the name written to the list; `key` the value's stable key when it has one (a typed answer), which identifies it. */
  const addTraining = (list: PcTrainingList, value: string, detail: string, level?: number, rank?: "expertise", key = value) => add("training", detail, rank ? `${value} Expertise` : value, {
    apply: { kind: "training", list, value, ...(rank ? { rank } : {}) },
    present: rank ? list === "tools" && pcHoldsExpertise(build, "tool", key)
      : build.training[list].some(known => pcHeldIdentity(list, known) === pcHeldIdentity(list, key)),
    level,
  });
  /** One training value into its destination, at its rank (Expertise after the proficiency). */
  const addTo = (category: PcTrainingCategory, value: string, label: string, detail: string, level?: number, rank?: PcCatalogProficiency["rank"]) => {
    if (category === "save") return addSave(value, detail, level);
    if (category === "skill") {
      const skill = skillOf(value);
      if (!skill) return;
      if (rank !== "expertise" || !grantedInPlan("skill", skill)) addSkill(skill, detail, level);
      if (rank === "expertise") addExpertise(skill, `${detail}.expertise`, level);
      return;
    }
    const list = PC_TRAINING_LISTS[category];
    if (rank !== "expertise" || !grantedInPlan("tool", value)) addTraining(list, label, detail, level, undefined, value);
    if (rank === "expertise" && category === "tool") addTraining(list, label, `${detail}.expertise`, level, "expertise", value);
  };
  /** Whether an earlier line of this plan gives this training (a fixed grant before the choice that needs it). */
  const grantedInPlan = (category: PcTrainingCategory, value: string) => {
    const identity = pcTrainingIdentity(category, value);
    return [...lines.values()].some(({ apply }) => (apply?.kind === "skill" && !apply.rank && `skill:${apply.skill}` === identity)
      || (apply?.kind === "save" && `save:${apply.ability}` === identity)
      || (apply?.kind === "training" && !apply.rank && pcHeldIdentity(apply.list, apply.value) === identity));
  };
  const holds = (category: PcTrainingCategory, value: string) => pcHoldsTraining(build, category, value) || grantedInPlan(category, value);
  const addProficiency = ({ kind, value, label, rank }: PcCatalogProficiency) =>
    addTo(kind, value, label, kind === "save" || kind === "skill" ? value : `${kind}.${value}`, undefined, rank);
  if (starting) metadata.savingThrows?.forEach(value => addSave(value));
  if (option.kind === "class") (starting ? metadata.startingProficiencies : metadata.multiclassProficiencies)?.forEach(addProficiency);
  // A background's custom part stands in for its standard one: the replaced lines are not offered.
  const custom = backgroundCustomOf(option, build);
  // Only the selected alternative's grants (14b), and a species' grants its lineage does not replace.
  const selected = selectedBranches(option, context);
  const replaced = option.kind === "species" ? speciesReplaced(option, context) : new Set<string>();
  const parentGrants = replaced.size > 0 ? pcParentGrants(option) : undefined;
  const kept = <T extends Branched>(list: readonly T[] | undefined, ids?: readonly { id: string }[]) =>
    (list ?? []).filter((entry, index) => inSelected(selected)(entry) && !(ids && replaced.has(ids[index].id)));
  kept(metadata.proficiencies, parentGrants?.proficiencies)
    .filter(({ kind }) => !(kind === "skill" && custom?.skills) && !(kind === "tool" && custom?.tools)).forEach(addProficiency);

  const applied = (owner && pcOriginAt(build, owner)?.applied) ?? [];
  for (const [mode, distance] of Object.entries(metadata.speeds ?? {})) {
    if (branchOfSpeed(option, mode)) continue;
    // A species or lineage sets the walking speed once and marks it (`speed.walk.<distance>`), so a raised
    // or typed speed is not lowered on later opens while a Compendium speed change offers the new value once.
    const exact = mode === "walk" && (option.kind === "species" || option.kind === "lineage");
    const current = entity?.speeds[mode];
    const mark = exact ? `speed.walk.${distance}` : undefined;
    add("speed", mode, `${titleCase(mode)} speed ${distance} ft.`, {
      apply: { kind: "speed", mode, distance },
      present: mark !== undefined ? applied.includes(mark) || current === distance : current !== undefined && current >= distance,
    });
  }
  // A speed equal to the walking speed is a relation the sheet derives while the line's mark is held (08).
  for (const relation of kept(metadata.walkingSpeeds)) {
    const barred = relation.restriction === "noHeavyArmor" ? "heavy armor" : relation.restriction ? "medium or heavy armor" : undefined;
    add("speed", `${relation.mode}.walking`, `${titleCase(relation.mode)} speed equal to walking speed${barred ? ` (not in ${barred})` : ""}`, {
      apply: { kind: "speed", mode: relation.mode, relativeTo: "walk", ...(relation.restriction ? { restriction: relation.restriction } : {}), ...(relation.branch ? { branch: relation.branch } : {}) },
      present: applied.includes(pcWalkingMark(relation)),
    });
  }
  const traits = applied.flatMap(readTrait);
  const addTrait = (apply: Trait, detail: string, level?: number) => {
    if (apply.kind !== "speed" && apply.grantId && replaced.has(apply.grantId)) return;
    add(apply.kind, detail, pcTraitLabel(apply), { apply, present: traits.some(entry => sameTrait(entry, apply)), level });
  };
  for (const [mode, distance] of Object.entries(metadata.speeds ?? {})) {
    const branch = branchOfSpeed(option, mode);
    if (branch && inSelected(selected)({ branch })) addTrait({ kind: "speed", mode, distance, branch }, mode);
  }
  for (const [sense, distance] of Object.entries(metadata.senses ?? {})) addTrait({ kind: "sense", sense, distance }, `${sense}.${distance}`);
  for (const [index, effect] of (metadata.senseEffects ?? []).entries()) {
    if (!inSelected(selected)(effect)) continue;
    const grantId = effect.grantId ?? `${effect.sense}-${effect.mode}-${index + 1}`;
    addTrait({ kind: "sense", ...effect, grantId }, `${grantId}.${effect.distance}`);
  }
  for (const [index, { level, ...grant }] of (metadata.defenses ?? []).entries()) {
    // The stored mark keeps no level: once given, the line is the owner's like any other.
    if (inSelected(selected)(grant) && reached(level)) {
      addTrait({ kind: "defense", ...grant }, grant.grantId ?? `${grant.category}.${grant.value}.${index + 1}`, level);
    }
  }

  const increaseLabel = (ability: PcAbility, amount: number, mark: string) => amount === 0 && entity && !applied.includes(mark)
    ? `${ability.toUpperCase()} stays at ${entity.abilityScores[ability]}` : `${ability.toUpperCase()} ${signed(amount)}`;
  const addIncrease = (ability: PcAbility, amount: number, mark: string, level?: number, capped = false) => add("abilityIncrease", mark, increaseLabel(ability, amount, mark), {
    apply: { kind: "abilityIncrease", ability, amount, mark, ...(capped ? { capped } : {}) }, present: applied.includes(mark), unticked: "abilityIncrease", level,
  });
  const ignored = context.answered ? undefined : pcIgnoredIncreases(option, build, context.options, applied);
  for (const ability of custom?.abilities ? [] : ABILITY_KEYS) {
    const fixed = kept(metadata.abilityIncreases, parentGrants?.increases.length === metadata.abilityIncreases?.length ? parentGrants?.increases : undefined)
      .filter(increase => abilityOf(increase.ability) === ability);
    const printed = fixed.reduce((sum, increase) => sum + increase.amount, 0);
    const mark = `fixed.${ability}`;
    if (ignored?.fixed(mark)) continue;
    // A held increase is the points it gave. One not held yet gives what fits under its maximum, and is left out at it.
    const amount = applied.includes(mark) ? pcCappedPoints(applied, mark) ?? printed
      : context.answered || !entity ? printed
        : fixed.reduce((sum, increase) => sum + (increase.ceiling
          ? pcFittingPoints(entity.abilityScores[ability] + sum, increase.amount, increase.ceiling) : increase.amount), 0);
    if (printed === 0 || amount === 0) continue;
    addIncrease(ability, amount, mark, undefined, amount !== printed);
  }

  // Options offered by a choice are links of the option too, but only a pick grants one.
  const offered = new Set(option.choices.flatMap(choice => "options" in choice ? choice.options.map(target => target.id) : []));
  const subclassId = option.kind === "class" ? entry?.subclass?.catalogId : undefined;
  const subclass = subclassId === undefined ? undefined : context.options?.get(subclassId);
  // A subclass the viewer cannot see is not read here: the sheet read names what it leaves out.
  const leftOut = option.kind === "class" && entry?.subclass && subclassId === undefined ? context.leftOut?.[entry.id] : undefined;
  for (const reference of option.references) {
    if (reference.relation !== "progression" && reference.relation !== "feature" && reference.relation !== "grant") continue;
    if (custom?.feat !== undefined && reference.option.kind === "feat") continue;
    const level = reference.level ?? (reference.relation === "grant" ? undefined : reference.option.level);
    if (leftOut?.includes(reference.option.id) || pcReplacesClassFeature(subclass, { ...reference.option, level })) continue;
    if (reached(level) && !offered.has(reference.option.id)) addFeature(reference.option, level);
  }

  const withClass = castsWithClass(option, entry);
  const sources = withClass ? pcClassSpellSources(build, entry) : build.spellSources.filter(ownSource(option, owner));
  // Number repeated grants within a package before filtering by level, so reaching a
  // second copy cannot change the identity of one already held.
  const marks = pcSpellMarks(owner && pcOriginAt(build, owner));
  const repeats = new Map<string, Set<string>>();
  const grantKey = ({ name, source, spellGrant, printedGrantKey }: PcCatalogSuggestion) => spellGrant
    && (printedGrantKey ?? pcSpellKey(spellGrant.groupId, name.toLowerCase(), source.toLowerCase()));
  const ownKeys = new Set((metadata.spellSuggestions ?? []).map(grantKey));
  const suggestions = (metadata.spellSuggestions ?? []).flatMap(suggestion => {
    const { name, source, group, spellGrant, mode, level } = suggestion;
    if (mode === "expanded" || replaced.has(PC_SPECIES_SPELLS)) return [];
    let detail = [group, name, source].filter(Boolean).join("|").toLowerCase();
    if (spellGrant) {
      const current = pcSpellKey(spellGrant.groupId, name.toLowerCase(), source.toLowerCase());
      detail = "grant." + grantKey(suggestion);
      const variants = repeats.get(detail) ?? new Set<string>();
      // Deduplicate the same offer within this revision only. Keep payment out of the saved key.
      const variant = JSON.stringify([mode, spellGrant.levelBasis, level, spellGrant.daily?.per]);
      if (variants.has(variant)) return [];
      repeats.set(detail, variants.add(variant));
      const suffix = variants.size > 1 ? `.${variants.size}` : "";
      detail += suffix;
      // A character acquired after an earlier rename can still hold the live key. When spells trade
      // names that key belongs to the other grant, so it never identifies this one.
      if (suggestion.printedGrantKey && !ownKeys.has(current)) {
        const live = "grant." + current + suffix;
        const line = spellLine(`${option.id}:spell:${live}`, { name, source, mode: "known", spellGrant });
        if (marks.some(mark => mark.line === line)) detail = live;
      }
    }
    return spellOffered(option, suggestion, selected, context, limit) ? [{ suggestion, detail }] : [];
  });
  const spellChoices = choices.filter(choice => choice.kind === "spell" && !choice.filter.known && !choice.key.includes("-expanded-"));
  const castingChoice = withClass ? undefined : choices.find(isCastingAbilityChoice);
  const slotSpells = pcSlotFeatSpells(option, context);
  const grantsCasting = withClass ? metadata.spellcasting !== undefined
    : suggestions.length > 0 || slotSpells.length > 0 || spellChoices.length > 0 || castingChoice !== undefined
      || (metadata.spellcasting !== undefined && !CLASS_KINDS.includes(option.kind) && !replaced.has(PC_SPECIES_SPELLS));
  if (grantsCasting) {
    add("spellSource", withClass ? "class" : "own", `${option.name} spells`, {
      apply: { kind: "spellSource" }, present: sources.some(source => !withClass || source.classId !== undefined),
      unticked: castingChoice && !castingAbility(option, spellAnswers, castingChoice) ? "choice" : undefined,
    });
  }
  const addSpell = (spell: PcGrantSpell, detail: string, offer: SpellOffer, unticked?: "choice") => {
    const group = spellGroup(option, offer);
    const ability = group && groupAbility(option, spellAnswers, group);
    const grant = {
      ...spell, ...(offer.level ? { level: offer.level } : {}), ...(offer.spellGrant ? { spellGrant: offer.spellGrant } : {}),
      ...(group?.branch ? { branch: group.branch } : {}), ...(ability ? { ability } : {}),
    };
    const line = spellLine(`${option.id}:spell:${detail}`, grant);
    const present = spell.choice && spell.spellId !== undefined && isPcBookChoice(pcChoiceDefinition(option, spell.choice))
      ? pcBookChoiceOwns(marks, sources, spell.choice, spell.spellId)
      : marks.some(mark => mark.line === line && sources.some(source => source.spells.some(entry => entry.id === mark.id)))
      // A rename can precede Update. Don't award the same class spell twice on the next level.
      || (option.kind === "class" && entry && hasFavoredEnemyOffer(build, entry, grant))
      // A school's named cantrip held from before its packages has another line: it is this one.
      || (grant.branch !== undefined && pcSubstitutePackages(option)?.named === grant.branch.alternativeId && pcGivenCopy(option, build, owner).length > 0)
      // A spellbook takes a spell only "if it is not there already" (PHB pp. 118-119).
      || ((!offer.spellGrant || offer.spellGrant.book) && sources.some(source => source.spells.some(known =>
        (!offer.spellGrant || known.inSpellbook === true) && (spell.spellId !== undefined && known.spellId !== undefined ? known.spellId === spell.spellId
          : same(known.name, spell.name) && (!spell.source || !known.source || same(known.source, spell.source))))));
    // A line's level places it on a Level stop: a slot grant's is a spell rank, so its line carries none.
    const at = offer.spellGrant?.levelBasis === "slotLevel" ? undefined : offer.level;
    const revised = !present && spell.preferRevised && option.revisedSpellNames?.includes(spell.name);
    const rune = option.metadata.paladin === "ebon" && runeOf(spell.name);
    const label = rune ? `${spell.name} · ${rune} rune` : revised ? `${spell.name} · XPHB` : spell.name;
    add("spell", detail, label, { apply: { kind: "spell", spell: grant }, unticked, level: at, present });
  };
  const packages = option.choices.some(choice => choice.key === "spell-package");
  const revised = prefersRevisedGrants(option, entry);
  for (const { suggestion, detail } of suggestions) {
    const { name, source, mode } = suggestion;
    addSpell({ name, source, mode: mode === "known" || mode === "innate" ? mode : "prepared",
      ...revised && source.toLowerCase() === "phb" && { preferRevised: true } }, detail, suggestion, packages ? "choice" : undefined);
  }
  for (const { spell, offer, detail } of slotSpells) addSpell(spell, detail, offer);

  const reservedExpertise = new Set<PcSkill>();
  const reservedTools = new Set<string>();
  const substitutes = new Set<string>();
  for (const choice of choices) {
    // A group's question makes no line of its own: open until answered, then its alternative's grants are the plan's.
    if (isPcBranchChoice(choice.key)) {
      if (!selected.has(choice.key.slice(PC_BRANCH_CHOICE.length))) add("feature", `choice.${choice.key}`, choice.label, { unticked: "choice", level: choice.level });
      continue;
    }
    if (choice.kind === "manual") {
      // A typed fallback answer is written to its destination, trimmed and checked (design §2). Other notes grant nothing.
      if (choice.training) {
        const { kind: category } = choice.training;
        // Real, distinct values first, then the quota (09-R1): a repeat or a typo never uses up a place.
        pcTypedAnswer(category, typedAnswers(choice, selections, owner ? pcOriginAt(build, owner) : undefined), choice.training.count).entries
          .forEach(({ value, key }) => addTo(category, value, value, `choice.${choice.key}.${key}`, choice.level));
      }
      continue;
    }
    if (isCastingAbilityChoice(choice)) continue;
    // A weapon mastery award (design §5) grants nothing: its picks are saved answers, checked by `pcMasteryIssue`, and
    // never reach the training below. It stays open until it holds as many distinct offered kinds as it asks for.
    if (isPcMasteryChoice(choice)) {
      const kinds = new Set(selectionsOf(choice, selections).map(pick => pick.key).filter(key => choice.values.some(value => value.value === key)));
      if (kinds.size < choice.count) add("training", `choice.${choice.key}`, choice.label, { unticked: "choice", level: choice.level });
      continue;
    }
    // A substitute is asked only when the character already had its primary grant before this option gave it.
    const primary = choice.kind === "proficiency" && choice.substituteFor ? substitutePrimary(option, choice.substituteFor) : undefined;
    // A replay of stored answers (`answered`) keeps a substitute already taken after its trigger goes (15-R3). One the
    // option's own grant closed was never taken.
    if (choice.kind === "proficiency" && choice.substituteFor
      && (!primary || (!substituteOpen(option, context, owner, primary) && !(context.answered && keptSubstitute(build, owner, primary) && selectionsOf(choice, selections).length > 0)))) continue;
    if (choice.kind === "spell" && !spellChoices.includes(choice)) continue;
    let picks = selectionsOf(choice, selections);
    const at = (value: string | number) => `choice.${choice.key}.${value}`;
    const saved = primary && context.saved?.find(answer => answer.key === choice.key)?.selections;
    const replayed = choice.kind === "proficiency" && saved?.length === choice.count && picks.length === choice.count
      && picks.every(pick => saved.some(entry => entry.key === pick.key));
    /**
     * A typed value's pick, by one rule for skill and proficiency choices (design §2, 02-R7, R11): only a real eligible
     * answer counts, judged before this answer with what the plan gave earlier, and compared by its stable key, never its
     * label. An answer already taken made its own value held, so only a new one is judged on what the character holds.
     * In the client's preview a saved pick at Expertise gave that Expertise itself, also beside a pick that changes.
     */
    const kept = (pick: PcFeatureChoiceSelection) => context.saved?.some(answer => answer.key === choice.key
      && answer.selections.some(entry => entry.key === pick.key));
    const takeTyped = (pick: PcFeatureChoiceSelection, value: PcCatalogValue, typed: { category: PcTrainingCategory; key: string }) => {
      const identity = pcTrainingIdentity(typed.category, typed.key);
      const judged = !context.answered && !replayed;
      const has = holds(typed.category, typed.key);
      if (judged && value.eligibility === "untrained" && has) return false;
      // Expertise on a value the character lacks gives the proficiency first (design §2), unless it must be held already.
      if (value.eligibility === "proficient" && !has) return false;
      if (judged && value.rank === "expertise" && !kept(pick) && pcHoldsExpertise(build, typed.category, typed.key)) return false;
      if (primary) {
        // A substitute is a different value than its primary, untrained, and fills one slot.
        if (identity === pcFixedIdentity(primary) || (judged && has) || substitutes.has(identity)) return false;
        substitutes.add(identity);
      }
      addTo(typed.category, typed.key, value.label, at(pick.key), choice.level, value.rank === "expertise" ? "expertise" : undefined);
      return true;
    };
    let kind: PcAcquireLine["kind"];
    switch (choice.kind) {
      case "skill": {
        kind = "skill";
        // An upgrading pick keeps what it was taken as: by its stored answer, else by what the character holds now.
        const taken = !choice.upgrade ? undefined : context.answered ? selections.find(answer => answer.key === choice.key)
          : (context.persisted ?? context.saved)?.find(answer => answer.key === choice.key
            && picks.length === answer.selections.length && picks.every(pick => answer.selections.some(entry => entry.key === pick.key)));
        picks = picks.filter(pick => {
          const value = choice.values.find(entry => entry.value === pick.key);
          const typed = value && pcTypedTraining(value);
          if (typed) return typed.category === "skill" && takeTyped(pick, value!, typed);
          if (value?.category !== undefined) return false;
          const skill = skillOf(pick.key);
          if (choice.upgrade && skill && (taken ? taken.rank === "expertise" : holds("skill", skill))) addExpertise(skill, `${at(pick.key)}.expertise`, choice.level);
          else addSkill(pick.key, at(pick.key), choice.level);
          return true;
        });
        break;
      }
      case "expertise": {
        kind = "skill";
        // A skill this plan gives before the choice counts as held (a feat's own skill pick), unless another answer
        // claims it, held or not (10cut-A3). A pick the
        // character is not proficient in adds nothing and leaves the choice open. The request's own answers are judged
        // in order: a skill an earlier Expertise choice of this plan took is taken (10cut-A3).
        const granted = [...lines.values()].flatMap(line => line.apply?.kind === "skill" && !line.apply.rank ? [line.apply.skill] : []);
        const eligible = pcExpertiseSkills(build, owner, [choice.key, ...selections.map(answer => answer.key)], granted);
        reservedExpertise.forEach(skill => eligible.delete(skill));
        if (!context.answered) {
          context.doubled?.forEach(skill => eligible.delete(skill));
          for (const { apply } of lines.values()) if (apply?.kind === "skill" && apply.rank) eligible.delete(apply.skill);
        }
        picks = picks.filter(pick => {
          const value = choice.values.find(entry => entry.value === pick.key);
          const typed = value && pcTypedTraining(value);
          if (value?.category !== undefined && !typed) return false;
          // A tool at Expertise (PHB Rogue's thieves' tools): held or given earlier in this plan, not raised already.
          if (typed?.category === "tool") {
            const identity = pcTrainingIdentity("tool", typed.key);
            if (!holds("tool", typed.key) || reservedTools.has(identity)) return false;
            if (!context.answered && pcHoldsExpertise(build, "tool", typed.key) && !raisedHere(choice.key, pick.key, identity)) return false;
            addTraining("tools", value!.label, at(pick.key), choice.level, "expertise", typed.key);
            reservedTools.add(identity);
            return true;
          }
          const skill = skillOf(typed?.key ?? pick.key);
          if (!skill || !eligible.has(skill)) return false;
          addExpertise(skill, at(typed ? pick.key : skill), choice.level);
          reservedExpertise.add(skill);
          return true;
        });
        break;
      }
      case "proficiency":
        kind = choice.values.length && choice.values.every(pcDefenseValue) ? "defense" : "training";
        if (kind === "defense" && (picks.length > choice.count || new Set(picks.map(pick => pick.key)).size !== picks.length)) picks = [];
        picks = picks.filter(pick => {
          const value = choice.values.find(entry => entry.value === pick.key);
          if (value && pcDefenseValue(value)) {
            const { category } = value;
            addTrait({ kind: "defense", category, value: value.value.slice(category.length + 1), choice: choice.key, branch: choice.branch }, at(pick.key), choice.level);
            return true;
          }
          const typed = value && pcTypedTraining(value);
          if (!typed) {
            // An older untyped value goes where its choice says: a save to saves (07-F002), anything else to its list.
            if (value?.category !== undefined || (!value && choice.values.length > 0)) return false;
            const category = pcLegacyChoiceCategory(choice) ?? "tool";
            if (category === "save") addSave(pick.key, at(pick.key), choice.level);
            else if (category === "skill") addSkill(pick.key, at(pick.key), choice.level);
            else addTraining(PC_TRAINING_LISTS[category], pick.label, at(pick.key), choice.level);
            return true;
          }
          return takeTyped(pick, value!, typed);
        });
        break;
      case "ability":
      case "weightedAbility": {
        kind = "abilityIncrease";
        const answer = selections.find(entry => entry.key === choice.key);
        const abilities = picks.map(pick => pcSaveOf(pick.key));
        const weights = choice.kind === "weightedAbility" ? choice.distributions.find(distribution =>
          distribution.length === picks.length && distribution.every((weight, i) => weight === picks[i].weight && (context.answered || weight === answer?.distribution?.[i]))
          && (context.answered || answer?.distribution?.length === distribution.length)) : undefined;
        const linked = choice.kind === "ability" && choice.linkedSave;
        const printed = (i: number) => weights?.[i] ?? ("amount" in choice ? choice.amount : undefined) ?? 1;
        // With no placement that fits, the maximum wastes a point of the ones that waste the fewest. It forbids nothing.
        const wasting = weights && entity && choice.kind === "weightedAbility" && pcWastingPlacements(choice, weights, entity.abilityScores)
          .some(placed => placed.every((ability, i) => ability === abilities[i]));
        const amount = (i: number, mark: string) => applied.includes(mark) ? pcCappedPoints(applied, mark) ?? printed(i)
          : wasting && !context.answered && choice.ceiling ? pcFittingPoints(entity.abilityScores[abilities[i]!], printed(i), choice.ceiling) : printed(i);
        // Judge the whole distribution before making either line. A stale or malformed answer leaves one open choice.
        const complete = choice.kind === "weightedAbility" ? !!weights
          : picks.length <= choice.count && !answer?.distribution && picks.every(pick => pick.weight === undefined);
        // An answer to a choice the option no longer has can be an earlier form of this award. A package's is its own.
        const conflicting = !context.answered && pcAbilityAward(option, choice.key)
          && selections.some(entry => !pcChoiceDefinition(option, entry.key));
        const legal = complete && !conflicting && new Set(abilities).size === picks.length
          && selections.filter(entry => entry.key === choice.key).length === 1
          && abilities.every((ability, i) => ability && choice.values.some(value => value.value === picks[i].key)
            && (context.answered || applied.includes(at(ability)) || (
              !(linked === "untrained" && holds("save", ability))
              && (!entity || !choice.ceiling || wasting || entity.abilityScores[ability] + printed(i) <= choice.ceiling)
            )));
        if (!legal) picks = [];
        else abilities.forEach((ability, i) => {
          if (!ability) return;
          const given = amount(i, at(ability));
          addIncrease(ability, given, at(ability), choice.level, given !== printed(i));
          if (linked) addSave(ability, at(ability), choice.level);
        });
        break;
      }
      case "spell":
        kind = "spell";
        picks.forEach(pick => {
          const mode = choice.mode ?? /-(innate|prepared)-/.exec(choice.key)?.[1];
          if (pick.spellId !== undefined) addSpell({ name: pick.label, spellId: pick.spellId, mode: mode === "innate" || mode === "prepared" ? mode : "known", choice: choice.key }, at(pick.spellId), choice);
        });
        break;
      default:
        kind = "feature";
        picks.forEach((pick, at) => {
          if (pick.catalogId === undefined) return;
          const copy = picks.slice(0, at + 1).filter(other => other.catalogId === pick.catalogId).length;
          const target = "options" in choice ? choice.options.find(offer => offer.id === pick.catalogId) : undefined;
          if (isPcOriginKind(option.kind)) {
            const picked = context.options?.get(pick.catalogId);
            const kind = target?.kind ?? (choice.kind === "feat" ? "feat" : "optionalFeature");
            // A class's or subclass's pick is a copy of its own.
            const once = ownFeats && kind === "feat" && picked !== undefined && !pcMayRepeat({ name: picked.name, repeatable: picked.metadata.repeatable });
            addFeature({ id: pick.catalogId, name: pick.label, kind, once }, choice.level, choice.key, copy);
          } else if (target) addFeaturePick(choice, target, copy);
          else if (choice.kind === "feat" || choice.kind === "optionalFeature") {
            // A family choice lists nothing: the pick's own detail, read as a player, proves that it can be seen and still fits.
            const picked = context.options?.get(pick.catalogId);
            if (picked && pcFitsFamily(choice, picked)) addFeaturePick(choice, { ...picked, hidden: picked.placement?.hidden === true, repeatable: picked.metadata.repeatable }, copy);
          }
        });
    }
    const count = choice.kind === "weightedAbility" ? 1 : choice.count;
    if (picks.length < count) add(kind, `choice.${choice.key}`, choice.label, { unticked: "choice", level: choice.level });
  }

  // The selected alternative's linked pick of exactly its visible targets comes with it, as a pick of its choice would.
  for (const choice of option.choices) {
    if (!(autoPicked(choice) || isPcPrintedPairChoice(option, choice) && isLinkedChoice(choice)) || !inSelected(selected)(choice)
      || !reached(choice.level) || (custom && pcReplacedByCustom(choice, custom))) continue;
    for (const target of visibleTargets(choice)) {
      if (isPcOriginKind(option.kind)) addFeature(target, choice.level, choice.key);
      // The player's own answer fills the slot, also when its target is hidden or no longer listed.
      else if (!spellAnswers.some(answer => answer.key === choice.key && answer.selections.length > 0)) addFeaturePick(choice, target);
    }
  }

  // A pick whose counter the option that offered it already holds (a variant of its feat) adds no second one.
  const offeredBy = held?.from && build.features.find(feature => `feature:${feature.id}` === held.from!.ref)?.source.catalogId;
  const heldByOwner = (key: string) => offeredBy !== undefined && build.pools.some(pool => pool.resourceKey === key && pool.source.catalogId === offeredBy);
  for (const resource of metadata.resources ?? []) {
    if (replaced.has(pcResourceGrant(resource.key)) || !inSelected(selected)(resource) || heldByOwner(resource.key)) continue;
    if (!pcClassPoolReady(entry, resource.key, resource.capacity.fromClassLevel, classLevel, option)) continue;
    const { capacity } = resource;
    // A table resource that starts at a later level joins the plan then.
    if (capacity.kind === "table") {
      const level = capacity.by === "classLevel" ? classLevel : context.characterLevel;
      if (level !== undefined && capacity.table[Math.min(Math.max(level, 1), capacity.table.length) - 1] === 0
        && !poolLevelBonus(capacity, classLevel ?? 0)) continue;
    }
    const manual = pcManualClassPool(build, option, resource);
    const present = build.pools.some(pool => pool !== manual && isPoolOf(pool, option, resource, entry?.id) && !detachedElsewhere(build, pool, entry?.id));
    if (poolNeedsClass(capacity) && !entry) add("pool", resource.key, resource.label, { present, unticked: "class" });
    // Restoring scaling is an explicit choice. A later level must not restore it by default.
    else add("pool", resource.key, resource.label, { present, apply: { kind: "pool", resource }, unticked: manual ? "choice" : undefined });
  }
  return { lines: [...lines.values()] };
}
