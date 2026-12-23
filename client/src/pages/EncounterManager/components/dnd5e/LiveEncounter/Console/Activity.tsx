import { Fragment } from "react";
import type { HistoryEntry, HistorySummary, HistoryRefusal } from "shared/DTO/encounterHistory.js";
import { Button } from "src/components/Button/Button.js";
import styles from "./Console.module.css";

export function describeEntry(entry: HistorySummary) {
  const targets = entry.affected.map(target => target.name).join(", ");
  return [entry.summary, targets, !entry.isEffective && "Undone"].filter(Boolean).join(" · ");
}

export function explainRefusal(refusal: HistoryRefusal, entries: HistoryEntry[]) {
  const blocker = entries.find(entry => entry.operationId === refusal.blockerId);
  switch (refusal.reason) {
    case "dependency": return blocker ? `Blocked by ${describeEntry(blocker)}` : "A later action depends on this one.";
    case "handoff": return "Cannot cross a character sheet handoff.";
    case "boundary": return "Cannot reverse this change.";
    case "stale": case "mismatch": return "The board changed. Review the latest activity.";
    // Only the GM is told. A player reads the text below.
    case "reminder": return "A reminder’s time has passed since. Set it again in Schedule, or press Next Turn.";
    default: return "Correction unavailable.";
  }
}

export type Review = { entry: HistoryEntry; rewind: boolean };

export function Activity({ entries, review, isGm, busy, found }: {
  entries: HistoryEntry[];
  review?: (choice: Review) => void;
  isGm: boolean;
  busy: boolean;
  /** The version of the action the GM was brought here to see. */
  found?: number;
}) {
  if (!entries.length) return <p>No activity yet</p>;
  return entries.map((entry, index) => (
    <Fragment key={entry.operationId}>
      {entries[index - 1]?.round !== entry.round && <h3 className={styles.round}>Round {entry.round}</h3>}
      <div className={styles.entry} {...(entry.version === found && { "data-found": true, tabIndex: -1 })}>
        <span>{describeEntry(entry)}</span>
        <small>{entry.source === "gm" ? "GM" : entry.source}</small>
        {review && entry.correction && (
          <>
            {entry.correction.ok ? (
              <Button size="sm" disabled={busy} onClick={() => review({ entry, rewind: false })}
                aria-label={`${entry.isEffective ? "Undo" : "Redo"} #${entry.version} ${describeEntry(entry)}`}>
                {entry.isEffective ? "Undo" : "Redo"}
              </Button>
            ) : <small>{explainRefusal(entry.correction, entries)}</small>}
            {isGm && entry.isEffective && (entry.correction.ok || entry.correction.reason === "dependency") && (
              <Button size="sm" variant="danger-ghost" disabled={busy} onClick={() => review({ entry, rewind: true })}
                aria-label={`Preview rewind from #${entry.version} ${describeEntry(entry)}`}>Rewind…</Button>
            )}
          </>
        )}
      </div>
    </Fragment>
  ));
}
