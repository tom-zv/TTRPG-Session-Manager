import { useMemo, useState } from "react";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireRequest, PcBuild, PcFeature, PcFeatureChoice } from "shared/DTO/pcSheets/types.js";
import { isPcOriginKind, isPcOriginText } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { isPcBranchChoice, PC_BRANCH_CHOICE, pcAdoptsHeld, pcAskedAnswers, pcSelectedBranches } from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import { pcChoiceBranch } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { pcFollowedPackages } from "shared/domain/encounters/dnd5e/pcAcquire/follows.js";
import { pcExpertiseOffers, pcExpertiseSkills } from "shared/domain/encounters/dnd5e/pcAcquire/choices.js";
import { pcAbilityAward } from "shared/domain/encounters/dnd5e/pcAcquire/scores.js";
import { pcHasBranchEffects } from "shared/domain/encounters/dnd5e/pcAcquire/marks.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { pcTrainingKey } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { wizardFeature } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { acquireItemId, isCastingAbilityChoice, NO_ANSWERS, type AcquireAnswers, type AcquireItem, type AcquireNode, type SlotTableView } from "./acquireDraft.js";
import { choicesFromDrafts, draftsFromChoices, type ChoiceDrafts } from "./ChoiceFields.js";
import { useAcquirePreview } from "./useAcquirePreview.js";

/**
 * Whether this feature's package answer is owned by a dedicated Play control that also tracks play state
 * (Transmuter's Stone lending/crumbling, Noble Genies Aura element), so Features must not offer a second editor
 * that can disagree with Play.
 */
export function hasOwnSheetControl(build: PcBuild, feature: PcFeature, option: PcCatalogOptionDetail | undefined): boolean {
  if (!option) return false;
  if (option.metadata.wizardRule === "stone" && build.classes.some(entry => wizardFeature(build, entry, "stone")?.id === feature.id)) return true;
  if (option.metadata.paladin === "shielding" && paladinOf(build)?.traits.shielding?.id === feature.id) return true;
  return false;
}

/** Whether every answer is the one of the feature it follows (Lunar Empowerment's phase), so that there is nothing to choose here but to lose it. */
function followsInFull(build: PcBuild, feature: PcFeature, option: PcCatalogOptionDetail): boolean {
  const groups = option.metadata.groups ?? [];
  if (groups.length === 0 || option.choices.length > 0) return false;
  const followed = pcFollowedPackages(option, build, feature.classId);
  return groups.every(({ id }) => {
    const key = `${PC_BRANCH_CHOICE}${id}`, answer = followed.get(key)?.key;
    return answer !== undefined && feature.choices.find(choice => choice.key === key)?.selections[0]?.key === answer;
  });
}

/** The catalog option whose choices Features may edit for this held feature, or undefined when Build, Play or the feature it follows owns them. */
export function editableFeatureOption(
  build: PcBuild, feature: PcFeature, option: PcCatalogOptionDetail | undefined,
): PcCatalogOptionDetail | undefined {
  return !option || isPcOriginText(build, feature) || hasOwnSheetControl(build, feature, option) || followsInFull(build, feature, option)
    ? undefined : option;
}

/** A feature's choices as Features offers them: an Expertise choice lists the skills the character is proficient in, as at a stop (N2), and what it holds already (F3-R2). */
export function eligibleChoices(definitions: readonly PcCatalogChoice[], build: PcBuild, feature: PcFeature): PcCatalogChoice[] {
  const eligible = pcExpertiseSkills(build, `feature:${feature.id}`);
  return definitions.map(definition => definition.kind !== "expertise" ? definition : {
    ...definition,
    values: definition.values.filter(value => pcExpertiseOffers(value, eligible, build)
      || feature.choices.some(choice => choice.key === definition.key && choice.selections.some(selection => selection.key === value.value))),
  });
}

const TRAINING_CHOICES: ReadonlySet<PcCatalogChoice["kind"]> = new Set(["skill", "expertise", "proficiency"]);

/**
 * The acquire request for a feature's changed ability and training answers (02-R5, R6): the changed answers with the plan lines of
 * their new picks, so the save applies and judges them on the server, which releases what a replaced pick gave.
 */
