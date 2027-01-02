import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogProficiency, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireLine, PcBuild, PcFeatureChoice, PcFeatureId, PcOrigin, PcOriginRef, PcSkill } from "shared/DTO/pcSheets/types.js";
import { PC_SKILL_ABILITIES } from "../pcSheet.js";
import { isKenseiWeaponChoice, otherKenseiPicks } from "../pcMonk/kensei.js";
import { namedDisciplines } from "../pcMonk/disciplineChanges.js";
import { pcLanguageChoice } from "./languages.js";
import { pcHoldsExpertise, pcHoldsTraining, pcSaveOf, pcSkillOf, pcTrainingIdentity, pcTypedTraining } from "../pcTraining.js";
import {
  backgroundCustomOf, CLASS_KINDS, isPcBuildOriginRef, isStartingClass, ownerFeature, owningClass, type PcAcquireContext, pcAcquireOwner, pcBuildOrigins,
  pcOriginAt, pcTrainingOwners, selectionsOf, storedAnswers,
} from "./origins.js";
import { autoPicked, isPcPrintedPairChoice, inSelected, isCastingAbilityChoice, isPcBranchChoice, PC_BRANCH_CHOICE, pcBranchChoices, pcHeldElsewhere, pcChoiceReplacedByCustom, pcSelectedBranches, selectedBranches } from "./branches.js";
import { PC_SPECIES_SPELLS, speciesLineage, speciesReplaced } from "./lineage.js";
import { pcIgnoredIncreases } from "./originPackage.js";
import { dragonmarkAbility, PC_INITIATE_ABILITY, PC_INVOCATION_ABILITY, pcAdoptedSpellChoices, pcDefaultPackage, pcFollowedAbilities, pcGivenCopy, pcInitiatePackages, spellOffered } from "./casting.js";
import { pcFollowedPackages, pcFollowedPicks } from "./follows.js";
import { fixedLineKey, hasGrantMark, PC_AWARD_MARK, PC_OWN_MARK, PC_PRIOR_MARK, PC_SHARE_MARK, pcIsOutdated, pcLineMark } from "./marks.js";

// ─── Asked choices ────────────────────────────────────────────────────────────

/** A skill by name or typed answer (`skill:arcana`). */
export const skillOf = (value: string) => pcSkillOf(value.replace(/^skill:/i, ""));

/**
 * The skills a choice of Expertise may raise (N2): those the character is proficient in, and those at Expertise set by
 * hand (as on a character built before the choice existed), so a held Expertise can be named as the answer, leaving out
 * every skill another answer claims for Expertise: a feature's, or a class's, subclass's, species' or background's stored
 * one, even before its rank is raised (a claim stored by the same save, 10cut-A1, A3). `asker` is who asks: a feature's
 * own answers are offered again, and an origin's answers to `choiceKeys` (the choice asking, and the others its request
 * answers, which the plan judges in order). `granted` are the skills the asking plan gives before the choice (a feat's
 * own skill pick): they count as held, and a claim elsewhere still leaves them out (10cut-A3).
 */
export function pcExpertiseSkills(build: PcBuild, asker?: PcOriginRef, choiceKeys?: string | readonly string[], granted: Iterable<PcSkill> = []): Set<PcSkill> {
  const answers = [
    ...build.features.flatMap(feature => feature.choices.map(choice => ({ ref: `feature:${feature.id}` as const, choice }))),
    ...pcBuildOrigins(build).flatMap(({ ref, origin }) => isPcBuildOriginRef(ref) ? (origin.choices ?? []).map(choice => ({ ref, choice })) : []),
  ];
  const keys = new Set(typeof choiceKeys === "string" ? [choiceKeys] : choiceKeys);
  const own = (ref: PcOriginRef, key: string) => ref === asker && (ref.startsWith("feature:") || keys.has(key));
  const claimed = new Set(answers.filter(({ ref, choice }) => choice.rank === "expertise" && !own(ref, choice.key))
    .flatMap(({ choice }) => choice.selections.flatMap(selection => skillOf(selection.key) ?? [])));
  const given = new Set(granted);
  return new Set((Object.keys(PC_SKILL_ABILITIES) as PcSkill[]).filter(skill => {
    const rank = build.skills[skill]?.rank;
    return (rank === "proficient" || rank === "expertise" || given.has(skill)) && !claimed.has(skill);
  }));
}

