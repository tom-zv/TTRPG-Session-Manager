import { useContext, useEffect, useRef } from "react";
import { PC_LIMITS } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { NO_ANSWER_NOTICE } from "../../../../hooks/useGenericLiveEncounter.js";
import type { ReminderChoice, TurnReviewView } from "../useTurnReview.js";
import { ReminderPanel, ReminderRow } from "./ReminderParts.js";
import { SaveList } from "./SaveList.js";
import { outcomeOf } from "./saveOutcome.js";
import { EffectBoard } from "../../Shared/Effects/useEffectPicker.js";
import { reminderKey, timeText } from "./scheduleText.js";
import styles from "./Schedule.module.css";
import { useBoardHeld } from "../../Shared/BoardHold.js";
import { ToolClose } from "../../Shared/toolClose.js";

const counted = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;

/** What the next advance leaves behind, before the turn moves: the saves this turn still owes, then the reminders it
 * passes, in play order. Leaving it changes nothing. */
export function TurnReview({ review, next }: { review: TurnReviewView; next: string }) {
  const { saves, marks, reminders, choices, busy, board } = review;
  const held = useBoardHeld();
  const close = useContext(ToolClose) ?? review.close;
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Coming back from its reserves, the focus is already on the link.
    if (!back.current?.closest("[role=region]")?.contains(document.activeElement)) back.current?.focus({ preventScroll: true });
  }, []);
  const advance = useRef<HTMLButtonElement>(null);
  const wasBusy = useRef(busy);
  useEffect(() => {
    // A request that did not go through gives its button back, and the keyboard with it.
    if (wasBusy.current && !busy && document.activeElement === document.body) (advance.current?.disabled ? back : advance).current?.focus({ preventScroll: true });
    wasBusy.current = busy;
  }, [busy]);
  const pick = (key: string, choice: ReminderChoice) => review.choose(key, choices[key] === choice ? undefined : choice);
  const outcome = outcomeOf(useContext(EffectBoard), saves, marks.answers, board.settings.automation.concentrationLoss !== false, board);
  const { resolutions, later: put, open, invalid, gone } = outcome;
  const settled = resolutions.length, later = [...put, ...open].filter(({ key }) => !gone.has(key)).length;
  const waiting = reminders.filter(item => choices[reminderKey(item)] !== "done").length;
  const tooMany = settled > PC_LIMITS.entries;
  const alone = !saves.length && reminders.length === 1;
  const total = saves.length + reminders.length;
  const summary = [saves.length > 0 && later > 0 && counted(later, "save"),
    waiting > 0 && (saves.length ? counted(waiting, "reminder") : String(waiting))].filter(Boolean).join(" + ");
  const blocked = busy || held || tooMany || invalid;
  const verb = !settled && !later ? "Advance" : [settled > 0 && (later ? `Resolve ${settled}` : "Resolve"), later > 0 && `${settled ? "defer" : "Defer"} ${later}`].filter(Boolean).join(", ") + " & advance";
  return <ReminderPanel title={`Before advancing${!saves.length && total > 1 ? ` · ${total}` : ""}`} rows={total > 2 ? "close" : undefined} saves={saves.length > 0} foot={<>
    <button ref={back} type="button" className={`${styles.link} ${styles.spacer}`} onClick={close}>Back</button>
    {alone ? <>
      <button type="button" className={styles.secondary} disabled={blocked} onClick={() => review.submit("later")}>Later &amp; advance</button>
      <button type="button" className={styles.primary} disabled={blocked} onClick={() => review.submit("done")}>Done &amp; advance</button>
    </> : <>
      <small aria-live="polite">{!total ? "Nothing left to review" : summary ? `${summary} to Pending` : saves.length ? "Nothing to defer" : "All marked done"}</small>
      <button type="button" className={styles.primary} disabled={blocked} onClick={() => review.submit()} ref={advance}>{verb} to {next}</button>
    </>}
  </>}>
    {review.problem && <div className={styles.changed} role="alert">{review.problem === "unanswered"
      ? `${NO_ANSWER_NOTICE} The turn has not moved.` : `Not advanced. ${review.kept ? "Your choices are still here" : "Not every answer fits the board any more"}. Check the turn, then advance again.`}</div>}
    {review.changes.length > 0 && <div className={styles.changed} role="status">{review.changes.map(line => <p key={line}>{line}</p>)}</div>}
    {tooMany && <p role="alert" className={styles.warn}>Choose at most {PC_LIMITS.entries} saves.</p>}
    <SaveList rows={saves} marks={marks} outcome={outcome} />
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
