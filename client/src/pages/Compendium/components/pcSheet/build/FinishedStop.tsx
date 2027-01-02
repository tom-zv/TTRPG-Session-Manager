import { useReleasedIncreases, useSavedVitals } from "./useConstitutionVitals.js";
import { VitalsPreview } from "./VitalsPreview.js";
import { isPcMasteryChoice } from "shared/domain/encounters/dnd5e/pcMastery.js";
import { needsOathApproval } from "shared/domain/encounters/dnd5e/pcPaladin/oath.js";
import { holdsDemonHunter } from "shared/domain/encounters/dnd5e/pcClassPrintings.js";
import { deathKnight, paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { usePaladinOath } from "../features/PaladinOath.js";
import { PendingOptionTag } from "../features/choosers/OptionChooser.js";
import { useContext, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { FiPlus } from "react-icons/fi";
import type { PcBuild, PcBuildOrigin, PcBuildSave, PcFeature, PcFeatureId, PcLevelRecord, PcOrigin } from "shared/DTO/pcSheets/types.js";
import { isPcOriginKind, pcBuildOrigin, pcTrainingOwnerIds, PC_KIND_CATEGORY } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcGivenUpCopies } from "shared/domain/encounters/dnd5e/pcAcquire/replacements.js";
import { pcHeirOptionIds } from "shared/domain/encounters/dnd5e/pcAcquire/sharedFeats.js";
import { pcWithoutLostPicks } from "shared/domain/encounters/dnd5e/pcAcquire/grants.js";
import { isPcBranchChoice, PC_BRANCH_CHOICE } from "shared/domain/encounters/dnd5e/pcAcquire/branches.js";
import { pcChoiceBranch } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { pcKeptFirstMaximum, pcSettledLevel, pcWithFirstMaximum } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { PLAYER_CHARACTER_LIMITS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { sameJson } from "shared/domain/sameJson.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { isBound, PcSheetAdapterContext, usePcSheetAdapter, type PcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import {
  acquireItemId, changedAcquisitions, replacementLosses, NO_ANSWERS, refusedLines, withTypedAnswers, type AcquireAnswers, type AcquireItem, type AcquireNode, type AcquirePreview,
} from "../features/acquireDraft.js";
import { RemoveConfirm } from "../features/FeatureEditing.js";
import { FeaturePreview } from "../play/FeaturePreview.js";
import { SheetPreview } from "../play/SheetPreview.js";
import { AddMenu } from "../features/AddMenu.js";
import { addFeature, catalogOrigin, catalogParagraphs, releaseFeature } from "../features/buildChanges.js";
import { driftedOrigins } from "../features/CatalogDriftNotice.js";
import type { ChoiceDraft } from "../features/ChoiceFields.js";
import { ChoiceChooser } from "../features/choosers/ChoiceChooser.js";
import { PcOptionPicker } from "../features/PcOptionPicker.js";
import { useCommand } from "../useCommand.js";
import { BuildLayoutContext, type ChangeHost, StopFootnoteContext, StopShell, useDecisionFocus, type StopDecision } from "./BuildShell.js";
import { ChangePreview, type ChangeTarget } from "./ChangePreview.js";
import { answeredResets, choiceEligibility, nodeClassId, choiceDecisions, takenAnswers, describeAnswer, heldByBuild, numberedDecisions, RemovesNote, SlotTablesNote } from "./choiceDecisions.js";
import { isExtraFeature, withStandardAnswers } from "./marks.js";
import { StopSummary, summaryGroups } from "./StopSummary.js";
import {
  packageDecision, packageSpellsTaken, RefusedLines, summaryGist, twinRows, typedTwins, useStandardPreview, withoutReplacedTwins, withPackageChoices,
} from "./stopLines.js";
import { ClassPicks, HeldPicks, StopPicksContext } from "./heldPicks.js";
import { levelSummaryGains } from "./levelGains.js";
import { asiFeatId, decisionsOn, type AnsweredChoice, type BuildStatus, type BuildStop, type OpenDecision } from "./buildStatus.js";
import { isPcExchangeableSpell, isPcTrainingPick } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import styles from "./FinishedStop.module.css";

type Finished = Extract<BuildStop, { kind: "recorded" }>;

type FinishedStopProps = {
  changes?: ChangeHost;
  stop: Finished;
  status: BuildStatus;
  /** Why Save waits (Details holds unsaved changes). */
  blocked?: string;
  onPendingChange?: (pending: boolean) => void;
  /**
   * Decisions answered outside the standard whose standard chooser a mark's "Reset to standard" opened again (design §5).
   * Their note stays until a standard answer is saved; clearing the answers closes them and changes nothing.
   */
  reopened?: ReadonlySet<string>;
  onSettled?: () => void;
  /** The decision the player came here to change; it takes the focus once. */
  arrival?: string;
  onArrived?: () => void;
};

const average = (faces: number) => Math.floor(faces / 2) + 1;
const METHOD_WORDS: Record<NonNullable<PcLevelRecord["hp"]>["method"], string> = {
  average: "average", max: "maximum", roll: "rolled", manual: "entered",
};
const given = (draft: ChoiceDraft | undefined) =>
  draft !== undefined && (draft.picks.length > 0 || draft.distribution !== undefined || Boolean(draft.text?.trim()));

/** The typed answers an origin kept (`choice.<key>.<text>`), leaving out the ability increases it marked; the last one per choice. */
function typedAnswersOf(origin: PcOrigin): { key: string; text: string }[] {
  const answers = new Map<string, string>();
  for (const mark of origin.applied ?? []) {
    const [, key, ...rest] = mark.split(".");
    const text = rest.join(".");
    if (mark.startsWith("choice.") && key && text && !/^(str|dex|con|int|wis|cha)(\.|$)/.test(text)) answers.set(key, text);
  }
  return [...answers].map(([key, text]) => ({ key, text }));
}

/** The class, subclass, species or background an acquire item names, as the build holds it. */
function originOf(build: PcBuild, item: AcquireItem): PcOrigin | undefined {
  const entry = item.classId === undefined ? undefined : build.classes.find(candidate => candidate.id === item.classId);
  return [entry?.origin, entry?.subclass, build.species, build.background].find(origin => origin?.catalogId === item.optionId);
}

/**
 * The build without the typed answers of choices now answered for real (R1: a choice typed before a
 * re-import made it a list). The mark goes in the same save as the answer.
 */
function withoutTypedAnswers(build: PcBuild, answered: readonly { item: AcquireItem; key: string }[]): PcBuild {
  if (answered.length === 0) return build;
  const strip = <T extends PcOrigin>(origin: T): T => {
    const keys = answered.filter(({ item }) => item.optionId === origin.catalogId).map(({ key }) => `choice.${key}.`);
    if (keys.length === 0 || !origin.applied) return origin;
    const applied = origin.applied.filter(mark => !keys.some(prefix => mark.startsWith(prefix)));
    return { ...origin, applied };
  };
  return {
    ...build,
    classes: build.classes.map(entry => ({ ...entry, origin: strip(entry.origin), ...(entry.subclass ? { subclass: strip(entry.subclass) } : {}) })),
    ...(build.species ? { species: strip(build.species) } : {}),
    ...(build.background ? { background: strip(build.background) } : {}),
  };
}

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });

