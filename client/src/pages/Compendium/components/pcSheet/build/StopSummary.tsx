import type { PcAcquireLine } from "shared/DTO/pcSheets/types.js";
import type { AcquirePreview } from "../features/acquireDraft.js";
import type { StopSummarySlot } from "./BuildShell.js";
import styles from "./StopSummary.module.css";

const GROUPS: { label: string; kinds: PcAcquireLine["kind"][] }[] = [
  { label: "Features", kinds: ["feature", "pool"] },
  { label: "Proficiencies", kinds: ["save", "skill", "training"] },
  { label: "Spells", kinds: ["spellSource", "spell"] },
  { label: "Increases", kinds: ["abilityIncrease"] },
  { label: "Class rules", kinds: ["hitDie", "classRules"] },
  { label: "Speed and senses", kinds: ["speed", "sense"] },
];

/** What the preview adds, by group. A line waiting for an answer is the decision's, and one already held adds nothing. */
export function summaryGroups(preview: AcquirePreview): { label: string; lines: string[] }[] {
  const lines = preview.nodes.flatMap(node => node.lines.filter(line => !line.earlier && line.ticked && (line.state === "add" || line.state === "fixed")));
  return GROUPS.map(group => ({
    label: group.label,
    lines: [...new Set(lines.filter(line => group.kinds.includes(line.line.kind)).map(line => line.line.label))],
  })).filter(group => group.lines.length > 0);
}

/** Read-only: no inputs, no buttons, each line once. */
export function StopSummary({ preview }: { preview: AcquirePreview }) {
  const groups = summaryGroups(preview);
  if (groups.length === 0) return <p className={styles.muted}>Nothing yet.</p>;
  return (
    <div className={styles.summary}>
      {groups.map(group => (
        <section key={group.label} aria-label={group.label}>
          <h5 className={styles.heading}>{group.label}</h5>
          <ul className={styles.lines}>
            {group.lines.map(line => <li key={line}>{line}</li>)}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** The slot `StopShell` takes, or nothing when the preview adds nothing to list. */
export function stopSummary(preview: AcquirePreview, label = "What this adds"): StopSummarySlot | undefined {
  const count = summaryGroups(preview).reduce((total, group) => total + group.lines.length, 0);
  return count === 0 ? undefined : { label: `${label} (${count})`, content: <StopSummary preview={preview} /> };
}
