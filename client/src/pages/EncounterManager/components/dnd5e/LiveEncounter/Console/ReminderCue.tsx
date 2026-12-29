import { useState, type ReactNode } from "react";
import { FiBell, FiCheck, FiInfo, FiShield, FiX } from "react-icons/fi";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { pendingReminders, scheduleOf } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { TurnSlot } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { turnLabel } from "../../Shared/turnText.js";
import type { ReminderNotice } from "../useReminderNotice.js";
import type { SaveRow } from "./saveRows.js";
import { placeText } from "./scheduleText.js";
import styles from "./Schedule.module.css";

/** The GM's one notice over the bar: answers that came too late, checks that came up, and the reminders a turn passed. */
export function ReminderCue({ encounter, notice, checks, moved, actions = [], open, dismiss }: {
  encounter: DnD5eEncounter; notice?: ReminderNotice; checks: SaveRow[]; moved?: string; open: () => void; dismiss: () => void;
  /** Actions still waiting whose turn has moved on. */
  actions?: string[];
}) {
  const [seen, setSeen] = useState<string[]>([]);
  const waiting = actions.filter(useId => !seen.includes(useId)).length;
  const reminder = notice && reminderLine(encounter, notice);
  if (!reminder && !checks.length && !moved && !waiting) return null;
  const settled = reminder?.settled && !checks.length && !moved && !waiting;
  return <div className={styles.cue} data-settled={settled || undefined}>
    <div className={styles.cueLines}>
      {moved && <CueLine icon={<FiInfo aria-hidden="true" />} title={moved} />}
      {waiting > 0 && <CueLine icon={<FiInfo aria-hidden="true" />} title={waiting === 1 ? "An action is still pending" : `${waiting} actions are still pending`}
        text="The turn has moved. Review it or send it back.">
        <button type="button" className={styles.review} onClick={open}>Open Pending</button>
      </CueLine>}
      {checks.length > 0 && <CueLine icon={<FiShield aria-hidden="true" />} {...checkLine(checks)}>
        <button type="button" className={styles.review} onClick={open}>Resolve</button>
      </CueLine>}
      {reminder && <CueLine icon={reminder.settled ? <FiCheck aria-hidden="true" /> : <FiBell aria-hidden="true" />} title={reminder.title} text={reminder.text}>
        {!reminder.settled && <button type="button" className={styles.review} onClick={open}>Review</button>}
      </CueLine>}
    </div>
    <button type="button" aria-label="Close notification" onClick={() => { setSeen(actions); dismiss(); }}><FiX aria-hidden="true" /></button>
  </div>;
}

function CueLine({ icon, title, text, children }: { icon: ReactNode; title: string; text?: string; children?: ReactNode }) {
  return <div className={styles.cueLine}>{icon}
    <div className={styles.message}><strong>{title}</strong>{text && <small>{text}</small>}</div>
    {children}
  </div>;
}

function checkLine(checks: SaveRow[]) {
  const [first] = checks, count = checks.length;
  const hits = checks.every(({ prompt }) => prompt.reason === "concentration" && prompt.instanceId === first.prompt.instanceId);
  if (hits) return { title: `${first.who} · ${count === 1 ? "Concentration check" : `${count} concentration checks`}`, text: first.what };
  if (count === 1) return { title: `${first.who} · ${first.what}`, text: `${first.when} · ${first.check}` };
  const names = [...new Set(checks.map(({ who }) => who))];
  return { title: `${count} saves due`, text: names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "") };
}

function reminderLine(encounter: DnD5eEncounter, notice: ReminderNotice) {
  const board = rosterState({ ...encounter, entityStates: encounter.entities });
  const recorded = new Set(scheduleOf(board).due.map(item => item.id));
  const waitingIds = new Set(pendingReminders(scheduleOf(board)).map(item => item.id));
  const due = notice.due.filter(item => recorded.has(item.id));
  const waiting = due.filter(item => waitingIds.has(item.id));
  const settled = notice.due.filter(item => item.settled);
  // Its turn was undone, or everything it announced has been dealt with since.
  if (!due.length || (!waiting.length && settled.length < notice.due.length)) return undefined;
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
  return { title, text, settled: !waiting.length };
}
