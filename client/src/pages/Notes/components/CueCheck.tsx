import { FiX } from "react-icons/fi";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import type { CueRow } from "../services/cueCheck.js";
import styles from "./CueCheck.module.css";

const badges = {
  fails: { tone: "danger", label: "Will fail" },
  silent: { tone: "warning", label: "Silent" },
  unchecked: { tone: "neutral", label: "Not checked" },
} as const;

function summary(count: number, rows: CueRow[] | null) {
  const total = count === 1 ? "1 cue" : `${count} cues`;
  if (!rows) return `Checking ${total}…`;
  if (!count) return "No cues in this note";
  if (!rows.length) return `No problems found in ${total}`;
  const counts = { fails: 0, silent: 0, unchecked: 0 };
  for (const row of rows) counts[row.kind]++;
  return [
    counts.fails && `${counts.fails} ${counts.fails === 1 ? "cue" : "cues"} will fail`,
    counts.silent && `${counts.silent} silent`,
    counts.unchecked && `${counts.unchecked} not checked`,
  ].filter(Boolean).join(" · ");
}

interface Props {
  count: number;
  rows: CueRow[] | null;
  error?: string;
  stale: boolean;
  onCheck: () => void;
  onClose: () => void;
  onReveal: (row: CueRow) => void;
}

export function CueCheck({ count, rows, error, stale, onCheck, onClose, onReveal }: Props) {
  return (
    <section className={styles.panel} aria-label="Cue check" onKeyDown={event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    }}>
      <div className={styles.bar}>
        <span role="status">{error ?? summary(count, rows)}</span>
        {stale && !error && <Badge tone="warning">Out of date</Badge>}
        <Button size="sm" variant="ghost" onClick={onCheck}>Check again</Button>
        <Button size="sm" variant="ghost" iconOnly icon={<FiX />} aria-label="Close cue check" onClick={onClose} />
      </div>
      {rows?.map(row => (
        <button key={row.range.start} type="button" className={styles.row} onClick={() => onReveal(row)}>
          <span>{row.form === "shelf" && "Shelf · "}Line {row.line}</span>
          <strong>{row.label}</strong>
          <Badge tone={badges[row.kind].tone}>{badges[row.kind].label}</Badge>
          <span className={styles.messages}>{row.messages.map((message, i) => <span key={i}>{message}</span>)}</span>
        </button>
      ))}
    </section>
  );
}
