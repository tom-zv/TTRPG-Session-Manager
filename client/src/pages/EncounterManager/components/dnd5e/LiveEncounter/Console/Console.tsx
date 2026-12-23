import { useEffect, useRef, useState, type ReactNode } from "react";
import { hasOpenModalDialog } from "src/services/keyboard/shortcuts.js";
import type { HistoryPreview } from "shared/DTO/encounterHistory.js";
import { useHistory, type HistoryScope } from "../../../../api/dnd5e/encounters/query/useHistory.js";
import { Activity, describeEntry, type Review } from "./Activity.js";
import { ReversalPanel } from "./ReversalPanel.js";
import { FiActivity, FiClock, FiCalendar, FiFileText, FiStar, FiUsers } from "react-icons/fi";
import { GiTombstone } from "react-icons/gi";
import { ToolClose } from "../../Shared/toolClose.js";
import { ReserveLinkContext } from "./reserveLink.js";
import styles from "./Console.module.css";

const TOOL_ICONS: Record<Tab, ReactNode> = {
  Activity: <FiActivity />, Pending: <FiClock />, Effects: <FiStar />, Reserves: <FiUsers />,
  Schedule: <FiCalendar />, Notes: <FiFileText />, Grave: <GiTombstone />,
};

type Tab = "Activity" | "Pending" | "Effects" | "Reserves" | "Schedule" | "Notes" | "Grave";
type Slots = Partial<Record<Exclude<Tab, "Activity">, ReactNode>>;
const tabs: Tab[] = ["Activity", "Pending", "Effects", "Reserves", "Schedule", "Notes", "Grave"];

function toolLabel(name: Tab, count?: number) {
  if (name === "Effects") return count ? `Effects overview · ${count}` : "Effects overview";
  if (!count) return undefined;
  if (name === "Pending") return `${count} pending`;
  if (name === "Grave") return `${count} ${count === 1 ? "combatant" : "combatants"} in the grave`;
  return `${name} ${count}`;
}

function preferences(key: string) {
  try {
    const [expanded, height, tab] = localStorage.getItem(key)?.split("/") ?? [];
    return {
      expanded: expanded === "open",
      height: height === "320" ? 320 : 200,
      tab: tabs.find(name => name === tab) ?? tabs[0],
    };
  } catch {
    return { expanded: false, height: 200, tab: tabs[0] };
  }
}

type ConsoleProps = HistoryScope & {
  slots?: Slots;
  pendingCount?: number;
  isGm?: boolean;
  toolbarEnd?: ReactNode;
  counts?: Partial<Record<Tab, number>>;
  drafts?: (string | undefined)[];
  version?: number;
  confirm?: (preview: HistoryPreview) => Promise<boolean>;
  unanswered?: () => boolean;
  /** Counts the requests to bring Activity to the front, as a send without an answer asks for. */
  reveal?: number;
  /** The GM's turn review stands where a tool does. A tool opened over it returns to it. */
  review?: { node: ReactNode; close: () => void };
  /** A notice over the bar while nothing is open there. */
  cue?: (openPending: () => void) => ReactNode;
  /** Called while Pending is in view. */
  pendingSeen?: () => void;
  /** Marks a tool that holds a draft. */
  marks?: Partial<Record<Tab, ReactNode>>;
  /** A tool to bring to the front, once per count. */
  show?: { tab: Tab; count: number };
};

