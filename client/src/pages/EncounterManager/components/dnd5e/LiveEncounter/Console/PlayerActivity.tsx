import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { FiArrowRight, FiChevronRight } from "react-icons/fi";
import type { HistoryEntry } from "shared/DTO/encounterHistory.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { usePlayerLayoutMode } from "src/hooks/usePlayerLayoutMode.js";
import { useOriginals } from "../../../../api/dnd5e/encounters/query/useHistory.js";
import { BoardHoldNotice } from "../../Shared/BoardHold.js";
import type { LiveEncounterController } from "../useLiveEncounterController.js";
import { isImmediate } from "./useCorrections.js";
import { refusalText, turnOutcome } from "./activityText.js";
import { endedSharedTurn, loggedBy, playerDetail, playerOutcome, playerRefusal, playerTitle } from "./playerActivityText.js";
import { playerLine, usePlayerActivity, type PlayerActivityState } from "./usePlayerActivity.js";
import styles from "./PlayerActivity.module.css";

const PlayerActivityContext = createContext<PlayerActivityState | undefined>(undefined);
/** A player's Activity and what became of their last correction. Undefined for the GM. */
export const usePlayerActivityState = () => useContext(PlayerActivityContext);

/** Whether this board has an Activity to open. A dropped connection leaves it open, with the rows it has. */
export const hasPlayerActivity = (controller: LiveEncounterController) =>
  !controller.encounterEnded && !controller.unavailable && !controller.hasDataError && (!controller.isBootstrapping || controller.connectionLost)
  && (controller.phase === "ended" || controller.isRunning && !controller.isHistory);

/** Stands above both player layouts, so turning a phone loses neither the list nor a correction on its way. */
export function PlayerActivityProvider({ controller, children }: { controller: LiveEncounterController; children: ReactNode }) {
  const activity = usePlayerActivity(controller);
  const available = hasPlayerActivity(controller) && controller.sheetRoute.boardActive;
  // A send without an answer leads to Activity, where it shows whether it applied.
  const [asked, setAsked] = useState(controller.activityRequest);
  if (asked !== controller.activityRequest) {
    setAsked(controller.activityRequest);
    if (available) activity.show();
  }
  if (activity.open && !available) activity.close();
  return <PlayerActivityContext value={activity}>
    {children}
    {activity.open && available && <PlayerActivity controller={controller} activity={activity} />}
  </PlayerActivityContext>;
}

/** A press beside a held key or the second of a pair does nothing. */
const single = (run: () => void) => ({
  onKeyDown: (event: React.KeyboardEvent) => { if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault(); },
  onClick: (event: MouseEvent) => { if (event.detail < 2 && event.currentTarget.getAttribute("aria-disabled") !== "true") run(); },
});

/** A read that comes back at once needs no words. */
const QUIET_MS = 700;