/**
 * The skills at Expertise that an option some owner holds grants outright (Aberrant Anatomy's Perception). Expertise on
 * them again gives nothing, so no Expertise choice offers them. An owner whose option is not in `options` is not read.
 */
export function pcDoubledSkills(build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): Set<PcSkill> {
  return new Set(pcTrainingOwners(build).flatMap(({ origin, selections }) => {
    const option = origin.catalogId === undefined ? undefined : options.get(origin.catalogId);
    if (!option) return [];
    const selected = pcSelectedBranches(option, [], selections);
    return (option.metadata.proficiencies ?? []).flatMap(entry => {
      const skill = entry.kind === "skill" && entry.rank === "expertise" && inSelected(selected)(entry) ? skillOf(entry.value) : undefined;
      return skill && build.skills[skill]?.rank === "expertise" ? [skill] : [];
    });
  }));
}

/**
 * `build` with `rank` on each upgrade answer of the feature `ref` whose accepted lines (`added`) raised its pick to
 * Expertise, so a replay gives that and no proficiency.
 */
export function pcWithUpgradeRanks(build: PcBuild, ref: PcOriginRef, option: PcCatalogOptionDetail, added: readonly PcAcquireLine[]): PcBuild {
  const raised = new Set(option.choices.flatMap(choice => choice.kind === "skill" && choice.upgrade
    && added.some(line => line.apply?.kind === "skill" && line.apply.rank && line.key.startsWith(`${option.id}:skill:choice.${choice.key}.`)) ? [choice.key] : []));
  if (!raised.size) return build;
  return { ...build, features: build.features.map(feature => `feature:${feature.id}` !== ref ? feature
    : { ...feature, choices: feature.choices.map(answer => raised.has(answer.key) ? { ...answer, rank: "expertise" as const } : answer) }) };
}

/** An upgrading skill pick that got Expertise, by its holding feature. */
export interface PcUpgradeAnswer {
  featureId: PcFeatureId;
  key: string;
  skill: PcSkill;
}

export function pcUpgradeAnswers(build: PcBuild, options: ReadonlyMap<number, PcCatalogOptionDetail>): PcUpgradeAnswer[] {
  return build.features.flatMap(feature => {
    const option = feature.source.catalogId === undefined ? undefined : options.get(feature.source.catalogId);
    return feature.choices.flatMap(answer => answer.rank !== "expertise"
      || !option?.choices.some(choice => choice.key === answer.key && choice.kind === "skill" && choice.upgrade) ? []
      : answer.selections.flatMap(pick => {
        const skill = skillOf(pick.key);
        return skill ? [{ featureId: feature.id, key: answer.key, skill }] : [];
      }));
  });
}

/**
 * `build` with no rank on the upgrade answers of these skills, whose last other proficiency goes: the pick then gives the
 * proficiency itself (XPHB p205), and keeps doing so if the training comes back.
 */
export function pcWithoutUpgradeRanks(build: PcBuild, answers: readonly PcUpgradeAnswer[]): PcBuild {
  if (answers.length === 0) return build;
  return { ...build, features: build.features.map(feature => ({ ...feature, choices: feature.choices.map(answer => {
    if (!answers.some(entry => entry.featureId === feature.id && entry.key === answer.key)) return answer;
    const plain = { ...answer };
    delete plain.rank;
    return plain;
  }) })) };
}

/** The skill an Expertise answer names, plain (`stealth`) or typed (`skill:stealth`). */
export const pcExpertiseSkillOf = (key: string): PcSkill | undefined => skillOf(key);

