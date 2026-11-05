import { useContext, useEffect, useId, useMemo, useState } from "react";
import type { PcBuild, PcBuildSave, PcFeature, PcOffPathNote, PcOrigin, PcSheet } from "shared/DTO/pcSheets/types.js";
import { PC_KIND_CATEGORY } from "shared/domain/encounters/dnd5e/pcAcquire.js";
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
import { changedAcquisitions, NO_ANSWERS, refusedLines, withTypedAnswers, type AcquireAnswers, type AcquirePreview } from "../features/acquireDraft.js";
import { AcquirePlanList } from "../features/AcquirePlanList.js";
import { addFeature, catalogOrigin, catalogParagraphs, sameJson } from "../features/buildChanges.js";
import { PcOptionPicker } from "../features/PcOptionPicker.js";
import { useAcquirePreview } from "../features/useAcquirePreview.js";
import { useCommand } from "../useCommand.js";
import { BuildLayoutContext, StopShell, useDecisionFocus, useStopEffects, type DecisionState, type StopDecision } from "./BuildShell.js";
import type { OpenDecision } from "./buildStatus.js";
import { outsideFeatureId, withNotes, withPavedAnswers } from "./marks.js";
import { ScoresDecision } from "./ScoresDecision.js";
import { finalScores, heldIncreases, placedScores, readScores, scoreModifier, scoresIssue, type Scores, type ScoresDraft } from "./scores.js";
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
  /** Choices set aside here, by decision key, with the choice's name (design §5); stored as `ruleAside` notes. */
  aside?: Record<string, string>;
  /** Choices answered with an option from outside their list: the option as its own feature, stored with an `outsideList` note. */
  outside?: Record<string, { optionId: number; label: string; name: string; feature: PcFeature }>;
  skipped: Partial<Record<Decision, true>>;
};
const initialOrigin = (): OriginState => ({ answers: NO_ANSWERS, skipped: {} });

/**
 * The Origin stop's answers by entity id, like a Level stop's (design §4.1): closing Build or following
 * a link keeps them without a leave question. Confirm and Clear answers drop them.
 */
const originAnswers = new Map<number, OriginState>();

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });
const isSize = (value: string): value is Size => (PLAYER_CHARACTER_SIZES as readonly string[]).includes(value);
const mapScores = (value: (ability: keyof Scores) => number): Scores =>
  Object.fromEntries(ABILITY_KEYS.map(ability => [ability, value(ability)])) as Scores;

/** What one option adds, out of a preview of several. */
function previewOf(preview: AcquirePreview, optionId: number | undefined): AcquirePreview | undefined {
  if (optionId === undefined) return undefined;
  const id = String(optionId);
  return {
    ...preview,
    nodes: preview.nodes.filter(node => node.id === id || node.id.startsWith(`${id}>`)),
    unavailable: preview.unavailable.filter(entry => entry === optionId),
  };
}

type OriginStopProps = {
  /** Why Confirm waits (Details holds unsaved changes). */
  blocked?: string;
  /** The decisions still open on Origin: choices of the background or species it holds. */
  open?: readonly OpenDecision[];
  onPendingChange?: (pending: boolean) => void;
  /** Decisions reopened from the Off the path list: they are among `open`, and a paved answer saved here replaces their note. */
  reopened?: ReadonlySet<string>;
  onSettled?: () => void;
};

/**
 * The Origin stop (design §4.1, J1 steps 5–7): Background, Species with its size and lineage,
 * Languages and Ability scores, each with Skip for now. What a new background or species adds is
 * previewed and ticked as at a Level stop. Confirm is one build save.
 */