function PlayerActivity({ controller, activity }: { controller: LiveEncounterController; activity: PlayerActivityState }) {
  const { campaignId, encounterId, encounter, mayRead, isWritable, isRunning, observer } = controller;
  const { userId, mine, losses, line, review } = activity;
  const phone = usePlayerLayoutMode() === "mobile";
  const list = useOriginals({ userId, campaignId, encounterId }, { mine, losses, enabled: mayRead, shown: encounter?.version });
  const body = useRef<HTMLDivElement>(null);
  const filter = useRef<HTMLButtonElement>(null);
  const entries = useRef<HTMLDivElement>(null);
  const place = useRef(0);
  // Where the keyboard was when its control went: on the button of this action.
  const goal = useRef<string>(undefined);
  const correctable = isWritable && isRunning && !observer;
  const usable = activity.ready && list.current;
  const reviewing = !!review;

  const [slow, setSlow] = useState(false);
  const updating = !!list.rows && mayRead && !list.current && !list.failed;
  if (slow && !updating) setSlow(false);
  useEffect(() => {
    if (!updating) return;
    const timer = setTimeout(() => setSlow(true), QUIET_MS);
    return () => clearTimeout(timer);
  }, [updating]);

  useLayoutEffect(() => {
    if (!reviewing && entries.current) entries.current.scrollTop = place.current;
  }, [reviewing]);
  useEffect(() => {
    const focused = document.activeElement;
    if (!body.current || focused && focused !== document.body && focused.isConnected) return;
    if (reviewing) return body.current.querySelector<HTMLElement>("[data-back]")?.focus({ preventScroll: true });
    const row = goal.current === undefined ? null : body.current.querySelector<HTMLElement>(`[data-row="${CSS.escape(goal.current)}"] button`);
    // The rows of the newer board may bring the control back.
    if (!row && goal.current !== undefined && list.rows && !list.current && !list.failed && mayRead) return;
    goal.current = undefined;
    (row ?? filter.current)?.focus({ preventScroll: true });
  });

  const said = line && playerLine(line, losses);
  const choice = (label: string, value: boolean, name?: string) => <button type="button" ref={mine === value ? filter : undefined} aria-pressed={mine === value} aria-label={name}
    onClick={() => { place.current = 0; if (entries.current) entries.current.scrollTop = 0; activity.choose(value); }}>{label}</button>;
  const changed = review?.entry.correction?.ok ? review.entry.correction.outcomes ?? [] : [];
  const what = !turnOutcome(changed) ? "action" : endedSharedTurn(review!.entry) ? "shared turn" : "turn";
  const verb = review?.kind === "redo" ? "Redo" : "Undo";

  return <Dialog isOpen title={review ? `${verb} ${what}?` : "Activity"} className={`${styles.dialog}${phone ? ` ${styles.phone}` : ""}`}
    initialFocusRef={filter} keepScrollOnReturn onClose={activity.close}>
    <div ref={body} className={styles.body}>
      <BoardHoldNotice />
      <p role="status" className={styles.note}>{said}</p>
      {line?.status === "unread" && <div className={styles.stale}><button type="button" {...single(activity.recheck)}>Check again</button></div>}
      {review ? <>
        <div className={styles.consequences}>
          <h3>Round {review.entry.round} · {playerTitle(review.entry)}</h3>
          {changed.length ? changed.map((row, index) => {
            const { label, value, turn: sides } = playerOutcome(row);
            return <p key={index}><b>{label}</b>{sides ? <span className={styles.order}>{sides.before}<FiArrowRight role="img" aria-label="to" />{sides.after}</span> : value}</p>;
          }) : <p>{review.kind === "redo" ? "Reapply the recorded results." : "Undo only this action and its consequences."}</p>}
          {review.preview.targets.length > 1 && <p>{review.kind === "redo" ? "Everything that was undone together comes back." : "Later actions are undone with it."}</p>}
        </div>
        <div className={styles.actions}>
          <button type="button" data-back onClick={() => { goal.current = review.entry.operationId; activity.leaveReview(); }}>Back</button>
          <button type="button" className={styles.confirm} aria-disabled={!activity.ready || review.asked}
            {...single(() => { goal.current = review.entry.operationId; activity.confirm(); })}>{verb} {what}</button>
        </div>
      </> : <>
        <div className={styles.filters} role="group" aria-label="Show actions">
          {choice("All", false)}{choice("Mine", true, "Mine · Actions you submitted")}
        </div>
        {!list.rows ? <div className={styles.empty}>{list.failed ? <>Activity unavailable. <button type="button" onClick={list.retry}>Retry</button></> : <span role="status">Loading activity…</span>}</div> : <>
          {(!mayRead || list.failed || slow) && <div className={styles.stale} data-stale>
            <span role="status">{!mayRead ? "Out of date. Reconnecting…" : list.failed ? "Out of date. Activity could not be read again." : "Updating activity…"}</span>
            {mayRead && list.failed && <button type="button" onClick={list.retry}>Retry</button>}
          </div>}
          <div ref={entries} className={styles.entries} role="region" aria-label="Recent activity" tabIndex={0} aria-busy={updating}
            onScroll={event => { place.current = event.currentTarget.scrollTop; }}>
            {!list.rows.length && <p className={styles.empty}>{mine ? "Nothing logged by you yet." : "No activity yet."}</p>}
            {list.rows.map((entry, index, rows) => <Fragment key={entry.operationId}>
              {rows[index - 1]?.round !== entry.round && <h3>Round {entry.round}</h3>}
              <Row entry={entry} userId={userId} correctable={correctable} usable={usable} press={() => { goal.current = entry.operationId; activity.press(entry); }} />
            </Fragment>)}
            {list.hasOlder && <button type="button" className={styles.older} aria-disabled={!list.current} {...single(list.loadOlder)}>
              {list.loadingOlder ? "Loading older…" : "Load older"}</button>}
          </div>
        </>}
      </>}
    </div>
  </Dialog>;
}

function Row({ entry, userId, correctable, usable, press }: { entry: HistoryEntry; userId: number; correctable: boolean; usable: boolean; press: () => void }) {
  const title = playerTitle(entry), detail = playerDetail(entry);
  const correction = correctable ? entry.correction : null;
  const verb = entry.isEffective ? "Undo" : "Redo", immediate = isImmediate(entry);
  return <div className={styles.item} data-row={entry.operationId} data-undone={!entry.isEffective || undefined}>
    <div className={styles.text}>
      <b>{title}</b>
      <div className={styles.result}>{!entry.isEffective && <><span className={styles.undone}>Undone</span> · </>}{detail && `${detail} · `}<span className={styles.who}>{loggedBy(entry, userId)}</span></div>
      {correction && !correction.ok && <div className={styles.reason}>{correction.reason === "resource" ? refusalText(correction, undefined) : playerRefusal(correction, userId)}</div>}
    </div>
    {correction?.ok && <button type="button" aria-disabled={!usable} aria-label={[immediate ? verb : `Review ${verb}`, title, detail].filter(Boolean).join(" · ")} {...single(press)}>
      {immediate ? verb : <>Review<FiChevronRight aria-hidden="true" /></>}</button>}
  </div>;
}