/**
 * Whether an Expertise choice offers a value: a skill among `eligible` (pcExpertiseSkills), or a tool the character
 * holds or this plan gives (`toolsGiven`, by name), as the plan judges it. `own` are the values the edited answer already
 * holds, which stay offered.
 */
export function pcExpertiseOffers(value: PcCatalogValue, eligible: ReadonlySet<PcSkill>, build: PcBuild, toolsGiven: readonly string[] = [], own: readonly string[] = []): boolean {
  const typed = pcTypedTraining(value);
  if (typed?.category === "tool") {
    const identity = pcTrainingIdentity("tool", typed.key);
    // A tool already at Expertise is not raised again, unless the answer being edited is the one that raised it (09-R5).
    if (pcHoldsExpertise(build, "tool", typed.key) && !own.includes(value.value)) return false;
    return pcHoldsTraining(build, "tool", typed.key) || toolsGiven.some(name => pcTrainingIdentity("tool", name) === identity);
  }
  if (typed && typed.category !== "skill") return false;
  const skill = skillOf(value.value);
  return skill !== undefined && eligible.has(skill);
}

/**
 * The packages a feat may take, by alternative id: a held one the background granted by naming only some
 * (`grantedPackages`), and one that follows a Magic Initiate those of the lists the character's hold. Undefined when the
 * feat came from elsewhere, or what decides it cannot be read: it offers every package.
 */
export function pcGrantedPackages(option: PcCatalogOptionDetail, context: PcAcquireContext): string[] | undefined {
  if (option.kind !== "feat" || !option.metadata.groups) return undefined;
  const initiates = pcInitiatePackages(option, context);
  if (initiates) return [...initiates.keys()];
  const { background } = context.build;
  const owner = pcAcquireOwner(option, context);
  const source = owner && pcOriginAt(context.build, owner);
  if (background?.catalogId === undefined || !source?.applied?.includes(`${PC_AWARD_MARK}background`)) return undefined;
  const allowed = context.options?.get(background.catalogId)?.metadata.grantedPackages;
  const named = option.metadata.groups.flatMap(group => group.alternatives.flatMap(({ id }) => allowed?.includes(id) ? [id] : []));
  return named.length > 0 ? named : undefined;
}

/** The casting abilities a feat that follows another may take, with its chosen package where it has some. Undefined: any of them. */
export function pcInitiateAbilities(option: PcCatalogOptionDetail, context: PcAcquireContext): ReadonlySet<string> | undefined {
  const packages = pcInitiatePackages(option, context);
  const chosen = new Set(selectedBranches(option, context).values());
  const abilities = option.metadata.groups
    ? new Set([...packages ?? []].flatMap(([id, held]) => chosen.size === 0 || chosen.has(id) ? [...held] : []))
    : pcFollowedAbilities(option, context);
  return abilities.size > 0 ? abilities : undefined;
}

/**
 * Whether the lineage pick must come before a species' choice every lineage of it settles (`context: "lineage"`, the
 * Dragonborn's resistance by its color): none is picked, one still asks for its own, or it cannot be read. With every
 * lineage hidden there is nothing to pick, so the choice is asked.
 */
function awaitsLineage(species: PcCatalogOptionDetail, context: PcAcquireContext): boolean {
  const asks = (option: PcCatalogOptionDetail) => option.choices.some(choice => choice.kind === "lineage" && choice.options.some(target => !target.hidden));
  const { details, known } = speciesLineage(species, context);
  return !known || asks(details.at(-1) ?? species);
}

/**
 * The choices that can be answered at the context's level. A class asks either its starting or its
 * multiclass questions.
 */
