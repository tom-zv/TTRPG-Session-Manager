import { FiBell, FiCheck, FiX } from "react-icons/fi";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { pendingReminders, scheduleOf } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { turnLabel } from "../../Shared/turnText.js";
import type { ReminderNotice } from "../useReminderNotice.js";
import { placeText } from "./scheduleText.js";
import styles from "./Schedule.module.css";

/** The GM's notice over the bar, after a turn that passed a reminder has begun. */
export function ReminderCue({ encounter, notice, open, dismiss }: {
  encounter: DnD5eEncounter; notice: ReminderNotice; open: () => void; dismiss: () => void;
}) {
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const recorded = new Set(scheduleOf(board).due.map(item => item.id));
  const waitingIds = new Set(pendingReminders(scheduleOf(board)).map(item => item.id));
  const due = notice.due.filter(item => recorded.has(item.id));
  const waiting = due.filter(item => waitingIds.has(item.id));
  const settled = notice.due.filter(item => item.settled);
  // Its turn was undone, or everything it announced has been dealt with since.
  if (!due.length || (!waiting.length && settled.length < notice.due.length)) return null;
  const name = (slot: TurnSlot) => turnLabel(board.roster.groups, encounter.entities, slot.id, slot.memberIds);
  const active = currentSlot(board);
  const acting = active && `${name(active)} ${active.memberIds.length > 1 ? "are" : "is"} acting`;
  const title = notice.how === "started" ? "Round 1 started"
    : [notice.how === "ended" && notice.outgoing && `${name(notice.outgoing)} ended their turn`, notice.how === "away" && "While you were away", acting].filter(Boolean).join(" · ");
  const [one] = due;
  const text = !waiting.length
    ? settled.length === 1 ? settled[0].repeat ? `Done for round ${settled[0].round} · Returns next round.` : "Reminder acknowledged." : `${settled.length} reminders acknowledged.`
    : waiting.length === 1 && due.length === 1 && notice.how !== "own" ? `${placeText(one)} · ${one.text}`
      : [settled.length > 0 && `${settled.length} done`, `${waiting.length} in Pending`].filter(Boolean).join(" · ");
  return <div className={styles.cue} data-settled={!waiting.length || undefined}>
    {waiting.length ? <FiBell aria-hidden="true" /> : <FiCheck aria-hidden="true" />}
    <div className={styles.message}><strong>{title}</strong><small>{text}</small></div>
    {waiting.length > 0 && <button type="button" className={styles.review} onClick={open}>Review</button>}
    <button type="button" aria-label="Close notification" onClick={dismiss}><FiX aria-hidden="true" /></button>
  </div>;
}
