import { useContext, type ReactNode } from "react";
import { FiBell, FiLock, FiRepeat } from "react-icons/fi";
import type { PlannedReminder } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { ReserveLinkContext } from "./reserveLink.js";
import { linkStatus, timeText } from "./scheduleText.js";
import styles from "./Schedule.module.css";

/** A private tool with its heading, what it lists and one row of actions. */
export function ReminderPanel({ title, wide, saves, rows, children, foot }: {
  title: string;
  /** Room for the editor's fields. */
  wide?: boolean;
  /** Room for a d20 and four answers beside a save. */
  saves?: boolean;
  rows?: "plan" | "close";
  children: ReactNode; foot: ReactNode;
}) {
  return <div className={styles.panel} data-wide={wide || undefined} data-saves={saves || undefined}>
    <div className={styles.head}><h2>{title}</h2><span className={styles.privacy}><FiLock aria-hidden="true" /> GM only</span></div>
    <div className={styles.body} data-rows={rows}>{children}</div>
    <div className={styles.buttons}>{foot}</div>
  </div>;
}

/** One reminder: when it comes up, what it says and which reserves it is about. */
export function ReminderRow({ item, board, link, note, children }: {
  item: Omit<PlannedReminder, "reminderId" | "revision">;
  board: RosterState;
  /** Names the button that opens its reserves. Without it their status is plain text. */
  link?: string;
  note?: ReactNode;
  children?: ReactNode;
}) {
  const reserve = useContext(ReserveLinkContext);
  const linked = item.link && linkStatus(board, item.link);
  return <div className={styles.event}>
    <span className={styles.bell}><FiBell aria-hidden="true" /></span>
    <div className={styles.copy}>
      <div className={styles.when}>{timeText(item.round, item)}
        <small>{item.repeat ? <><FiRepeat aria-hidden="true" /> Every round</> : "Once"}</small></div>
      <p>{item.text}</p>
      {item.link && linked && (link && linked.waiting.length > 0 && reserve
        ? <button type="button" className={styles.link} data-reserve-link={link} onClick={() => reserve.open(linked.waiting, link)}>
          Review {item.link.name} · {linked.text} →</button>
        : <div className={styles.reserveHint}>{item.link.name} · {linked.text}</div>)}
      {note && <div className={styles.dest}>{note}</div>}
    </div>
    {children}
  </div>;
}