export function pcAcquireChoices(option: PcCatalogOptionDetail, context: PcAcquireContext): PcCatalogChoice[] {
  const entry = owningClass(option, context);
  const classLevel = context.classLevel ?? entry?.level;
  const limit = CLASS_KINDS.includes(option.kind) && classLevel !== undefined ? classLevel : context.characterLevel;
  const starting = isStartingClass(option, context.build, entry);
  const custom = backgroundCustomOf(option, context.build);
  // A group's question comes first; then only the selected alternative's choices, less the picks it makes itself (14b).
  const selected = selectedBranches(option, context);
  const replaced = option.kind === "species" ? speciesReplaced(option, context) : undefined;
  const own = option.choices.filter(choice => inSelected(selected)(choice) && !autoPicked(choice) && !isPcPrintedPairChoice(option, choice) && !replaced?.has(choice.key) && !(entry && choice.key === PC_INVOCATION_ABILITY)
    && !(replaced?.has(PC_SPECIES_SPELLS) && (choice.kind === "spell" || isCastingAbilityChoice(choice)))
    && !(choice.kind === "proficiency" && choice.substituteFor !== undefined && replaced?.has(choice.substituteFor)));
  // A character granted the named spell before the grant had packages, and holding it from nothing else, was granted
  // rightly: the question stays closed.
  const holder = pcAcquireOwner(option, context);
  const holderOrigin = holder ? pcOriginAt(context.build, holder) : undefined;
  const fitting = pcGivenCopy(option, context.build, holder).length > 0 ? pcDefaultPackage(option, context.build, holder) : undefined;
  const settled = fitting && !fitting.substitute && !selected.has(fitting.groupId) ? fitting.key : undefined;
  // An outdated owner still holding old fixed spells or fixed-unlock rules waits for Update before opening their new choices.
  const waitingUpdate = !context.answered && holderOrigin && pcIsOutdated(holderOrigin, option)
    ? new Set([
      ...pcAdoptedSpellChoices(context.build, holder, option).map(({ choice }) => choice.key),
      ...(option.kind === "class" && !option.metadata.spellcasting?.fixedUnlocks?.length && entry?.rules?.spellcasting?.fixedUnlocks?.length
        ? option.choices.filter(choice => choice.kind === "spell" && choice.mode === "innate" && choice.spellGrant?.withSlot === false
          && choice.level !== undefined && choice.filter.levels?.length === 1
          && entry.rules!.spellcasting!.fixedUnlocks!.some(unlock => unlock.level === choice.level && unlock.spellLevel === choice.filter.levels![0]))
          .map(choice => choice.key)
        : []),
    ])
    : undefined;
  // A catalog imported before expanded spell lists were dropped still holds them as typed "Choose spells".
  const reached = [...pcBranchChoices(option, [...context.selections ?? [], ...storedAnswers(option, context)]), ...own].filter(choice => !(choice.kind === "manual" && choice.key.includes("-expanded-"))
    && choice.key !== settled
    && !waitingUpdate?.has(choice.key)
    && !(custom && pcChoiceReplacedByCustom(option, choice, custom))
    && (choice.kind === "spell" ? spellOffered(option, choice, selected, context, limit) : choice.level === undefined || choice.level <= limit)
    && !("context" in choice && (choice.context === "starting" || choice.context === "multiclass") && (choice.context === "starting") !== starting));
  const available = reached.map(choice => pcLanguageChoice(choice, option, context, entry));
  if (context.answered) return available;
  const owner = pcAcquireOwner(option, context);
  const marks = owner ? pcOriginAt(context.build, owner)?.applied : undefined;
  const ignored = pcIgnoredIncreases(option, context.build, context.options, marks);
  const packages = pcGrantedPackages(option, context);
  const followed = pcFollowedPicks(option, context.build, ownerFeature(context.build, owner)?.classId ?? context.classId);
  const packaged = pcFollowedPackages(option, context.build, ownerFeature(context.build, owner)?.classId ?? context.classId);
  const settling = option.kind === "species" && awaitsLineage(option, context);
  return available.filter(choice => !ignored?.choice(choice) && !(settling && "context" in choice && choice.context === "lineage")).map(choice => {
    if (choice.kind === "proficiency" && option.metadata.monkRule === "four" && isPcBranchChoice(choice.key)) {
      return { ...choice, values: namedDisciplines(choice.key, choice.values, [...context.selections ?? [], ...storedAnswers(option, context)]) };
    }
    if (choice.kind === "proficiency" && isKenseiWeaponChoice(option.metadata.monkRule, choice.key)) {
      const taken = otherKenseiPicks(context.build, choice.key);
      return { ...choice, values: choice.values.filter(offer => !taken.has(offer.value)) };
    }
    if (choice.kind === "proficiency" && isPcBranchChoice(choice.key)) {
      const elsewhere = pcHeldElsewhere(option, choice.key.slice(PC_BRANCH_CHOICE.length), selected);
      const held = selected.get(choice.key.slice(PC_BRANCH_CHOICE.length));
      const reachedLevel = classLevel ?? context.characterLevel;
      const offered = choice.values.filter(({ value, level }) => !elsewhere.has(value) && (level === undefined || level <= reachedLevel || value === held));
      if (offered.length < choice.values.length) choice = { ...choice, values: offered };
    }
    if (packages && choice.kind === "proficiency" && isPcBranchChoice(choice.key)) {
      const held = ownerFeature(context.build, owner)?.choices.find(answer => answer.key === choice.key)?.selections[0]?.key;
      return { ...choice, values: choice.values.filter(({ value }) => packages.includes(value) || value === held) };
    }
    const target = followed.get(choice.key);
    if (target && "options" in choice) {
      const held = ownerFeature(context.build, owner)?.choices.find(answer => answer.key === choice.key)?.selections[0]?.catalogId;
      return { ...choice, options: choice.options.filter(({ id }) => id === target.id || id === held) };
    }
    const alternative = packaged.get(choice.key);
    if (alternative && choice.kind === "proficiency") {
      const held = ownerFeature(context.build, owner)?.choices.find(answer => answer.key === choice.key)?.selections[0]?.key;
      return { ...choice, values: choice.values.filter(({ value }) => value === alternative.key || value === held) };
    }
    if (choice.kind !== "ability") return choice;
    if (choice.key === PC_INITIATE_ABILITY) {
      const abilities = pcInitiateAbilities(option, context);
      const held = ownerFeature(context.build, owner)?.choices.find(answer => answer.key === choice.key)?.selections[0]?.key;
      return abilities ? { ...choice, values: choice.values.filter(({ value }) => abilities.has(value) || value === held) } : choice;
    }
    const dragonmark = option.kind === "feat" && choice.key === "dragonmark-ability";
    if (!dragonmark && choice.linkedSave !== "untrained") return choice;
    const casting = dragonmark ? dragonmarkAbility(context) : undefined;
    const values = choice.values.filter(({ value }) => {
      const ability = pcSaveOf(value);
      if (!ability) return false;
      if (marks?.includes(`choice.${choice.key}.${ability}`)) return true;
      return dragonmark ? ability === casting : !pcHoldsTraining(context.build, "save", ability);
    });
    return { ...choice, values, ...(dragonmark && !values.length ? { label: "Resolve your Dragonmark feat’s spellcasting ability first" } : {}) };
  });
}