export function trainingAcquire(feature: PcFeature, option: PcCatalogOptionDetail, build: PcBuild, answers: readonly PcFeatureChoice[]): PcAcquireRequest | undefined {
  const optionId = feature.source.catalogId;
  if (optionId === undefined) return undefined;
  const before = (key: string) => feature.choices.find(choice => choice.key === key);
  // A typed training fallback (a manual choice with a destination) is acquired like any pick: one line per value (09-R2).
  const trains = (definition: PcCatalogChoice) => TRAINING_CHOICES.has(definition.kind) || (definition.kind === "manual" && definition.training !== undefined);
  const changed = answers.filter(answer => (pcAbilityAward(option, answer.key) || option.choices.some(definition => definition.key === answer.key && trains(definition)))
    && JSON.stringify(answer) !== JSON.stringify(before(answer.key)));
  if (changed.length === 0) return undefined;
  const lines = resolveAcquirePlan(option, {
    build, characterLevel: pcTotalLevel(build), classId: feature.classId, featureId: feature.id, selections: [...answers],
  }).lines;
  const keys = changed.flatMap(answer => {
    const prefix = `choice.${answer.key}.`;
    // A replacement can move a different weight to the same ability. Confirm the whole new award.
    const award = pcAbilityAward(option, answer.key);
    if (award) return answer.selections.flatMap(({ key }) => [
      `${optionId}:abilityIncrease:${prefix}${key}`,
      ...(award.kind === "ability" && award.linkedSave ? [`${optionId}:save:${prefix}${key}`] : []),
    ]);
    // A typed value is kept by its stable key, whichever key an older answer stored it under.
    const typed = option.choices.some(definition => definition.key === answer.key && definition.kind === "manual");
    const kept = new Set(before(answer.key)?.selections.flatMap(selection => typed ? [selection.key, pcTrainingKey(selection.label)] : [selection.key]));
    return lines.filter(line => line.apply && !line.alreadyPresent).flatMap(line => {
      const detail = line.key.slice(line.key.indexOf(":", String(optionId).length + 1) + 1);
      // A pick at Expertise has a second line, `<pick>.expertise`, which belongs to the same pick.
      return detail.startsWith(prefix) && !kept.has(detail.slice(prefix.length).replace(/\.expertise$/, "")) ? [line.key] : [];
    });
  });
  return { optionId, featureId: feature.id, selections: changed, keys };
}

export type HeldChoices = {
  /** A class, subclass, species or background kept as a feature's text: no acquisition of its own, its raw choices and training answers. */
  legacy: boolean;
  /** The questions the feature reaches now, with its saved answers as drafts: the active package's, at the right levels. */
  definitions: PcCatalogChoice[];
  node: AcquireNode | undefined;
  drafts: ChoiceDrafts;
  /** `node`: the held feature whose follower's question is answered (`followers`), instead of the feature's own. */
  setDrafts: (drafts: ChoiceDrafts, node?: AcquireNode) => void;
  /** The features that follow this one and must choose anew after the change (`AcquireNode.follows`). */
  followers: AcquireNode[];
  /** What the change does to a list that follows another feat (`AcquirePreview.tables`). */
  tables: SlotTableView[];
  /** An answer was changed. */
  dirty: boolean;
  /** The Compendium is still being read. */
  blocked: boolean;
  /**
   * The answers the feature keeps and the acquire requests that make their grants: the active alternative's full answer,
   * earlier partial picks included, and none of an alternative left behind. `errors` are found before anything is sent, a follower's under `followerError`.
   */
  commit: (canAuthor?: boolean) => { choices: PcFeatureChoice[]; requests: PcAcquireRequest[]; errors: Record<string, string> };
};

export const followerError = (node: AcquireNode, choice: PcCatalogChoice) => `${node.id}|${choice.key}`;

/**
 * The questions of one held feature as the shared acquisition flow asks them (design §§1, 4), for Edit choices and the
 * feature editor: reached by the character's class and total level, a package's question first, and a changed answer
 * acquired by the same plan the Level stops send, so its spells, uses and payments are replaced in the one save (12-R4, R5).
 */
