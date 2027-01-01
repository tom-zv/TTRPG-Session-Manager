import { useState } from "react";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import { asDraft, remember, startChange, type ChangeDraft, type ChangeHost, type ChangeMemory } from "shared/domain/dnd5e/changeForm.js";
import { repeatedChange, statChangeIssues, statChangeTexts, type StatChange } from "shared/domain/dnd5e/statChange.js";
import { Button } from "src/components/Button/Button.js";
import { replaceAt } from "../effects/effectDraft.js";
import { ChangeFields } from "./ChangeFields.js";
import styles from "./Changes.module.css";

export const UNFINISHED_CHANGE = "Finish each change to a number, or remove it.";

/** A list of changes to numbers: a line for each as it is read at the table, and the fields of the one that is open. */
export function ChangesField({ rows, host, change }: { rows: readonly StatChange[]; host: ChangeHost; change: (rows: StatChange[]) => void }) {
  const [open, setOpen] = useState<{ at: number; memory: ChangeMemory }>();
  const repeated = repeatedChange(rows);
  const set = (next: ChangeDraft, at: number) => change(replaceAt([...rows], at, next as unknown as StatChange));
  return <>
    {rows.length > 0 && <ul className={styles.list}>
      {rows.map((row, at) => {
        const issues = at === repeated ? [{ path: "", message: "This change is already in the list." }] : statChangeIssues(row);
        const [text] = statChangeTexts([row]);
        return <li key={at} className={styles.entry}>
          <div className={styles.head}>
            <button type="button" className={styles.toggle} aria-expanded={open?.at === at} aria-label={`Edit ${text}`} onClick={() => setOpen(open?.at === at ? undefined : { at, memory: remember(asDraft(row)) })}>{text}</button>
            {open?.at === at && <Button size="sm" onClick={() => setOpen(undefined)}>Close</Button>}
            <Button iconOnly size="sm" variant="danger-ghost" aria-label={`Remove ${text}`} title="Remove" icon={<FiTrash2 aria-hidden="true" />} onClick={() => {
              change(rows.filter((_, other) => other !== at));
              setOpen(!open || open.at === at ? undefined : open.at > at ? { ...open, at: open.at - 1 } : open);
            }} />
          </div>
          {open?.at === at ? <ChangeFields row={asDraft(row)} memory={open.memory} host={host} issues={issues} change={(next, memory) => {
            set(next, at);
            setOpen({ at, memory });
          }} />
            : issues.length > 0 && <p role="alert" className={styles.issue}>{issues[0].message}</p>}
        </li>;
      })}
    </ul>}
    <Button size="sm" icon={<FiPlus aria-hidden="true" />} onClick={() => {
      const row = startChange(host.targets[0], host);
      change([...rows, row as unknown as StatChange]);
      setOpen({ at: rows.length, memory: remember(row, true) });
    }}>Add a change</Button>
  </>;
}