/** The fixed proficiency a substitute choice names by `grantId`. */
export function substitutePrimary(option: PcCatalogOptionDetail, grantId: string): PcCatalogProficiency | undefined {
  const { metadata } = option;
  return [...metadata.proficiencies ?? [], ...metadata.startingProficiencies ?? [], ...metadata.multiclassProficiencies ?? []]
    .find(entry => entry.grantId === grantId);
}

/**
 * Whether a substitute is asked (policy 1): the character holds the primary and this option did not give it. While the
 * option is being taken that is any held primary. Of an owner held before, its `prior.` or `share.` mark says the value
 * came from elsewhere, once the owner is up to date (an outdated one is asked nothing before Update), and a substitute it
 * already answered was asked then. Otherwise the value may be its own, and it is not asked. Its `own.` mark says so
 * outright.
 */
export function substituteOpen(option: PcCatalogOptionDetail, context: PcAcquireContext, owner: PcOriginRef | undefined, primary: PcCatalogProficiency): boolean {
  if (!pcHoldsTraining(context.build, primary.kind, primary.value || primary.label)) return false;
  const origin = owner && pcOriginAt(context.build, owner);
  const marks = origin?.applied ?? [];
  const line = pcLineMark(fixedLineKey(option, primary));
  if ((primary.grantId && hasGrantMark(marks, primary.grantId)) || marks.includes(`${PC_OWN_MARK}${line}`)) return false;
  const saved = context.persisted ?? context.saved ?? ownerFeature(context.build, owner)?.choices
    ?? (isPcBuildOriginRef(owner) ? pcOriginAt(context.build, owner)?.choices : undefined) ?? [];
  return context.taking === true || origin?.catalogId !== option.id
    || option.choices.some(choice => choice.kind === "proficiency" && choice.substituteFor === primary.grantId
      && selectionsOf(choice, [...saved]).length > 0)
    || (!pcIsOutdated(origin, option)
      && marks.some(mark => mark === `${PC_PRIOR_MARK}${line}` || (primary.grantId !== undefined && mark.startsWith(`${PC_SHARE_MARK}${primary.grantId}=`))));
}

