import { useState } from "react";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import { asDraft, startChange, type ChangeDraft, type ChangeHost } from "shared/domain/dnd5e/changeForm.js";
import { repeatedChange, statChangeIssues, statChangeTexts, type StatChange } from "shared/domain/dnd5e/statChange.js";
import { Button } from "src/components/Button/Button.js";
import { replaceAt } from "../effects/effectDraft.js";
import { ChangeFields } from "./ChangeFields.js";
import styles from "./Changes.module.css";

export const UNFINISHED_CHANGE = "Finish each change to a number, or remove it.";

/** A list of changes to numbers: a line for each as it is read at the table, and the fields of the one that is open. */
export function ChangesField({ rows, host, change }: { rows: readonly StatChange[]; host: ChangeHost; change: (rows: StatChange[]) => void }) {
  const [open, setOpen] = useState<number>();
  const repeated = repeatedChange(rows);
  const set = (next: ChangeDraft, at: number) => change(replaceAt([...rows], at, next as unknown as StatChange));
  return <>
    {rows.length > 0 && <ul className={styles.list}>
      {rows.map((row, at) => {
        const issues = at === repeated ? [{ path: "", message: "This change is already in the list." }] : statChangeIssues(row);
        const text = statChangeIssues(row).length ? "Unfinished change" : statChangeTexts([row])[0];
        return <li key={at} className={styles.entry}>
          <div className={styles.head}>
            <button type="button" className={styles.toggle} aria-expanded={open === at} aria-label={`Edit ${text}`} onClick={() => setOpen(open === at ? undefined : at)}>{text}</button>
            {open === at && <Button size="sm" onClick={() => setOpen(undefined)}>Close</Button>}
            <Button iconOnly size="sm" variant="danger-ghost" aria-label={`Remove ${text}`} title="Remove" icon={<FiTrash2 aria-hidden="true" />} onClick={() => {
              change(rows.filter((_, other) => other !== at));
              setOpen(open === undefined || open === at ? undefined : open > at ? open - 1 : open);
            }} />
          </div>
          {open === at ? <ChangeFields row={asDraft(row)} host={host} issues={issues} change={next => set(next, at)} />
            : issues.length > 0 && <p role="alert" className={styles.issue}>{issues[0].message}</p>}
        </li>;
      })}
    </ul>}
    <Button size="sm" icon={<FiPlus aria-hidden="true" />} onClick={() => {
      change([...rows, startChange(host.targets[0], host) as unknown as StatChange]);
      setOpen(rows.length);
    }}>Add a change</Button>
  </>;
}
