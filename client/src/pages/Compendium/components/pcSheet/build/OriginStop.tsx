import { useReleasedIncreases, useSavedVitals } from "./useConstitutionVitals.js";
import { VitalsPreview, withRestoredFeats } from "./VitalsPreview.js";
import { pcConstitutionHitPoints } from "shared/domain/encounters/dnd5e/pcChangePlan.js";
import { useContext, useEffect, useId, useMemo, useState } from "react";
import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcBuildOrigin, PcBuildSave, PcFeature, PcFeatureChoice, PcFeatureId, PcCustomNote, PcOrigin, PcSheet } from "shared/DTO/pcSheets/types.js";
import { PC_KIND_CATEGORY, pcBuildOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import {
  isPcBranchChoice, PC_BRANCH_CHOICE, pcBackgroundGrantCounts, pcChoiceReplacedByCustom, pcUnavailableFeat,
} from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import { pcCopyOwner } from "shared/domain/encounters/dnd5e/pcAcquire/sharedFeats.js";
import { applyPcBackgroundCustom } from "shared/domain/encounters/dnd5e/pcAcquire/background.js";
import { pcOriginPackageIds } from "shared/domain/encounters/dnd5e/pcAcquire/originPackage.js";
import { pcReleaseSavedIncreases } from "shared/domain/encounters/dnd5e/pcAcquire/savedIncreases.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { ABILITY_KEYS, PLAYER_CHARACTER_SIZES } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { sameJson } from "shared/domain/sameJson.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import { Button } from "src/components/Button/Button.js";
import { capitalize } from "src/utils/text.js";
import { isBound, usePcSheetAdapter } from "../adapter.js";
import { eligibilityDraft, usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import {
  acquireItemId, changedAcquisitions, NO_ANSWERS, refusedLines, withTypedAnswers, type AcquireAnswers, type AcquireItem, type AcquireNode, type AcquirePreview,
} from "../features/acquireDraft.js";
import { addFeature, catalogOrigin, catalogParagraphs, newLocalId, releaseFeature, removeFeature } from "../features/buildChanges.js";
import { PcOptionPicker } from "../features/PcOptionPicker.js";
import { PendingOptionTag } from "../features/choosers/OptionChooser.js";
import { useAcquirePreview } from "../features/useAcquirePreview.js";
import { useCommand } from "../useCommand.js";
import {
  customDecisions, customDraftOf, customOf, CustomizeSwitches, draftHas, heldBesides, keptIncreases, leftOutNote, owedParts, partOfChoice, partOfRow, partsOf, replacedByParts, switchedOn,
  useOtherGrants, useStandardParts, type CustomDraft,
} from "./BackgroundCustom.js";
import { blankHint } from "./blankHint.js";
import { LanguagesChooser, languagesAnswer, STANDARD_PICKS } from "./LanguagesChooser.js";
import { editLanguages, heldOriginLanguages, isTypedOrigin, mergeLanguages, originLanguageRules, originScoresAnswered, type LanguagesEdit } from "./originRows.js";
import { ChangePreview, LineageChangePreview } from "./ChangePreview.js";
import { lineageTarget, type LineageTarget } from "./useChangePlan.js";
import { BuildLayoutContext, type ChangeHost, StopShell, useDecisionFocus, useStopEffects, type DecisionState, type StopDecision } from "./BuildShell.js";
import type { AnsweredChoice, OpenDecision } from "./buildStatus.js";
import { answeredResets, choiceDecisions, choiceRowLabel, describeAnswer, SlotTablesNote } from "./choiceDecisions.js";
import { hasCustomPart, outsideFeatureId, withCustomParts, withNotes, withStandardAnswers } from "./marks.js";
import { ScoresDecision } from "./ScoresDecision.js";
import { backgroundIncreases, finalScores, heldIncreases, placedScores, readScores, scoresIssue, scoresProgress, editScores, mergeScores, type Scores, type ScoresEdit } from "./scores.js";
import { stopSummary } from "./StopSummary.js";
import styles from "./OriginStop.module.css";

type Size = PcSheet["entity"]["size"];
type Decision = "background" | "species" | "languages" | "scores";

/** The Origin stop's answers while it is open. Only an unanswered decision takes one here. */
type OriginState = {
  background?: PcBuildOrigin;
  species?: PcBuildOrigin;
  lineage?: string;
  /** The species' size when it offers more than one. */
  size?: Size;
  /** Unset leaves the stored languages. */
  languages?: LanguagesEdit;
  /** Unset leaves the stored scores. */
  scores?: ScoresEdit;
  answers: AcquireAnswers;
  /** Choices answered with an option from outside their list: the option as its own feature, stored with an `outsideList` note. */
  outside?: Record<string, { optionId: number; label: string; name: string; feature: PcFeature }>;
  /** The background's custom parts as answered here; unset keeps the stored ones. */
  custom?: CustomDraft;
};
const initialOrigin = (): OriginState => ({ answers: NO_ANSWERS });

/**
 * The Origin stop's answers by entity id, like a Level stop's (design §4.1): closing Build or following
 * a link keeps them without a leave question. Confirm and Clear answers drop them.
 */
const originAnswers = new Map<number, OriginState>();

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });
const isSize = (value: string): value is Size => (PLAYER_CHARACTER_SIZES as readonly string[]).includes(value);
const mapScores = (value: (ability: keyof Scores) => number): Scores =>
  Object.fromEntries(ABILITY_KEYS.map(ability => [ability, value(ability)])) as Scores;
const isAbilityChoice = (choice: PcCatalogChoice) => choice.kind === "weightedAbility" || (choice.kind === "ability" && choice.context !== "spellcasting");

/** The nodes of one requested item: its own and those of what it grants. */
const nodesOf = (preview: AcquirePreview, id: string) => preview.nodes.filter(node => node.id === id || node.id.startsWith(`${id}>`));

type OriginStopProps = {
  changes?: ChangeHost;
  /** Why Confirm waits (Details holds unsaved changes). */
  blocked?: string;
  /** The decisions still open on Origin: choices of the background or species it holds. */
  open?: readonly OpenDecision[];
  /** The choices Origin's background, species and their features answered before: shown done, as given (N10). */
  answered?: readonly AnsweredChoice[];
  onPendingChange?: (pending: boolean) => void;
  /** Decisions reopened from the Custom choices list: they are among `open`, and a standard answer saved here replaces their note. */
  reopened?: ReadonlySet<string>;
  onSettled?: () => void;
  /** After a Confirm that saved: a new character goes on to Level 1. */
  onConfirmed?: () => void;
};

/**
 * The Origin stop (design §4.1, J1 steps 5–7): Background and each choice it asks, Species with its size
 * and lineage and each choice it asks, Languages and Ability scores; a blank one stays open. A row's panel
 * holds its chooser only (O9); what the origin adds is the summary under the rows. A background can be
 * customized part by part (O6), or typed with parts of its own (O7). Confirm is one build save.
 */
