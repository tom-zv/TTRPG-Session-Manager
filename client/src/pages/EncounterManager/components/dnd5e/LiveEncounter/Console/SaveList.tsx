import { useContext, useLayoutEffect, useState, useRef, type ReactNode } from "react";
import type { RollMode } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { RollSwitch } from "../../Shared/UseAction/RollSwitch.js";
import { rollChoice, rollD20, saveDice } from "../../Shared/UseAction/saves.js";
import { hitCallText } from "src/pages/Compendium/components/ArmorCard/HitCard.js";
import { FiShield } from "react-icons/fi";
import { EffectBoard } from "../../Shared/Effects/useEffectPicker.js";
import { once } from "../../Shared/PlayerActions/PlayerDraftParts.js";
import type { SaveMarks } from "../useTurnReview.js";
import { answerFor, blanksOf, filledIn, isInvalid, OUTCOMES, rollable, rollTotal, type SaveOutcome } from "./saveAnswers.js";
import { cascadeOf, lineFor, type SavesOutcome } from "./saveOutcome.js";
import { groupChecks, type SaveRow } from "./saveRows.js";
import styles from "./Schedule.module.css";

const CHOICES: SaveOutcome[] = ["success", "failure", "later", "dismiss"];

/** Saves the GM answers in place. The turn review and Pending both list them this way, over the same answers. */
export function SaveList({ rows, marks, outcome }: { rows: SaveRow[]; marks: SaveMarks; outcome: SavesOutcome }) {
  const board = useContext(EffectBoard);
  const { answers, busy } = marks;
  return <>{[...groupChecks(rows)].map(([key, group]) => {
    const cascade = cascadeOf(board, group, answers, outcome);
    // A key held down is one press, also where it lands on another control.
    return <div key={key} className={styles.event} data-save-group onKeyDown={event => { if (event.key === "Enter" && event.repeat) event.preventDefault(); }}>
      {group.length > 1 && <GroupBar rows={group} marks={marks} />}
      {group.map(row => {
        const given = answerFor(answers, row), off = outcome.canceled.has(row.key), gone = outcome.gone.has(row.key);
        const choice = row.reasons && rollChoice(row.reasons, given?.mode);
        const reroll = given?.roll && choice?.keep !== rollChoice(row.reasons ?? {}, given.rolledWith).keep;
        const note = [lineFor(board, row, answers, outcome), !off && !gone && choice?.text, !off && !gone && row.guidance,
          given?.detail, reroll && "Roll mode changed. Roll again to use it."].filter(Boolean).join(" · ");
        return <SaveLine key={row.key} row={row} inactive={off} changed={given?.changed} note={note} bad={!off && isInvalid(given)}>
          <div className={styles.controls}>
            {choice && <RollSwitch label={row.label} disabled={busy || off} mode={given?.mode} change={mode => marks.mode(row, mode)} />}
            {rollable(row) && <Die key={row.signature} row={row} keep={choice?.keep} marks={marks} disabled={busy || off} />}
            <div className={styles.pick}>
              {CHOICES.map(choice => (choice !== "later" || row.prompt.status === "due") &&
                <button key={choice} type="button" data-choice={choice} disabled={busy || off} aria-pressed={!off && given?.outcome === choice}
                  onClick={once(() => marks.choose([row], given?.outcome === choice ? undefined : choice))}>{OUTCOMES[choice]}</button>)}
            </div>
          </div>
        </SaveLine>;
      })}
      {cascade && <p role="status" className={styles.cascade}>{cascade}</p>}
    </div>;
  })}</>;
}