/** What one item adds, out of a preview of several: its node and those of what it grants. */
function previewOf(preview: AcquirePreview, item: AcquireItem): AcquirePreview {
  const id = acquireItemId(item);
  return { ...preview, nodes: preview.nodes.filter(node => node.id === id || node.id.startsWith(`${id}>`)), unavailable: [] };
}

/** Features added through `adapter` are placed at `level`, as if taken there (J4 case 2). */
export function placingAt(adapter: PcSheetAdapter, level: number, extra = false): PcSheetAdapter {
  const place = (build: PcBuild): PcBuild => {
    const held = new Set((adapter.latest?.() ?? adapter.sheet).build.features.map(feature => feature.id));
    const features = build.features.map((feature): PcFeature => held.has(feature.id)
      ? feature
      : { ...feature, acquiredAtLevel: level, ...(extra ? { extra: true } : {}) });
    return { ...build, features };
  };
  return { ...adapter, saveBuild: change => adapter.saveBuild({ ...change, build: place(change.build) }) };
}

/**
 * A finished stop read back (design §4.1, the mock's "Finished stop"): a recorded level's answers (its
 * class, the subclass it brought, its hit points) as rows, what was acquired at that level in the
 * workspace with "Add extra feature", and the decisions still open there, each answered
 * in its row. Answers are one build
 * save with only their own acquire keys; the level and its record stay as they were.
 */
