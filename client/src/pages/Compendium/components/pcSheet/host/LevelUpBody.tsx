import { useContext, useEffect, useId, useState, type ReactNode } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcBuildSave, PcClass, PcClassId, PcLevelRecord, PcOrigin } from "shared/DTO/pcSheets/types.js";
import { PC_HIT_DICE } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { PC_LIMITS, validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { DEFAULT_PLAYER_CHARACTER, PLAYER_CHARACTER_LIMITS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { Button } from "src/components/Button/Button.js";
import { isBound, usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { subclassLevel as subclassArrives } from "../../options/editor/classTableModel.js";
import { CommandNote } from "../CommandNote.js";
import {
  changedAcquisitions, characterLevelOf, keepRules, lostRules, NO_ANSWERS, refusedLines, type AcquireAnswers, type AcquirePreview,
} from "../features/acquireDraft.js";
import { AcquirePlanList } from "../features/AcquirePlanList.js";
import type { ChoiceDraft } from "../features/ChoiceFields.js";
import { catalogOrigin, newLocalId } from "../features/buildChanges.js";
import { PcOptionPicker } from "../features/PcOptionPicker.js";
import { useAcquirePreview } from "../features/useAcquirePreview.js";
import { useCommand } from "../useCommand.js";
import { heldItems, heldOrigin, originChoicesAnswered } from "../build/buildStatus.js";
import { BuildLayoutContext, StopShell, useDecisionFocus, useStopEffects, type StopDecision } from "../build/BuildShell.js";
import styles from "./LevelUp.module.css";

/** Every decision of one level-up, in one object, so a host can keep it across a conflict or a step change. */
export type LevelUpState = {
  /** The class that gains the level. */
  classId?: PcClassId;
  /** A class added at level 1: from the catalog, or typed by the player. */
  newClass?: { id: PcClassId; origin: PcOrigin; hitDie?: PcClass["hitDie"] };
  /** A subclass chosen at this level. */
  subclass?: PcOrigin;
  answers: AcquireAnswers;
  /** Hit points gained before Constitution: typed, rolled or the average. A first level (no class yet)
   *  sets the maximum instead: the class maximum, or the stored maximum kept as it is (design §9). */
  hitPoints: { method: "average" | "roll" | "manual" | "max" | "keep"; value: string };
  /** The total level the level-up started from (0 without a class). "Level up again" moves it to the current one. */
  startLevel: number;
  /** The subclass decision was skipped for now: it stays open and is left out of the save. */
  skipSubclass?: boolean;
  /** The subclass answer of the class that had the level, kept while another class takes it, so undoing
   *  the new class gives that answer back. */
  heldSubclass?: { subclass?: PcOrigin; skipSubclass?: boolean };
};

/**
 * A fresh level-up. A build without a class takes its first level: the class maximum is preselected when
 * the stored maximum (`hp`) is still the creation default, keeping that maximum otherwise (design §9).
 */
export const initialLevelUp = (build: PcBuild, hp?: number): LevelUpState => ({
  classId: build.classes.length === 1 ? build.classes[0].id : undefined,
  answers: NO_ANSWERS,
  hitPoints: {
    method: build.classes.length > 0 ? "average" : hp === undefined || hp === DEFAULT_PLAYER_CHARACTER.hp ? "max" : "keep",
    value: "",
  },
  startLevel: pcTotalLevel(build),
});

const modifier = (score: number) => Math.floor((score - 10) / 2);
const noDetails = (): PcCatalogDetails => ({ options: new Map(), failed: new Set(), loading: false, refresh: () => {} });
const answered = (draft: ChoiceDraft | undefined) =>
  draft !== undefined && (draft.picks.length > 0 || draft.distribution !== undefined || Boolean(draft.text?.trim()));
const average = (faces: number) => Math.floor(faces / 2) + 1;
/** Lines named in "This adds"; the others are counted. */
const NAMED_LINES = new Set<string>(["feature", "pool", "spellSource", "classRules"]);

/**
 * What this level adds, in a few words: the features and other named lines new at this level, a count
 * of the rest, and the choices it asks. Held options re-read on a level-up add nothing and go unnamed.
 */
function levelAddsSummary(preview: AcquirePreview, choices: number): string | undefined {
  const added = preview.nodes.flatMap(node => node.lines.filter(line => line.state === "add" && line.ticked && !line.earlier));
  const named = [...new Set(added.filter(line => NAMED_LINES.has(line.line.kind)).map(line => line.line.label))];
  const others = added.filter(line => !NAMED_LINES.has(line.line.kind)).length;
  const parts = [
    ...named,
    ...(others > 0 ? [named.length > 0 ? `${others} more` : `${others} ${others === 1 ? "line" : "lines"}`] : []),
    ...(choices > 0 ? [`${choices} ${choices === 1 ? "choice" : "choices"}`] : []),
  ];
  return parts.length > 0 ? parts.join(", ") : undefined;
}

/** The build one level up, with what the state chose. */
export function levelledBuild(build: PcBuild, state: LevelUpState): PcBuild {
  if (state.newClass) {
    const { id, origin, hitDie } = state.newClass;
    const added: PcClass = { id, origin, level: 1, hitDie: hitDie ?? 8, ...(origin.catalogId === undefined ? { rules: {} } : {}) };
    // The first class is the starting class (a stale id on a build without classes is replaced).
    const startingClassId = build.classes.length === 0 ? id : build.startingClassId ?? build.classes[0].id;
    return { ...build, classes: [...build.classes, added], startingClassId };
  }
  return {
    ...build,
    classes: build.classes.map(entry => entry.id !== state.classId ? entry : {
      ...entry, level: entry.level + 1, ...(state.subclass && !entry.subclass ? { subclass: state.subclass } : {}),
    }),
  };
}

type LevelUpBodyProps = {
  state: LevelUpState;
  onState: (state: LevelUpState) => void;
  onDone: () => void;
  /** Drops the answers; the stop starts again. */
  onCancel: () => void;
  /** Why Confirm cannot be pressed now (another draft holds the build), shown beside it. */
  blocked?: string;
  /** Whether this stop's save is in flight, for the host's other save and its leave guard. */
  onPendingChange?: (pending: boolean) => void;
  /** Opens on the class picker (a character just created takes its first decision, design §9, J1). */
  startWithClassPicker?: boolean;
};

/**
 * One level for the character (design §2 step 7, §4.1): the class that gains it (or a new one), a subclass at
 * its entry level, what the class, its subclass and the character's other options add at the new level
 * with their choices, and the hit points. Confirming sends one build save with the level's record.
 */
export function LevelUpBody({ state, onState, onDone, onCancel, blocked, onPendingChange, startWithClassPicker }: LevelUpBodyProps) {
  const adapter = usePcSheetAdapter();
  const { sheet, context } = adapter;
  const catalog = usePcCatalogAdapter();
  const command = useCommand();
  const id = useId();
  const [picker, setPicker] = useState<"class" | "subclass" | null>(() =>
    startWithClassPicker && catalog && !state.newClass ? "class" : null);
  // At the wide layout a chooser is drawn in the workspace of its decision; otherwise it is the modal.
  const inPlace = useContext(BuildLayoutContext) === "wide";
  const focus = useDecisionFocus(picker === "class" ? "class" : undefined);
  const [refused, setRefused] = useState<{ lines: Record<string, string>; other: string[] }>({ lines: {}, other: [] });
  const [issues, setIssues] = useState<string[]>([]);
  const set = (patch: Partial<LevelUpState>) => onState({ ...state, ...patch });
  const blockedId = useId();
  useEffect(() => {
    onPendingChange?.(command.pending);
  }, [command.pending, onPendingChange]);
  useEffect(() => () => onPendingChange?.(false), [onPendingChange]);

  const previous = sheet.build;
  const level = characterLevelOf(previous);
  const total = pcTotalLevel(previous);
  // characterLevelOf says 1 for a build without classes too: only the total says this is the first level.
  const firstLevel = total === 0;
  const chosen = state.newClass ? undefined : previous.classes.find(entry => entry.id === state.classId);
  const ready = state.newClass !== undefined || chosen !== undefined;
  const next = ready ? levelledBuild(previous, state) : previous;
  const nextEntry = next.classes.find(entry => entry.id === (state.newClass?.id ?? state.classId));
  const items = ready ? changedAcquisitions(previous, next) : [];
  const { preview, refresh } = useAcquirePreview(catalog, { build: next, entity: sheet.entity, previous }, items, state.answers);
  // Earlier choices of a held class are judged over every class, species and background held (08-R1).
  const held = useAcquirePreview(catalog, { build: next, entity: sheet.entity }, ready ? heldItems(next).filter(item => item.featureId === undefined) : [], NO_ANSWERS).preview;
  const originAnswered = held.loading ? undefined
    : originChoicesAnswered(held.nodes.filter(node => node.depth === 0).map(heldOrigin), next);
  const lost = items.length > 0 ? lostRules(sheet.entity, previous, preview.build) : [];
  const kept = lost.filter(rule => state.answers.ticks[`keep:${rule.label}`]);

  // A subclass is offered once the class reaches the level its subclasses start at: the class says so
  // (a progression row that grants it, or its entry level); otherwise the lowest level among its subclasses.
  const parentId = chosen?.subclass === undefined ? chosen?.origin.catalogId : undefined;
  const classDetail = (catalog?.useDetails ?? noDetails)(parentId === undefined ? [] : [parentId]).options.get(parentId ?? -1);
  const declared = classDetail && subclassArrives(classDetail.references, classDetail.metadata.subclassEntryLevel);
  const subclasses = catalog?.useSearch({ kind: "subclass", parentId, limit: 100 }, { enabled: parentId !== undefined && declared === undefined });
  const lowestRow = subclasses?.data?.rows.reduce<number | undefined>((low, row) =>
    row.level === undefined ? low : Math.min(low ?? row.level, row.level), undefined);
  const subclassAt = declared ?? lowestRow;
  const offersSubclass = chosen !== undefined && chosen.subclass === undefined
    && (parentId === undefined || (subclassAt !== undefined && chosen.level + 1 >= subclassAt));
  const openChoices = preview.nodes.flatMap(node => node.choices.map(choice => ({ node, choice })));

  const faces = nextEntry?.hitDie;
  const conBefore = modifier(sheet.entity.abilityScores.con);
  const conAfter = modifier(preview.entity.abilityScores.con);
  // A first level sets the maximum: the class maximum (the Hit Die's faces), or the stored one kept.
  const keepMaximum = firstLevel && state.hitPoints.method === "keep";
  const hpMethod: NonNullable<PcLevelRecord["hp"]>["method"] | undefined = firstLevel ? (keepMaximum ? undefined : "max")
    : state.hitPoints.method === "max" || state.hitPoints.method === "keep" ? undefined : state.hitPoints.method;
  const rolled = hpMethod === "max" ? faces
    : hpMethod === "average" ? (faces ? average(faces) : undefined) : Number(state.hitPoints.value);
  const validRoll = hpMethod !== undefined && rolled !== undefined && Number.isInteger(rolled) && rolled >= 1 && (!faces || rolled <= faces);
  const gained = !firstLevel && validRoll ? Math.max(1, rolled + conAfter) + (conAfter - conBefore) * level : undefined;
  const newMaximum = firstLevel
    ? (validRoll ? Math.min(PLAYER_CHARACTER_LIMITS.hp[1], Math.max(1, rolled + conAfter)) : undefined)
    : gained !== undefined ? Math.min(PLAYER_CHARACTER_LIMITS.hp[1], sheet.entity.hp + gained) : undefined;
  const bound = isBound(context);
  const movedOn = total > state.startLevel;
  const newLevel = total + 1;
  const conText = `${conAfter >= 0 ? "+" : "−"} ${Math.abs(conAfter)} CON`;
  const maximumChanges = !bound && newMaximum !== undefined && !keepMaximum && newMaximum !== sheet.entity.hp;
  useStopEffects([
    { label: "Level", ...(firstLevel ? {} : { was: String(total) }), now: String(newLevel) },
    maximumChanges ? { label: "Max HP", was: String(sheet.entity.hp), now: String(newMaximum) } : { label: "Max HP", now: String(sheet.entity.hp) },
  ]);

  const submit = async () => {
    if (!ready || preview.loading || command.locked || blocked) return;
    const problems = [
      ...(preview.invalid ? ["Finish or clear the half-answered choices."] : []),
      ...(nextEntry && state.newClass && state.newClass.hitDie === undefined ? [`Choose a Hit Die for ${nextEntry.origin.name}.`] : []),
      // A first level without a Hit Die is already asked for one above.
      ...(!bound && !firstLevel && gained === undefined ? [faces ? `Enter hit points from 1 to ${faces}.` : "Enter the hit points gained."] : []),
    ];
    // The level as it was taken (design §3.1). Without hit points while an encounter controls them.
    const record: PcLevelRecord | undefined = nextEntry && {
      level: newLevel, classId: nextEntry.id,
      ...(!bound && validRoll && hpMethod ? { hp: { method: hpMethod, value: rolled } } : {}),
    };
    const change: PcBuildSave = {
      expectedRevision: sheet.revisions.build,
      build: { ...keepRules(next, kept), ...(record ? { levels: [...(previous.levels ?? []), record] } : {}) },
      ...(!bound && newMaximum !== undefined ? { entity: { hp: newMaximum } } : {}),
      ...(preview.requests.length > 0 ? { acquire: preview.requests } : {}),
    };
    const decoded = validatePcBuildSave(change);
    const invalid = decoded.ok ? validatePcBuild(change.build).map(issue => issue.message) : decoded.issues.map(issue => issue.message);
    setIssues([...problems, ...invalid]);
    setRefused({ lines: {}, other: [] });
    if (problems.length > 0 || invalid.length > 0 || !decoded.ok) return;
    const outcome = await command.submit(() => adapter.saveBuild(decoded.value), {
      describe: after => `${sheet.entity.name} is now level ${pcTotalLevel(after.build)}.`,
    });
    if (outcome?.kind === "ok") onDone();
    else if (outcome?.kind === "invalid" && outcome.issues.some(issue => issue.path.startsWith("acquire."))) {
      setRefused(refusedLines(preview, outcome.issues));
      refresh();
    }
  };

  /** Another class takes the level. The class that had it stays in the state with its subclass answer,
   *  so undoing the new class gives both back as they were. */
  const takeNewClass = (newClass: NonNullable<LevelUpState["newClass"]>) => set({
    newClass,
    subclass: undefined,
    skipSubclass: undefined,
    heldSubclass: state.newClass ? state.heldSubclass : { subclass: state.subclass, skipSubclass: state.skipSubclass },
  });
  const takeHeldClass = (classId: PcClassId) =>
    set({ classId, newClass: undefined, subclass: undefined, skipSubclass: undefined, heldSubclass: undefined });
  const undoNewClass = () => set({ newClass: undefined, heldSubclass: undefined, ...state.heldSubclass ?? { subclass: undefined, skipSubclass: undefined } });
  /**
   * A class the character has takes the level as its own radio does (undoing a new class gives the
   * held answers back); another one starts at 1. The chooser leaves held classes out; this covers a pick that
   * slips past it.
   */
  const pickClass = (option: PcCatalogOptionDetail) => {
    const held = previous.classes.find(entry => entry.origin.catalogId === option.id);
    if (!held) takeNewClass({ id: newLocalId("class") as PcClassId, origin: catalogOrigin(option), hitDie: option.metadata.hitDie?.faces });
    else if (state.newClass && held.id === state.classId) undoNewClass();
    else if ((state.newClass || held.id !== state.classId) && held.level < PC_LIMITS.level) takeHeldClass(held.id);
    closePicker();
  };
  /** Opens a chooser from its decision, which comes into focus. */
  const openPicker = (kind: "class" | "subclass") => {
    focus.set(kind);
    setPicker(kind);
  };
  /** Closes the chooser; drawn in place, it returns focus to its decision's row. */
  const closePicker = () => {
    if (picker && inPlace) focus.returnTo(picker);
    setPicker(null);
  };

  // Classes the character has are taken from their radios, so the chooser offers only other classes.
  const heldCatalogIds = new Set(previous.classes.flatMap(entry => entry.origin.catalogId ?? []));
  const chooser = (
    <PcOptionPicker
      isOpen={picker !== null}
      presentation={inPlace ? "inline" : "modal"}
      title={picker === "subclass" ? `Choose ${chosen?.origin.name ?? ""} subclass` : firstLevel ? "Choose a class" : "Take this level in another class"}
      filter={picker === "subclass" ? { kind: "subclass", parentId: chosen?.origin.catalogId } : { kind: "class" }}
      excludeIds={picker === "class" ? heldCatalogIds : undefined}
      onClose={closePicker}
      onPick={option => {
        if (picker === "subclass") {
          set({ subclass: catalogOrigin(option), skipSubclass: undefined });
          closePicker();
        } else pickClass(option);
      }}
      onCustom={name => {
        if (picker === "subclass") set({ subclass: { name }, skipSubclass: undefined });
        else takeNewClass({ id: newLocalId("class") as PcClassId, origin: { name } });
        closePicker();
      }}
    />
  );
  const inWorkspace = (kind: "class" | "subclass") => inPlace && picker === kind ? chooser : null;

  const classAnswer = state.newClass ? `${state.newClass.origin.name} 1${firstLevel ? "" : " (new class)"}`
    : chosen ? `${chosen.origin.name} ${chosen.level} → ${chosen.level + 1}` : "Not chosen yet";
  // A level goes to one class: the usual case is the class the character has. Another class is the
  // exception, so it is one quiet button in the panel; with one class it is the only change there is.
  const changeClass = () => {
    if (previous.classes.length === 1 && catalog) openPicker("class");
    else focus.set("class");
  };
  let classAction: ReactNode;
  if (firstLevel && !state.newClass && catalog) {
    classAction = <Button size="sm" variant="primary" onClick={() => openPicker("class")}>Choose a class…</Button>;
  } else if (!firstLevel && (catalog || previous.classes.length > 1)) {
    // With one class and no Compendium to take another from, the panel has nothing to change.
    classAction = <Button size="sm" variant="secondary" onClick={changeClass}>Change class…</Button>;
  }
  const decisions: StopDecision[] = [{
    key: "class",
    label: firstLevel ? "Class" : `Class for level ${newLevel}`,
    state: ready ? "done" : "open",
    answer: classAnswer,
    actions: classAction,
    workspace: (
      <>
        <fieldset className={styles.classes}>
          <legend className="visually-hidden">{firstLevel ? "Class" : `Class for level ${newLevel}`}</legend>
          {previous.classes.map(entry => (
            <label key={entry.id} className={styles.choice}>
              <input
                type="radio"
                name={`${id}-class`}
                checked={!state.newClass && state.classId === entry.id}
                disabled={entry.level >= PC_LIMITS.level}
                onChange={() => takeHeldClass(entry.id)}
              />
              <span>{entry.origin.name} {entry.level} → {entry.level + 1}</span>
            </label>
          ))}
          {state.newClass ? (
            <div className={styles.newClass}>
              <label className={styles.choice}>
                <input type="radio" name={`${id}-class`} checked readOnly />
                <span>{state.newClass.origin.name} 1{firstLevel ? "" : " (new class)"}</span>
              </label>
              {state.newClass.origin.catalogId === undefined || !state.newClass.hitDie ? (
                <label className={styles.inline}>
                  <span>Hit Die</span>
                  <select
                    value={state.newClass.hitDie ?? ""}
                    aria-invalid={state.newClass.hitDie === undefined || undefined}
                    onChange={event => set({ newClass: { ...state.newClass!, hitDie: Number(event.target.value) as PcClass["hitDie"] } })}
                  >
                    {state.newClass.hitDie === undefined && <option value="" disabled>Choose…</option>}
                    {PC_HIT_DICE.map(value => <option key={value} value={value}>d{value}</option>)}
                  </select>
                </label>
              ) : <span className={styles.muted}>Hit Die d{state.newClass.hitDie}</span>}
              <Button size="sm" variant="ghost" onClick={undoNewClass}>
                {firstLevel ? "Remove" : "Undo new class"}
              </Button>
            </div>
          ) : previous.classes.length === 0 && !picker && (
            <p className={styles.muted}>Choose the class this character starts in.</p>
          )}
        </fieldset>
        {!firstLevel && catalog && picker !== "class" && (
          <div className={styles.multiclass}>
            <Button size="sm" variant="ghost" onClick={() => openPicker("class")}>
              {state.newClass ? "Choose a different class…" : "Take this level in another class…"}
            </Button>
            {!state.newClass && <span className={styles.muted}>Multiclassing: the level starts a new class at 1.</span>}
          </div>
        )}
        {inWorkspace("class")}
      </>
    ),
  }];

  if (offersSubclass) decisions.push({
    key: "subclass",
    label: chosen ? `Subclass · arrives at ${chosen.origin.name} ${chosen.level + 1}` : "Subclass",
    state: state.subclass ? "done" : state.skipSubclass ? "skipped" : "open",
    answer: state.subclass?.name ?? (state.skipSubclass ? "Skipped for now" : "None chosen"),
    actions: (
      <>
        {catalog && <Button size="sm" variant="secondary" onClick={() => openPicker("subclass")}>{state.subclass ? "Change…" : "Choose…"}</Button>}
        {state.subclass && <Button size="sm" variant="ghost" onClick={() => set({ subclass: undefined })}>Clear</Button>}
        {!state.subclass && !state.skipSubclass && <Button size="sm" variant="ghost" onClick={() => set({ skipSubclass: true })}>Skip for now</Button>}
      </>
    ),
    workspace: inWorkspace("subclass") ?? (
      <p className={styles.muted}>
        {state.subclass ? `${state.subclass.name} is chosen; what it adds is under This adds.`
          : state.skipSubclass ? "The subclass stays open: choose it at a later level."
            : catalog ? "Choose a subclass, or skip it for now." : "The Compendium is not available here, so the subclass cannot be chosen."}
      </p>
    ),
  });

  const unanswered = openChoices.filter(({ node, choice }) => !answered(node.drafts[choice.key]) || node.errors[choice.key]).length;
  const adds = levelAddsSummary(preview, openChoices.length);
  if (ready) decisions.push({
    key: "adds",
    label: "This adds",
    state: unanswered > 0 ? "open" : "done",
    answer: preview.loading ? "Reading the Compendium…" : adds ?? "Nothing but the level",
    note: openChoices.length > 0 ? `${openChoices.length - unanswered} of ${openChoices.length} choices answered` : undefined,
    workspace: (
      <>
        {lost.map(rule => (
          <label key={rule.label} className={styles.lost}>
            <input
              type="checkbox"
              checked={state.answers.ticks[`keep:${rule.label}`] ?? false}
              onChange={event => set({ answers: { ...state.answers, ticks: { ...state.answers.ticks, [`keep:${rule.label}`]: event.target.checked } } })}
            />
            <span>
              {rule.label} came from the class's name and the Compendium's rules do not include it, so it goes.
              Tick to keep it as your own {rule.poolId ? "counter" : "setting"}.
            </span>
          </label>
        ))}
        {catalog
          ? <AcquirePlanList stage="level" preview={preview} originAnswered={originAnswered} answers={state.answers} onAnswers={answers => set({ answers })} refused={refused.lines} disabled={command.locked} />
          : <p className={styles.muted}>The Compendium is not available here, so nothing is added but the level.</p>}
        {openChoices.length > 0 && (
          <section className={styles.section} aria-label="Choices at this level">
            <h4 className={styles.heading}>Choices at this level</h4>
            <ul className={styles.decisions}>
              {openChoices.map(({ node, choice }) => {
                const draft = node.drafts[choice.key];
                const given = answered(draft);
                const [tone, word] = node.errors[choice.key] ? ["error", "Half answered"] : given ? ["done", "Answered"] : ["waiting", "Skipped for now"];
                return (
                  <li key={`${node.id}|${choice.key}`} className={styles.decision}>
                    <span className={styles.choiceName}>
                      {choice.label}
                      <span className={styles.choiceSource}>{node.option.name}</span>
                    </span>
                    <span className={styles.state} data-tone={tone}>{word}</span>
                    {given && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Skip ${choice.label} for now`}
                        onClick={() => set({ answers: { ...state.answers, choices: {
                          ...state.answers.choices, [node.id]: { ...state.answers.choices[node.id], [choice.key]: { picks: [], dirty: true } },
                        } } })}
                      >Skip for now</Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </>
    ),
  });

  let hpAnswer: ReactNode;
  if (bound) hpAnswer = "The encounter controls hit points";
  else if (keepMaximum) hpAnswer = `Max HP stays ${sheet.entity.hp}`;
  else if (newMaximum === undefined) hpAnswer = firstLevel ? "Once the class has a Hit Die" : "Enter the roll";
  else hpAnswer = `${firstLevel ? "" : `+${newMaximum - sheet.entity.hp} · `}Max HP ${sheet.entity.hp} → ${newMaximum}`;
  if (ready) decisions.push({
    key: "hp",
    label: "Hit points",
    state: bound || keepMaximum || newMaximum !== undefined ? "done" : "open",
    answer: hpAnswer,
    workspace: bound ? (
      <p className={styles.muted}>The encounter controls hit points. Change maximum HP on the encounter board.</p>
    ) : firstLevel ? (
      <>
        <div className={styles.hpRow}>
          <label className={styles.choice}>
            <input type="radio" name={`${id}-hp`} checked={!keepMaximum}
              onChange={() => set({ hitPoints: { method: "max", value: "" } })} />
            <span>Class maximum{faces ? ` (${Math.max(1, faces + conAfter)})` : ""}</span>
          </label>
          <label className={styles.choice}>
            <input type="radio" name={`${id}-hp`} checked={keepMaximum}
              onChange={() => set({ hitPoints: { method: "keep", value: "" } })} />
            <span>Keep the current maximum ({sheet.entity.hp})</span>
          </label>
        </div>
        <p className={styles.result} aria-live="polite">
          {keepMaximum ? `Maximum HP stays ${sheet.entity.hp}.`
            : newMaximum === undefined ? "Maximum HP is set once the class has a Hit Die."
              : `Maximum HP ${sheet.entity.hp} → ${newMaximum} (d${faces} maximum ${rolled} ${conText}).`}
        </p>
      </>
    ) : (
      <>
        <div className={styles.hpRow}>
          <label className={styles.choice}>
            <input type="radio" name={`${id}-hp`} checked={state.hitPoints.method === "average"}
              onChange={() => set({ hitPoints: { method: "average", value: "" } })} />
            <span>Average{faces ? ` (${average(faces)})` : ""}</span>
          </label>
          <label className={styles.choice}>
            <input type="radio" name={`${id}-hp`} checked={state.hitPoints.method !== "average"}
              onChange={() => set({ hitPoints: { method: "manual", value: state.hitPoints.value } })} />
            <span>Roll</span>
          </label>
          {state.hitPoints.method !== "average" && (
            <>
              <input
                className={styles.number}
                type="number"
                inputMode="numeric"
                min={1}
                max={faces}
                aria-label={faces ? `Hit points rolled on a d${faces}` : "Hit points rolled"}
                value={state.hitPoints.value}
                onChange={event => set({ hitPoints: { method: "manual", value: event.target.value } })}
              />
              {faces && (
                <Button size="sm" onClick={() => set({ hitPoints: {
                  method: "roll", value: String(adapter.rollDie?.(faces) ?? 1 + Math.floor(Math.random() * faces)),
                } })}>Roll d{faces}</Button>
              )}
            </>
          )}
        </div>
        <p className={styles.result} aria-live="polite">
          {gained === undefined ? "Maximum HP stays until the roll is entered."
            : `Maximum HP ${sheet.entity.hp} → ${newMaximum}`
              + ` (${rolled} ${conText}`
              + `${conAfter !== conBefore ? `, ${conAfter > conBefore ? "+" : "−"}${Math.abs(conAfter - conBefore) * level} for earlier levels` : ""}).`}
        </p>
      </>
    ),
  });

  return (
    <StopShell
      label={`Level ${newLevel}`}
      heading={`Level ${newLevel}`}
      headingNote={chosen ? `${chosen.origin.name} ${chosen.level} → ${chosen.level + 1}` : state.newClass ? `${state.newClass.origin.name} 1` : undefined}
      decisions={decisions}
      focus={focus}
      fallback="adds"
      onSubmit={() => void submit()}
      after={(
        <>
          {movedOn && (
            <div className={styles.warning} role="alert">
              <p>{sheet.entity.name} is already level {level}: the sheet changed since this opened, perhaps from this level-up.</p>
              <Button size="sm" onClick={() => set({ startLevel: total })}>Level up again</Button>
            </div>
          )}
          {refused.other.length > 0 && <ul className={styles.error} role="alert">{refused.other.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          {Object.keys(refused.lines).length > 0 && (
            <p className={styles.error} role="alert">The Compendium changed since this opened. Check the marked lines and try again.</p>
          )}
          {issues.length > 0 && <ul className={styles.error} role="alert">{issues.map((text, index) => <li key={index}>{text}</li>)}</ul>}
          <CommandNote command={command} />
        </>
      )}
      hint={blocked ?? "Saved as one change. A conflict keeps your answers."}
      hintId={blockedId}
      actions={(
        <>
          <Button variant="ghost" onClick={onCancel}>Clear answers</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!ready || movedOn || command.locked || preview.loading || blocked !== undefined}
            loading={command.pending}
            aria-describedby={blocked ? blockedId : undefined}
          >
            {`Confirm Level ${newLevel}`}
          </Button>
        </>
      )}
    >
      {!inPlace && chooser}
    </StopShell>
  );
}
