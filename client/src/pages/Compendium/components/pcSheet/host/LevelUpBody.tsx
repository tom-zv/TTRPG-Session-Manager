import { useId, useState } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcBuildSave, PcClass, PcClassId, PcOrigin, PcSheet } from "shared/DTO/pcSheets/types.js";
import { PC_HIT_DICE } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { PC_LIMITS, validatePcBuild } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { validatePcBuildSave } from "shared/domain/encounters/dnd5e/pcSheetValidation.js";
import { PLAYER_CHARACTER_LIMITS } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { Button } from "src/components/Button/Button.js";
import { isBound, usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import {
  changedAcquisitions, characterLevelOf, keepRules, lostRules, NO_ANSWERS, refusedLines, type AcquireAnswers,
} from "../features/acquireDraft.js";
import { AcquirePlanList } from "../features/AcquirePlanList.js";
import { catalogOrigin, newLocalId } from "../features/buildChanges.js";
import { PcOptionPicker } from "../features/PcOptionPicker.js";
import { useAcquirePreview } from "../features/useAcquirePreview.js";
import { useCommand } from "../useCommand.js";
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
  /** Hit points gained before Constitution: typed, rolled or the average. */
  hitPoints: { method: "average" | "roll" | "manual"; value: string };
  /** The character level the level-up started from. */
  startLevel: number;
  /** The player confirmed levelling again after the sheet moved past `startLevel`. */
  again?: boolean;
};

export const initialLevelUp = (build: PcBuild): LevelUpState => ({
  classId: build.classes.length === 1 ? build.classes[0].id : undefined,
  answers: NO_ANSWERS,
  hitPoints: { method: "average", value: "" },
  startLevel: characterLevelOf(build),
});

const modifier = (score: number) => Math.floor((score - 10) / 2);
const average = (faces: number) => Math.floor(faces / 2) + 1;