export function FinishedStop({ changes, stop, status, blocked, onPendingChange, reopened, onSettled, arrival, onArrived }: FinishedStopProps) {
  const adapter = usePcSheetAdapter();
  const { sheet, context } = adapter;
  const catalog = usePcCatalogAdapter();
  const command = useCommand();
  const focus = useDecisionFocus();
  const hintId = useId();
  const footnote = useContext(StopFootnoteContext);
  const inPlace = useContext(BuildLayoutContext) === "wide";
  const key = `level:${stop.level}` as const;
  const reopenedHere = status.setAside.filter(decision => decision.stop === key && reopened?.has(decision.key));
  const decisions = [...decisionsOn(status, key), ...reopenedHere];
  const record = sheet.build.levels?.find(entry => entry.level === stop.level);
  const entry = record && sheet.build.classes.find(candidate => candidate.id === record.classId);
  const classLevel = status.classLevels[key];
  const parent = entry && status.subclassAt[entry.id] === classLevel ? entry.origin.catalogId : undefined;
  const printing = (catalog?.useDetails ?? noDetails)(parent ? [parent] : []).options.get(parent ?? -1);
  const demonHunter = entry && holdsDemonHunter(entry, printing);
  const bound = isBound(context);

  const [changing, setChanging] = useState<ChangeTarget>();
  const change = (target: ChangeTarget) => {
    command.dismiss();
    focus.set(target.kind === "removeLevels" ? "class" : target.kind);
    setChanging(target);
  };
  const [answers, setAnswers] = useState<AcquireAnswers>(NO_ANSWERS);
  // Each class that lacks a subclass here has its own decision (X37): the answers by class.
  const [subclasses, setSubclasses] = useState<Record<string, PcBuildOrigin>>({});
  // Unanswered until the player picks Average or Roll, so a save of another answer here adds no hit points (08-R3).
  const [hp, setHp] = useState<{ method?: "max" | "keep" | "average" | "roll"; value: string }>({ value: "" });
  // The decision key whose subclass chooser is open.
  const [picker, setPicker] = useState<string | null>(null);
  // The Ability Score Improvement lines (by decision key) answered with a feat taken at their level (work item 6).
  const [featsTaken, setFeatsTaken] = useState<Record<string, boolean>>({});
  const [refused, setRefused] = useState<{ lines: Record<string, string>; other: string[] }>({ lines: {}, other: [] });
  const [issues, setIssues] = useState<string[]>([]);
  useEffect(() => {
    onPendingChange?.(command.pending);
  }, [command.pending, onPendingChange]);
  useEffect(() => () => onPendingChange?.(false), [onPendingChange]);
  useEffect(() => {
    if (arrival === undefined) return;
    focus.returnTo(arrival);
    onArrived?.();
  }, [arrival, focus, onArrived]);

  const subclassesOpen = decisions.filter((decision): decision is Extract<OpenDecision, { kind: "subclass" }> => decision.kind === "subclass");
  const chosenSubclasses = subclassesOpen.flatMap(decision => subclasses[decision.key] ? [{ decision, subclass: subclasses[decision.key] }] : []);
  const oathOwner = paladinOf(sheet.build)?.entry.id;
  // A pre-Update class has no mark yet. Its newly selected oath still has to meet the current requirements.
  const newOaths = (catalog?.useDetails ?? noDetails)(oathOwner ? [] : chosenSubclasses.flatMap(({ subclass }) => subclass.catalogId ?? [])).options;
  const oathRow = subclassesOpen.find(decision => decision.classId === oathOwner)
    ?? chosenSubclasses.find(({ subclass }) => subclass.catalogId && newOaths.get(subclass.catalogId)?.metadata.paladin)?.decision;
  const oath = usePaladinOath(sheet, oathRow?.classId, oathRow && subclasses[oathRow.key]);
  const hpOpen = decisions.find(decision => decision.kind === "hp");
  const previous = sheet.build;
  const asiTaken = decisions.flatMap(decision => decision.kind === "line" && decision.asiFeat && featsTaken[decision.key] ? [{ decision, asiFeat: decision.asiFeat }] : []);
  const asiDetails = (catalog?.useDetails ?? noDetails)(asiTaken.map(({ asiFeat }) => asiFeat.id)).options;
  // The feat is its own feature at that level, as the Level stop takes it, and the class-feature line stays unticked.
  const asiFeatures = asiTaken.flatMap(({ decision, asiFeat }) => {
    const detail = asiDetails.get(asiFeat.id);
    const at = Number(decision.stop.slice("level:".length));
    return detail ? [{ decision, feature: {
      id: asiFeatId(at) as PcFeatureId, name: detail.name, source: catalogOrigin(detail), category: PC_KIND_CATEGORY[detail.kind],
      ...(detail.level !== undefined ? { level: detail.level } : {}), acquiredAtLevel: at, choices: [], paragraphs: catalogParagraphs(detail),
    } satisfies PcFeature }] : [];
  });
  const sized: PcBuild = chosenSubclasses.length > 0
    ? { ...previous, classes: previous.classes.map(candidate => {
      const chosen = chosenSubclasses.find(({ decision }) => decision.classId === candidate.id);
      return chosen ? { ...candidate, subclass: chosen.subclass } : candidate;
    }) }
    : previous;
  // The held options with something open here, read against the build as it is: what they gave earlier
  // stays unticked, so the save carries only what is answered here. A subclass chosen here is new.
  const answerOf = (answer: AnsweredChoice) => answer.values.join(", ") || "Answered";
  const answeredHere = status.answered.filter(answer => answer.stop === key);
  const editable = answeredHere.flatMap(answer => {
    const { optionId, featureId, choice } = answer;
    // A spell picked from a list is exchanged here too. A pick from the spells already known gives no copy.
    const spell = choice !== undefined && isPcExchangeableSpell(choice);
    // So is training that a feature or feat picked. A class's own skills are its first level's, beside its other proficiencies.
    const training = featureId !== undefined && choice !== undefined && isPcTrainingPick(choice);
    // A weapon mastery award is changed in place like a linked pick (design §5): the rebuild path, no rest dialog.
    // So is the answer the class's casting follows (a Spellcaster Sidekick's role): the book picks it once, and a
    // wrong pick is put right here without losing the spells. A printed feature or its replacement is one saved answer
    // the player can change, too.
    const casts = choice && isPcBranchChoice(choice.key) && entry?.rules?.spellcasting?.abilityBranches
      ?.some(({ branch }) => `${PC_BRANCH_CHOICE}${branch.groupId}` === choice.key);
    if (!optionId || !choice || (choice.kind !== "feat" && choice.kind !== "optionalFeature" && choice.kind !== "catalog" && !casts && !answer.pair && !spell && !training && !isPcMasteryChoice(choice))) return [];
    // A feature's or feat's answers are on the feature itself, edited as the Features tab edits them.
    const feature = previous.features.find(held => held.id === featureId);
    const item: AcquireItem | undefined = featureId !== undefined
      ? feature && { optionId, featureId, ...(feature.classId !== undefined ? { classId: feature.classId } : {}), editing: true }
      : entry && { optionId, classId: entry.id };
    if (!item) return [];
    const stored = (feature ?? originOf(previous, item))?.choices?.find(row => row.key === choice.key);
    return stored ? [{ ...answer, kind: "answered" as const, item, choice, stored }] : [];
  });
  // Do not acquire a displaced feature again through its own unfinished decisions.
  const byChoice = new Map<string, PcFeatureId[]>();
  const displaced = new Set(editable.flatMap(({ item, choice, key }) => {
    const draft = answers.choices[acquireItemId(item)]?.[choice.key];
    if (!draft?.dirty || item.featureId || !item.classId) return [];
    const owner = item.optionId === entry?.origin.catalogId ? `class:${item.classId}` as const : `subclass:${item.classId}` as const;
    const givenUp = new Set(pcGivenUpCopies(previous, owner, [{ key: choice.key, selections: draft.picks }]).map(feature => feature.id));
    const ids = previous.features.filter(feature => feature.from?.ref === owner && feature.from.choice === choice.key
      && feature.source.catalogId !== undefined && !feature.sourceParagraphs
      && (givenUp.has(feature.id) || !draft.picks.some(pick => pick.catalogId === feature.source.catalogId))).map(feature => feature.id);
    byChoice.set(key, ids);
    return ids;
  }));
  const heldOptions = (catalog?.useDetails ?? noDetails)(pcHeirOptionIds(previous, previous.features.filter(({ id }) => displaced.has(id))));
  // A progression without packages uses the ordinary feature removal path. Release only
  // copies linked to this precise award, preserving manual text and other awards.
  const release = (ids: PcFeatureId[], start: PcBuild) =>
    pcWithoutLostPicks(previous, ids.reduce((build, id) => releaseFeature(build, id, heldOptions.options, sheet.catalogStates), start));
  const released = displaced.size ? release([...displaced], sized) : sized;
  // A reopened decision answered here is a standard answer: its note, and its outside feature, go in the same save
  // (design §5). The preview and the request both start without them.
  const resets = answeredResets(decisions, reopened, answers);
  const next = asiFeatures.reduce((build, { feature }) => addFeature(build, feature), withStandardAnswers(released, resets));
  const active = decisions.filter(decision => !(decision.kind === "line" || decision.kind === "manual")
    || !decision.item.featureId || next.features.some(feature => feature.id === decision.item.featureId));
  const items = useMemo(() => {
    const held = active.flatMap(decision => decision.kind === "line" || decision.kind === "manual" ? [decision.item] : []);
    const byId = new Map(held.map(item => [acquireItemId(item), item]));
    // Seed the same chooser with the saved links. Only a dirty replacement enters acquire.
    for (const { item, stored } of editable) {
      const id = acquireItemId(item);
      const current = byId.get(id) ?? item;
      byId.set(id, { ...current, ...(item.editing ? { editing: true } : {}), partial: { ...byId.get(id)?.partial, [stored.key]: stored.selections } });
    }
    return [...byId.values()];
  }, [active, editable]);
  const featItems = asiFeatures.flatMap(({ feature }) => feature.source.catalogId === undefined ? [] : [{ optionId: feature.source.catalogId, featureId: feature.id }]);
  const allItems: AcquireItem[] = [...items, ...changedAcquisitions(previous, sized), ...featItems];
  // A feat or subclass taken here gives its fixed ability increase by default, as at the Level stop (p4d-R1).
  // It starts from the scores less what the features replaced here gave.
  const dropped = useReleasedIncreases(sheet, { build: next });
  const { preview, refresh } = useStandardPreview(catalog, { build: dropped.build, entity: { ...sheet.entity, abilityScores: dropped.scores }, previous }, allItems, answers);
  // The preview starts after release, so it cannot see the old pick or its grants. Resolve training for the note only.
  const owners = (catalog?.useDetails ?? noDetails)(displaced.size ? [...new Set([...pcTrainingOwnerIds(previous), ...pcTrainingOwnerIds(preview.build)])] : []);
  const losses = displaced.size && !preview.loading ? replacementLosses(sheet, preview, owners.options, sheet.catalogStates) : undefined;
  // Attribute losses to the row that released them, after excluding everything the final draft gives back.
  const rowLosses = (key: string) => {
    const ids = byChoice.get(key);
    if (!ids?.length || !losses) return undefined;
    if (byChoice.size === 1) return losses;
    return replacementLosses(sheet, { build: release(ids, previous), entity: sheet.entity }, owners.options, sheet.catalogStates, losses);
  };
  // Held options' lines are earlier here, so only what a feat or subclass taken here adds can be a twin.
  const twins = typedTwins(preview.nodes, previous);
  const nodeOf = (item: AcquireItem): AcquireNode | undefined => preview.nodes.find(node => node.id === acquireItemId(item));

  const faces = entry?.hitDie;
  const con = scoreModifier(sheet.entity.abilityScores.con);
  const first = record?.level === 1;
  const kept = !!record && pcKeptFirstMaximum(previous, record);
  const roll = first ? (hp.method === "max" ? faces : undefined)
    : hp.method === "average" && faces ? average(faces) : hp.method === "roll" && hp.value.trim() ? Number(hp.value) : undefined;
  const validRoll = roll !== undefined && Number.isInteger(roll) && roll >= 1 && (!faces || roll <= faces);
  const keep = first && hp.method === "keep";
  const hpAnswered = !bound && (hpOpen !== undefined || kept) && (validRoll || (keep && !kept));
  const gained = hpAnswered && roll !== undefined ? Math.max(1, roll + con) : undefined;

  // The roll is sent at the Constitution held. The save then moves every level once for an increase answered with it.
  // Level 1 replaces the placeholder. Later recorded gains and the credit already counted by the server stay in the base.
  const base = first ? (previous.levels ?? []).reduce((sum, row) =>
    row.level > 1 && row.hp ? sum + Math.max(1, row.hp.value + con) : sum, previous.hpCredit ?? 0) : sheet.entity.hp;
  const baseHp = gained === undefined ? undefined : Math.max(1, Math.min(PLAYER_CHARACTER_LIMITS.hp[1], base + gained));
  const die = hp.method && hp.method !== "keep" && roll !== undefined ? { method: hp.method, value: roll } : undefined;
  const levels = hpAnswered && record
    ? previous.levels?.map(entry => entry.level === record.level ? { ...pcSettledLevel(entry), ...(die ? { hp: die } : {}) } : entry)
    : undefined;
  const { vitals, loading: vitalsLoading } = useSavedVitals(sheet, dropped, preview, answers, { hp: baseHp, levels });

  // A choice answered here that the character had typed an answer to before it became a list (R1): the typed mark goes in the same save.
  const retyped: { item: AcquireItem; key: string }[] = [];
  const changed = !!oath.replace || displaced.size > 0 || preview.requests.length > 0 || chosenSubclasses.length > 0 || hpAnswered || resets.size > 0
    || !sameJson(withTypedAnswers(next, preview), next);
  const reset = () => {
    onSettled?.();
    setFeatsTaken({});
    setAnswers(NO_ANSWERS);
    setSubclasses({});
    oath.changeTrial();
    setPicker(null);
    setHp({ value: "" });
    setRefused({ lines: {}, other: [] });
    setIssues([]);
  };

  const submit = async () => {
    if (!changed || preview.loading || heldOptions.loading || vitalsLoading || command.locked || blocked || oath.issue) return;
    const problems = preview.invalid ? ["Finish or clear the half-answered choices."] : [];
    const answered = { ...withoutTypedAnswers(withTypedAnswers(withoutReplacedTwins(next, twins), preview), retyped), ...(levels ? { levels } : {}) };
    const change: PcBuildSave = {
      expectedRevision: sheet.revisions.build,
      build: first && hpAnswered ? pcWithFirstMaximum(answered, keep) : answered,
      ...(baseHp !== undefined ? { entity: { hp: baseHp } } : {}),
      ...(preview.requests.length > 0 ? { acquire: preview.requests } : {}),
    };
    const decoded = validatePcBuildSave(oath.confirm(change));
    const invalid = decoded.ok ? validatePcBuild(change.build).map(issue => issue.message) : decoded.issues.map(issue => issue.message);
    setIssues([...problems, ...invalid]);
    setRefused({ lines: {}, other: [] });
    if (problems.length > 0 || invalid.length > 0 || !decoded.ok) return;
    const outcome = await command.submit(() => adapter.saveBuild(vitals.confirm(decoded.value)), {
      describe: () => `Answers saved for level ${stop.level}.`,
    });
    if (outcome?.kind === "ok") reset();
    else if (outcome?.kind === "invalid" && outcome.issues.some(issue => issue.path.startsWith("acquire."))) {
      setRefused(refusedLines(preview, outcome.issues));
      refresh();
    }
  };

  const setDrafts = (node: AcquireNode, drafts: AcquireAnswers["choices"][string]) =>
    setAnswers({ ...answers, choices: { ...answers.choices, [node.id]: drafts } });

  const typedFor = (item: AcquireItem, key: string) => {
    const origin = originOf(previous, item);
    return origin && typedAnswersOf(origin).find(entry => entry.key === key)?.text;
  };
  /** The picks a held option or feature has saved for a choice. */
  const savedPicks = (item: AcquireItem, key: string) => {
    const held = item.featureId === undefined ? originOf(previous, item)?.choices : previous.features.find(entry => entry.id === item.featureId)?.choices;
    return held?.find(answer => answer.key === key)?.selections;
  };
  /** The rows of a feat or subclass chosen here, after the row that brings it: one per choice it asks, then a tick row per typed twin. */
  const choiceRowsOf = (item: AcquireItem | undefined) => {
    if (item === undefined) return [];
    const own = previewOf(preview, item);
    return [
      ...withPackageChoices(choiceDecisions({ preview: own, answers, onAnswers: setAnswers, scores: sheet.entity.abilityScores, disabled: command.locked, numbered: false }),
        { preview, answers, onAnswers: setAnswers, disabled: command.locked }),
      ...twinRows(twins.filter(twin => own.nodes.includes(twin.node)), answers, setAnswers, command.locked),
    ];
  };

  /**
   * The rows a package picked here opens (the substitute cantrip), so one Confirm answers both. Only those without a row
   * of their own.
   */
  const openedBy = (decision: Extract<OpenDecision, { kind: "line" | "manual" }>) => {
    const question = decision.choice?.key;
    const node = nodeOf(decision.item);
    if (!question || !node || !isPcBranchChoice(question) || !answers.choices[node.id]?.[question]?.dirty) return [];
    const own = new Set(active.flatMap(other => (other.kind === "line" || other.kind === "manual") && other.choice
      && acquireItemId(other.item) === acquireItemId(decision.item) ? [other.choice.key] : []));
    return choiceDecisions({
      preview: previewOf(preview, decision.item), answers, onAnswers: setAnswers, scores: sheet.entity.abilityScores, disabled: command.locked, numbered: false,
      keep: (choice, holder) => holder.id === node.id && !own.has(choice.key)
        && `${PC_BRANCH_CHOICE}${pcChoiceBranch(holder.option, choice)?.groupId}` === question,
    });
  };

  /** A row for one open decision of a held option: its chooser, or the line to add. */
  const openRow = (decision: Extract<OpenDecision, { kind: "line" | "manual" }> | typeof editable[number]): StopDecision => {
    const node = nodeOf(decision.item);
    const choice = decision.choice && node && [...node.choices, ...node.earlierChoices].find(entry => entry.key === decision.choice?.key);
    const view = decision.kind === "line" ? node?.lines.find(line => line.line.key === decision.line.key) : undefined;
    // A "Spell package" is a choice among the packages; the spells of the one picked come with it (p4d-R1).
    const spellPackage = node && choice ? packageDecision({ node, choice, answers, onAnswers: setAnswers, build: preview.build, disabled: command.locked }) : undefined;
    let answered = false;
    let answer: StopDecision["answer"];
    let typed: string | undefined;
    let workspace: ReactNode;
    if (!node) {
      workspace = <p className={styles.muted} role="status">{preview.loading ? "Reading the Compendium…" : `${decision.source} is not available in this campaign.`}</p>;
    } else if (decision.kind === "line" && decision.asiFeat) {
      const taken = asiFeatures.find(entry => entry.decision.key === decision.key)?.feature;
      const item = taken?.source.catalogId === undefined ? undefined : { optionId: taken.source.catalogId, featureId: taken.id };
      const featNode = item && nodeOf(item);
      answered = featNode !== undefined && Object.keys(featNode.errors).length === 0;
      // The feat's own choices are rows after this one.
      workspace = taken && item ? (
        <>
          <p className={styles.text}>{taken.name} is taken at this level.</p>
          <Button size="sm" variant="ghost" disabled={command.locked} onClick={() => setFeatsTaken(({ [decision.key]: _gone, ...rest }) => rest)}>Not now</Button>
        </>
      ) : (
        <>
          <p className={styles.text}>This level gives an Ability Score Improvement: take {decision.asiFeat.name} here.</p>
          <Button size="sm" variant="secondary" disabled={command.locked} onClick={() => setFeatsTaken(current => ({ ...current, [decision.key]: true }))}>Choose a feat</Button>
        </>
      );
    } else if (spellPackage) {
      answered = spellPackage.done;
      answer = spellPackage.answer;
      workspace = spellPackage.workspace;
    } else if (decision.kind === "manual" && choice?.kind === "manual" && !choice.training && !isPcOriginKind(node.option.kind)) {
      // A plain reminder is done by ticking it. A typed training choice has its chooser below (09-R6): ticking it would
      // have typed "Done" as the tool.
      const draft = node.drafts[choice.key];
      answered = given(draft);
      workspace = (
        <>
          <p className={styles.text}>{choice.text || choice.label}</p>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={answered}
              disabled={command.locked}
              onChange={event => setDrafts(node, { ...answers.choices[node.id], [choice.key]: { picks: [], text: event.target.checked ? "Done" : "", dirty: true } })}
            />
            <span>Done: {decision.label}</span>
          </label>
        </>
      );
    } else if (choice) {
      // The chooser alone: the row names the choice and says what is picked.
      const draft = node.drafts[choice.key];
      // A choice reopened half answered (F2-R1), or left so here, stays open until all its picks are made.
      const eligibility = choiceEligibility(preview.build, node, choice);
      const described = describeAnswer(choice, draft);
      // A substitute kept after its trigger went stays open for review, unchanged (09-R3).
      const reviewing = node.review.includes(choice.key);
      answered = described.done && !node.errors[choice.key] && !reviewing;
      const text = decision.kind === "answered" && !draft?.dirty ? answerOf(decision) : described.text;
      answer = reviewing ? `${text} · Needs review: the training this replaces is no longer held` : text;
      if (eligibility && draft?.picks.length) answer = <>{answer}<PendingOptionTag eligibility={eligibility} picks={draft.picks} /></>;
      typed = choice.kind === "manual" ? undefined : typedFor(decision.item, choice.key);
      if (answered && typed) retyped.push({ item: decision.item, key: choice.key });
      const has = heldByBuild(preview.build, draft?.picks ?? []);
      const lost = draft?.dirty ? rowLosses(decision.key) : undefined;
      // Two spell questions changed at once: each row names what its own change removes.
      const spellNames = node.spellLosses ?? {};
      const elsewhere = new Set(Object.entries(spellNames).flatMap(([key, names]) => key === choice.key ? [] : names)
        .filter(name => !spellNames[choice.key]?.includes(name)));
      const checks = node.checks?.filter(name => !node.hiddenPicks?.has(name) || node.hiddenPicks.get(name) === choice.key);
      workspace = (<>
        <HeldPicks choice={choice} classId={nodeClassId(preview.build, node)} />
        <ChoiceChooser
          definition={choice}
          draft={draft ?? { picks: [] }}
          onChange={next => setDrafts(node, { ...answers.choices[node.id], [choice.key]: next })}
          error={node.errors[choice.key]}
          scores={sheet.entity.abilityScores}
          held={has.held}
          heldSpells={has.spells}
          // The build and the saved picks, so a value the character cannot take now is not offered (09-R6).
          build={preview.build}
          eligibility={eligibility}
          taken={takenAnswers(preview.build, node, choice)}
          saved={savedPicks(decision.item, choice.key)}
          disabled={command.locked || reviewing}
          owner={node.option}
          classId={nodeClassId(preview.build, node)}
        />
        {draft?.dirty && <RemovesNote names={[...new Set([...node.removes, ...lost?.removes ?? []])].filter(name => !elsewhere.has(name))}
          checks={[...new Set([...checks ?? [], ...lost?.checks ?? []])]} />}
      </>);
    } else if (view?.state === "add") {
      answered = view.ticked;
      workspace = (
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={view.ticked}
            disabled={command.locked}
            onChange={event => setAnswers({ ...answers, ticks: { ...answers.ticks, [view.id]: event.target.checked } })}
          />
          <span>Add {decision.label} from {decision.source}</span>
          {refused.lines[view.id] && <span className={styles.error} role="alert">{refused.lines[view.id]}</span>}
        </label>
      );
    } else {
      workspace = <p className={styles.muted}>{view?.reason ?? "Waits for a choice."}</p>;
    }
    return {
      key: decision.key,
      label: decision.label,
      state: answered ? "done" : "open",
      answer: answer ?? (answered ? "Answered" : "Not chosen"),
      promises: choice?.allowances?.map(line => line.text),
      // A typed answer from before the choice became a list is a hint on its row, until it is answered.
      note: typed && !answered ? `${decision.source} · Typed earlier: ${typed}` : decision.source,
      workspace,
    };
  };

  const rows: StopDecision[] = [];
  // A typed answer to a choice that is open here again (now a list) shows on that choice's row, not twice.
  const hinted = new Set(decisions.flatMap(decision => (decision.kind === "line" || decision.kind === "manual") && decision.choice
    && entry && decision.item.classId === entry.id && decision.item.optionId === entry.origin.catalogId ? [decision.choice.key] : []));
  if (entry && classLevel !== undefined) {
    const canMove = record && record.level > 1 && previous.classes.length > 1;
    const typedAnswers = classLevel === 1 ? typedAnswersOf(entry.origin).filter(answer => !hinted.has(answer.key)) : [];
    const last = record && record.level === status.total;
    rows.push({
      key: "class",
      label: "Class for this level",
      state: "done",
      answer: `${entry.origin.name} ${classLevel}`,
      note: last && bound ? "Undo this level after the encounter. The encounter controls hit points."
        : record?.level === 1 ? "The starting class cannot move to another class." : undefined,
      actions: record && changes && (last || canMove) && (
        <>
          {canMove && (
            <Button size="sm" onClick={() => change({ kind: "class", level: record.level })}>Change class…</Button>
          )}
          {last && (
            <Button size="sm" disabled={bound} onClick={() => change({ kind: "removeLevels", fromLevel: record.level })}>Undo this level</Button>
          )}
        </>
      ),
      workspace: typedAnswers.length === 0 ? undefined : (
        <>
          {typedAnswers.map(answer => (
            <p key={answer.key} className={styles.text}>Typed for {entry.origin.name}: {answer.text}</p>
          ))}
        </>
      ),
    });
    if (entry.subclass && !subclassesOpen.some(open => open.classId === entry.id) && status.subclassAt[entry.id] === classLevel) rows.push({
      key: "subclass",
      label: "Subclass",
      state: "done",
      answer: entry.subclass.name,
      actions: catalog && changes && !deathKnight(entry) && !demonHunter && (
        <Button size="sm" aria-label="Change subclass…" onClick={() => change({ kind: "subclass", classId: entry.id })}>Change…</Button>
      ),
    });
  }
  // What a subclass chosen here takes from its class is said under the rows, whichever row is in focus.
  const chosenRoots = subclassesOpen.flatMap(open => {
    const optionId = subclasses[open.key]?.catalogId;
    return optionId === undefined ? [] : [acquireItemId({ optionId, classId: open.classId })];
  });
  for (const open of subclassesOpen) {
    const owner = previous.classes.find(candidate => candidate.id === open.classId);
    const subclass = subclasses[open.key];
    const choose = (value: PcBuildOrigin | undefined) => setSubclasses(current => {
      const rest = { ...current };
      if (value) rest[open.key] = value;
      else delete rest[open.key];
      return rest;
    });
    const picking = picker === open.key;
    const trial = open === oathRow && oath.trial;
    const chooser = (
      <PcOptionPicker
        isOpen={picking}
        presentation={inPlace ? "inline" : "modal"}
        title={`Choose ${owner?.origin.name ?? ""} subclass`}
        filter={{ kind: "subclass", parentId: owner?.origin.catalogId }}
        onClose={() => {
          if (inPlace) focus.returnTo(open.key);
          setPicker(null);
        }}
        onPick={option => {
          if (trial && !needsOathApproval(option)) oath.changeTrial(option);
          else {
            if (trial) oath.changeTrial();
            choose(pcBuildOrigin(option));
          }
          setPicker(null);
        }}
        onCustom={trial || demonHunter ? undefined : name => {
          choose({ name });
          setPicker(null);
        }}
      />
    );
    rows.push({
      key: open.key,
      label: trial ? "Oath trial" : owner ? `Subclass · arrives at ${owner.origin.name} ${open.level}` : "Subclass",
      state: subclass ? "done" : "open",
      answer: subclass?.name ?? "None chosen",
      ...(trial && oath.inProgress),
      actions: catalog && (
        <>
          {trial && !subclass && !!oath.goal && !oath.replace && <Button size="sm" onClick={() => {
            if (oath.goal) choose(pcBuildOrigin(oath.goal));
            focus.set(open.key);
          }}>Complete trial…</Button>}
          {(!trial || !subclass) && <Button size="sm" variant="secondary" onClick={() => {
            focus.set(open.key);
            setPicker(open.key);
          }}>{trial ? "Change trial oath…" : subclass ? "Change…" : "Choose…"}</Button>}
          {subclass && <Button size="sm" variant="ghost" onClick={() => choose(undefined)}>Clear</Button>}
        </>
      ),
      workspace: (
        <>
          {inPlace && picking && chooser}
          {!inPlace && chooser}
          {!picking && open === oathRow && oath.panel}
          {!picking && !trial && (
            <p className={styles.muted}>
              {subclass ? `${subclass.name} arrived at ${owner?.origin.name ?? "the class"} ${open.level}.`
                : catalog ? "Choose the subclass this character took." : "The Compendium is not available here, so the subclass cannot be chosen."}
            </p>
          )}
        </>
      ),
    });
    rows.push(...choiceRowsOf(subclass?.catalogId === undefined ? undefined : { optionId: subclass.catalogId, classId: open.classId }));
  }
  if (record) {
    rows.push(record.hp ? {
      key: "hp",
      label: "Hit points",
      state: "done",
      answer: `d${entry?.hitDie ?? "?"}: ${record.hp.value} (${METHOD_WORDS[record.hp.method]})`,
      workspace: <p className={styles.muted}>Hit points gained at this level, before Constitution.</p>,
    } : record.covered ? {
      key: `${key}:hp`,
      label: "Hit points",
      state: "done",
      answer: `In the total typed at level ${record.covered.by}`,
      workspace: <p className={styles.muted}>The maximum typed at level {record.covered.by} counts this level, so its roll is not asked. Undo that level to enter it.</p>,
    } : {
      key: hpOpen?.key ?? "hp",
      label: "Hit points",
      state: bound || hpAnswered || kept ? "done" : "open",
      answer: bound ? "The encounter controls hit points" : gained !== undefined ? `Max HP ${sheet.entity.hp} → ${vitals.maximum}`
        : kept || keep ? `Max HP stays ${sheet.entity.hp}` : "Not recorded",
      workspace: bound ? <p className={styles.muted}>The encounter controls hit points. Enter them once it ends.</p> : first ? (
        <div className={styles.hpRow}>
          <label className={styles.check}>
            <input type="radio" name={`${hintId}-hp`} checked={hp.method === "max"} disabled={!faces} onChange={() => setHp({ method: "max", value: "" })} />
            <span>Class maximum{faces ? ` (${Math.max(1, faces + con)})` : ""}</span>
          </label>
          <label className={styles.check}>
            <input type="radio" name={`${hintId}-hp`} checked={keep || (kept && hp.method === undefined)} onChange={() => setHp({ method: "keep", value: "" })} />
            <span>Keep the current maximum ({sheet.entity.hp})</span>
          </label>
        </div>
      ) : (
        <div className={styles.hpRow}>
          <label className={styles.check}>
            <input type="radio" name={`${hintId}-hp`} checked={hp.method === "average"} onChange={() => setHp({ method: "average", value: "" })} />
            <span>Average{faces ? ` (${average(faces)})` : ""}</span>
          </label>
          <label className={styles.check}>
            <input type="radio" name={`${hintId}-hp`} checked={hp.method === "roll"} onChange={() => setHp({ method: "roll", value: hp.value })} />
            <span>Roll</span>
          </label>
          {hp.method === "roll" && (
            <input
              className={styles.number}
              type="number"
              inputMode="numeric"
              min={1}
              max={faces}
              aria-label={faces ? `Hit points rolled on a d${faces}` : "Hit points rolled"}
              value={hp.value}
              onChange={event => setHp({ method: "roll", value: event.target.value })}
            />
          )}
        </div>
      ),
    });
  }
  for (const decision of active) {
    if (decision.kind !== "line" && decision.kind !== "manual") continue;
    rows.push(openRow(decision), ...openedBy(decision));
    const feat = asiFeatures.find(taken => taken.decision.key === decision.key)?.feature;
    rows.push(...choiceRowsOf(feat?.source.catalogId === undefined ? undefined : { optionId: feat.source.catalogId, featureId: feat.id }));
  }
  // What the class and subclass choices here were answered with, as the build holds it (N10): done rows, and in the summary.
  for (const answer of answeredHere) {
    const edit = editable.find(row => row.key === answer.key);
    if (edit) {
      rows.push(openRow(edit));
      continue;
    }
    rows.push({
      key: answer.key, label: answer.label, note: answer.source, state: "done", answer: answerOf(answer),
      workspace: <p className={styles.muted}>{`${answer.label}: ${answerOf(answer)}, chosen with ${answer.source}.`}</p>,
    });
  }
  // What an option picked in a row above asks in turn (a cantrip, a plan's item), so one Save answers both.
  const heldRoots = new Set(items.map(acquireItemId));
  rows.push(...choiceDecisions({
    preview: { ...preview, nodes: preview.nodes.filter(node => node.depth > 0 && node.fresh && heldRoots.has(node.id.split(">")[0]!)) },
    answers, onAnswers: setAnswers, scores: sheet.entity.abilityScores, disabled: command.locked, numbered: false,
  }));

  // What was taken at this level, and anything else taken there by hand.
  const level = stop.level;
  const acquired = useMemo(() => sheet.build.features.filter(feature => (status.awardLevels.get(feature.id) ?? feature.acquiredAtLevel) === level),
    [sheet.build.features, status.awardLevels, level]);
  const hole = status.holes.includes(key);
  const placing = useMemo(() => placingAt(adapter, level, true), [adapter, level]);
  const [removing, setRemoving] = useState<PcFeatureId>();
  const addMenu = context.capabilities.editBuild && (
    <PcSheetAdapterContext.Provider value={placing}>
      <AddMenu
        floating
        label="Add extra feature"
        icon={<><FiPlus aria-hidden="true" /> Add extra feature</>}
        triggerClassName="btn btn-ghost btn-sm"
        offer={["catalog", "custom"]}
      />
    </PcSheetAdapterContext.Provider>
  );
  // A level the plan records nothing for may still have raised a counter, a die or a number the sheet applies by itself:
  // the row says what. Only a class linked to the Compendium knows its levels; a typed one is asked.
  const raised = useMemo(() => entry?.origin.catalogId !== undefined && classLevel !== undefined
    ? levelSummaryGains(sheet, entry.id, classLevel, stop.level, { awardLevels: status.awardLevels }) : [], [entry, classLevel, sheet, stop.level, status.awardLevels]);
  // A level with nothing recorded is a decision of its own: what it gave is added from its row.
  const bare = hole && raised.length === 0;
  if (hole && raised.length > 0) rows.push({
    key: "acquired",
    label: "What this level gave",
    state: "auto",
    answer: raised.join(" · "),
    workspace: (
      <>
        <ul className={styles.features}>{raised.map(line => <li key={line}>{line}</li>)}</ul>
        <p className={styles.muted}>The sheet applies these by itself. There is nothing to add.</p>
      </>
    ),
  });
  if (bare) rows.push({
    key: "acquired",
    label: "What this level gave",
    state: "open",
    answer: "Nothing recorded",
    workspace: (
      <>
        {entry && classLevel !== undefined && (
          <p className={styles.notice}>{entry.origin.name} has nothing recorded for level {classLevel}. Add what this level gives you.</p>
        )}
        {addMenu}
      </>
    ),
  });
  // The class spells picked at this level, as its record names them (10-r7); a record without them says nothing.
  // A spell already named by an answer of this level (such as an adopted Mystic Arcanum) is listed under its choice alone.
  const answeredSpellIds = new Set(answeredHere.flatMap(answer => {
    if (answer.choice?.kind !== "spell") return [];
    const stored = answer.featureId !== undefined
      ? sheet.build.features.find(held => held.id === answer.featureId)?.choices
      : entry && answer.optionId !== undefined && answer.optionId === entry.origin.catalogId ? entry.origin.choices
      : entry?.subclass && answer.optionId !== undefined && answer.optionId === entry.subclass.catalogId ? entry.subclass.choices
      : undefined;
    return stored?.find(row => row.key === answer.choice?.key)?.selections.flatMap(pick => pick.spellId ?? []) ?? [];
  }));
  const answeredSpellNames = new Set(answeredHere.flatMap(answer =>
    answer.choice?.kind === "spell" ? answer.values.map(name => name.trim().toLowerCase()) : []));
  const heldSpells = sheet.build.spellSources.flatMap(source => source.spells);
  const spellsHere = (record?.spells ?? []).flatMap(spellId => {
    if (answeredSpellIds.has(spellId)) return [];
    const held = heldSpells.find(spell => spell.spellId === spellId);
    return held && !answeredSpellNames.has(held.name.trim().toLowerCase()) ? [held] : [];
  });
  // What was taken, closed under the rows (O9), and what a feat or subclass taken here will add.
  const takenHere = [{ group: "Features", lines: asiFeatures.map(({ feature }) => feature.name) }, { group: "Spells", lines: packageSpellsTaken(preview) }];
  const adding = summaryGroups(preview, takenHere);
  const addingGist = summaryGist(adding);
  const growth = hole ? [] : raised;
  const summary = growth.length === 0 && acquired.length === 0 && adding.length === 0 && answeredHere.length === 0 && spellsHere.length === 0 ? undefined : {
    label: [
      "What this level added",
      ...(acquired.length > 0 ? [`${acquired.length} ${acquired.length === 1 ? "feature" : "features"}`] : []),
      ...(answeredHere.length > 0 ? [`${answeredHere.length} ${answeredHere.length === 1 ? "choice" : "choices"}`] : []),
      ...(spellsHere.length > 0 ? [`${spellsHere.length} ${spellsHere.length === 1 ? "spell" : "spells"}`] : []),
      ...(addingGist ? [`answers here add ${addingGist}`] : []),
    ].join(" · "),
    content: (
      <>
        {(growth.length > 0 || acquired.length > 0 || answeredHere.length > 0 || spellsHere.length > 0) && (
          <ul className={styles.features}>
            {growth.map(line => <li key={line} className={styles.feature}>{line}</li>)}
            {answeredHere.map(answer => (
              <li key={answer.key} className={styles.feature}>
                <strong>{answer.label}</strong>
                <span className={styles.muted}>{[answer.source, answerOf(answer)].join(" · ")}</span>
              </li>
            ))}
            {spellsHere.length > 0 && (
              <li key="spells" className={styles.feature}>
                <strong>Spells</strong>
                <span className={styles.muted}>{spellsHere.map(spell => spell.name).join(", ")}</span>
              </li>
            )}
            {acquired.map(feature => (
              <li key={feature.id} className={styles.feature}>
                <SheetPreview label={feature.name} closeLabel={`Close ${feature.name}`} preview={<FeaturePreview feature={feature} />}>
                  {feature.name}
                </SheetPreview>
                {isExtraFeature(feature) && <Badge tone="warning">Custom</Badge>}
                <span className={styles.muted}>
                  {[feature.source.name !== feature.name && feature.source.name !== "Custom" ? feature.source.name : undefined,
                    ...feature.choices.flatMap(choice => choice.selections.map(selection => selection.label))].filter(Boolean).join(" · ")}
                </span>
                {isExtraFeature(feature) && context.capabilities.editBuild && (removing === feature.id
                  ? <RemoveConfirm feature={feature} onClose={() => setRemoving(undefined)} onRemoved={() => setRemoving(undefined)} />
                  : <Button size="sm" variant="danger-ghost" aria-label={`Remove ${feature.name}`} disabled={blocked !== undefined || command.locked}
                      onClick={() => setRemoving(feature.id)}>Remove</Button>)}
              </li>
            ))}
          </ul>
        )}
        {adding.length > 0 && (
          <section className={styles.adding} aria-label="Your answers here add">
            <h5 className={styles.addingHeading}>Your answers here add</h5>
            <StopSummary preview={preview} extra={takenHere} />
          </section>
        )}
      </>
    ),
  };

  // The rows come from several places (open, answered, asked by a pick above), and a repeat can stand in any of them.
  const numbered = numberedDecisions(rows);
  const drifted = driftedOrigins(sheet).filter(({ ref, origin }) => (
    (ref.startsWith("feature:") && acquired.some(feature => `feature:${feature.id}` === ref))
    || (entry !== undefined && ref === `subclass:${entry.id}` && status.subclassAt[entry.id] === classLevel)
    || (entry !== undefined && ref === `class:${entry.id}` && classLevel === 1 && origin.catalogId !== undefined)));

  const heading = `Level ${stop.level}`;
  const hasOpen = decisions.length > 0;
  const editing = hpAnswered || editable.some(({ item, choice }) => answers.choices[acquireItemId(item)]?.[choice.key]?.dirty);
  const headingNote = entry && classLevel !== undefined ? `${entry.origin.name} ${classLevel}${hasOpen ? "" : " · finished"}` : hasOpen ? undefined : "Finished";
  // A refused line drawn in its own row says so there; the others are listed with a way to leave them out (L4).
  const inRows = new Set(decisions.flatMap(decision => decision.kind === "line" ? nodeOf(decision.item)?.lines.filter(view => view.line.key === decision.line.key).map(view => view.id) ?? [] : []));
  const refusedElsewhere = Object.fromEntries(Object.entries(refused.lines).filter(([lineId]) => !inRows.has(lineId)));
  const leaveOut = (lineId: string) => {
    setAnswers({ ...answers, ticks: { ...answers.ticks, [lineId]: false } });
    setRefused(current => ({ ...current, lines: Object.fromEntries(Object.entries(current.lines).filter(([key]) => key !== lineId)) }));
  };
  if (changing && changes) return (
    <ChangePreview host={changes} target={changing} heading={heading} rows={numbered} focus={focus} command={command} blocked={blocked}
      onClose={saved => {
        setChanging(undefined);
        if (saved && changing.kind === "class") setHp({ value: "" });
      }} />
  );
  // Answers not saved live in this stop alone, so going to another one is refused while there are any.
  const unsaved = answers !== NO_ANSWERS || Object.keys(subclasses).length > 0 || hp.method !== undefined || Object.keys(featsTaken).length > 0;
  return (
    <StopPicksContext.Provider value={{ level: stop.level, classId: entry?.id, locked: unsaved }}>
    <StopFootnoteContext.Provider value={<><ClassPicks />{footnote}</>}>
    <StopShell
      label={`Finished ${heading}`}
      heading={heading}
      headingNote={headingNote}
      decisions={numbered}
      focus={focus}
      fallback="class"
      summary={summary}
      onSubmit={() => void submit()}
      after={(
        <>
          {changed && !preview.loading && !vitalsLoading && <VitalsPreview sheet={sheet} vitals={vitals} answers={answers} onAnswers={setAnswers} disabled={command.locked} />}
          <RemovesNote names={preview.nodes.filter(node => chosenRoots.includes(node.id)).flatMap(node => node.removes)}
            checks={preview.nodes.filter(node => chosenRoots.includes(node.id)).flatMap(node => node.checks ?? [])} />
          {changed && !preview.loading && <SlotTablesNote tables={preview.tables} />}
          {!bare && addMenu}
          {drifted.map(({ ref, origin, state }) => (
            <p key={ref} className={styles.notice} role="status">
              <strong>{origin.name}</strong> {state === "removed" ? "was removed from" : "changed in"} the Compendium since it was taken. The Features tab can review it.
            </p>
          ))}
          {refused.other.length > 0 && <ul className={styles.error} role="alert">{refused.other.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          <RefusedLines preview={preview} lines={refusedElsewhere} onLeaveOut={leaveOut} disabled={command.locked} />
          {issues.length > 0 && <ul className={styles.error} role="alert">{issues.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          <CommandNote command={command} />
        </>
      )}
      hint={oath.issue ?? (hasOpen
        ? blocked ?? (oath.inProgress && decisions.length === 1 ? "The trial stays open until you complete it."
          : `${decisions.length} open ${decisions.length === 1 ? "decision" : "decisions"}. Answers are saved as one change; the level stays as it was taken.`)
        : editing ? blocked ?? "Save the updated answers for this level." : "Nothing to confirm on a finished stop.")}
      hintId={hintId}
      actions={(hasOpen || editing) && (
        <>
          <Button variant="ghost" onClick={reset}>Clear answers</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!changed || command.locked || preview.loading || heldOptions.loading || vitalsLoading || blocked !== undefined || !!oath.issue}
            loading={command.pending}
            aria-describedby={blocked ? hintId : undefined}
          >
            Save answers
          </Button>
        </>
      )}
    />
    </StopFootnoteContext.Provider>
    </StopPicksContext.Provider>
  );
}