export function OriginStop({ blocked, open = [], onPendingChange, reopened, onSettled }: OriginStopProps) {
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
  const answer = (decision: Decision, patch: Partial<OriginState>) =>
    update({ ...patch, skipped: { ...state.skipped, [decision]: undefined } });
  const skip = (decision: Decision, patch: Partial<OriginState> = {}) =>
    update({ ...patch, skipped: { ...state.skipped, [decision]: true } });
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
  const species = previous.species ?? newSpecies;
  const newLineage = previous.lineage || !species ? undefined : state.lineage;

  const heldIds = heldIncreases(previous, new Map()).needed;
  const details = (catalog?.useDetails ?? noDetails)([...heldIds, ...(newSpecies?.catalogId !== undefined ? [newSpecies.catalogId] : [])]);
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

  const next: PcBuild = {
    ...previous,
    ...(newBackground ? { background: newBackground } : {}),
    ...(newSpecies ? { species: newSpecies } : {}),
    ...(newLineage ? { lineage: newLineage } : {}),
    ...(languagesChanged ? { training: { ...previous.training, languages } } : {}),
    ...(scoresTouched && placed ? { originScores: { method: draft.method, base: placed } } : {}),
  };
  const outsideFeatures = Object.values(state.outside ?? {});
  const withOutside = outsideFeatures.reduce((build, entry) => addFeature(build, entry.feature), next);
  // A held background or species with something open is read again, so it can be answered here: its
  // choices in its plan, and each line it gives outright but the build lacks as a line to add (08-R2).
  const heldOpen = (["background", "species"] as const).flatMap(kind => {
    const origin = previous[kind];
    if (origin?.catalogId === undefined) return [];
    const optionId = origin.catalogId;
    const lines = open.filter((decision): decision is Extract<OpenDecision, { kind: "line" | "manual" }> =>
      (decision.kind === "line" || decision.kind === "manual") && decision.item.optionId === optionId);
    return lines.length > 0 ? [{ kind, origin, optionId, lines }] : [];
  });
  const items = [
    ...changedAcquisitions(previous, next), ...heldOpen.map(({ optionId }) => ({ optionId })),
    ...outsideFeatures.map(entry => ({ optionId: entry.optionId, featureId: entry.feature.id })),
  ];
  // A base chosen here (or stored) holds no origin increases, so a new background's or species' are meant (design §8).
  const baseExcludesIncreases = stored !== undefined || (scoresTouched && placed !== undefined);
  const answers = useMemo<AcquireAnswers>(() => baseExcludesIncreases && originIncreases.length > 0
    ? { ...state.answers, ticks: { ...Object.fromEntries(originIncreases.map(id => [id, true])), ...state.answers.ticks } }
    : state.answers, [baseExcludesIncreases, originIncreases, state.answers]);
  const { preview, refresh } = useAcquirePreview(catalog, { build: withOutside, entity: { ...sheet.entity, abilityScores: before }, previous }, items, answers);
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
  // The choices that can leave the path here: a new species' or background's, and the open ones of a held one.
  const given = (draft: { picks: unknown[]; distribution?: unknown; text?: string } | undefined) =>
    draft !== undefined && (draft.picks.length > 0 || draft.distribution !== undefined || Boolean(draft.text?.trim()));
  const offRows = [
    // A typed choice makes no plan line: its decision is `origin:choice:<option>:<key>`.
    ...preview.nodes.filter(node => node.depth === 0 && newOrigins.includes(node.option.id)).flatMap(node => node.choices.flatMap(choice =>
      choice.kind === "manual" ? [{ decision: `origin:choice:${node.option.id}:${choice.key}`, node, choice }] : [])),
    ...preview.nodes.filter(node => node.depth === 0 && newOrigins.includes(node.option.id)).flatMap(node => node.lines.flatMap(view => {
      const key = view.line.apply || view.state !== "open" || view.line.unticked !== "choice" ? undefined : /:choice\.(.+)$/.exec(view.line.key)?.[1];
      const choice = key === undefined ? undefined : node.choices.find(entry => entry.key === key);
      return choice ? [{ decision: `origin:line:${view.line.key}`, node, choice }] : [];
    })),
    ...heldOpen.flatMap(({ optionId, lines }) => {
      const node = preview.nodes.find(candidate => candidate.id === String(optionId));
      return node ? lines.flatMap(line => (line.kind === "line" || line.kind === "manual") && line.choice ? [{ decision: line.key, node, choice: line.choice }] : []) : [];
    }),
  ];
  const noted = (decision: string) => state.outside?.[decision] !== undefined || state.aside?.[decision] !== undefined;
  const notes: PcOffPathNote[] = offRows.flatMap(({ decision, node, choice }): PcOffPathNote[] => {
    const outside = state.outside?.[decision];
    if (outside) return [{ decision, kind: "outsideList", label: `${choice.label}: ${outside.name} (outside the list)` }];
    return state.aside?.[decision] !== undefined && !given(node.drafts[choice.key]) ? [{ decision, kind: "ruleAside", label: `${choice.label} set aside` }] : [];
  });
  // A reopened decision answered with a paved answer here loses its note, and its outside feature, in the same save.
  const answeredReopened = new Set(offRows.filter(row => reopened?.has(row.decision) && given(row.node.drafts[row.choice.key])).map(row => row.decision));
  const typedAnswers = withPavedAnswers(notes.length > 0
    ? withNotes(withTypedAnswers(withOutside, preview), [
      ...(previous.offPath ?? []).filter(note => !notes.some(added => added.decision === note.decision)), ...notes,
    ])
    : withTypedAnswers(withOutside, preview), answeredReopened);
  const changed = Boolean(newBackground || newSpecies || newLineage) || languagesChanged || scoresTouched || preview.requests.length > 0
    || !sameJson(typedAnswers, withOutside) || notes.length > 0;
  useStopEffects([
    { label: "Level", now: String(level) },
    !bound && level > 0 && hp !== sheet.entity.hp ? { label: "Max HP", was: String(sheet.entity.hp), now: String(hp) } : { label: "Max HP", now: String(sheet.entity.hp) },
  ]);

  const submit = async () => {
    if (!changed || preview.loading || command.locked || blocked || scoresWaiting) return;
    const scoresProblem = scoresTouched ? scoresIssue(draft) : undefined;
    const problems = [
      ...(preview.invalid ? ["Finish or clear the half-answered choices."] : []),
      ...(scoresProblem ? [scoresProblem] : []),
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
      ...(preview.requests.length > 0 ? { acquire: preview.requests } : {}),
    };
    const decoded = validatePcBuildSave(change);
    const invalid = decoded.ok ? validatePcBuild(change.build).map(issue => issue.message) : decoded.issues.map(issue => issue.message);
    setIssues([...problems, ...invalid]);
    setRefused({ lines: {}, other: [] });
    if (problems.length > 0 || invalid.length > 0 || !decoded.ok) return;
    const outcome = await command.submit(() => adapter.saveBuild(decoded.value), {
      describe: () => `Origin confirmed for ${sheet.entity.name}.`,
    });
    if (outcome?.kind === "ok") drop();
    else if (outcome?.kind === "invalid" && outcome.issues.some(issue => issue.path.startsWith("acquire."))) {
      setRefused(refusedLines(preview, outcome.issues));
      refresh();
    }
  };

  /**
   * What one option adds and asks. A held option's row passes the decisions the build status gives it (open,
   * or reopened from a mark): those are its questions, as on a finished stop, and nothing is judged again here.
   */
  const plan = (optionId: number | undefined, stage?: "level", asked?: readonly OpenDecision[]) => {
    const part = previewOf(preview, optionId);
    if (!part || (part.nodes.length === 0 && part.unavailable.length === 0 && !part.loading)) return null;
    const answered = asked && ((option: { id: number }, choice: { key: string }) =>
      !asked.some(decision => decision.kind !== "subclass" && decision.kind !== "hp" && decision.item.optionId === option.id && decision.choice?.key === choice.key));
    return <AcquirePlanList preview={part} stage={stage} originAnswered={answered} answers={state.answers} onAnswers={answers => update({ answers })} refused={refused.lines} disabled={command.locked} />;
  };
  /** Each choice of an option that can leave the path: set aside, or (a feat) answered from outside its list. */
  const offPathFor = (optionId: number | undefined) => {
    const mine = offRows.filter(row => row.node.option.id === optionId);
    if (mine.length === 0) return null;
    const clear = { picks: [], dirty: true };
    return (
      <ul className={styles.offRows} aria-label="Leave a choice off the path">
        {mine.map(({ decision, node, choice }) => {
          const outside = state.outside?.[decision];
          const aside = state.aside?.[decision] !== undefined && !given(node.drafts[choice.key]);
          const without = <T,>(record: Record<string, T> | undefined) => Object.fromEntries(Object.entries(record ?? {}).filter(([key]) => key !== decision));
          return (
            <li key={decision} className={styles.offRow}>
              <span className={styles.offName}>{choice.label}</span>
              <span className={styles.muted}>{outside ? `Outside the list: ${outside.name}` : aside ? "Set aside" : "Off the path"}</span>
              {outside || aside ? (
                <Button size="sm" variant="ghost" aria-label={`Back to the path for ${choice.label}`}
                  onClick={() => update({ aside: without(state.aside), outside: without(state.outside) })}>Back to path</Button>
              ) : (
                <span className={styles.hatches} role="group" aria-label={`Off the path for ${choice.label}`}>
                  <Button size="sm" variant="ghost" aria-label={`Set ${choice.label} aside`} disabled={command.locked}
                    onClick={() => update({
                      aside: { ...state.aside, [decision]: choice.label },
                      answers: { ...state.answers, choices: { ...state.answers.choices, [node.id]: { ...state.answers.choices[node.id], [choice.key]: clear } } },
                    })}>Set this rule aside</Button>
                  {catalog && choice.kind === "feat" && (
                    <Button size="sm" variant="ghost" aria-label={`Pick outside this list for ${choice.label}`} disabled={command.locked}
                      onClick={() => setOutsidePick({ decision, label: choice.label })}>Pick outside this list</Button>
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    );
  };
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
  const skipButton = (decision: Decision, label: string, patch?: Partial<OriginState>) => (
    <Button size="sm" variant="ghost" aria-label={`Skip ${label} for now`} onClick={() => skip(decision, patch)}>Skip for now</Button>
  );
  const stateOf = (answered: boolean, decision: Decision): DecisionState => answered ? "done" : state.skipped[decision] ? "skipped" : "open";
  const unanswered = (decision: Decision) => state.skipped[decision] ? "Skipped for now" : "Not chosen yet";

  const backgroundShown = previous.background ?? newBackground;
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
        if (picker === "background") answer("background", { background: catalogOrigin(option) });
        else if (picker === "species") answer("species", { species: catalogOrigin(option), lineage: undefined, size: undefined });
        else update({ lineage: option.name });
        closePicker();
      }}
      onCustom={name => {
        if (picker === "background") answer("background", { background: { name } });
        else if (picker === "species") answer("species", { species: { name }, lineage: undefined, size: undefined });
        else update({ lineage: name });
        closePicker();
      }}
    />
  );
  const inWorkspace = (decision: Decision) => inPlace && picker !== null && decisionOf(picker) === decision ? chooser : null;

  const decisions: StopDecision[] = [{
    key: "background",
    label: "Background",
    state: stateOf(backgroundShown !== undefined, "background"),
    answer: backgroundShown?.name ?? unanswered("background"),
    actions: previous.background ? undefined : newBackground ? (
      <>
        {choose("background", "Change…")}
        <Button size="sm" variant="ghost" onClick={() => update({ background: undefined })}>Clear</Button>
      </>
    ) : (
      <>
        {choose("background", "Choose…")}
        {!state.skipped.background && skipButton("background", "background")}
      </>
    ),
    workspace: (
      <>
        {inWorkspace("background")}
        {offPathFor(newBackground?.catalogId)}
        {plan(newBackground?.catalogId) ?? (picker !== "background" && (
          <p className={styles.muted}>
            {previous.background ? `${previous.background.name} is this character's background.`
              : newBackground ? `${newBackground.name} adds nothing to choose.` : "Choose a background, or skip it for now."}
          </p>
        ))}
      </>
    ),
  }, {
    key: "species",
    label: "Species",
    state: stateOf(species !== undefined, "species"),
    answer: species ? [species.name, lineageShown].filter(Boolean).join(" · ") : unanswered("species"),
    actions: previous.species ? undefined : newSpecies ? (
      <>
        {choose("species", "Change…")}
        <Button size="sm" variant="ghost" onClick={() => update({ species: undefined, lineage: undefined, size: undefined })}>Clear</Button>
      </>
    ) : (
      <>
        {choose("species", "Choose…")}
        {!state.skipped.species && skipButton("species", "species")}
      </>
    ),
    workspace: (
      <>
        {inWorkspace("species")}
        {!species && picker === null && <p className={styles.muted}>Choose a species, or skip it for now.</p>}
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
        {plan(newSpecies?.catalogId)}
        {offPathFor(newSpecies?.catalogId)}
      </>
    ),
  }, {
    key: "languages",
    label: "Languages",
    state: stateOf(shownLanguages.length > 0, "languages"),
    answer: shownLanguages.length > 0 ? shownLanguages.join(", ") : unanswered("languages"),
    actions: shownLanguages.length === 0 && !state.skipped.languages ? skipButton("languages", "languages") : undefined,
    workspace: <TagInput label="Languages" items={shownLanguages} placeholder="Add language…" onChange={list => answer("languages", { languages: list })} />,
  }, {
    key: "scores",
    label: "Ability scores",
    state: stateOf(scoresAnswered, "scores"),
    answer: scoresAnswered ? ABILITY_KEYS.map(ability => `${ability.toUpperCase()} ${after[ability]}`).join(" · ") : unanswered("scores"),
    actions: !scoresAnswered && !state.skipped.scores ? skipButton("scores", "ability scores", { scores: undefined }) : undefined,
    workspace: (
      <>
        <ScoresDecision
          draft={draft}
          onDraft={scores => answer("scores", { scores })}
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
  }, ...heldOpen.map(({ kind, origin, optionId, lines }): StopDecision => {
    const node = preview.nodes.find(candidate => candidate.id === String(optionId));
    // A line given outright is not drawn by the plan at this stage (it was offered before), so it is a tick here.
    const adds = lines.flatMap(decision => decision.kind === "line" && !decision.choice
      ? [{ decision, view: node?.lines.find(view => view.line.key === decision.line.key) }] : []);
    const taken = Object.values(state.answers.choices[String(optionId)] ?? {}).some(draft => given(draft))
      || adds.some(({ view }) => view?.state === "add" && view.ticked) || lines.some(line => noted(line.key));
    return {
      key: `open:${kind}`,
      label: `Still open from ${origin.name}`,
      state: taken ? "done" : "open",
      answer: `${lines.length} open`,
      note: kind === "species" ? "Species" : "Background",
      workspace: !node ? <p className={styles.muted} role="status">{preview.loading ? "Reading the Compendium…" : `${origin.name} is not available in this campaign.`}</p> : (
        <>
          {lines.some(decision => decision.choice) && plan(optionId, "level", lines)}
          {offPathFor(optionId)}
          {adds.map(({ decision, view }) => view?.state === "add" ? (
            <label key={decision.key} className={styles.choice}>
              <input
                type="checkbox"
                checked={view.ticked}
                disabled={command.locked}
                onChange={event => update({ answers: { ...state.answers, ticks: { ...state.answers.ticks, [view.id]: event.target.checked } } })}
              />
              <span>Add {decision.label} from {origin.name}</span>
              {refused.lines[view.id] && <span className={styles.error} role="alert">{refused.lines[view.id]}</span>}
            </label>
          ) : <p key={decision.key} className={styles.muted}>{decision.label}: {view?.reason ?? "Waits for a choice."}</p>)}
        </>
      ),
    };
  })];

  return (
    <StopShell
      label="Origin"
      heading="Origin"
      headingNote="Background, species and ability scores"
      decisions={decisions}
      focus={focus}
      onSubmit={() => void submit()}
      after={(
        <>
          {refused.other.length > 0 && <ul className={styles.error} role="alert">{refused.other.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          {Object.keys(refused.lines).length > 0 && (
            <p className={styles.error} role="alert">The Compendium changed since this opened. Check the marked lines and try again.</p>
          )}
          {issues.length > 0 && <ul className={styles.error} role="alert">{issues.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          <CommandNote command={command} />
        </>
      )}
      hint={blocked ?? "Saved as one change. Open decisions stay on your list."}
      hintId={blockedId}
      actions={(
        <>
          <Button variant="ghost" onClick={drop}>Clear answers</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!changed || command.locked || preview.loading || scoresWaiting || blocked !== undefined}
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
              aside: Object.fromEntries(Object.entries(state.aside ?? {}).filter(([key]) => key !== decision)),
            });
            setOutsidePick(null);
          }}
        />
      )}
    </StopShell>
  );
}