export function useHeldChoices(feature: PcFeature, rawOption: PcCatalogOptionDetail | undefined): HeldChoices {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const [answers, setAnswers] = useState<AcquireAnswers>(NO_ANSWERS);
  const [rawDrafts, setRawDrafts] = useState<ChoiceDrafts>();
  const option = editableFeatureOption(sheet.build, feature, rawOption);
  const legacy = option !== undefined && isPcOriginKind(option.kind);
  const optionId = legacy ? undefined : option?.id;
  const item = useMemo<AcquireItem[]>(() => optionId === undefined ? [] : [{
    optionId, featureId: feature.id, ...(feature.classId ? { classId: feature.classId } : {}), editing: true,
  }], [optionId, feature.id, feature.classId]);
  // The saved sheet is also the "earlier" build: a line it offered already stays off unless the change brings it.
  const base = useMemo(() => ({ build: sheet.build, entity: sheet.entity, previous: sheet.build }), [sheet.build, sheet.entity]);
  const { preview } = useAcquirePreview(catalog, base, item, answers);
  const node = preview.nodes.find(entry => entry.depth === 0 && entry.id === (item[0] && acquireItemId(item[0])));
  const followers = legacy ? [] : preview.nodes.filter(entry => entry.follows);
  const rawDefinitions = useMemo(() => option && legacy ? eligibleChoices(option.choices, sheet.build, feature) : [], [option, legacy, sheet.build, feature]);
  const definitions = legacy ? rawDefinitions : node?.reached ?? [];
  const drafts = legacy ? rawDrafts ?? draftsFromChoices(rawDefinitions, feature.choices) : node?.drafts ?? {};
  const typed = legacy ? rawDrafts ?? {} : node ? answers.choices[node.id] ?? {} : {};

  return {
    legacy, definitions, node, drafts, followers, tables: legacy ? [] : preview.tables,
    setDrafts: (next, target = node) => legacy ? setRawDrafts(next) : target && setAnswers({ ...answers, choices: { ...answers.choices, [target.id]: next } }),
    dirty: Object.values(typed).some(draft => draft.dirty),
    blocked: !legacy && preview.loading,
    commit: canAuthor => {
      if (legacy && option) {
        const raw = choicesFromDrafts(definitions, drafts, feature.choices, canAuthor);
        const raised = trainingAcquire(feature, option, sheet.build, raw.choices);
        return { choices: raw.choices, requests: raised ? [raised] : [], errors: raw.errors };
      }
      const result = choicesFromDrafts(definitions, drafts, feature.choices, canAuthor);
      const kept = option ? withoutLeftBehind(option, result.choices) : result.choices;
      // The answers travel in the saved feature; a request is sent only for what the change grants (a note or a bare answer is none).
      // A pick that is a feature of its own brings that feature's requests along, and so does one that follows this answer.
      // A casting ability answered alone adds nothing, but its spell source takes it from the request. A pick of a copy
      // held from before adds nothing either: the request links it.
      const casts = (request: PcAcquireRequest, at: number) => preview.nodes.find(entry => entry.id === preview.requestNodes[at])?.option.choices
        .some(choice => isCastingAbilityChoice(choice) && request.selections?.some(answer => answer.key === choice.key));
      const adopts = (request: PcAcquireRequest, at: number) => {
        const owner = preview.nodes.find(entry => entry.id === preview.requestNodes[at])?.option;
        return owner?.choices.some(choice => pcAdoptsHeld(owner, choice)
          && request.selections?.some(answer => answer.key === choice.key || (choice.branch && answer.key === `branch.${choice.branch.groupId}`)));
      };
      const requests = preview.requests.filter((request, at) => request.keys.length > 0 || casts(request, at) || adopts(request, at)
        // A changed package answer must reach the server even when the new alternative adds no plan lines, so displaced
        // counters, traits, spells and followers (Perfected Armor, Lunar Empowerment) are reconciled in the same save.
        || Boolean(request.selections?.some(answer => isPcBranchChoice(answer.key)))
        // So does an effect of an answer that no line names.
        || (option?.id === request.optionId && request.selections !== undefined && pcHasBranchEffects(option)));
      // A changed ability award is confirmed whole: the server releases the old award before it judges the new one, so a point
      // that stays on the same ability (+2 DEX to +1 DEX and +1 CON) is sent again (12-R7).
      const award = option ? awardKeys(feature, option, kept) : [];
      if (option && award.length > 0) {
        const at = requests.findIndex(request => request.optionId === option.id && request.featureId === feature.id);
        if (at >= 0) requests[at] = { ...requests[at]!, keys: [...new Set([...requests[at]!.keys, ...award])] };
        else requests.push({ optionId: option.id, featureId: feature.id, ...(feature.classId ? { classId: feature.classId } : {}), selections: kept.filter(answer => pcAbilityAward(option, answer.key)), keys: award });
      }
      const waiting = Object.fromEntries(followers.flatMap(follower => follower.reached
        .filter(choice => !follower.given.some(answer => answer.key === choice.key)).map(choice => [followerError(follower, choice), "Choose an ability."])));
      return { choices: kept, requests, errors: { ...node?.errors, ...result.errors, ...waiting } };
    },
  };
}

/** Every key of each changed ability award, a linked save included, as `trainingAcquire` confirms them. */
function awardKeys(feature: PcFeature, option: PcCatalogOptionDetail, answers: readonly PcFeatureChoice[]): string[] {
  return answers.flatMap(answer => {
    const award = pcAbilityAward(option, answer.key);
    if (!award || JSON.stringify(answer) === JSON.stringify(feature.choices.find(choice => choice.key === answer.key))) return [];
    return answer.selections.flatMap(({ key }) => [
      `${option.id}:abilityIncrease:choice.${answer.key}.${key}`,
      ...(award.kind === "ability" && award.linkedSave ? [`${option.id}:save:choice.${answer.key}.${key}`] : []),
    ]);
  });
}

/** The answers of an alternative the answers do not select are dropped: only the active package's full answer is kept. */
function withoutLeftBehind(option: PcCatalogOptionDetail, answers: PcFeatureChoice[]): PcFeatureChoice[] {
  if (!option.metadata.groups?.length) return answers;
  const asked = pcAskedAnswers(option, answers);
  const selected = pcSelectedBranches(option, asked);
  return asked.filter(answer => {
    const definition = option.choices.find(choice => choice.key === answer.key);
    const branch = definition && pcChoiceBranch(option, definition);
    return !branch || selected.get(branch.groupId) === branch.alternativeId;
  });
}
