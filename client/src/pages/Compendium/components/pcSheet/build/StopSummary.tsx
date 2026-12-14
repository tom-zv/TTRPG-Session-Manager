import type { PcAcquireLine } from "shared/DTO/pcSheets/types.js";
import type { AcquirePreview } from "../features/acquireDraft.js";
import type { StopSummarySlot } from "./BuildShell.js";
import styles from "./StopSummary.module.css";

const GROUPS: { label: string; kinds: PcAcquireLine["kind"][] }[] = [
  { label: "Features", kinds: ["feature", "pool"] },
  { label: "Proficiencies", kinds: ["save", "skill", "training"] },
  { label: "Spells", kinds: ["spell"] },
  // The class's spell list is a grant, not a spell: the gist counts spells, not "Bard spells".
  { label: "Spell lists", kinds: ["spellSource"] },
  { label: "Increases", kinds: ["abilityIncrease"] },
  { label: "Class rules", kinds: ["hitDie", "classRules"] },
  { label: "Speed, senses and defenses", kinds: ["speed", "sense", "defense"] },
];

/** Lines a stop adds beside its preview (a Level stop's class spells), by the group they join. */
export type SummaryExtra = { group: string; lines: string[] };

/**
 * What the preview adds, by group. A line waiting for an answer is the decision's, and one already held adds
 * nothing. `extra` lines join their group (one made for them when the preview has none).
 */
export function summaryGroups(preview: AcquirePreview, extra: readonly SummaryExtra[] = []): { label: string; lines: string[] }[] {
  const lines = preview.nodes.flatMap(node => node.lines.filter(line => !line.earlier && line.ticked && (line.state === "add" || line.state === "fixed")));
  const labels = [...GROUPS.map(group => group.label), ...extra.map(entry => entry.group).filter(label => !GROUPS.some(group => group.label === label))];
  return labels.map(label => ({
    label,
    lines: [...new Set([
      ...lines.filter(line => GROUPS.find(group => group.label === label)?.kinds.includes(line.line.kind)).map(line => line.line.label),
      ...extra.filter(entry => entry.group === label).flatMap(entry => entry.lines),
    ])],
  })).filter(group => group.lines.length > 0);
}

/** Read-only: no inputs, no buttons, each line once. */
export function StopSummary({ preview, extra }: { preview: AcquirePreview; extra?: readonly SummaryExtra[] }) {
  const groups = summaryGroups(preview, extra);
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
export function stopSummary(preview: AcquirePreview, label = "What this adds", extra?: readonly SummaryExtra[]): StopSummarySlot | undefined {
  const count = summaryGroups(preview, extra).reduce((total, group) => total + group.lines.length, 0);
  return count === 0 ? undefined : { label: `${label} (${count})`, content: <StopSummary preview={preview} extra={extra} /> };
}