/** Whether a substitute the owner answered stays its own while its trigger is gone: the option did not give the primary itself. */
export function keptSubstitute(build: PcBuild, owner: PcOriginRef | undefined, primary: PcCatalogProficiency): boolean {
  const marks = (owner && pcOriginAt(build, owner)?.applied) ?? [];
  return !(primary.grantId && hasGrantMark(marks, primary.grantId));
}

/**
 * The substitute choices asked now, by key (policy 1, 15): one per named fixed grant the character held before this option
 * gave it. Each takes one untrained value of its own destination, and two slots never take the same value. Step 09 shows
 * these and leaves the closed ones out; the plan ignores an answer to a closed one.
 */
export function pcOpenSubstitutes(option: PcCatalogOptionDetail, context: PcAcquireContext): string[] {
  const owner = pcAcquireOwner(option, context);
  return pcAcquireChoices(option, context).flatMap(choice => {
    if (choice.kind !== "proficiency" || !choice.substituteFor) return [];
    const primary = substitutePrimary(option, choice.substituteFor);
    return primary && substituteOpen(option, context, owner, primary) ? [choice.key] : [];
  });
}

/**
 * The substitute choices the owner answered whose trigger is gone (policy 1, 15-R3): the character no longer holds the
 * primary. The accepted pick stays the owner's (claims, removal and Undo still read it) until the player changes or
 * releases it; step 09 flags these keys for review instead of swapping the pick. A new pick still needs an open trigger.
 */
export function pcSubstitutesForReview(option: PcCatalogOptionDetail, context: PcAcquireContext): string[] {
  const owner = pcAcquireOwner(option, context);
  const answers = context.selections ?? ownerFeature(context.build, owner)?.choices ?? (isPcBuildOriginRef(owner) ? pcOriginAt(context.build, owner)?.choices : undefined) ?? [];
  return pcAcquireChoices(option, { ...context, answered: true }).flatMap(choice => {
    if (choice.kind !== "proficiency" || !choice.substituteFor || selectionsOf(choice, answers).length === 0) return [];
    const primary = substitutePrimary(option, choice.substituteFor);
    return primary && !substituteOpen(option, context, owner, primary) && keptSubstitute(context.build, owner, primary) ? [choice.key] : [];
  });
}

/** A manual choice's typed answers: the request's selections, else the origin's `choice.<key>.<text>` marks. */
export function typedAnswers(choice: PcCatalogChoice, selections: PcFeatureChoice[], origin: PcOrigin | undefined): string[] {
  const answered = selectionsOf(choice, selections).map(selection => selection.label || selection.key);
  if (answered.length > 0) return answered;
  const prefix = `choice.${choice.key}.`;
  return (origin?.applied ?? []).filter(mark => mark.startsWith(prefix)).map(mark => mark.slice(prefix.length));
}