/** The build one level up, with what the state chose. */
export function levelledBuild(build: PcBuild, state: LevelUpState): PcBuild {
  if (state.newClass) {
    const { id, origin, hitDie } = state.newClass;
    const added: PcClass = { id, origin, level: 1, hitDie: hitDie ?? 8, ...(origin.catalogId === undefined ? { rules: {} } : {}) };
    return { ...build, classes: [...build.classes, added], startingClassId: build.startingClassId ?? build.classes[0]?.id ?? id };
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
  onCancel: () => void;
};

/**
 * One level for the character (design §2 step 7): the class that gains it (or a new one), a subclass at
 * its entry level, what the class, its subclass and the character's other options add at the new level
 * with their choices, and the hit points. Confirming sends one build save. Not tied to a dialog.
 */
export function LevelUpBody({ state, onState, onDone, onCancel }: LevelUpBodyProps) {
  const adapter = usePcSheetAdapter();
  const { sheet, context } = adapter;
  const catalog = usePcCatalogAdapter();
  const command = useCommand();
  const id = useId();
  const [picker, setPicker] = useState<"class" | "subclass" | null>(null);
  const [refused, setRefused] = useState<{ lines: Record<string, string>; other: string[] }>({ lines: {}, other: [] });
  const [issues, setIssues] = useState<string[]>([]);
  const set = (patch: Partial<LevelUpState>) => onState({ ...state, ...patch });

  const previous = sheet.build;
  const level = characterLevelOf(previous);
  const chosen = state.newClass ? undefined : previous.classes.find(entry => entry.id === state.classId);
  const ready = state.newClass !== undefined || chosen !== undefined;
  const next = ready ? levelledBuild(previous, state) : previous;
  const nextEntry = next.classes.find(entry => entry.id === (state.newClass?.id ?? state.classId));
  const items = ready ? changedAcquisitions(previous, next) : [];
  const { preview, refresh } = useAcquirePreview(catalog, { build: next, entity: sheet.entity, previous }, items, state.answers);
  const lost = items.length > 0 ? lostRules(sheet.entity, previous, preview.build) : [];
  const kept = lost.filter(rule => state.answers.ticks[`keep:${rule.label}`]);

  // A subclass is offered once the class reaches the level its subclasses start at.
  const parentId = chosen?.subclass === undefined ? chosen?.origin.catalogId : undefined;
  const subclasses = catalog?.useSearch({ kind: "subclass", parentId, limit: 100 }, { enabled: parentId !== undefined });
  const subclassLevel = subclasses?.data?.rows.reduce<number | undefined>((low, row) =>
    row.level === undefined ? low : Math.min(low ?? row.level, row.level), undefined);
  const offersSubclass = chosen !== undefined && chosen.subclass === undefined
    && (parentId === undefined || (subclassLevel !== undefined && chosen.level + 1 >= subclassLevel));

  const faces = nextEntry?.hitDie;
  const conBefore = modifier(sheet.entity.abilityScores.con);
  const conAfter = modifier(preview.entity.abilityScores.con);
  const rolled = state.hitPoints.method === "average" ? (faces ? average(faces) : undefined) : Number(state.hitPoints.value);
  const validRoll = rolled !== undefined && Number.isInteger(rolled) && rolled >= 1 && (!faces || rolled <= faces);
  const gained = validRoll ? Math.max(1, rolled + conAfter) + (conAfter - conBefore) * level : undefined;
  const bound = isBound(context);
  const movedOn = level > state.startLevel && !state.again;

  const submit = async () => {
    if (!ready || preview.loading || command.locked) return;
    const problems = [
      ...(preview.invalid ? ["Finish or clear the half-answered choices."] : []),
      ...(nextEntry && state.newClass && state.newClass.hitDie === undefined ? [`Choose a Hit Die for ${nextEntry.origin.name}.`] : []),
      ...(!bound && gained === undefined ? [faces ? `Enter hit points from 1 to ${faces}.` : "Enter the hit points gained."] : []),
    ];
    const change: PcBuildSave = {
      expectedRevision: sheet.revisions.build,
      build: keepRules(next, kept),
      ...(!bound && gained !== undefined ? { entity: { hp: Math.min(PLAYER_CHARACTER_LIMITS.hp[1], sheet.entity.hp + gained) } } : {}),
      ...(preview.requests.length > 0 ? { acquire: preview.requests } : {}),
    };
    const decoded = validatePcBuildSave(change);
    const invalid = decoded.ok ? validatePcBuild(change.build).map(issue => issue.message) : decoded.issues.map(issue => issue.message);
    setIssues([...problems, ...invalid]);
    setRefused({ lines: {}, other: [] });
    if (problems.length > 0 || invalid.length > 0 || !decoded.ok) return;
    const outcome = await command.submit(() => adapter.saveBuild(decoded.value), {
      describe: after => `${sheet.entity.name} is now level ${characterLevelOf(after.build)}.`,
    });
    if (outcome?.kind === "ok") onDone();
    else if (outcome?.kind === "invalid" && outcome.issues.some(issue => issue.path.startsWith("acquire."))) {
      setRefused(refusedLines(preview, outcome.issues));
      refresh();
    }
  };

  const pickClass = (option: PcCatalogOptionDetail) => {
    set({ newClass: { id: newLocalId("class") as PcClassId, origin: catalogOrigin(option), hitDie: option.metadata.hitDie?.faces }, classId: undefined, subclass: undefined });
    setPicker(null);
  };

  return (
    <form
      noValidate
      className={styles.body}
      aria-label="Level up"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      <fieldset className={styles.classes}>
        <legend className={styles.heading}>Class gaining the level</legend>
        {previous.classes.map(entry => (
          <label key={entry.id} className={styles.choice}>
            <input
              type="radio"
              name={`${id}-class`}
              checked={!state.newClass && state.classId === entry.id}
              disabled={entry.level >= PC_LIMITS.level}
              onChange={() => set({ classId: entry.id, newClass: undefined, subclass: undefined })}
            />
            <span>{entry.origin.name} {entry.level} → {entry.level + 1}</span>
          </label>
        ))}
        {state.newClass ? (
          <div className={styles.newClass}>
            <label className={styles.choice}>
              <input type="radio" name={`${id}-class`} checked readOnly />
              <span>{state.newClass.origin.name} 1 (new class)</span>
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
            <Button size="sm" variant="ghost" onClick={() => set({ newClass: undefined })}>Remove</Button>
          </div>
        ) : catalog && (
          <Button size="sm" variant="secondary" onClick={() => setPicker("class")}>Add a class…</Button>
        )}
      </fieldset>

      {offersSubclass && (
        <div className={styles.subclass}>
          <span className={styles.heading}>Subclass</span>
          <span>{state.subclass?.name ?? "None chosen"}</span>
          {catalog && <Button size="sm" variant="secondary" onClick={() => setPicker("subclass")}>{state.subclass ? "Change…" : "Choose…"}</Button>}
          {state.subclass && <Button size="sm" variant="ghost" onClick={() => set({ subclass: undefined })}>Clear</Button>}
        </div>
      )}

      {ready && (
        <section className={styles.section} aria-label="This adds">
          <h3 className={styles.heading}>This adds</h3>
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
            ? <AcquirePlanList preview={preview} answers={state.answers} onAnswers={answers => set({ answers })} refused={refused.lines} disabled={command.locked} />
            : <p className={styles.muted}>The Compendium is not available here, so nothing is added but the level.</p>}
        </section>
      )}

      {ready && (
        <section className={styles.section} aria-label="Hit points">
          <h3 className={styles.heading}>Hit points</h3>
          {bound ? (
            <p className={styles.muted}>The encounter controls hit points. Change maximum HP on the encounter board.</p>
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
              <p className={styles.muted} aria-live="polite">
                {gained === undefined ? "Maximum HP stays until the roll is entered."
                  : `Maximum HP ${sheet.entity.hp} → ${Math.min(PLAYER_CHARACTER_LIMITS.hp[1], sheet.entity.hp + gained)}`
                    + ` (${rolled} ${conAfter >= 0 ? "+" : "−"} ${Math.abs(conAfter)} CON`
                    + `${conAfter !== conBefore ? `, ${conAfter > conBefore ? "+" : "−"}${Math.abs(conAfter - conBefore) * level} for earlier levels` : ""}).`}
              </p>
            </>
          )}
        </section>
      )}

      {movedOn && (
        <div className={styles.warning} role="alert">
          <p>{sheet.entity.name} is already level {level}: the sheet changed since this opened, perhaps from this level-up.</p>
          <Button size="sm" onClick={() => set({ again: true, startLevel: level })}>Level up again</Button>
        </div>
      )}
      {refused.other.length > 0 && <ul className={styles.error} role="alert">{refused.other.map((text, index) => <li key={index}>{text}</li>)}</ul>}
      {Object.keys(refused.lines).length > 0 && (
        <p className={styles.error} role="alert">The Compendium changed since this opened. Check the marked lines and try again.</p>
      )}
      {issues.length > 0 && <ul className={styles.error} role="alert">{issues.map((text, index) => <li key={index}>{text}</li>)}</ul>}
      <CommandNote command={command} />
      <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={!ready || movedOn || command.locked || preview.loading} loading={command.pending}>
          {nextEntry ? `Level up to ${nextEntry.origin.name} ${nextEntry.level}` : "Level up"}
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>

      <PcOptionPicker
        isOpen={picker !== null}
        title={picker === "subclass" ? `Choose ${chosen?.origin.name ?? ""} subclass` : "Add a class"}
        filter={picker === "subclass" ? { kind: "subclass", parentId: chosen?.origin.catalogId } : { kind: "class" }}
        onClose={() => setPicker(null)}
        onPick={option => {
          if (picker === "subclass") {
            set({ subclass: catalogOrigin(option) });
            setPicker(null);
          } else pickClass(option);
        }}
        onCustom={name => {
          if (picker === "subclass") set({ subclass: { name } });
          else set({ newClass: { id: newLocalId("class") as PcClassId, origin: { name } }, classId: undefined, subclass: undefined });
          setPicker(null);
        }}
      />
    </form>
  );
}

/** Whether the sheet can offer a level-up: the viewer edits builds, and a class can still go up. */
export const canLevelUp = (sheet: PcSheet) =>
  sheet.context.capabilities.editBuild && sheet.build.classes.length > 0 && characterLevelOf(sheet.build) < PC_LIMITS.level;
