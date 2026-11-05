import { useContext, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { FiPlus } from "react-icons/fi";
import type { PcBuild, PcBuildSave, PcFeature, PcFeatureId, PcLevelRecord, PcOffPathNote, PcOrigin } from "shared/DTO/pcSheets/types.js";
import { isPcOriginKind, PC_KIND_CATEGORY } from "shared/domain/encounters/dnd5e/pcAcquire.js";
import { validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { PLAYER_CHARACTER_LIMITS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { Button } from "src/components/Button/Button.js";
import { isBound, PcSheetAdapterContext, usePcSheetAdapter, type PcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import {
  acquireItemId, changedAcquisitions, NO_ANSWERS, refusedLines, withTypedAnswers, type AcquireAnswers, type AcquireItem, type AcquireNode, type AcquirePreview,
} from "../features/acquireDraft.js";
import { AcquirePlanList } from "../features/AcquirePlanList.js";
import { AddMenu } from "../features/AddMenu.js";
import { addFeature, catalogOrigin, catalogParagraphs, sameJson } from "../features/buildChanges.js";
import { driftedOrigins } from "../features/CatalogDriftNotice.js";
import { ChoiceFields, type ChoiceDraft } from "../features/ChoiceFields.js";
import { PcOptionPicker } from "../features/PcOptionPicker.js";
import { useAcquirePreview } from "../features/useAcquirePreview.js";
import { useCommand } from "../useCommand.js";
import { BuildLayoutContext, StopShell, useDecisionFocus, type StopDecision } from "./BuildShell.js";
import { withNotes, withPavedAnswers } from "./marks.js";
import { asiFeatId, decisionsOn, stopKey, type BuildStatus, type BuildStop, type OpenDecision } from "./buildStatus.js";
import styles from "./FinishedStop.module.css";

type Finished = Extract<BuildStop, { kind: "recorded" | "untracked" }>;

type FinishedStopProps = {
  stop: Finished;
  status: BuildStatus;
  /** Why Save waits (Details holds unsaved changes). */
  blocked?: string;
  onPendingChange?: (pending: boolean) => void;
  /**
   * Decisions answered off the path whose paved chooser a mark's "Back to path" opened again (design §5).
   * Their note stays until a paved answer is saved; clearing the answers closes them and changes nothing.
   */
  reopened?: ReadonlySet<string>;
  onSettled?: () => void;
};

const modifier = (score: number) => Math.floor((score - 10) / 2);
const average = (faces: number) => Math.floor(faces / 2) + 1;
const METHOD_WORDS: Record<NonNullable<PcLevelRecord["hp"]>["method"], string> = {
  average: "average", max: "maximum", roll: "rolled", manual: "entered",
};
const given = (draft: ChoiceDraft | undefined) =>
  draft !== undefined && (draft.picks.length > 0 || draft.distribution !== undefined || Boolean(draft.text?.trim()));

/** The typed answers an origin kept (`choice.<key>.<text>`), leaving out the ability increases it marked. */
function typedAnswersOf(origin: PcOrigin): { key: string; text: string }[] {
  return (origin.applied ?? []).flatMap(mark => {
    const [, key, ...rest] = mark.split(".");
    const text = rest.join(".");
    return mark.startsWith("choice.") && key && text && !/^(str|dex|con|int|wis|cha)(\.|$)/.test(text) ? [{ key, text }] : [];
  });
}

const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });

/** What one item adds, out of a preview of several: its node and those of what it grants. */
function previewOf(preview: AcquirePreview, item: AcquireItem): AcquirePreview {
  const id = acquireItemId(item);
  return { ...preview, nodes: preview.nodes.filter(node => node.id === id || node.id.startsWith(`${id}>`)), unavailable: [] };
}

/** Features added through `adapter` are placed at `level`, as if taken there (J4 case 2). */
export function placingAt(adapter: PcSheetAdapter, level: number): PcSheetAdapter {
  const place = (build: PcBuild): PcBuild => {
    const held = new Set((adapter.latest?.() ?? adapter.sheet).build.features.map(feature => feature.id));
    return { ...build, features: build.features.map((feature): PcFeature => held.has(feature.id) ? feature : { ...feature, acquiredAtLevel: level }) };
  };
  return { ...adapter, saveBuild: change => adapter.saveBuild({ ...change, build: place(change.build) }) };
}

/**
 * A finished stop read back (design §4.1, the mock's "Finished stop"): a recorded level's answers (its
 * class, the subclass it brought, its hit points) as rows, what was acquired at that level in the
 * workspace with "Add something taken at this level", and the decisions still open there, each answered
 * in its row. The levels built before tracking show only their open decisions. Answers are one build
 * save with only their own acquire keys; the level and its record stay as they were.
 */
export function FinishedStop({ stop, status, blocked, onPendingChange, reopened, onSettled }: FinishedStopProps) {
  const adapter = usePcSheetAdapter();
  const { sheet, context } = adapter;
  const catalog = usePcCatalogAdapter();
  const command = useCommand();
  const focus = useDecisionFocus();
  const hintId = useId();
  const inPlace = useContext(BuildLayoutContext) === "wide";
  const key = stopKey(stop) ?? "untracked";
  const reopenedHere = status.setAside.filter(decision => decision.stop === key && reopened?.has(decision.key));
  const decisions = [...decisionsOn(status, key), ...reopenedHere];
  const record = stop.kind === "recorded" ? sheet.build.levels?.find(entry => entry.level === stop.level) : undefined;
  const entry = record && sheet.build.classes.find(candidate => candidate.id === record.classId);
  const classLevel = status.classLevels[key];
  const bound = isBound(context);

  const [answers, setAnswers] = useState<AcquireAnswers>(NO_ANSWERS);
  // Each class that lacks a subclass here has its own decision (X37): the answers by class.
  const [subclasses, setSubclasses] = useState<Record<string, PcOrigin>>({});
  // Unanswered until the player picks Average or Roll, so a save of another answer here adds no hit points (08-R3).
  const [hp, setHp] = useState<{ method?: "average" | "manual"; value: string }>({ value: "" });
  // The decision key whose subclass chooser is open.
  const [picker, setPicker] = useState<string | null>(null);
  // Open decisions set aside here, by key, with what the Off the path list will say (design §5).
  const [aside, setAside] = useState<Record<string, string>>({});
  // The Ability Score Improvement lines (by decision key) answered with a feat taken at their level (work item 6).
  const [featsTaken, setFeatsTaken] = useState<Record<string, boolean>>({});
  const [refused, setRefused] = useState<{ lines: Record<string, string>; other: string[] }>({ lines: {}, other: [] });
  const [issues, setIssues] = useState<string[]>([]);
  useEffect(() => {
    onPendingChange?.(command.pending);
  }, [command.pending, onPendingChange]);
  useEffect(() => () => onPendingChange?.(false), [onPendingChange]);

  const subclassesOpen = decisions.filter((decision): decision is Extract<OpenDecision, { kind: "subclass" }> => decision.kind === "subclass");
  const chosenSubclasses = subclassesOpen.flatMap(decision => subclasses[decision.key] ? [{ decision, subclass: subclasses[decision.key] }] : []);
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
  const next = asiFeatures.reduce((build, { feature }) => addFeature(build, feature), sized);
  // The held options with something open here, read against the build as it is: what they gave earlier
  // stays unticked, so the save carries only what is answered here. A subclass chosen here is new.
  const items = useMemo(() => {
    const held = decisions.flatMap(decision => decision.kind === "line" || decision.kind === "manual" ? [decision.item] : []);
    return [...new Map(held.map(item => [acquireItemId(item), item])).values()];
  }, [decisions]);
  const featItems = asiFeatures.flatMap(({ feature }) => feature.source.catalogId === undefined ? [] : [{ optionId: feature.source.catalogId, featureId: feature.id }]);
  const allItems: AcquireItem[] = [...items, ...changedAcquisitions(previous, sized), ...featItems];
  const { preview, refresh } = useAcquirePreview(catalog, { build: next, entity: sheet.entity, previous }, allItems, answers);
  const nodeOf = (item: AcquireItem): AcquireNode | undefined => preview.nodes.find(node => node.id === acquireItemId(item));

  const faces = entry?.hitDie;
  const con = modifier(sheet.entity.abilityScores.con);
  const roll = hp.method === undefined ? undefined : hp.method === "average" ? (faces ? average(faces) : undefined) : Number(hp.value);
  const validRoll = roll !== undefined && Number.isInteger(roll) && roll >= 1 && (!faces || roll <= faces);
  const hpAnswered = hpOpen !== undefined && !bound && validRoll && (hp.method === "average" || hp.value.trim() !== "");
  const gained = hpAnswered && roll !== undefined ? Math.max(1, roll + con) : undefined;

  // A reopened decision answered here is a paved answer: its note goes in the same save.
  const answeredReopened = new Set<string>();
  // Read after the rows are built: answering a reopened decision is a change too.
  const changed = () => preview.requests.length > 0 || chosenSubclasses.length > 0 || hpAnswered || answeredReopened.size > 0 || Object.keys(aside).length > 0
    || !sameJson(withTypedAnswers(next, preview), next);
  const reset = () => {
    onSettled?.();
    setAside({});
    setFeatsTaken({});
    setAnswers(NO_ANSWERS);
    setSubclasses({});
    setPicker(null);
    setHp({ value: "" });
    setRefused({ lines: {}, other: [] });
    setIssues([]);
  };

  const submit = async () => {
    if (!changed() || preview.loading || command.locked || blocked) return;
    const problems = preview.invalid ? ["Finish or clear the half-answered choices."] : [];
    const levels = hpAnswered && record && roll !== undefined
      ? previous.levels?.map(entry => entry.level === record.level ? { ...entry, hp: { method: hp.method === "average" ? "average" as const : "manual" as const, value: roll } } : entry)
      : undefined;
    const setAsideNow = Object.entries(aside).map(([decision, label]): PcOffPathNote => ({ decision, kind: "ruleAside", label: `${label} set aside` }));
    const settled = [...(next.offPath ?? []).filter(note => aside[note.decision] === undefined), ...setAsideNow];
    // A reopened decision answered here loses its note, and its outside feature, in the same save (design §5).
    const change: PcBuildSave = {
      expectedRevision: sheet.revisions.build,
      build: { ...withPavedAnswers(withNotes(withTypedAnswers(next, preview), settled), answeredReopened), ...(levels ? { levels } : {}) },
      ...(gained !== undefined ? { entity: { hp: Math.min(PLAYER_CHARACTER_LIMITS.hp[1], sheet.entity.hp + gained) } } : {}),
      ...(preview.requests.length > 0 ? { acquire: preview.requests } : {}),
    };
    const decoded = validatePcBuildSave(change);
    const invalid = decoded.ok ? validatePcBuild(change.build).map(issue => issue.message) : decoded.issues.map(issue => issue.message);
    setIssues([...problems, ...invalid]);
    setRefused({ lines: {}, other: [] });
    if (problems.length > 0 || invalid.length > 0 || !decoded.ok) return;
    const outcome = await command.submit(() => adapter.saveBuild(decoded.value), {
      describe: () => `Answers saved for ${stop.kind === "recorded" ? `level ${stop.level}` : "the levels built before tracking"}.`,
    });
    if (outcome?.kind === "ok") reset();
    else if (outcome?.kind === "invalid" && outcome.issues.some(issue => issue.path.startsWith("acquire."))) {
      setRefused(refusedLines(preview, outcome.issues));
      refresh();
    }
  };

  const setDrafts = (node: AcquireNode, drafts: AcquireAnswers["choices"][string]) =>
    setAnswers({ ...answers, choices: { ...answers.choices, [node.id]: drafts } });

  /** A row for one open decision of a held option: its chooser, or the line to add. */
  const openRow = (decision: Extract<OpenDecision, { kind: "line" | "manual" }>): StopDecision => {
    const node = nodeOf(decision.item);
    const choice = decision.choice && node && [...node.choices, ...node.earlierChoices].find(entry => entry.key === decision.choice?.key);
    const view = decision.kind === "line" ? node?.lines.find(line => line.line.key === decision.line.key) : undefined;
    let answered = false;
    let workspace: ReactNode;
    if (!node) {
      workspace = <p className={styles.muted} role="status">{preview.loading ? "Reading the Compendium…" : `${decision.source} is not available in this campaign.`}</p>;
    } else if (decision.kind === "line" && decision.asiFeat) {
      const taken = asiFeatures.find(entry => entry.decision.key === decision.key)?.feature;
      const item = taken?.source.catalogId === undefined ? undefined : { optionId: taken.source.catalogId, featureId: taken.id };
      const featNode = item && nodeOf(item);
      answered = featNode !== undefined && Object.keys(featNode.errors).length === 0;
      workspace = taken && item ? (
        <>
          <AcquirePlanList preview={previewOf(preview, item)} answers={answers} onAnswers={setAnswers} refused={refused.lines} disabled={command.locked} />
          <Button size="sm" variant="ghost" disabled={command.locked} onClick={() => setFeatsTaken(({ [decision.key]: _gone, ...rest }) => rest)}>Not now</Button>
        </>
      ) : (
        <>
          <p className={styles.text}>This level gives an Ability Score Improvement: take {decision.asiFeat.name} here.</p>
          <Button size="sm" variant="secondary" disabled={command.locked} onClick={() => setFeatsTaken(current => ({ ...current, [decision.key]: true }))}>Choose a feat</Button>
        </>
      );
    } else if (decision.kind === "manual" && choice?.kind === "manual" && !isPcOriginKind(node.option.kind)) {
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
      answered = given(node.drafts[choice.key]) && !node.errors[choice.key];
      workspace = <ChoiceFields definitions={[choice]} value={node.drafts} onChange={drafts => setDrafts(node, drafts)} errors={node.errors} />;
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
    if (answered && reopened?.has(decision.key)) answeredReopened.add(decision.key);
    const isAside = aside[decision.key] !== undefined && !answered;
    return {
      key: decision.key,
      label: decision.label,
      state: answered ? "done" : isAside ? "skipped" : "open",
      answer: answered ? "Answered" : isAside ? "Set aside" : "Open",
      note: decision.source,
      actions: answered || reopened?.has(decision.key) ? undefined : isAside ? (
        <Button size="sm" variant="ghost" aria-label={`Back to the path for ${decision.label}`} onClick={() => setAside(({ [decision.key]: _gone, ...rest }) => rest)}>Back to path</Button>
      ) : (
        <Button size="sm" variant="ghost" aria-label={`Set ${decision.label} aside`} onClick={() => setAside(current => ({ ...current, [decision.key]: decision.label }))}>Set this rule aside</Button>
      ),
      workspace,
    };
  };

  const rows: StopDecision[] = [];
  if (entry && classLevel !== undefined) {
    rows.push({
      key: "class",
      label: "Class for this level",
      state: "done",
      answer: `${entry.origin.name} ${classLevel}`,
      workspace: (
        <>
          <p className={styles.muted}>{entry.origin.name} took level {classLevel} here.</p>
          {classLevel === 1 && typedAnswersOf(entry.origin).map(answer => (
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
      workspace: <p className={styles.muted}>{entry.subclass.name} arrived at {entry.origin.name} {classLevel}.</p>,
    });
  }
  for (const open of subclassesOpen) {
    const owner = previous.classes.find(candidate => candidate.id === open.classId);
    const subclass = subclasses[open.key];
    const choose = (value: PcOrigin | undefined) => setSubclasses(current => {
      const rest = { ...current };
      if (value) rest[open.key] = value;
      else delete rest[open.key];
      return rest;
    });
    const picking = picker === open.key;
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
          choose(catalogOrigin(option));
          setPicker(null);
        }}
        onCustom={name => {
          choose({ name });
          setPicker(null);
        }}
      />
    );
    rows.push({
      key: open.key,
      label: owner ? `Subclass · arrives at ${owner.origin.name} ${open.level}` : "Subclass",
      state: subclass ? "done" : "open",
      answer: subclass?.name ?? "None chosen",
      actions: catalog && (
        <>
          <Button size="sm" variant="secondary" onClick={() => {
            focus.set(open.key);
            setPicker(open.key);
          }}>{subclass ? "Change…" : "Choose…"}</Button>
          {subclass && <Button size="sm" variant="ghost" onClick={() => choose(undefined)}>Clear</Button>}
        </>
      ),
      workspace: (
        <>
          {inPlace && picking && chooser}
          {!inPlace && chooser}
          {subclass?.catalogId !== undefined ? (
            <AcquirePlanList preview={previewOf(preview, { optionId: subclass.catalogId, classId: open.classId })} answers={answers} onAnswers={setAnswers} refused={refused.lines} disabled={command.locked} />
          ) : !picking && <p className={styles.muted}>{catalog ? "Choose the subclass this character took." : "The Compendium is not available here, so the subclass cannot be chosen."}</p>}
        </>
      ),
    });
  }
  if (record) {
    rows.push(record.hp ? {
      key: "hp",
      label: "Hit points",
      state: "done",
      answer: `d${entry?.hitDie ?? "?"}: ${record.hp.value} (${METHOD_WORDS[record.hp.method]})`,
      workspace: <p className={styles.muted}>Hit points gained at this level, before Constitution.</p>,
    } : {
      key: hpOpen?.key ?? "hp",
      label: "Hit points",
      state: bound ? "done" : hpAnswered ? "done" : "open",
      answer: bound ? "The encounter controls hit points" : gained !== undefined ? `+${gained} · Max HP ${sheet.entity.hp} → ${sheet.entity.hp + gained}` : "Not recorded",
      workspace: bound ? <p className={styles.muted}>The encounter controls hit points. Enter them once it ends.</p> : (
        <div className={styles.hpRow}>
          <label className={styles.check}>
            <input type="radio" name={`${hintId}-hp`} checked={hp.method === "average"} onChange={() => setHp({ method: "average", value: "" })} />
            <span>Average{faces ? ` (${average(faces)})` : ""}</span>
          </label>
          <label className={styles.check}>
            <input type="radio" name={`${hintId}-hp`} checked={hp.method === "manual"} onChange={() => setHp({ method: "manual", value: hp.value })} />
            <span>Roll</span>
          </label>
          {hp.method === "manual" && (
            <input
              className={styles.number}
              type="number"
              inputMode="numeric"
              min={1}
              max={faces}
              aria-label={faces ? `Hit points rolled on a d${faces}` : "Hit points rolled"}
              value={hp.value}
              onChange={event => setHp({ method: "manual", value: event.target.value })}
            />
          )}
        </div>
      ),
    });
  }
  for (const decision of decisions) {
    if (decision.kind === "line" || decision.kind === "manual") rows.push(openRow(decision));
  }

  // What was taken at this level, and anything else taken there by hand.
  const level = stop.kind === "recorded" ? stop.level : undefined;
  const untrackedTo = stop.kind === "untracked" ? stop.to : 0;
  const acquired = sheet.build.features.filter(feature => level !== undefined
    ? feature.acquiredAtLevel === level
    : feature.acquiredAtLevel === undefined || feature.acquiredAtLevel <= untrackedTo);
  const hole = status.holes.includes(key);
  const placing = useMemo(() => level === undefined ? undefined : placingAt(adapter, level), [adapter, level]);
  rows.push({
    key: "acquired",
    label: level !== undefined ? `Acquired at level ${level}` : "Acquired before level tracking",
    state: hole ? "open" : "done",
    answer: acquired.length > 0 ? acquired.map(feature => feature.name).join(", ") : "Nothing recorded",
    workspace: (
      <>
        {hole && entry && classLevel !== undefined && (
          <p className={styles.notice}>{entry.origin.name} has nothing recorded for level {classLevel}. Add what this level gives you.</p>
        )}
        {acquired.length > 0 ? (
          <ul className={styles.features}>
            {acquired.map(feature => (
              <li key={feature.id} className={styles.feature}>
                <strong>{feature.name}</strong>
                <span className={styles.muted}>
                  {[feature.source.name !== feature.name ? feature.source.name : undefined,
                    ...feature.choices.flatMap(choice => choice.selections.map(selection => selection.label))].filter(Boolean).join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        ) : !hole && <p className={styles.muted}>Nothing was recorded here.</p>}
        {placing && context.capabilities.editBuild && (
          <PcSheetAdapterContext.Provider value={placing}>
            <AddMenu
              label="Add something taken at this level"
              icon={<><FiPlus aria-hidden="true" /> Add something taken at this level</>}
              triggerClassName="btn btn-ghost btn-sm"
              offer={["catalog", "custom"]}
            />
          </PcSheetAdapterContext.Provider>
        )}
      </>
    ),
  });

  const drifted = driftedOrigins(sheet).filter(({ ref, origin }) => level !== undefined && (
    (ref.startsWith("feature:") && acquired.some(feature => `feature:${feature.id}` === ref))
    || (entry !== undefined && ref === `subclass:${entry.id}` && status.subclassAt[entry.id] === classLevel)
    || (entry !== undefined && ref === `class:${entry.id}` && classLevel === 1 && origin.catalogId !== undefined)));

  const heading = stop.kind === "recorded" ? `Level ${stop.level}` : stop.to === 1 ? "Level 1" : `Levels 1–${stop.to}`;
  const headingNote = stop.kind === "untracked" ? "Built before level tracking"
    : entry && classLevel !== undefined ? `${entry.origin.name} ${classLevel} · finished` : "Finished";
  const hasOpen = decisions.length > 0;
  return (
    <StopShell
      label={`Finished ${heading}`}
      heading={heading}
      headingNote={headingNote}
      decisions={rows}
      focus={focus}
      fallback="acquired"
      onSubmit={() => void submit()}
      after={(
        <>
          {drifted.map(({ ref, origin, state }) => (
            <p key={ref} className={styles.notice} role="status">
              <strong>{origin.name}</strong> {state === "removed" ? "was removed from" : "changed in"} the Compendium since it was taken. The Features tab can review it.
            </p>
          ))}
          {refused.other.length > 0 && <ul className={styles.error} role="alert">{refused.other.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          {issues.length > 0 && <ul className={styles.error} role="alert">{issues.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          <CommandNote command={command} />
        </>
      )}
      hint={hasOpen ? blocked ?? `${decisions.length} open ${decisions.length === 1 ? "decision" : "decisions"}. Answers are saved as one change; the level stays as it was taken.` : "Nothing to confirm on a finished stop."}
      hintId={hintId}
      actions={hasOpen && (
        <>
          <Button variant="ghost" onClick={reset}>Clear answers</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!changed() || command.locked || preview.loading || blocked !== undefined}
            loading={command.pending}
            aria-describedby={blocked ? hintId : undefined}
          >
            Save answers
          </Button>
        </>
      )}
    />
  );
}