export function OriginStop({ changes, blocked, open = [], answered = [], onPendingChange, reopened, onSettled, onConfirmed }: OriginStopProps) {
  const adapter = usePcSheetAdapter();
  const { sheet, context } = adapter;
  const catalog = usePcCatalogAdapter();
  const command = useCommand();
  const entityId = sheet.entity.templateId;
  const blockedId = useId();
  const [state, setState] = useState<OriginState>(() => originAnswers.get(entityId) ?? initialOrigin());
  const [changing, setChanging] = useState<"background" | "species" | LineageTarget>();
  const [picker, setPicker] = useState<"background" | "species" | "lineage" | null>(null);
  /** The choice whose "Pick outside this list" chooser is open. */
  const [outsidePick, setOutsidePick] = useState<{ decision: string; label: string; node: string; key: string } | null>(null);
  // At the wide layout a chooser is drawn in the workspace of its decision; otherwise it is the modal.
  const inPlace = useContext(BuildLayoutContext) === "wide";
  const focus = useDecisionFocus();
  const [refused, setRefused] = useState<{ lines: Record<string, string>; other: string[] }>({ lines: {}, other: [] });
  const [issues, setIssues] = useState<string[]>([]);
  /** Increase lines to take with an origin or an answer to one of its open choices. */
  const [originIncreases, setOriginIncreases] = useState<string[]>([]);
  useEffect(() => {
    onPendingChange?.(command.pending);
  }, [command.pending, onPendingChange]);
  useEffect(() => () => onPendingChange?.(false), [onPendingChange]);

  const update = (patch: Partial<OriginState>) => {
    const next = { ...state, ...patch };
    originAnswers.set(entityId, next);
    setState(next);
  };
  const drop = () => {
    onSettled?.();
    originAnswers.delete(entityId);
    setState(initialOrigin());
    setRefused({ lines: {}, other: [] });
    setIssues([]);
  };

  const previous = sheet.build;
  // A background or species the character has is answered: changing it is a rebuild, with its preview.
  const newBackground = previous.background ? undefined : state.background;
  const newSpecies = previous.species ? undefined : state.species;
  const background = previous.background ?? newBackground;
  const species = previous.species ?? newSpecies;
  const typedBackground = isTypedOrigin(background);

  const heldIds = heldIncreases(previous, new Map()).needed;
  const details = (catalog?.useDetails ?? noDetails)([...new Set([
    ...heldIds, ...pcOriginPackageIds(previous), ...(species?.catalogId !== undefined ? [species.catalogId] : []), ...(background?.catalogId !== undefined ? [background.catalogId] : []),
  ])]);
  const backgroundOption = background?.catalogId === undefined ? undefined : details.options.get(background.catalogId);
  // A species whose lineage is one of its choices (the 2024 Elf, Gnome, Tiefling) asks it once, as that choice's row: the
  // lineage picked there is held as its feature, and its own choices follow it (P5-U5). Any other species names its
  // lineage here, from the Compendium's lineages for it or typed (N18).
  const lineageChoice = (species?.catalogId === undefined ? undefined : details.options.get(species.catalogId))?.choices.find(choice => choice.kind === "lineage");
  // Without the species' details (a player's hidden species, its link dropped), the lineage its choice gave is the
  // feature the build holds from it: that species asks no lineage here either. That guess only hides the second input:
  // a name already held is kept, as the feature may be another choice's pick (10cut-A5).
  const heldLineage = species !== undefined && species.catalogId === undefined
    ? previous.features.find(feature => feature.category === "species" && feature.from?.ref === "species") : undefined;
  const lineageAsChoice = lineageChoice !== undefined || heldLineage !== undefined;
  const newLineage = !species || lineageAsChoice || previous.lineage ? undefined : state.lineage;
  const current = sheet.entity.abilityScores;
  const stored = previous.originScores;
  // Without stored origin scores, the base is worked out from the applied increases: it waits for their details.
  const heldUnread = stored ? [] : heldIds.filter(id => !details.options.has(id));
  const heldFailed = heldUnread.some(id => details.failed.has(id));
  const heldWaiting = heldUnread.length > 0;
  const held = stored ? mapScores(ability => current[ability] - stored.base[ability]) : heldIncreases(previous, details.options).increases;
  const storedDraft = readScores(previous, current, held);
  // A score this view did not set follows the saved sheet (`mergeScores`).
  const merged = mergeScores(state.scores, storedDraft);
  const draft = merged.draft;
  const scoresTouched = state.scores !== undefined && !sameJson(draft, storedDraft);
  const placed = placedScores(draft);
  // The scores before this stop's increases: the new base with what the build applied already.
  const before = scoresTouched && placed ? finalScores(placed, held) : current;

  const sizes = [...new Set((newSpecies?.catalogId === undefined ? undefined : details.options.get(newSpecies.catalogId))
    ?.metadata.sizes?.map(size => size.toLowerCase()).filter(isSize) ?? [])];
  // The species' only size, or its usual one (Medium) until another is chosen (N18).
  const size = sizes.length === 1 ? sizes[0] : state.size !== undefined && sizes.includes(state.size) ? state.size : sizes.includes("medium") ? "medium" : undefined;

  // The 2024 rules ask Common and two standard languages; a 2014 background or species, or one that gives languages
  // of its own, asks its languages as its choices and lines (N11).
  const languageRules = originLanguageRules([backgroundOption, species?.catalogId === undefined ? undefined : details.options.get(species.catalogId)]);
  // Common is held: a character choosing its first origin under the 2024 rules starts with it.
  // A language this view did not add or remove follows the saved sheet (`mergeLanguages`).
  const mergedLanguages = mergeLanguages(state.languages, heldOriginLanguages(previous, languageRules), previous.training.languages);
  const languages = mergedLanguages.languages;
  const languagesChanged = !sameJson(languages, previous.training.languages);

  // The background's custom parts: stored, or as switched and answered here.
  const storedCustom = useMemo(() => customDraftOf(previous.background?.custom, previous), [previous]);
  const customDraft = state.custom ?? (previous.background ? storedCustom : {});
  // The quotas follow the package the background selects (14b-R5): one drafted here before it is saved, else the held one.
  const heldAnswers = backgroundOption && previous.background?.catalogId === backgroundOption.id ? previous.background.choices : undefined;
  const draftedPackages = Object.entries((backgroundOption && state.answers.choices[String(backgroundOption.id)]) ?? {})
    .flatMap(([key, entry]): PcFeatureChoice[] => isPcBranchChoice(key) && entry.picks[0] ? [{ key, selections: [entry.picks[0]] }] : []);
  const packageAnswers = [...draftedPackages, ...heldAnswers ?? []];
  const grantCounts = pcBackgroundGrantCounts(backgroundOption, packageAnswers);
  // What the background prints none of; what Origin asks of it also follows from what the plan below takes.
  const { owed } = owedParts({ ...previous, background }, details.options);
  const { custom, problem: customProblem } = background
    ? customOf(customDraft, typedBackground, grantCounts, previous.background?.custom, { owed, asked: [] }) : {};
  const customChanged = background !== undefined && !sameJson(background.custom, custom);
  const backgroundOut = background && (customChanged || newBackground) ? withCustomParts(background, custom) : undefined;

  // A lineage is held once: a species whose choice asks it holds the feature picked there, never a name beside it (10cut-R1).
  // Only the species' known lineage choice drops the name (10cut-A5).
  const { lineage: _named, ...withoutNamed } = previous;
  const own: PcBuild = {
    ...(lineageChoice ? withoutNamed : previous),
    ...(backgroundOut ? { background: backgroundOut } : {}),
    ...(newSpecies ? { species: newSpecies } : {}),
    ...(newLineage ? { lineage: newLineage } : {}),
    ...(languagesChanged ? { training: { ...previous.training, languages } } : {}),
    ...(scoresTouched && placed ? { originScores: { method: draft.method, base: placed } } : {}),
  };
  // A reopened decision answered with a standard answer here loses its note, and its outside feature, in the same save: the
  // preview and the request both start without them.
  const resets = answeredResets(open, reopened, state.answers);
  const next = withStandardAnswers(own, resets);
  // The feat chosen in place of the background's own is held as a feature of its own; one replaced here goes.
  const storedFeat = previous.background?.custom?.feat;
  const customFeat = customDraft.feat ?? undefined;
  const { others, options: otherOptions } = useOtherGrants(previous);
  const withFeat = (() => {
    let build = next;
    // One another owner's pick holds too stays that one's.
    const given = previous.features.find(feature => feature.id === storedFeat);
    if (storedFeat !== undefined && storedFeat !== custom?.feat && !(given && pcCopyOwner(given))) build = releaseFeature(build, storedFeat, otherOptions, sheet.catalogStates);
    if (customFeat && !build.features.some(feature => feature.id === customFeat.feature.id)) build = { ...build, features: [...build.features, customFeat.feature] };
    return build;
  })();
  const outsideFeatures = Object.values(state.outside ?? {});
  const withOutside = outsideFeatures.reduce((build, { feature }) =>
    build.features.includes(feature) ? build : addFeature(removeFeature(build, feature.id), feature), withFeat);
  // The preview runs over the build as the save leaves it once the custom parts are applied, as the server applies them.
  const prepared = applyPcBackgroundCustom(previous, withOutside, { ...sheet.entity, abilityScores: before }, backgroundOption, others, otherOptions);
  // A held background or species with something open is read again, so it can be answered here: its
  // choices as rows, and each line it gives outright but the build lacks as a row with a tick (08-R2).
  type HeldOpen = { kind: "background" | "species" | "feature"; origin: PcOrigin; optionId: number; item: AcquireItem; id: string; lines: Extract<OpenDecision, { kind: "line" | "manual" }>[] };
  const openLines = open.filter((decision): decision is Extract<OpenDecision, { kind: "line" | "manual" }> => decision.kind === "line" || decision.kind === "manual");
  // A held species' own training and package answers are changed here, in the chooser that asked them: a season or a trance's
  // training is chosen again after a rest (D4). Seeded with the saved picks, so only a changed one is sent.
  const rechosen = answered.filter(({ optionId, featureId, choice }) => !newSpecies && featureId === undefined && optionId !== undefined
    && optionId === previous.species?.catalogId && (choice?.kind === "skill" || (choice?.kind === "proficiency" && !choice.substituteFor)) && !(choice.context === "lineage"));
  const heldOrigins = (["background", "species"] as const).flatMap((kind): (HeldOpen & { kind: typeof kind })[] => {
    const origin = previous[kind];
    if (origin?.catalogId === undefined) return [];
    const optionId = origin.catalogId;
    const lines = openLines.filter(decision => decision.item.featureId === undefined && decision.item.optionId === optionId);
    // The decisions' item carries the picks a half-answered choice holds (F2-R1).
    const seeds = kind === "species" ? rechosen.flatMap(({ choice }) => previous.species?.choices?.filter(entry => entry.key === choice?.key) ?? []) : [];
    if (lines.length === 0 && seeds.length === 0) return [];
    const item: AcquireItem = lines[0]?.item ?? { optionId };
    const partial = { ...item.partial, ...Object.fromEntries(seeds.map(({ key, selections }) => [key, selections])) };
    return [{ kind, origin, optionId, item: seeds.length > 0 ? { ...item, partial } : item, id: String(optionId), lines }];
  });
  // A feature taken with the origin (Magic Initiate from a background, a species' feat) keeps its open choices
  // here, where they were first asked (p4-U3). One this save gives up (a package feat Another feat replaces) asks nothing (13-F002).
  const heldFeatures = [...new Set(openLines.flatMap(decision => decision.item.featureId === undefined ? [] : [acquireItemId(decision.item)]))]
    .flatMap((id): HeldOpen[] => {
      const lines = openLines.filter(decision => acquireItemId(decision.item) === id);
      const item = lines[0]?.item;
      const feature = prepared.build.features.find(entry => entry.id === item?.featureId);
      return item && feature?.source.catalogId === item.optionId ? [{ kind: "feature", origin: { name: feature.name }, optionId: item.optionId, item, id, lines }] : [];
    });
  const heldOpen = [...heldOrigins, ...heldFeatures];
  const newFeatItem: AcquireItem[] = customFeat && customFeat.feature.id !== storedFeat && prepared.build.features.some(feature => feature.id === customFeat.feature.id) ? [{ optionId: customFeat.optionId, featureId: customFeat.feature.id }] : [];
  const items: AcquireItem[] = [
    ...changedAcquisitions(previous, next), ...heldOpen.map(({ item }) => item), ...newFeatItem,
    ...outsideFeatures.map(entry => ({ optionId: entry.optionId, featureId: entry.feature.id })),
  ].filter((item, at, all) => all.findIndex(other => acquireItemId(other) === acquireItemId(item)) === at);
  const answers = useMemo<AcquireAnswers>(() => originIncreases.length > 0
    ? { ...state.answers, ticks: { ...Object.fromEntries(originIncreases.map(id => [id, true])), ...state.answers.ticks } }
    : state.answers, [originIncreases, state.answers]);
  // A feature given up here takes its points with it before anything is acquired. The scores typed here pay for none of them.
  const released = useReleasedIncreases(sheet, { build: prepared.build, scores: prepared.entity.abilityScores, sent: scoresTouched && placed ? before : undefined });
  const { preview, refresh } = useAcquirePreview(
    catalog, { build: released.build, entity: { ...sheet.entity, abilityScores: released.scores }, previous }, items, answers,
  );
  // A stored part whose switch is turned off here is Reset to standard, in this same save (p4e-R5): its standard lines come back.
  const resetParts = (["abilities", "feat", "proficiencies"] as const).filter(part => hasCustomPart(previous.background?.custom, part) && !draftHas(customDraft, part)
    && !(part !== "proficiencies" && owed.includes(part)));
  const standard = useStandardParts(
    { build: prepared.build, entity: { ...sheet.entity, abilityScores: prepared.entity.abilityScores } }, previous.background?.catalogId, resetParts,
  );
  // A line the stop's own plan already sends is not sent twice.
  const sent = new Set(preview.requests.flatMap(request => request.keys));
  const standardKeys = standard.request?.keys.filter(key => !sent.has(key)) ?? [];
  const requests = standard.request && standardKeys.length > 0 ? [...preview.requests, { ...standard.request, keys: standardKeys }] : preview.requests;
  const restoredFeats = standard.lines.filter(({ line }) => line.kind === "feature" && standardKeys.includes(line.key));
  // Maximum HP follows a changed Constitution modifier at every level, as a level-up does. The scores set here are this
  // stop's to send. The save moves the maximum itself for the increases it takes and gives up.
  const baseHp = pcConstitutionHitPoints(sheet.entity.hp, previous, previous, current.con, before.con, sheet.inventory.items);
  // In an encounter that change is owed whole, so nothing of it counts yet.
  const bound = isBound(context);
  const { vitals, hp, gained, loading: vitalsLoading } = useSavedVitals(sheet, bound ? { ...released, counted: current.con } : released,
    { build: withRestoredFeats(preview.build, restoredFeats), entity: preview.entity }, state.answers, { hp: baseHp });
  const loading = preview.loading || standard.loading || vitalsLoading;
  // A choice made here needs its increase keys with the answer, even before the base is set.
  // Fixed increases may already be in manual scores, and a held origin's fixed lines have their own checkboxes.
  const takeFixed = stored !== undefined || (scoresTouched && placed !== undefined) || previous.classes.length === 0;
  const foundIncreases = preview.nodes
    .filter(node => node.depth === 0 && (node.option.kind === "background" || node.option.kind === "species"))
    .flatMap(node => node.lines.filter(({ state, line }) => state === "add" && line.apply?.kind === "abilityIncrease"
      && (line.apply.mark.startsWith("choice.") || (node.fresh && takeFixed))))
    .map(view => view.id);
  if (foundIncreases.join("\n") !== originIncreases.join("\n")) setOriginIncreases(foundIncreases);
  const after = preview.entity.abilityScores;
  // The languages the stop's answers give: a new species' or background's join the list before Confirm (X27).
  const givenLanguages = preview.nodes.flatMap(node => node.lines.flatMap(view => view.state === "add" && view.ticked && view.line.apply?.kind === "training"
    && view.line.apply.list === "languages" ? [view.line.apply.value] : []));
  const languagesTold = languagesAnswer(languages, givenLanguages, languageRules);
  const increases = mapScores(ability => held[ability] + after[ability] - before[ability]);

  const level = pcTotalLevel(previous);
  const conChange = scoreModifier(after.con) - scoreModifier(current.con);
  // A score typed before the held increases are read would be taken with them in its base.
  const scoresWaiting = heldWaiting && (!heldFailed || scoresTouched);
  const given = (answer: { picks: unknown[]; distribution?: unknown; text?: string } | undefined) =>
    answer !== undefined && (answer.picks.length > 0 || answer.distribution !== undefined || Boolean(answer.text?.trim()));

  // A held origin's choices that are open (or reopened from a mark) are asked; a new one's are all asked.
  // So are a held species' answered ones that can change, and what a package answered here asks in turn.
  const asks = (node: AcquireNode, choice: PcCatalogChoice) => heldOpen.some(entry => entry.id === node.id && entry.lines.some(line => line.choice?.key === choice.key))
    || (node.option.kind === "species" && node.depth === 0 && rechosen.some(entry => entry.choice?.key === choice.key))
    || (choice.branch !== undefined && node.drafts[`${PC_BRANCH_CHOICE}${choice.branch.groupId}`]?.dirty === true);
  // A held origin's choice is a row only when the build status asks it; its answered ones are not asked again.
  const isHeld = (node: AcquireNode) => node.depth === 0 && heldOpen.some(entry => entry.id === node.id);
  const choiceOf = new Map<string, { node: AcquireNode; choice: PcCatalogChoice }>(
    preview.nodes.flatMap(node => [...node.choices, ...node.earlierChoices].map(choice => [`${node.id}:${choice.key}`, { node, choice }] as const)));
  // A species' or background's feat choice can hold an answer from outside its list (its decision names the choice's line).
  // Only a species' offers a new one; a background's stored one can still be reset with a standard answer (p4e-R6).
  const outsideDecision = (node: AcquireNode, choice: PcCatalogChoice) => node.option.kind === "species"
    && choice.kind === "feat" && node.depth === 0 ? `origin:line:${node.option.id}:feature:choice.${choice.key}` : undefined;
  const notes: PcCustomNote[] = [...choiceOf.values()].flatMap(({ node, choice }): PcCustomNote[] => {
    const decision = outsideDecision(node, choice);
    const outside = decision ? state.outside?.[decision] : undefined;
    return decision && outside ? [{ decision, kind: "outsideList", label: `${choice.label}: ${outside.name} (outside the list)` }] : [];
  });
  // A typed answer kept from before the choice was a real one ("Typed earlier: lute") goes once the real choice is answered (R1).
  const typedEarlier = (origin: PcOrigin, choice: PcCatalogChoice) => choice.kind === "manual" || isAbilityChoice(choice) ? []
    : (origin.applied ?? []).filter(mark => mark.startsWith(`choice.${choice.key}.`)).map(mark => mark.slice(`choice.${choice.key}.`.length));
  const withoutTypedEarlier = (build: PcBuild): PcBuild => heldOrigins.reduce((result, { kind, optionId }) => {
    const origin = result[kind];
    // Answered here: picks the player made, not those a half-answered choice reopened with.
    const answered = [...choiceOf.values()].filter(({ node, choice }) => node.id === String(optionId) && node.drafts[choice.key]?.dirty && given(node.drafts[choice.key])
      && typedEarlier(origin ?? { name: "" }, choice).length > 0);
    if (!origin || answered.length === 0) return result;
    const applied = (origin.applied ?? []).filter(mark => !answered.some(({ choice }) => mark.startsWith(`choice.${choice.key}.`)));
    const kept: PcOrigin = { ...origin, applied };
    if (applied.length === 0) delete kept.applied;
    return { ...result, [kind]: kept };
  }, build);
  const typedAnswers = withoutTypedEarlier(notes.length > 0
    ? withNotes(withTypedAnswers(withOutside, preview), [
      ...(withOutside.customNotes ?? []).filter(note => !notes.some(added => added.decision === note.decision)), ...notes,
    ])
    : withTypedAnswers(withOutside, preview));
  // Common held by default is saved with the stop's answers; on its own it is nothing to confirm.
  const changed = Boolean(newBackground || newSpecies || newLineage) || (languagesChanged && state.languages !== undefined) || scoresTouched || requests.length > 0
    || customChanged || resets.size > 0 || !sameJson(typedAnswers, withOutside) || notes.length > 0;
  useStopEffects([
    ...(previous.classes.length > 0 ? [{ label: "Level", now: String(level) }] : []),
    !loading && vitals.maximum !== sheet.entity.hp ? { label: "Max HP", was: String(sheet.entity.hp), now: String(vitals.maximum) } : { label: "Max HP", now: String(sheet.entity.hp) },
  ], !changing);

  // The parts the background prints none of, as Origin asks them beside the species and lineage held or drafted here.
  const owing = owedParts({ ...preview.build, background }, new Map([...details.options, ...preview.nodes.map(node => [node.option.id, node.option] as const)]));
  // A switched-on part that is not complete is not saved: the foot says so before Confirm, and the note after it (R8).
  const leftOut = background && !typedBackground ? leftOutNote(customDraft, grantCounts, owing) : undefined;

  const movedNotes = [
    ...(scoresTouched && (merged.moved.length > 0 || merged.method) ? [`The saved ability scores changed while you were editing${merged.moved.length > 0
      ? `: ${merged.moved.map(ability => `${ability.toUpperCase()} ${storedDraft.base[ability] ?? "not placed"}`).join(", ")}` : ""}. Confirm saves the scores shown here instead.`] : []),
    ...(state.languages && (languagesChanged || mergedLanguages.taken) && mergedLanguages.moved.length > 0
      ? [`The saved languages changed while you were editing: ${mergedLanguages.moved.join(", ")}.${languagesChanged ? " Confirm saves the languages shown here." : ""}`] : []),
  ];

  const submit = async () => {
    if (!changed || loading || command.locked || blocked || scoresWaiting) return;
    const scoresProblem = scoresTouched ? scoresIssue(draft) : undefined;
    const problems = [
      ...(preview.invalid ? ["Finish or clear the half-answered choices."] : []),
      ...(scoresProblem ? [scoresProblem] : []),
      ...(customProblem ? [customProblem] : []),
    ];
    const scoresSent = scoresTouched && placed !== undefined;
    const entity: NonNullable<PcBuildSave["entity"]> = {
      ...(scoresSent ? { abilityScores: before } : {}),
      ...(newSpecies && size ? { size } : {}),
      ...(!bound && level > 0 && (baseHp !== sheet.entity.hp || scoresSent) ? { hp: baseHp } : {}),
    };
    const change: PcBuildSave = {
      expectedRevision: sheet.revisions.build,
      build: typedAnswers,
      ...(Object.keys(entity).length > 0 ? { entity } : {}),
      ...(scoresSent ? { scoresCountForMaximum: true as const } : {}),
      ...(requests.length > 0 ? { acquire: requests } : {}),
    };
    const decoded = validatePcBuildSave(change);
    const invalid = decoded.ok ? validatePcBuild(change.build).map(issue => issue.message) : decoded.issues.map(issue => issue.message);
    setIssues([...problems, ...invalid]);
    setRefused({ lines: {}, other: [] });
    if (problems.length > 0 || invalid.length > 0 || !decoded.ok) return;
    const outcome = await command.submit(() => adapter.saveBuild(vitals.confirm(decoded.value)), {
      describe: () => [`Origin confirmed for ${sheet.entity.name}.`, leftOut].filter(Boolean).join(" "),
    });
    if (outcome?.kind === "ok") {
      drop();
      onConfirmed?.();
    } else if (outcome?.kind === "invalid" && outcome.issues.some(issue => issue.path.startsWith("acquire."))) {
      setRefused(refusedLines(preview, outcome.issues));
      refresh();
    }
  };

  // A choice's row holds one answer, the last one completed: a standard answer given in full drops the outside pick, as
  // an outside pick clears the standard one.
  const stillOutside = (answers: AcquireAnswers) => state.outside && Object.fromEntries(Object.entries(state.outside).filter(([decision]) =>
    ![...choiceOf.values()].some(({ node, choice }) => outsideDecision(node, choice) === decision
      && describeAnswer(choice, answers.choices[node.id]?.[choice.key]).done)));

  /**
   * One row per choice of an option (O9): a new option's choices, or a held option's open ones. Its panel holds
   * the chooser; a species' feat choice also offers a feat from outside its list. The ability tiles start from the scores
   * this stop's changes leave, as the save adds the increases to those.
   */
  const choiceRows = (id: string, origin?: PcOrigin): StopDecision[] => {
    const part: AcquirePreview = { ...shown, nodes: nodesOf(shown, id) };
    return choiceDecisions({
      preview: part, answers: state.answers, onAnswers: answers => update({ answers, outside: stillOutside(answers) }), scores: released.scores, disabled: command.locked,
      saved: (choice, node) => node.depth === 0 && node.option.kind === "species" ? previous.species?.choices?.find(entry => entry.key === choice.key)?.selections : undefined,
      // A background's choice its switched-on part stands in for is not asked, even before that part is complete.
      keep: (choice, node, earlier) => !(standsIn(node) && pcChoiceReplacedByCustom(node.option, choice, drafted))
        && (isHeld(node) ? asks(node, choice) : !earlier),
    }).map(row => {
      const found = choiceOf.get(row.key);
      if (!found) return row;
      const { node, choice } = found;
      const decision = outsideDecision(node, choice);
      const outside = decision ? state.outside?.[decision] : undefined;
      const earlierText = origin && node.depth === 0 ? typedEarlier(origin, choice) : [];
      const note = earlierText.length > 0 ? `Typed earlier: ${earlierText.join(", ")}` : row.note;
      const without = <T,>(record: Record<string, T> | undefined) => Object.fromEntries(Object.entries(record ?? {}).filter(([key]) => key !== decision));
      return {
        ...row,
        label: choice.kind === "weightedAbility" ? "Ability score increases" : row.label,
        note,
        ...(outside ? {
          // The tag rides the row's answer, so it stays when another decision takes focus (D4).
          answer: <>{`${outside.name} (outside the list)`}<PendingOptionTag eligibility={eligibilityDraft(preview.build)} picks={[{ key: outside.feature.id, label: outside.name, catalogId: outside.optionId }]} /></>,
          state: "done" as const,
        } : {}),
        workspace: (
          <>
            {row.workspace}
            {decision && catalog && (outside ? (
              <p className={styles.inlineGroup}>
                <span className={styles.muted}>{`Outside the list: ${outside.name}`}</span>
                <Button size="sm" variant="ghost" aria-label={`Reset to standard for ${choice.label}`} onClick={() => update({ outside: without(state.outside) })}>Reset to standard</Button>
              </p>
            ) : (
              <Button size="sm" variant="ghost" aria-label={`Pick outside this list for ${choice.label}`} disabled={command.locked}
                onClick={() => setOutsidePick({ decision, label: choice.label, node: node.id, key: choice.key })}>Pick outside this list…</Button>
            ))}
          </>
        ),
      };
    });
  };
  /** The background's switched-on parts, and whether a node is that background (its standard parts are theirs). */
  const drafted = switchedOn(customDraft);
  const standsIn = (node: AcquireNode) => node.depth === 0 && node.option.kind === "background" && node.option.id === background?.catalogId;
  // A switch takes effect in what the stop shows at once (N8): the standard lines its part replaces, and the rows of the
  // feat it replaces, leave the rows and the summary while the part waits for its answer. The save keeps them until the
  // part is complete (p4e-R2), and Confirm says so.
  const featLines = preview.nodes.filter(standsIn).flatMap(node => node.lines.filter(view => drafted.feat !== undefined && replacedByParts(view.line, { feat: "" as PcFeatureId }))
    .map(view => `${node.id}>${view.line.key}`));
  const shown: AcquirePreview = !Object.keys(drafted).length ? preview : {
    ...preview,
    nodes: preview.nodes
      .filter(node => !featLines.some(prefix => node.id === prefix || node.id.startsWith(`${prefix}>`)))
      .map(node => standsIn(node) ? { ...node, lines: node.lines.filter(view => !replacedByParts(view.line, drafted)) } : node),
  };
  /** A held origin's line it gives outright but the build lacks: a row with its tick (08-R2). */
  const lineRows = (kind: HeldOpen["kind"]): StopDecision[] => heldOpen.filter(entry => entry.kind === kind).flatMap(({ origin, id, lines }) => {
    const node = preview.nodes.find(candidate => candidate.id === id);
    return lines.flatMap((decision): StopDecision[] => {
      if (decision.kind !== "line" || decision.choice) return [];
      const view = node?.lines.find(candidate => candidate.line.key === decision.line.key);
      const ticked = view?.state === "add" && view.ticked;
      return [{
        key: `line:${decision.key}`, label: decision.label, note: origin.name, state: ticked ? "done" : "open",
        answer: ticked ? "Added on Confirm" : "Not added",
        workspace: view?.state === "add" ? (
          <label className={styles.choice}>
            <input type="checkbox" checked={view.ticked} disabled={command.locked}
              onChange={event => update({ answers: { ...state.answers, ticks: { ...state.answers.ticks, [view.id]: event.target.checked } } })} />
            <span>Add {decision.label} from {origin.name}</span>
            {refused.lines[view.id] && <span className={styles.error} role="alert">{refused.lines[view.id]}</span>}
          </label>
        ) : <p className={styles.muted} role="status">{!node ? (preview.loading ? "Reading the Compendium…" : `${origin.name} is not available in this campaign.`) : view?.reason ?? "Waits for a choice."}</p>,
      }];
    });
  });

  /**
   * What a held background, species or origin feature answered before, read back from the build (N10): done rows,
   * gone once that background or species is replaced or its Customize part stands in for the choice.
   */
  const answeredRows = (kind: "background" | "species" | "feature"): StopDecision[] => answered.flatMap((entry): StopDecision[] => {
    const owner = kind === "feature" ? entry.featureId !== undefined
      : entry.optionId !== undefined && entry.optionId === previous[kind]?.catalogId && !(kind === "background" ? newBackground : newSpecies);
    if (!owner || (kind === "background" && entry.choice && backgroundOption && pcChoiceReplacedByCustom(backgroundOption, entry.choice, drafted))) return [];
    // As with open rows, keep answers only for features that survive the preview's custom parts.
    if (kind === "feature" && !prepared.build.features.some(feature => feature.id === entry.featureId)) return [];
    // Drawn above with its chooser.
    if (rechosen.includes(entry) && choiceOf.has(`${entry.optionId}:${entry.choice?.key}`)) return [];
    const target = kind === "species" && entry.optionId !== undefined && changes
      ? lineageTarget(previous, details.options.get(entry.optionId), entry) : undefined;
    const shown = entry.values.join(", ") || "Answered";
    // Named by the rule the open rows follow ("Elf · Lineage"), so a choice reads the same open and answered.
    const label = entry.choice?.kind === "weightedAbility" ? "Ability score increases" : entry.choice ? choiceRowLabel(entry.choice, entry.source) : entry.label;
    return [{
      key: entry.key, label, ...(label === entry.label ? { note: entry.source } : {}), state: "done", answer: shown,
      actions: target && (
        <Button size="sm" aria-label={`Change ${target.kind}…`} disabled={command.locked} onClick={() => {
          command.dismiss();
          setPicker(null);
          focus.returnTo(entry.key);
          setChanging(target);
        }}>Change…</Button>
      ),
      workspace: <p className={styles.muted}>{`${entry.label}: ${shown}, chosen with ${entry.source}.`}</p>,
    }];
  });

  /** A refused line's label, for the message under the rows. */
  const lineLabel = (id: string) => preview.nodes.flatMap(node => node.lines).find(view => view.id === id)?.line.label ?? "A line";
  type PickerKind = "background" | "species" | "lineage";
  /** The decision a chooser answers: lineage is part of Species. */
  const decisionOf = (kind: PickerKind): Decision => kind === "lineage" ? "species" : kind;
  const openPicker = (kind: PickerKind) => {
    focus.set(decisionOf(kind));
    setPicker(kind);
  };
  /** Closes the chooser; drawn in place, it returns focus to its decision's row. */
  const closePicker = () => {
    if (picker && inPlace) focus.returnTo(decisionOf(picker));
    setPicker(null);
  };
  const choose = (kind: PickerKind, label: string) =>
    catalog && <Button size="sm" variant="secondary" onClick={() => openPicker(kind)}>{label}</Button>;
  const stateOf = (answered: boolean): DecisionState => answered ? "done" : "open";

  const lineageShown = lineageChoice ? undefined : heldLineage ? heldLineage.name : previous.lineage || newLineage;
  // Lineage is asked only of a species the Compendium has lineages for (N18); a typed species may name one.
  const lineages = catalog?.useSearch({ kind: "lineage", parentId: species?.catalogId, limit: 1 }, { enabled: species?.catalogId !== undefined && !previous.lineage && !lineageChoice });
  const hasLineages = (lineages?.data?.total ?? 0) > 0;
  const sizeOpen = newSpecies !== undefined && sizes.length > 1 && size === undefined;
  // Scores are answered once chosen in full (N5): a partly placed array or unspent points stay open, with what is left.
  const progress = scoresProgress(draft);
  // Untouched, they are answered as the build's open count says (D17): chosen in full here before (a saved point buy with
  // points left stays open, P5c-R3), or a character's from before origin scores, which keeps the scores its levels came with
  // when they were set. Scores nobody chose stay "Not chosen", a class level or not (P6-N6).
  const scoresGiven = stored !== undefined || scoresTouched;
  const scoresAnswered = scoresTouched ? progress.complete : originScoresAnswered(previous, storedDraft);
  // A partly placed array cannot be saved: Confirm asks for all six, so it is not counted as left blank.
  const scoresBlocking = scoresTouched && draft.method === "array" && placed === undefined && Object.keys(draft.base).length > 0;

  const chooser = (
    <PcOptionPicker
      isOpen={picker !== null}
      presentation={inPlace ? "inline" : "modal"}
      title={picker === "background" ? "Choose background" : picker === "species" ? "Choose species" : "Choose lineage"}
      filter={picker === "lineage" ? { kind: "lineage", parentId: species?.catalogId } : { kind: picker ?? "background" }}
      onClose={closePicker}
      onPick={option => {
        if (picker === "background") update({ background: pcBuildOrigin(option), custom: undefined });
        else if (picker === "species") update({ species: pcBuildOrigin(option), lineage: undefined, size: undefined });
        else update({ lineage: option.name });
        closePicker();
      }}
      onCustom={name => {
        if (picker === "background") update({ background: { name }, custom: undefined });
        else if (picker === "species") update({ species: { name }, lineage: undefined, size: undefined });
        else update({ lineage: name });
        closePicker();
      }}
    />
  );
  const inWorkspace = (decision: Decision) => inPlace && picker !== null && decisionOf(picker) === decision ? chooser : null;

  const backgroundId = background?.catalogId === undefined ? undefined : String(background.catalogId);
  const speciesId = species?.catalogId === undefined ? undefined : String(species.catalogId);
  // A custom or swapped tool offers the Compendium's tool items, read once such a row is asked (R8).
  const toolItems = catalog?.useToolItems?.({ enabled: background !== undefined && (typedBackground || customDraft.tools !== undefined) }).data;
  // Any ability's tiles preview from the scores without the increases it replaces: the held background's (N7), and a held
  // species' and its lineage's, which a completed answer gives back. A placement unlike the stored one stands for it.
  const heldBackground = previous.background ? backgroundIncreases(previous, details.options) : undefined;
  const besides = mapScores(ability => before[ability] - (heldBackground?.[ability] ?? 0));
  const customScores = background ? pcReleaseSavedIncreases(previous, {
    build: { ...previous, background: { ...background, custom: { ...background.custom, abilities: [...previous.background?.custom?.abilities ?? [], { ability: "str", amount: 1 }] } } },
    entity: { ...sheet.entity, abilityScores: besides },
  }, details.options).entity.abilityScores : besides;
  const customRows = background ? customDecisions({
    draft: customDraft, owed: owing, onChange: next => update({ custom: next }), option: backgroundOption, scores: customScores, typed: typedBackground, held: heldBesides(previous, backgroundOption), answers: packageAnswers,
    loaded: [...details.options.values(), ...otherOptions.values()], toolItems,
    newFeatId: () => newLocalId("feature") as PcFeatureId, disabled: command.locked,
  }) : [];
  // The custom feat's own choices follow its row.
  const featRows = customFeat ? choiceRows(acquireItemId({ optionId: customFeat.optionId, featureId: customFeat.feature.id })) : [];
  const featRowKeys = new Set(featRows.map(row => row.key));
  const customFeatAt = customRows.findIndex(row => row.key === "custom:feat");
  if (customFeatAt >= 0) customRows.splice(customFeatAt + 1, 0, ...featRows);

  /**
   * The background's choice rows with its custom rows in the place of the standard ones they replace, so a switch
   * turned on does not move its row (p4-U6); custom rows without such a place follow.
   */
  const backgroundRows = (own: StopDecision[], custom: StopDecision[]): StopDecision[] => {
    const node = shown.nodes.find(standsIn);
    const out: StopDecision[] = [];
    const placed = new Set<string>();
    const push = (row: StopDecision) => {
      if (placed.has(row.key)) return;
      placed.add(row.key);
      out.push(row);
    };
    for (const choice of node?.choices ?? []) {
      const ownRow = own.find(row => row.key === `${node?.id}:${choice.key}`);
      if (ownRow) push(ownRow);
      const part = node && pcChoiceReplacedByCustom(node.option, choice, drafted) ? partOfChoice(choice, node.option) : undefined;
      if (part) custom.filter(row => partOfRow(row.key) === part || (part === "feat" && featRowKeys.has(row.key))).forEach(push);
    }
    own.forEach(push);
    custom.forEach(push);
    return out;
  };

  /** The rows of what the lineage picked gives (its spellcasting ability, cantrip, skill) right after the lineage's own row (P5-U5). */
  const withLineageRows = (rows: StopDecision[]): StopDecision[] => {
    if (!lineageChoice || speciesId === undefined) return rows;
    const at = rows.findIndex(entry => entry.key === `${speciesId}:${lineageChoice.key}`);
    const prefix = `${speciesId}>${speciesId}:feature:choice.${lineageChoice.key}.`;
    const own = rows.filter(entry => entry.key.startsWith(prefix));
    if (at < 0 || own.length === 0) return rows;
    const rest = rows.filter(entry => !own.includes(entry));
    return [...rest.slice(0, at + 1), ...own, ...rest.slice(at + 1)];
  };

  /** A switch turned on: Any ability starts from the increases already placed (p4-U6). */
  const switchCustom = (next: CustomDraft) => {
    const kept = next.abilities && !customDraft.abilities && !next.abilities.weighted?.length
      ? keptIncreases(backgroundOption, previous.background?.applied ?? [], backgroundId ? state.answers.choices[backgroundId] : undefined) : undefined;
    update({ custom: kept ? { ...next, abilities: kept } : next });
  };

  const change = (kind: "background" | "species") => changes && catalog && (
    <Button size="sm" aria-label={`Change ${kind}…`} onClick={() => {
      command.dismiss();
      setPicker(null);
      focus.set(kind);
      setChanging(kind);
    }}>Change…</Button>
  );
  const customizable = background !== undefined && !typedBackground && partsOf(backgroundOption, owing).length > 0;
  const lineageGroup = species !== undefined && !lineageAsChoice && Boolean(previous.lineage || newLineage || species.catalogId === undefined || hasLineages);
  const decisions: StopDecision[] = [{
    key: "background",
    label: "Background",
    state: stateOf(background !== undefined),
    answer: background ? `${background.name}${typedBackground ? " (typed)" : ""}` : "Not chosen",
    unmet: pcUnavailableFeat(backgroundOption, {
      custom: drafted, held: previous.background && background?.catalogId !== undefined && sheet.featureCatalog?.[background.catalogId]?.grantedFeatsHeld,
    }),
    // Its panel's heading would only say "Background" again beside the row (P6-N4).
    panelHeading: false,
    actions: previous.background ? change("background") : newBackground ? (
      <>
        {choose("background", "Change…")}
        <Button size="sm" variant="ghost" onClick={() => update({ background: undefined, custom: undefined })}>Clear</Button>
      </>
    ) : choose("background", "Choose…"),
    // A confirmed background with nothing to customize has no panel: its row says it all (P5-U13).
    workspace: previous.background && !customizable && picker !== "background" ? undefined : (
      <>
        {inWorkspace("background")}
        {picker !== "background" && !background && <p className={styles.muted}>Choose a background; left blank, it stays open.</p>}
        {picker !== "background" && typedBackground && <p className={styles.muted}>A background of your own: its increases, feat and proficiencies are the rows below.</p>}
        {customizable && (
          <CustomizeSwitches parts={partsOf(backgroundOption, owing)} owed={owing} draft={customDraft} onChange={switchCustom} disabled={command.locked} />
        )}
      </>
    ),
  },
  ...backgroundRows(backgroundId ? choiceRows(backgroundId, previous.background) : [], customRows),
  ...lineRows("background"),
  ...answeredRows("background"),
  {
    key: "species",
    label: "Species",
    state: stateOf(species !== undefined && !sizeOpen),
    answer: species ? [species.name, lineageShown, sizeOpen ? "Choose a size" : newSpecies && sizes.length > 1 && size ? capitalize(size) : undefined].filter(Boolean).join(" · ") : "Not chosen",
    actions: previous.species ? change("species") : newSpecies ? (
      <>
        {choose("species", "Change…")}
        <Button size="sm" variant="ghost" onClick={() => update({ species: undefined, lineage: undefined, size: undefined })}>Clear</Button>
      </>
    ) : choose("species", "Choose…"),
    // A confirmed species with no lineage to show has no panel either.
    workspace: previous.species && !lineageGroup && picker === null ? undefined : (
      <>
        {inWorkspace("species")}
        {!species && picker === null && <p className={styles.muted}>Choose a species; left blank, it stays open.</p>}
        {newSpecies && sizes.length > 1 && (
          <fieldset className={styles.inlineGroup}>
            <legend className={styles.subLabel}>Size</legend>
            {sizes.map(option => (
              <label key={option} className={styles.choice}>
                <input type="radio" name={`${blockedId}-size`} checked={size === option} onChange={() => update({ size: option })} />
                <span>{capitalize(option)}</span>
              </label>
            ))}
          </fieldset>
        )}
        {species && lineageGroup && (
          <div className={styles.inlineGroup} role="group" aria-label="Lineage">
            <span className={styles.subLabel}>Lineage</span>
            {previous.lineage ? <span>{previous.lineage}</span> : species.catalogId !== undefined ? (
              <>
                <span>{lineageShown || "None chosen"}</span>
                {choose("lineage", newLineage ? "Change lineage…" : "Choose lineage…")}
                {newLineage && <Button size="sm" variant="ghost" onClick={() => update({ lineage: undefined })}>Clear lineage</Button>}
              </>
            ) : (
              <input
                className={styles.text}
                aria-label="Lineage"
                placeholder="Optional lineage"
                value={state.lineage ?? ""}
                onChange={event => update({ lineage: event.target.value || undefined })}
              />
            )}
          </div>
        )}
      </>
    ),
  },
  ...(speciesId ? withLineageRows(choiceRows(speciesId, previous.species)) : []),
  // A feat just picked from outside the species' list asks its own choices, as one from the list does.
  ...outsideFeatures.filter(({ feature }) => !previous.features.includes(feature))
    .flatMap(({ optionId, feature }) => choiceRows(acquireItemId({ optionId, featureId: feature.id })).map(row => ({ ...row, note: row.note ?? feature.name }))),
  ...lineRows("species"),
  ...answeredRows("species"),
  // An origin feature's open choices, the custom feat's aside (they follow its row).
  ...heldFeatures.filter(entry => entry.item.featureId !== customFeat?.feature.id).flatMap(({ id, origin }) => choiceRows(id).map(row => ({ ...row, note: row.note ?? origin.name }))),
  ...lineRows("feature"),
  ...answeredRows("feature"),
  {
    key: "languages",
    label: "Languages",
    state: stateOf(languagesTold.done),
    answer: languagesTold.shown.length === 0 ? "Not chosen"
      : `${languagesTold.shown.join(", ")}${languageRules === "2024" && !languagesTold.done ? ` · ${languagesTold.picks.length} of ${STANDARD_PICKS} to choose` : ""}`,
    workspace: <LanguagesChooser own={languages} given={givenLanguages} rules={languageRules} onChange={list => update({ languages: editLanguages(state.languages, languages, list, previous.training.languages) })} disabled={command.locked} />,
  }, {
    key: "scores",
    label: "Ability scores",
    state: stateOf(scoresAnswered),
    answer: scoresAnswered ? ABILITY_KEYS.map(ability => `${ability.toUpperCase()} ${after[ability]}`).join(" · ")
      : scoresGiven && progress.left ? (scoresBlocking ? `${progress.left}: place all six to confirm` : progress.left) : "Not chosen",
    workspace: (
      <>
        <ScoresDecision
          draft={draft}
          onDraft={scores => update({ scores: editScores(state.scores, draft, scores, storedDraft) })}
          increases={increases}
          increasesLabel="Increases"
          disabled={command.locked || heldWaiting}
        />
        {heldWaiting && (
          <p className={styles.muted} role="status">
            {heldFailed
              ? "The increases this character already has cannot be read, so its scores cannot be changed here."
              : "Reading the increases this character already has…"}
          </p>
        )}
        {conChange !== 0 && level > 0 && (bound ? gained !== 0 : hp !== sheet.entity.hp) && (
          <p className={styles.muted} aria-live="polite">
            {`Maximum HP ${bound ? `${gained > 0 ? "+" : "−"}${Math.abs(gained)} after the encounter` : `${sheet.entity.hp} → ${hp}`} (Constitution modifier ${conChange > 0 ? "+" : "−"}${Math.abs(conChange)} at ${level} ${level === 1 ? "level" : "levels"}).`}
          </p>
        )}
      </>
    ),
  }];

  if (typeof changing === "object") return (
    <LineageChangePreview target={changing} focus={focus} command={command} blocked={blocked}
      onClose={() => {
        focus.returnTo(changing.rowKey);
        setChanging(undefined);
      }} />
  );
  if (changing && changes) return (
    <ChangePreview host={changes} target={{ kind: changing }} heading="Origin" rows={decisions} focus={focus} command={command} blocked={blocked}
      onClose={saved => {
        setChanging(undefined);
        if (saved) update(changing === "background" ? { background: undefined, custom: undefined }
          : { species: undefined, size: undefined, lineage: undefined });
      }} />
  );
  return (
    <StopShell
      label="Origin"
      heading="Origin"
      headingNote="Background, species and ability scores"
      decisions={decisions}
      focus={focus}
      onSubmit={() => void submit()}
      summary={stopSummary(shown, "What your origin adds", [
        { group: "Features", lines: restoredFeats.map(({ line }) => line.label) },
      ])}
      after={(
        <>
          {changed && !loading && <VitalsPreview sheet={sheet} vitals={vitals} answers={state.answers} onAnswers={answers => update({ answers })} disabled={command.locked} />}
          {changed && !loading && <SlotTablesNote tables={preview.tables} />}
          {refused.other.length > 0 && <ul className={styles.error} role="alert">{refused.other.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          {Object.keys(refused.lines).length > 0 && (
            <div className={styles.error} role="alert">
              <p>The Compendium changed since this opened. Check these and try again.</p>
              <ul>{Object.entries(refused.lines).map(([id, text]) => <li key={id}>{`${lineLabel(id)}: ${text}`}</li>)}</ul>
            </div>
          )}
          {issues.length > 0 && <ul className={styles.error} role="alert">{issues.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          {leftOut && changed && <p className={styles.muted} role="status">{leftOut}</p>}
          <CommandNote command={command} />
        </>
      )}
      // Beside Confirm, so a change met from another view is read before it is pressed, also on a phone.
      hint={blocked ?? (movedNotes.length > 0 ? <span role="status">{movedNotes.join(" ")}</span> : undefined) ?? blankHint(decisions.filter(entry => entry.state === "open" && !(entry.key === "scores" && scoresBlocking)).length)
        ?? "Open choices stay on your list after you confirm."}
      hintId={blockedId}
      actions={(
        <>
          <Button variant="ghost" onClick={drop}>Clear answers</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!changed || command.locked || loading || scoresWaiting || blocked !== undefined}
            loading={command.pending}
            aria-describedby={blocked ? blockedId : undefined}
          >
            Confirm Origin
          </Button>
        </>
      )}
    >
      {!inPlace && chooser}
      {outsidePick && (
        <PcOptionPicker
          isOpen
          presentation="modal"
          title={`Pick outside this list: ${outsidePick.label}`}
          filter={{ kind: "feat" }}
          assignment={eligibilityDraft(preview.build, undefined, [outsideFeatureId(outsidePick.decision)])}
          onClose={() => setOutsidePick(null)}
          onPick={option => {
            const { decision, label, node, key } = outsidePick;
            const drafts = preview.nodes.find(entry => entry.id === node)?.drafts;
            const id = outsideFeatureId(decision);
            // The feat held for this choice, picked again, stays as it is with its answers and increases.
            const same = previous.features.find(feature => feature.id === id && feature.source.catalogId === option.id);
            update({
              answers: { ...state.answers, choices: { ...state.answers.choices, [node]: { ...drafts, [key]: { picks: [], dirty: true } } } },
              outside: { ...state.outside, [decision]: {
                optionId: option.id, label, name: option.name,
                feature: same ?? {
                  id, name: option.name, source: catalogOrigin(option), category: PC_KIND_CATEGORY[option.kind],
                  ...(option.level !== undefined ? { level: option.level } : {}), choices: [], paragraphs: catalogParagraphs(option),
                },
              } },
            });
            setOutsidePick(null);
          }}
        />
      )}
    </StopShell>
  );
}
