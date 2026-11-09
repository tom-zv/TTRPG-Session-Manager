import { useContext, useEffect, useId, useMemo, useState } from "react";
import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcBuildSave, PcFeature, PcFeatureId, PcCustomNote, PcOrigin, PcSheet } from "shared/DTO/pcSheets/types.js";
import { applyPcBackgroundCustom, PC_KIND_CATEGORY, pcBackgroundGrantCounts, pcReplacedByCustom } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { ABILITY_KEYS, PLAYER_CHARACTER_LIMITS, PLAYER_CHARACTER_SIZES } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { Button } from "src/components/Button/Button.js";
import { TagInput } from "src/components/FormControls/TagInput.js";
import { capitalize } from "src/utils/text.js";
import { isBound, usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import {
  acquireItemId, changedAcquisitions, NO_ANSWERS, refusedLines, withTypedAnswers, type AcquireAnswers, type AcquireItem, type AcquireNode, type AcquirePreview,
} from "../features/acquireDraft.js";
import { addFeature, catalogOrigin, catalogParagraphs, newLocalId, removeFeature, sameJson } from "../features/buildChanges.js";
import { PcOptionPicker } from "../features/PcOptionPicker.js";
import { useAcquirePreview } from "../features/useAcquirePreview.js";
import { useCommand } from "../useCommand.js";
import {
  customDecisions, customDraftOf, customOf, CustomizeSwitches, draftHas, heldBesides, partsOf, switchedOn, useOtherGrants, useStandardParts, type CustomDraft,
} from "./BackgroundCustom.js";
import { blankHint } from "./blankHint.js";
import { BuildLayoutContext, StopShell, useDecisionFocus, useStopEffects, type DecisionState, type StopDecision } from "./BuildShell.js";
import type { OpenDecision } from "./buildStatus.js";
import { choiceDecisions } from "./choiceDecisions.js";
import { hasCustomPart, outsideFeatureId, withCustomParts, withNotes, withStandardAnswers } from "./marks.js";
import { ScoresDecision } from "./ScoresDecision.js";
import { finalScores, heldIncreases, placedScores, readScores, scoreModifier, scoresIssue, type Scores, type ScoresDraft } from "./scores.js";
import { stopSummary } from "./StopSummary.js";
import styles from "./OriginStop.module.css";

type Size = PcSheet["entity"]["size"];
type Decision = "background" | "species" | "languages" | "scores";

/** The Origin stop's answers while it is open. Only an unanswered decision takes one here. */
type OriginState = {
  background?: PcOrigin;
  species?: PcOrigin;
  lineage?: string;
  /** The species' size when it offers more than one. */
  size?: Size;
  /** The whole list as it will be saved; unset leaves the stored languages. */
  languages?: string[];
  /** Unset leaves the stored scores. */
  scores?: ScoresDraft;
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
const isTyped = (origin: PcOrigin | undefined) => origin !== undefined && origin.catalogId === undefined && origin.book === undefined;
const isAbilityChoice = (choice: PcCatalogChoice) => choice.kind === "weightedAbility" || (choice.kind === "ability" && choice.context !== "spellcasting");

/** The nodes of one requested item: its own and those of what it grants. */
const nodesOf = (preview: AcquirePreview, id: string) => preview.nodes.filter(node => node.id === id || node.id.startsWith(`${id}>`));

type OriginStopProps = {
  /** Why Confirm waits (Details holds unsaved changes). */
  blocked?: string;
  /** The decisions still open on Origin: choices of the background or species it holds. */
  open?: readonly OpenDecision[];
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
export function OriginStop({ blocked, open = [], onPendingChange, reopened, onSettled, onConfirmed }: OriginStopProps) {
  const adapter = usePcSheetAdapter();
  const { sheet, context } = adapter;
  const catalog = usePcCatalogAdapter();
  const command = useCommand();
  const entityId = sheet.entity.templateId;
  const blockedId = useId();
  const [state, setState] = useState<OriginState>(() => originAnswers.get(entityId) ?? initialOrigin());
  const [picker, setPicker] = useState<"background" | "species" | "lineage" | null>(null);
  /** The choice whose "Pick outside this list" chooser is open. */
  const [outsidePick, setOutsidePick] = useState<{ decision: string; label: string } | null>(null);
  // At the wide layout a chooser is drawn in the workspace of its decision; otherwise it is the modal.
  const inPlace = useContext(BuildLayoutContext) === "wide";
  const focus = useDecisionFocus();
  const [refused, setRefused] = useState<{ lines: Record<string, string>; other: string[] }>({ lines: {}, other: [] });
  const [issues, setIssues] = useState<string[]>([]);
  /** The increase lines of a new background or species, by line id: ticked unless the player unticked them. */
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
  const newLineage = previous.lineage || !species ? undefined : state.lineage;
  const typedBackground = isTyped(background);

  const heldIds = heldIncreases(previous, new Map()).needed;
  const details = (catalog?.useDetails ?? noDetails)([...new Set([
    ...heldIds, ...(newSpecies?.catalogId !== undefined ? [newSpecies.catalogId] : []), ...(background?.catalogId !== undefined ? [background.catalogId] : []),
  ])]);
  const backgroundOption = background?.catalogId === undefined ? undefined : details.options.get(background.catalogId);
  const current = sheet.entity.abilityScores;
  const stored = previous.originScores;
  // Without stored origin scores, the base is worked out from the applied increases: it waits for their details.
  const heldUnread = stored ? [] : heldIds.filter(id => !details.options.has(id));
  const heldFailed = heldUnread.some(id => details.failed.has(id));
  const heldWaiting = heldUnread.length > 0;
  const held = stored ? mapScores(ability => current[ability] - stored.base[ability]) : heldIncreases(previous, details.options).increases;
  const storedDraft = readScores(previous, current, held);
  const draft = state.scores ?? storedDraft;
  const scoresTouched = state.scores !== undefined && !sameJson(state.scores, storedDraft);
  const placed = placedScores(draft);
  // The scores before this stop's increases: the new base with what the build applied already.
  const before = scoresTouched && placed ? finalScores(placed, held) : current;

  const sizes = [...new Set((newSpecies?.catalogId === undefined ? undefined : details.options.get(newSpecies.catalogId))
    ?.metadata.sizes?.map(size => size.toLowerCase()).filter(isSize) ?? [])];
  const size = sizes.length === 1 ? sizes[0] : state.size !== undefined && sizes.includes(state.size) ? state.size : undefined;

  const languages = state.languages ?? previous.training.languages;
  const languagesChanged = state.languages !== undefined && !sameJson(state.languages, previous.training.languages);

  // The background's custom parts: stored, or as switched and answered here.
  const storedCustom = useMemo(() => customDraftOf(previous.background?.custom, previous), [previous]);
  const customDraft = state.custom ?? (previous.background ? storedCustom : {});
  const { custom, problem: customProblem } = background
    ? customOf(customDraft, typedBackground, pcBackgroundGrantCounts(backgroundOption), previous.background?.custom) : {};
  const customChanged = background !== undefined && !sameJson(background.custom, custom);
  const backgroundOut = background && (customChanged || newBackground) ? withCustomParts(background, custom) : undefined;

  const next: PcBuild = {
    ...previous,
    ...(backgroundOut ? { background: backgroundOut } : {}),
    ...(newSpecies ? { species: newSpecies } : {}),
    ...(newLineage ? { lineage: newLineage } : {}),
    ...(languagesChanged ? { training: { ...previous.training, languages } } : {}),
    ...(scoresTouched && placed ? { originScores: { method: draft.method, base: placed } } : {}),
  };
  // The feat chosen in place of the background's own is held as a feature of its own; one replaced here goes.
  const storedFeat = previous.background?.custom?.feat;
  const customFeat = customDraft.feat ?? undefined;
  const withFeat = (() => {
    let build = next;
    if (storedFeat !== undefined && storedFeat !== customFeat?.feature.id) build = removeFeature(build, storedFeat);
    if (customFeat && !build.features.some(feature => feature.id === customFeat.feature.id)) build = { ...build, features: [...build.features, customFeat.feature] };
    return build;
  })();
  const outsideFeatures = Object.values(state.outside ?? {});
  const withOutside = outsideFeatures.reduce((build, entry) => addFeature(build, entry.feature), withFeat);
  // A held background or species with something open is read again, so it can be answered here: its
  // choices as rows, and each line it gives outright but the build lacks as a row with a tick (08-R2).
  const heldOpen = (["background", "species"] as const).flatMap(kind => {
    const origin = previous[kind];
    if (origin?.catalogId === undefined) return [];
    const optionId = origin.catalogId;
    const lines = open.filter((decision): decision is Extract<OpenDecision, { kind: "line" | "manual" }> =>
      (decision.kind === "line" || decision.kind === "manual") && decision.item.optionId === optionId);
    return lines.length > 0 ? [{ kind, origin, optionId, lines }] : [];
  });
  const newFeatItem: AcquireItem[] = customFeat && customFeat.feature.id !== storedFeat ? [{ optionId: customFeat.optionId, featureId: customFeat.feature.id }] : [];
  const items: AcquireItem[] = [
    ...changedAcquisitions(previous, next), ...heldOpen.map(({ optionId }) => ({ optionId })), ...newFeatItem,
    ...outsideFeatures.map(entry => ({ optionId: entry.optionId, featureId: entry.feature.id })),
  ];
  // A base chosen here (or stored), or a character with no level yet, holds no origin increases: a new
  // background's or species' are meant (design §8).
  const increasesMeant = stored !== undefined || (scoresTouched && placed !== undefined) || previous.classes.length === 0;
  const answers = useMemo<AcquireAnswers>(() => increasesMeant && originIncreases.length > 0
    ? { ...state.answers, ticks: { ...Object.fromEntries(originIncreases.map(id => [id, true])), ...state.answers.ticks } }
    : state.answers, [increasesMeant, originIncreases, state.answers]);
  // The preview runs over the build as the save leaves it once the custom parts are applied, as the server applies them.
  const { others, options: otherOptions } = useOtherGrants(previous);
  const prepared = applyPcBackgroundCustom(previous, withOutside, { ...sheet.entity, abilityScores: before }, backgroundOption, others);
  const { preview, refresh } = useAcquirePreview(
    catalog, { build: prepared.build, entity: { ...sheet.entity, abilityScores: prepared.entity.abilityScores }, previous }, items, answers,
  );
  // A stored part whose switch is turned off here is Reset to standard, in this same save (p4e-R5): its standard lines come back.
  const resetParts = (["abilities", "feat", "proficiencies"] as const).filter(part => hasCustomPart(previous.background?.custom, part) && !draftHas(customDraft, part));
  const standard = useStandardParts(
    { build: prepared.build, entity: { ...sheet.entity, abilityScores: prepared.entity.abilityScores } }, previous.background?.catalogId, resetParts,
  );
  // A line the stop's own plan already sends is not sent twice.
  const sent = new Set(preview.requests.flatMap(request => request.keys));
  const standardKeys = standard.request?.keys.filter(key => !sent.has(key)) ?? [];
  const requests = standard.request && standardKeys.length > 0 ? [...preview.requests, { ...standard.request, keys: standardKeys }] : preview.requests;
  const loading = preview.loading || standard.loading;
  const newOrigins = [newBackground?.catalogId, newSpecies?.catalogId].filter(id => id !== undefined);
  const foundIncreases = preview.nodes
    .filter(node => node.depth === 0 && newOrigins.includes(node.option.id))
    .flatMap(node => node.lines.filter(view => view.state === "add" && view.line.kind === "abilityIncrease" && view.line.unticked === "abilityIncrease"))
    .map(view => view.id);
  if (foundIncreases.join("\n") !== originIncreases.join("\n")) setOriginIncreases(foundIncreases);
  const after = preview.entity.abilityScores;
  // The languages the stop's answers give: a new species' or background's join the list before Confirm (X27).
  const shownLanguages = state.languages ?? preview.build.training.languages;
  const increases = mapScores(ability => held[ability] + after[ability] - before[ability]);

  // Maximum HP follows a changed Constitution modifier at every level, as a level-up does.
  const level = pcTotalLevel(previous);
  const conChange = scoreModifier(after.con) - scoreModifier(current.con);
  const bound = isBound(context);
  const hp = Math.min(PLAYER_CHARACTER_LIMITS.hp[1], Math.max(PLAYER_CHARACTER_LIMITS.hp[0], sheet.entity.hp + conChange * level));
  // A score typed before the held increases are read would be taken with them in its base.
  const scoresWaiting = heldWaiting && (!heldFailed || scoresTouched);
  const given = (answer: { picks: unknown[]; distribution?: unknown; text?: string } | undefined) =>
    answer !== undefined && (answer.picks.length > 0 || answer.distribution !== undefined || Boolean(answer.text?.trim()));

  // A held origin's choices that are open (or reopened from a mark) are asked; a new one's are all asked.
  const asks = (optionId: number, key: string) => heldOpen.some(entry => entry.optionId === optionId && entry.lines.some(line => line.choice?.key === key));
  // A held origin's choice is a row only when the build status asks it; its answered ones are not asked again.
  const isHeld = (node: AcquireNode) => node.depth === 0 && heldOpen.some(entry => entry.optionId === node.option.id);
  const choiceOf = new Map<string, { node: AcquireNode; choice: PcCatalogChoice }>(
    preview.nodes.flatMap(node => [...node.choices, ...node.earlierChoices].map(choice => [`${node.id}:${choice.key}`, { node, choice }] as const)));
  // A species' or background's feat choice can hold an answer from outside its list (its decision names the choice's line).
  // Only a species' offers a new one; a background's stored one can still be reset with a standard answer (p4e-R6).
  const noteDecision = (node: AcquireNode, choice: PcCatalogChoice) => (node.option.kind === "species" || node.option.kind === "background")
    && choice.kind === "feat" && node.depth === 0 ? `origin:line:${node.option.id}:feature:choice.${choice.key}` : undefined;
  const outsideDecision = (node: AcquireNode, choice: PcCatalogChoice) => node.option.kind === "species" ? noteDecision(node, choice) : undefined;
  const notes: PcCustomNote[] = [...choiceOf.values()].flatMap(({ node, choice }): PcCustomNote[] => {
    const decision = outsideDecision(node, choice);
    const outside = decision ? state.outside?.[decision] : undefined;
    return decision && outside ? [{ decision, kind: "outsideList", label: `${choice.label}: ${outside.name} (outside the list)` }] : [];
  });
  // A reopened decision answered with a standard answer here loses its note, and its outside feature, in the same save.
  const answeredReopened = new Set([...choiceOf.values()].flatMap(({ node, choice }) => {
    const decision = noteDecision(node, choice);
    return decision && reopened?.has(decision) && given(node.drafts[choice.key]) ? [decision] : [];
  }));
  // A typed answer kept from before the choice was a real one ("Typed earlier: lute") goes once the real choice is answered (R1).
  const typedEarlier = (origin: PcOrigin, choice: PcCatalogChoice) => choice.kind === "manual" || isAbilityChoice(choice) ? []
    : (origin.applied ?? []).filter(mark => mark.startsWith(`choice.${choice.key}.`)).map(mark => mark.slice(`choice.${choice.key}.`.length));
  const withoutTypedEarlier = (build: PcBuild): PcBuild => heldOpen.reduce((result, { kind, optionId }) => {
    const origin = result[kind];
    const answered = [...choiceOf.values()].filter(({ node, choice }) => node.id === String(optionId) && given(node.drafts[choice.key]) && typedEarlier(origin ?? { name: "" }, choice).length > 0);
    if (!origin || answered.length === 0) return result;
    const applied = (origin.applied ?? []).filter(mark => !answered.some(({ choice }) => mark.startsWith(`choice.${choice.key}.`)));
    const kept: PcOrigin = { ...origin, applied };
    if (applied.length === 0) delete kept.applied;
    return { ...result, [kind]: kept };
  }, build);
  const typedAnswers = withoutTypedEarlier(withStandardAnswers(notes.length > 0
    ? withNotes(withTypedAnswers(withOutside, preview), [
      ...(previous.customNotes ?? []).filter(note => !notes.some(added => added.decision === note.decision)), ...notes,
    ])
    : withTypedAnswers(withOutside, preview), answeredReopened));
  const changed = Boolean(newBackground || newSpecies || newLineage) || languagesChanged || scoresTouched || requests.length > 0
    || customChanged || !sameJson(typedAnswers, withOutside) || notes.length > 0;
  useStopEffects([
    { label: "Level", now: String(level) },
    !bound && level > 0 && hp !== sheet.entity.hp ? { label: "Max HP", was: String(sheet.entity.hp), now: String(hp) } : { label: "Max HP", now: String(sheet.entity.hp) },
  ]);

  const submit = async () => {
    if (!changed || loading || command.locked || blocked || scoresWaiting) return;
    const scoresProblem = scoresTouched ? scoresIssue(draft) : undefined;
    const problems = [
      ...(preview.invalid ? ["Finish or clear the half-answered choices."] : []),
      ...(scoresProblem ? [scoresProblem] : []),
      ...(customProblem ? [customProblem] : []),
    ];
    const entity: NonNullable<PcBuildSave["entity"]> = {
      ...(scoresTouched && placed ? { abilityScores: before } : {}),
      ...(newSpecies && size ? { size } : {}),
      ...(!bound && level > 0 && hp !== sheet.entity.hp ? { hp } : {}),
    };
    const change: PcBuildSave = {
      expectedRevision: sheet.revisions.build,
      build: typedAnswers,
      ...(Object.keys(entity).length > 0 ? { entity } : {}),
      ...(requests.length > 0 ? { acquire: requests } : {}),
    };
    const decoded = validatePcBuildSave(change);
    const invalid = decoded.ok ? validatePcBuild(change.build).map(issue => issue.message) : decoded.issues.map(issue => issue.message);
    setIssues([...problems, ...invalid]);
    setRefused({ lines: {}, other: [] });
    if (problems.length > 0 || invalid.length > 0 || !decoded.ok) return;
    const outcome = await command.submit(() => adapter.saveBuild(decoded.value), {
      describe: () => `Origin confirmed for ${sheet.entity.name}.`,
    });
    if (outcome?.kind === "ok") {
      drop();
      onConfirmed?.();
    } else if (outcome?.kind === "invalid" && outcome.issues.some(issue => issue.path.startsWith("acquire."))) {
      setRefused(refusedLines(preview, outcome.issues));
      refresh();
    }
  };

  /**
   * One row per choice of an option (O9): a new option's choices, or a held option's open ones. Its panel holds
   * the chooser; a species' feat choice also offers a feat from outside its list.
   */
  const choiceRows = (id: string, origin?: PcOrigin): StopDecision[] => {
    const part: AcquirePreview = { ...preview, nodes: nodesOf(preview, id) };
    return choiceDecisions({
      preview: part, answers: state.answers, onAnswers: answers => update({ answers }), scores: before, disabled: command.locked,
      // A background's choice its switched-on part stands in for is not asked, even before that part is complete.
      keep: (choice, node, earlier) => !(standsIn(node) && pcReplacedByCustom(choice, drafted))
        && (isHeld(node) ? asks(node.option.id, choice.key) : !earlier),
    }).map(row => {
      const found = choiceOf.get(row.key);
      if (!found) return row;
      const { node, choice } = found;
      const decision = outsideDecision(node, choice);
      const outside = decision ? state.outside?.[decision] : undefined;
      const earlierText = origin && node.depth === 0 ? typedEarlier(origin, choice) : [];
      const increasesWait = isAbilityChoice(choice) && !increasesMeant && newOrigins.includes(node.option.id);
      const note = earlierText.length > 0 ? `Typed earlier: ${earlierText.join(", ")}`
        : increasesWait ? "Set the scores under Ability scores so these are added." : row.note;
      const without = <T,>(record: Record<string, T> | undefined) => Object.fromEntries(Object.entries(record ?? {}).filter(([key]) => key !== decision));
      return {
        ...row,
        label: choice.kind === "weightedAbility" ? "Ability score increases" : row.label,
        note,
        ...(outside ? { answer: `${outside.name} (outside the list)`, state: "done" as const } : {}),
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
                onClick={() => setOutsidePick({ decision, label: choice.label })}>Pick outside this list…</Button>
            ))}
          </>
        ),
      };
    });
  };
  /** The background's switched-on parts, and whether a node is that background (its standard parts are theirs). */
  const drafted = switchedOn(customDraft);
  const standsIn = (node: AcquireNode) => node.depth === 0 && node.option.kind === "background" && node.option.id === background?.catalogId;
  /** A held origin's line it gives outright but the build lacks: a row with its tick (08-R2). */
  const lineRows = (kind: "background" | "species"): StopDecision[] => heldOpen.filter(entry => entry.kind === kind).flatMap(({ origin, optionId, lines }) => {
    const node = preview.nodes.find(candidate => candidate.id === String(optionId));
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

  const lineageShown = previous.lineage || newLineage;
  const scoresAnswered = previous.originScores !== undefined || scoresTouched;

  const chooser = (
    <PcOptionPicker
      isOpen={picker !== null}
      presentation={inPlace ? "inline" : "modal"}
      title={picker === "background" ? "Choose background" : picker === "species" ? "Choose species" : "Choose lineage"}
      filter={picker === "lineage" ? { kind: "lineage", parentId: species?.catalogId } : { kind: picker ?? "background" }}
      onClose={closePicker}
      onPick={option => {
        if (picker === "background") update({ background: catalogOrigin(option), custom: undefined });
        else if (picker === "species") update({ species: catalogOrigin(option), lineage: undefined, size: undefined });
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
  const customRows = background ? customDecisions({
    draft: customDraft, onChange: next => update({ custom: next }), option: backgroundOption, scores: before, typed: typedBackground, held: heldBesides(previous, backgroundOption),
    loaded: [...details.options.values(), ...otherOptions.values()],
    newFeatId: () => newLocalId("feature") as PcFeatureId, disabled: command.locked,
  }) : [];
  // The custom feat's own choices follow its row.
  const featRows = customFeat ? choiceRows(acquireItemId({ optionId: customFeat.optionId, featureId: customFeat.feature.id })) : [];
  const customFeatAt = customRows.findIndex(row => row.key === "custom:feat");
  if (customFeatAt >= 0) customRows.splice(customFeatAt + 1, 0, ...featRows);

  const decisions: StopDecision[] = [{
    key: "background",
    label: "Background",
    state: stateOf(background !== undefined),
    answer: background ? `${background.name}${typedBackground ? " (typed)" : ""}` : "Not chosen",
    actions: previous.background ? undefined : newBackground ? (
      <>
        {choose("background", "Change…")}
        <Button size="sm" variant="ghost" onClick={() => update({ background: undefined, custom: undefined })}>Clear</Button>
      </>
    ) : choose("background", "Choose…"),
    workspace: (
      <>
        {inWorkspace("background")}
        {picker !== "background" && !background && <p className={styles.muted}>Choose a background; left blank, it stays open.</p>}
        {picker !== "background" && typedBackground && <p className={styles.muted}>A background of your own: its increases, feat and proficiencies are the rows below.</p>}
        {background && !typedBackground && (
          <CustomizeSwitches parts={partsOf(backgroundOption)} draft={customDraft} onChange={next => update({ custom: next })} disabled={command.locked} />
        )}
      </>
    ),
  },
  ...(backgroundId ? choiceRows(backgroundId, previous.background) : []),
  ...customRows,
  ...lineRows("background"),
  {
    key: "species",
    label: "Species",
    state: stateOf(species !== undefined),
    answer: species ? [species.name, lineageShown].filter(Boolean).join(" · ") : "Not chosen",
    actions: previous.species ? undefined : newSpecies ? (
      <>
        {choose("species", "Change…")}
        <Button size="sm" variant="ghost" onClick={() => update({ species: undefined, lineage: undefined, size: undefined })}>Clear</Button>
      </>
    ) : choose("species", "Choose…"),
    workspace: (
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
        {species && (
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
  ...(speciesId ? choiceRows(speciesId, previous.species) : []),
  ...lineRows("species"),
  {
    key: "languages",
    label: "Languages",
    state: stateOf(shownLanguages.length > 0),
    answer: shownLanguages.length > 0 ? shownLanguages.join(", ") : "Not chosen",
    workspace: <TagInput label="Languages" items={shownLanguages} placeholder="Add language…" onChange={list => update({ languages: list })} />,
  }, {
    key: "scores",
    label: "Ability scores",
    state: stateOf(scoresAnswered),
    answer: scoresAnswered ? ABILITY_KEYS.map(ability => `${ability.toUpperCase()} ${after[ability]}`).join(" · ") : "Not chosen",
    workspace: (
      <>
        <ScoresDecision
          draft={draft}
          onDraft={scores => update({ scores })}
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
        {conChange !== 0 && level > 0 && (
          <p className={styles.muted} aria-live="polite">
            {bound
              ? `The encounter controls hit points: maximum HP stays ${sheet.entity.hp}.`
              : `Maximum HP ${sheet.entity.hp} → ${hp} (Constitution modifier ${conChange > 0 ? "+" : "−"}${Math.abs(conChange)} at ${level} ${level === 1 ? "level" : "levels"}).`}
          </p>
        )}
      </>
    ),
  }];

  return (
    <StopShell
      label="Origin"
      heading="Origin"
      headingNote="Background, species and ability scores"
      decisions={decisions}
      focus={focus}
      onSubmit={() => void submit()}
      summary={stopSummary(preview, "What your origin adds")}
      after={(
        <>
          {refused.other.length > 0 && <ul className={styles.error} role="alert">{refused.other.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          {Object.keys(refused.lines).length > 0 && (
            <div className={styles.error} role="alert">
              <p>The Compendium changed since this opened. Check these and try again.</p>
              <ul>{Object.entries(refused.lines).map(([id, text]) => <li key={id}>{`${lineLabel(id)}: ${text}`}</li>)}</ul>
            </div>
          )}
          {issues.length > 0 && <ul className={styles.error} role="alert">{issues.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          <CommandNote command={command} />
        </>
      )}
      hint={blocked ?? blankHint(decisions.filter(entry => entry.state === "open").length) ?? "Saved as one change. Open decisions stay on your list."}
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
          onClose={() => setOutsidePick(null)}
          onPick={option => {
            const { decision, label } = outsidePick;
            update({
              outside: { ...state.outside, [decision]: {
                optionId: option.id, label, name: option.name,
                feature: {
                  id: outsideFeatureId(decision), name: option.name, source: catalogOrigin(option), category: PC_KIND_CATEGORY[option.kind],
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