function GroupBar({ rows, marks }: { rows: SaveRow[]; marks: SaveMarks }) {
  const [{ prompt, what, check }] = rows;
  const bar = useRef<HTMLDivElement>(null);
  const goal = useRef<"fill" | "clear">(undefined);
  // Filling leaves nothing to fill, and clearing takes its own button away: the keyboard goes on with the other one.
  useLayoutEffect(() => {
    if (!goal.current) return;
    bar.current?.querySelector<HTMLElement>(`[data-mass="${goal.current}"]`)?.focus({ preventScroll: true });
    goal.current = undefined;
  });
  if (prompt.reason === "concentration") return <div className={styles.group}><b>{rows[0].who} · {what}</b><small>{rows.length} checks</small></div>;
  const blanks = blanksOf(marks.answers, rows), filled = filledIn(marks.answers, rows);
  return <div ref={bar} className={styles.group}><b>{what}</b><small>{rows.every(row => row.check === check) ? check : `${prompt.save.ability.toUpperCase()} ${prompt.save.dc === null ? "" : `DC ${prompt.save.dc}`}`}</small>
    <div className={styles.mass} role="group" aria-label={`All ${rows.length} saves`}>
      {filled.length > 0 && <button type="button" className={styles.link} data-mass="clear" disabled={marks.busy}
        onClick={once(() => { goal.current = "fill"; marks.unfill(rows); })}>Clear filled results</button>}
      <button type="button" className={styles.fill} data-mass="fill" disabled={marks.busy || !blanks.length}
        onClick={once(() => { goal.current = "clear"; marks.fill(rows); })}>Fail remaining ({blanks.length})</button>
    </div>
  </div>;
}

function Die({ row, keep, marks, disabled }: { row: SaveRow; keep?: RollMode; marks: SaveMarks; disabled: boolean }) {
  const given = answerFor(marks.answers, row), total = rollTotal(row, given?.roll);
  const [ticked, setTicked] = useState<string[]>([]);
  const { dice, card } = row, label = row.final ? "Total" : "d20";
  return <>
    {dice && card && card.calls.map(call => call.amount !== undefined && <label key={call.key}>
      <input type="checkbox" disabled={disabled} checked={ticked.includes(call.key)} onChange={event => setTicked(event.target.checked
        ? [...ticked, call.key] : ticked.filter(key => key !== call.key))} />{hitCallText(call, "to save")}</label>)}
    {dice && card && <button type="button" disabled={disabled} onClick={once(() => {
      const result = rollD20(saveDice(card, ticked, keep));
      marks.roll(row, String(row.final ? result.total : result.natural), result.text);
    })}>Roll</button>}
    <div className={styles.die}>
    <input type="text" inputMode={row.final ? "text" : "numeric"} autoComplete="off" maxLength={row.final ? undefined : 2} placeholder={label} data-roll aria-label={`${label} for ${row.label}`}
      aria-invalid={isInvalid(given) || undefined} disabled={disabled} value={given?.roll ?? ""} onChange={event => marks.roll(row, event.target.value)}
      onKeyDown={event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (event.repeat) return;
        const fields = [...event.currentTarget.closest("[data-rows], [role=region]")?.querySelectorAll<HTMLInputElement>("[data-roll]:enabled") ?? []];
        const next = fields[fields.indexOf(event.currentTarget) + 1];
        next?.focus();
        next?.select();
      }} />
    <output>{total !== undefined && `= ${total}`}</output>
    </div>
  </>;
}

/** One save of the turn that ends, or one that waits. */
export function SaveLine({ row, note, bad, changed, inactive, children }: {
  row: SaveRow; note: string; bad?: boolean; changed?: boolean; inactive?: boolean; children?: ReactNode;
}) {
  const { prompt, who, when, round, what, check, apart } = row;
  return <div className={`${styles.saveLine} ${styles.save}`} role="group" aria-label={row.label} data-save={row.key} data-inactive={inactive || undefined} tabIndex={-1}>
    <span className={styles.bell}><FiShield aria-hidden="true" /></span>
    <div className={styles.copy}>
      <div className={styles.when}>{who} · {when}{round !== undefined && <small>Round {round}</small>}
        {prompt.status === "deferred" && <small>Deferred</small>}{changed && <span className={styles.changedMark}>Changed</span>}</div>
      <p>{what} · {check}{apart && <small> · {apart}</small>}</p>
      <div className={styles.dest} data-bad={bad || undefined}>{changed ? `This check changed, so its answer was cleared. ${note}` : note}</div>
    </div>
    {children}
  </div>;
}