export function Console({ slots = {}, pendingCount, isGm = true, toolbarEnd, counts, drafts, version, confirm, unanswered, reveal = 0, show, review: turnReview, cue, pendingSeen, marks, ...scope }: ConsoleProps) {
  const key = `ttrpg.console.${scope.userId}`;
  const [prefs, setPrefs] = useState(() => isGm ? { expanded: false, height: 200, tab: tabs[0] } : preferences(key));
  const { expanded, height, tab } = prefs;
  const [revealed, setRevealed] = useState(reveal);
  if (revealed !== reveal) {
    setRevealed(reveal);
    setPrefs({ ...prefs, expanded: true, tab: "Activity" });
  }
  const [shown, setShown] = useState(show?.count);
  if (show && shown !== show.count) {
    setShown(show.count);
    setPrefs({ ...prefs, expanded: true, tab: show.tab });
  }
  const available = tabs.filter(name => name === "Activity" || slots[name]);
  const active = available.includes(tab) ? tab : "Activity";
  if (active !== tab) setPrefs({ ...prefs, tab: active });
  useEffect(() => {
    if (isGm) return;
    try {
      localStorage.setItem(key, [expanded ? "open" : "closed", height, active].join("/"));
    } catch {
      // Preferences remain usable for this session when storage is blocked.
    }
  }, [key, expanded, height, active, isGm]);

  // Reserves opened from a reminder, and where that reminder was read.
  const [linked, setLinked] = useState<{ memberIds: number[]; from: string; tab?: Tab }>();
  const [reviewShown, setReviewShown] = useState(!!turnReview);
  if (reviewShown !== !!turnReview) {
    setReviewShown(!!turnReview);
    setLinked(undefined);
    if (turnReview) setPrefs({ ...prefs, expanded: false });
  }
  const reviewing = !!turnReview && !expanded;
  const popup = expanded || reviewing;
  const pendingOpen = expanded && active === "Pending";
  useEffect(() => { if (pendingOpen) pendingSeen?.(); });
  const openTool = (name: Tab) => {
    setLinked(undefined);
    setPrefs({ ...prefs, expanded: true, tab: name });
  };

  const [review, setReview] = useState<(Review & { version: number }) | null>(null);
  if (review && !confirm) setReview(null);
  const { first, entries: rows, failed, retry, hasOlder, busy, loadOlder, refresh, refreshing } = useHistory(scope, isGm || expanded);
  // Any change can alter whom a player may see, so their rows wait for the new page.
  const entries = !isGm && refreshing ? undefined : rows;
  const writable = confirm && first?.phase === "running" && first.version === version;
  const openReview = (choice: Review) => {
    if (writable && !busy) setReview({ ...choice, version });
  };
  const eligible = writable ? entries?.filter(row => row.correction?.ok) : undefined;
  // Recovery of a turn (including a compound reversal) belongs only in Activity.
  const actions = new Set(entries?.filter(entry => !entry.summary.split(", ").includes("Turn advanced"))
    .map(entry => entry.operationId));
  const ordinary = eligible?.filter(row => row.correction?.ok &&
    row.correction.preview.targets.every(target => actions.has(target.operationId)));
  const undo = ordinary?.find(row => row.isEffective);
  // An older hit may have been undone more recently than a newer one.
  const redoByReversal = new Map(ordinary?.flatMap(row => !row.isEffective && row.correction?.ok
    ? [[row.correction.preview.targets[0]?.expectedLastReversalId, row] as const] : []));
  const lastUndo = entries?.find(row => redoByReversal.has(row.operationId));
  const redo = lastUndo ? redoByReversal.get(lastUndo.operationId) : ordinary?.find(row => !row.isEffective);
  const latest = entries?.[0];
  const summary = latest ? describeEntry(latest) : failed ? "Activity unavailable" : entries ? "No activity yet" : "Loading activity…";
  const bar = useRef<HTMLDivElement>(null);
  const focusLink = useRef<string>(undefined);
  function dismiss() {
    if (reviewing) return turnReview.close();
    bar.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus();
    focusLink.current = linked?.from;
    setLinked(undefined);
    setPrefs({ ...prefs, ...(linked?.tab ? { tab: linked.tab } : { expanded: false }) });
  }
  const root = useRef<HTMLElement>(null);
  const hadReview = useRef(false);
  useEffect(() => {
    const from = focusLink.current;
    if (from !== undefined && !linked) {
      focusLink.current = undefined;
      const buttons = [...root.current?.querySelectorAll<HTMLElement>("[data-reserve-link]") ?? []];
      buttons.find(button => button.dataset.reserveLink === from)?.focus({ preventScroll: true });
    }
    // Leaving the review, or the advance it sent, gives focus back to the turn bar.
    const left = hadReview.current && !turnReview;
    hadReview.current = !!turnReview;
    if (left && (!document.activeElement || document.activeElement === document.body)) {
      document.querySelector<HTMLElement>("[data-next-turn]")?.focus({ preventScroll: true });
    }
  });
  const link = {
    open: (memberIds: number[], from: string) => {
      setLinked({ memberIds, from, tab: reviewing ? undefined : active });
      setPrefs({ ...prefs, expanded: true, tab: "Reserves" });
    },
    opened: linked && { memberIds: linked.memberIds, back: linked.tab ? `Back to ${linked.tab}` : "Back to review" },
  };
  useEffect(() => {
    if (!isGm || !popup) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || hasOpenModalDialog() ||
          bar.current?.closest("[inert]") || document.querySelector('[role="menu"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) dismiss();
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  });

  return (
    <section ref={root} aria-label="Encounter console" className={styles.console} data-tools={isGm || undefined}
      onKeyDown={event => {
        if (isGm && popup && event.key !== "Escape" && event.currentTarget.contains(event.target as Node)) event.stopPropagation();
      }}
      style={{ height: !isGm && expanded ? height : undefined }}>
      {isGm ? <>
        {cue && <div role="status">{!popup && cue(() => openTool("Pending"))}</div>}
        {popup && <button type="button" tabIndex={-1} aria-label={reviewing ? "Dismiss turn review" : "Dismiss encounter tool"}
          className={styles.backdrop} onClick={dismiss} />}
        <div ref={bar} className={styles.bar}>
          {(() => {
            const toolButton = (name: Tab) => {
              const open = expanded && active === name;
              const count = name === "Pending" ? pendingCount : counts?.[name];
              return <button key={name} type="button" aria-expanded={open}
                aria-label={toolLabel(name, count)}
                onClick={() => open ? dismiss() : openTool(name)}>
                <span className={styles.icon} aria-hidden="true">{TOOL_ICONS[name]}</span>
                {name}{!!count && <strong data-warn={name === "Pending" || undefined}>{count}</strong>}{marks?.[name]}
                {name === "Activity" && !expanded && <span className={styles.summary} title={summary}>{summary}</span>}
              </button>;
            };
            return <>
              <div className={styles.barStart}>{toolButton("Activity")}</div>
              <div className={styles.toolGroup}>{available.filter(name => name !== "Activity").map(toolButton)}</div>
            </>;
          })()}
          <div className={styles.barEnd}>
            {/* With nothing to undo the button stays, disabled, so the bar does not shift when a first entry arrives. */}
            {!expanded && !undo && confirm && first?.phase === "running" && <button type="button" disabled>Undo</button>}
            {!expanded && [undo, redo].map(entry => entry && (
              <button key={entry.operationId} type="button" title={describeEntry(entry)} disabled={busy}
                onClick={() => openReview({ entry, rewind: false })}>{entry.isEffective ? "Undo" : "Redo"}</button>
            ))}
            {drafts?.map((action, index) => action && <span key={index}>{index ? "Held" : "Draft"} · {action}</span>)}
            {toolbarEnd}
          </div>
        </div>
      </> : (
        <div className={styles.bar}>
          <button type="button" className={styles.toggle} aria-expanded={expanded}
            onClick={() => setPrefs({ ...prefs, expanded: !expanded })}>
            {!expanded && <span className={styles.icon} aria-hidden="true">{TOOL_ICONS.Activity}</span>}
            {expanded ? "Collapse" : "Activity"}
          </button>
          {expanded && available.map(name => (
            <button key={name} type="button" aria-pressed={name === active}
              onClick={() => setPrefs({ ...prefs, tab: name })}>{name}</button>
          ))}
          {!!pendingCount && slots.Pending && <button type="button"
            onClick={() => setPrefs({ ...prefs, expanded: true, tab: "Pending" })}>{pendingCount} pending</button>}
          {expanded && <button type="button" className={styles.size}
            onClick={() => setPrefs({ ...prefs, height: height === 200 ? 320 : 200 })}>
            {height === 200 ? "Taller" : "Shorter"}
          </button>}
        </div>
      )}
      {reviewing && <div key="review" className={styles.body} role="region" aria-label="Before advancing" data-tab="Review">
        <ReserveLinkContext value={link}>{turnReview.node}</ReserveLinkContext>
      </div>}
      {expanded && <div key={active} className={styles.body} role="region" aria-label={active} data-tab={active} tabIndex={0}>
        {/* These bring their own header. */}
        {isGm && !["Reserves", "Schedule", "Pending"].includes(active) && <h2>{active}</h2>}
        {active !== "Activity" ? <ToolClose value={dismiss}><ReserveLinkContext value={isGm ? link : undefined}>{slots[active]}</ReserveLinkContext></ToolClose> : failed ? (
          <p>Activity unavailable. <button type="button" onClick={retry}>Retry</button></p>
        ) : !entries ? <p>Loading activity…</p> : (
          <>
            <Activity entries={entries} review={writable ? openReview : undefined} isGm={isGm} busy={busy} />
            {hasOlder && <button type="button" className="btn btn-secondary" disabled={busy} onClick={loadOlder}>
              Load older
            </button>}
          </>
        )}
      </div>}
      {review && confirm && version !== undefined && (
        <ReversalPanel review={review} entries={writable && review.version === version && entries ? entries : []} runId={first?.runId ?? null}
          version={version} encounterId={scope.encounterId} busy={busy} refresh={refresh}
          confirm={confirm} unanswered={unanswered} close={() => setReview(null)} />
      )}
    </section>
  );
}
