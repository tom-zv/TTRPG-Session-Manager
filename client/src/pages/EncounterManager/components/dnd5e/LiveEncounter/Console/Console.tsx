import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { HistoryPreview } from "shared/DTO/encounterHistory.js";
import { Button } from "src/components/Button/Button.js";
import { useHistory, type HistoryScope } from "../../../../api/dnd5e/encounters/query/useHistory.js";
import { Activity, describeEntry, type Review } from "./Activity.js";
import { ReversalPanel } from "./ReversalPanel.js";
import styles from "./Console.module.css";

type Tab = "Activity" | "Pending" | "Overview" | "Reserves" | "Notes";
type Slots = Partial<Record<Exclude<Tab, "Activity">, ReactNode>>;
const tabs: Tab[] = ["Activity", "Pending", "Overview", "Reserves", "Notes"];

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
  turnSlot?: HTMLElement | null;
  version?: number;
  confirm?: (preview: HistoryPreview) => Promise<boolean>;
  unanswered?: () => boolean;
  /** Counts the requests to bring Activity to the front, as a send without an answer asks for. */
  reveal?: number;
};

export function Console({ slots = {}, pendingCount, isGm = true, turnSlot, version, confirm, unanswered, reveal = 0, ...scope }: ConsoleProps) {
  const key = `ttrpg.console.${scope.userId}`;
  const [prefs, setPrefs] = useState(() => preferences(key));
  const { expanded, height, tab } = prefs;
  const [revealed, setRevealed] = useState(reveal);
  if (revealed !== reveal) {
    setRevealed(reveal);
    setPrefs({ ...prefs, expanded: true, tab: "Activity" });
  }
  const available = tabs.filter(name => name === "Activity" || slots[name]);
  const active = available.includes(tab) ? tab : "Activity";
  if (active !== tab) setPrefs({ ...prefs, tab: active });
  useEffect(() => {
    try {
      localStorage.setItem(key, [expanded ? "open" : "closed", height, active].join("/"));
    } catch {
      // Preferences remain usable for this session when storage is blocked.
    }
  }, [key, expanded, height, active]);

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
  const undo = eligible?.find(row => row.isEffective);
  // An older hit may have been undone more recently than a newer one.
  const redoByReversal = new Map(eligible?.flatMap(row => !row.isEffective && row.correction?.ok
    ? [[row.correction.preview.targets[0]?.expectedLastReversalId, row] as const] : []));
  const lastUndo = entries?.find(row => redoByReversal.has(row.operationId));
  const redo = lastUndo ? redoByReversal.get(lastUndo.operationId) : eligible?.find(row => !row.isEffective);
  // The projection supplies a public action label, including for compound operations.
  const turn = eligible?.find(row => row.isEffective && row.summary.split(", ").includes("Turn advanced"));
  const latest = entries?.[0];
  const summary = latest ? describeEntry(latest) : failed ? "Activity unavailable" : entries ? "No activity yet" : "Loading activity…";
  return (
    <section aria-label="Encounter console" className={styles.console} style={{ height: expanded ? height : undefined }}>
      {isGm && turnSlot && turn && createPortal(
        <Button size="sm" disabled={busy} onClick={() => openReview({ entry: turn, rewind: false })}>
          Undo turn
        </Button>, turnSlot)}
      <div className={styles.bar}>
        <button type="button" className={styles.toggle} aria-expanded={expanded}
          onClick={() => setPrefs({ ...prefs, expanded: !expanded })}>
          {expanded ? "Collapse" : "Activity"}
          {!expanded && isGm && <span className={styles.summary} title={summary}>{summary}</span>}
        </button>
        {!expanded && isGm && [undo, redo].map(entry => entry && (
          <button key={entry.operationId} type="button" title={describeEntry(entry)} disabled={busy}
            onClick={() => openReview({ entry, rewind: false })}>{entry.isEffective ? "Undo" : "Redo"}</button>
        ))}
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
      {expanded && <div key={active} className={styles.body} role="region" aria-label={active} tabIndex={0}>
        {active !== "Activity" ? slots[active] : failed ? (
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
