import { useEffect, useRef } from "react";
import { FiShield } from "react-icons/fi";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import type { ReviewChoice, TurnReviewView } from "../useTurnReview.js";
import { ReminderPanel, ReminderRow } from "./ReminderParts.js";
import { groupChecks, type SaveRow } from "./SaveGrid.js";
import { reminderKey, timeText } from "./scheduleText.js";
import styles from "./Schedule.module.css";
import { useBoardHeld } from "../../Shared/BoardHold.js";

const SAVE_CHOICES = [["success", "Pass"], ["failure", "Fail"], ["dismiss", "Dismiss"], ["later", "Later"]] as const;
const isSettled = (choice: ReviewChoice | undefined) => choice !== undefined && choice !== "later";
const counted = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;

/** What the next advance leaves behind, before the turn moves: the saves this turn still owes, then the reminders it
 * passes, in play order. Leaving it changes nothing. */
export function TurnReview({ review, next }: { review: TurnReviewView; next: string }) {
  const { saves, reminders, choices, busy, board } = review;
  const held = useBoardHeld();
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Coming back from its reserves, the focus is already on the link.
    if (!back.current?.closest("[role=region]")?.contains(document.activeElement)) back.current?.focus({ preventScroll: true });
  }, []);
  const pick = (key: string, choice: ReviewChoice) => review.choose([key], choices[key] === choice ? undefined : choice);
  const later = saves.filter(row => !isSettled(choices[row.identity])).length;
  const waiting = reminders.filter(item => !isSettled(choices[reminderKey(item)])).length;
  const settled = saves.length - later;
  const tooMany = settled > PC_LIMITS.entries;
  const alone = !saves.length && reminders.length === 1;
  const total = saves.length + reminders.length;
  const summary = [saves.length > 0 && later > 0 && counted(later, "save"),
    waiting > 0 && (saves.length ? counted(waiting, "reminder") : String(waiting))].filter(Boolean).join(" + ");
  const blocked = busy || held || tooMany;
  return <ReminderPanel title={`Before advancing${!saves.length && total > 1 ? ` · ${total}` : ""}`} rows={total > 2 ? "close" : undefined} foot={<>
    <button ref={back} type="button" className={`${styles.link} ${styles.spacer}`} onClick={review.close}>Back</button>
    {alone ? <>
      <button type="button" className={styles.secondary} disabled={blocked} onClick={() => review.submit("later")}>Later &amp; advance</button>
      <button type="button" className={styles.primary} disabled={blocked} onClick={() => review.submit("done")}>Done &amp; advance</button>
    </> : <>
      <small aria-live="polite">{!total ? "Nothing left to review" : summary ? `${summary} to Pending` : saves.length ? "Nothing to defer" : "All marked done"}</small>
      <button type="button" className={styles.primary} disabled={blocked} onClick={() => review.submit()}>Advance to {next}</button>
    </>}
  </>}>
    {review.problem && <div className={styles.changed} role="alert">{review.problem === "unanswered"
      ? `${NO_ANSWER_NOTICE} The turn has not moved.` : "Not advanced. Your choices are still here. Check the turn, then advance again."}</div>}
    {review.changes.length > 0 && <div className={styles.changed} role="status">{review.changes.map(line => <p key={line}>{line}</p>)}</div>}
    {tooMany && <p role="alert" className={styles.warn}>Choose at most {PC_LIMITS.entries} saves.</p>}
    {[...groupChecks(saves)].map(([key, rows]) => <div key={key} className={styles.event} data-save-group>
      {rows.length > 1 && <GroupChoice rows={rows} busy={busy} choose={review.choose} />}
      {rows.map(row => <SaveLine key={row.identity} row={row}>
        <div className={styles.pick}>
          {SAVE_CHOICES.map(([choice, label]) => <button key={choice} type="button" disabled={busy}
            aria-pressed={choices[row.identity] === choice} onClick={() => pick(row.identity, choice)}>{label}</button>)}
        </div>
      </SaveLine>)}
    </div>)}
    {reminders.map(item => {
      const id = reminderKey(item);
      return <ReminderRow key={id} item={item} board={board} link={id} note={alone && `Before ${next} takes the next turn`}>
        {!alone && <div className={styles.pick} role="group" aria-label={`${timeText(item.round, item)} · ${item.text}`}>
          {(["done", "later"] as const).map(choice => <button key={choice} type="button" data-choice={choice} disabled={busy}
            aria-pressed={choices[id] === choice} onClick={() => pick(id, choice)}>{choice === "done" ? "Done" : "Later"}</button>)}
        </div>}
      </ReminderRow>;
    })}
  </ReminderPanel>;
}

function GroupChoice({ rows, busy, choose }: { rows: SaveRow[]; busy: boolean; choose: TurnReviewView["choose"] }) {
  const all = rows.map(row => row.identity);
  return <div className={styles.group}><span>{rows.length} saves · {rows[0].rule}</span>
    <div className={styles.pick} role="group" aria-label={`All ${rows.length} saves`}>
      <button type="button" disabled={busy} onClick={() => choose(all, "success")}>All pass</button>
      <button type="button" disabled={busy} onClick={() => choose(all, "failure")}>All fail</button>
      <button type="button" disabled={busy} onClick={() => choose(all)}>Clear</button>
    </div>
  </div>;
}

/** One save of the turn that ends, or one that waits. */
export function SaveLine({ row, children }: { row: SaveRow; children?: React.ReactNode }) {
  const { prompt, projected } = row;
  return <div className={`${styles.saveLine} ${styles.save}`} role="group" aria-label={row.label}>
    <span className={styles.bell}><FiShield aria-hidden="true" /></span>
    <div className={styles.copy}>
      <div className={styles.when}>{projected ? "End of turn" : prompt.status === "deferred" ? "Deferred" : "Due now"}</div>
      <p>{row.label}{row.modifier && <strong> {row.modifier}</strong>}</p>
      <div className={styles.dest}>{row.rule}</div>
    </div>
    {children}
  </div>;
}
