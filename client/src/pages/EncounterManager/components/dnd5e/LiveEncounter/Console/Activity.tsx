import { Fragment } from "react";
import type { HistoryEntry } from "shared/DTO/encounterHistory.js";
import styles from "./Console.module.css";

export function describeEntry(entry: HistoryEntry) {
  const targets = entry.affected.map(target => target.name).join(", ");
  return [entry.summary, targets, !entry.isEffective && "Undone"].filter(Boolean).join(" · ");
}

export function Activity({ entries }: { entries: HistoryEntry[] }) {
  if (!entries.length) return <p>No activity yet</p>;
  return entries.map((entry, index) => (
    <Fragment key={entry.operationId}>
      {entries[index - 1]?.round !== entry.round && <h3 className={styles.round}>Round {entry.round}</h3>}
      <div className={styles.entry}>
        <span>{describeEntry(entry)}</span>
        <small>{entry.source === "gm" ? "GM" : entry.source}</small>
      </div>
    </Fragment>
  ));
}
