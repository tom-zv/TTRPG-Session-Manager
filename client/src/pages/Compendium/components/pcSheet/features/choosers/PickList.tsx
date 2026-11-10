import { useId, useState, type ReactNode } from "react";
import { FiChevronDown, FiChevronRight, FiX } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import { pressPick, type Pick } from "./draft.js";
import styles from "./Choosers.module.css";

/** One row of a pick list: what is chosen when it is pressed, how it is grouped and what it says at a glance. */
export type PickRow = {
  pick: Pick;
  name: string;
  /** The group's heading. Rows share a group by this text. */
  group: string;
  /** Orders the groups (and `name` the rows inside them). */
  groupOrder: number | string;
  /** The facts that tell rows apart, under the name. */
  facts?: ReactNode;
  /** Opens the row in place when set; rendered only while open. */
  detail?: () => ReactNode;
};

type PickListProps = {
  /** Names the list ("Spells", "Feat"). */
  label: string;
  /** Says the label in the count ("Cantrips · 0 of 2 chosen"), for a panel that holds more than one list. */
  named?: boolean;
  /** What a row is called, for the filter box and the open buttons ("spells", "feats"). */
  noun: string;
  count: number;
  picks: Pick[];
  onChange: (picks: Pick[]) => void;
  rows: PickRow[];
  /** Narrowing controls, above the name filter. */
  toolbar?: ReactNode;
  /** The name filter's text; with `onFilter` the caller narrows the rows by it (a search). Without them the list filters its own rows. */
  filter?: string;
  onFilter?: (text: string) => void;
  /** Under the rows: a pager, an error. */
  footer?: ReactNode;
  /** Shown when no row remains. */
  empty?: ReactNode;
  disabled?: boolean;
};

/**
 * Rows grouped under headings, each with a checkbox at its start to choose it and a press on the row to read
 * it in place (with a Choose / Remove button inside), one open at a time. The head says "1 of 2 chosen" and holds the chosen as removable chips;
 * it stays at the top while the list scrolls inside its own box.
 */
export function PickList({ label, named = false, noun, count, picks, onChange, rows, toolbar, filter, onFilter, footer, empty, disabled = false }: PickListProps) {
  const filterId = useId();
  const [own, setOwn] = useState("");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const text = onFilter ? filter ?? "" : own;
  const needle = text.trim().toLowerCase();
  // A chosen row stays listed whatever the filter says, so a held pick is never hidden from its owner.
  const chosenKey = (row: PickRow) => picks.some(pick => pick.key === row.pick.key);
  const shown = !onFilter && needle ? rows.filter(row => chosenKey(row) || row.name.toLowerCase().includes(needle)) : rows;
  const groups = new Map<string, { order: number | string; rows: PickRow[] }>();
  for (const row of shown) {
    const group = groups.get(row.group) ?? { order: row.groupOrder, rows: [] };
    group.rows.push(row);
    groups.set(row.group, group);
  }
  const ordered = [...groups.entries()].sort(([, a], [, b]) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  const full = picks.length >= count;

  return (
    <div className={styles.pickList} role="group" aria-label={label}>
      <div className={styles.pickHead}>
        <span className={styles.pickCount} role="status">{named ? `${label} · ` : ""}{picks.length} of {count} chosen</span>
        {picks.length > 0 && (
          <ul className={styles.chosen} aria-label={`Chosen ${noun}`}>
            {picks.map(pick => (
              <li key={pick.key}>
                <button
                  type="button"
                  className={styles.chosenChip}
                  aria-label={`Remove ${pick.label}`}
                  disabled={disabled}
                  onClick={() => onChange(picks.filter(entry => entry.key !== pick.key))}
                >
                  {pick.label}
                  <FiX aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {toolbar}
      <div className={styles.field}>
        <label htmlFor={filterId}>Filter {noun} by name</label>
        <input id={filterId} type="search" value={text} onChange={event => (onFilter ? onFilter(event.target.value) : setOwn(event.target.value))} />
      </div>
      {ordered.length === 0 && empty !== "" && <p className={styles.muted}>{empty ?? `No ${noun} match.`}</p>}
      {ordered.map(([group, { rows: groupRows }]) => (
        <section key={group} className={styles.group} aria-label={ordered.length > 1 ? group : undefined}>
          {ordered.length > 1 && <h5 className={styles.groupHeading}>{group}</h5>}
          <ul className={styles.rows}>
            {groupRows.sort((a, b) => a.name.localeCompare(b.name)).map(row => {
              const chosen = picks.some(pick => pick.key === row.pick.key);
              const open = openKey === row.pick.key;
              const detailId = `${filterId}-${row.pick.key}`;
              const nameId = `${detailId}-name`;
              const factsId = `${detailId}-facts`;
              const blocked = disabled || (!chosen && full && count > 1);
              const text = (
                <span className={styles.rowText}>
                  <span id={nameId} className={styles.rowName}>{row.name}</span>
                  {row.facts && <span id={factsId} className={styles.rowFacts}>{row.facts}</span>}
                </span>
              );
              return (
                <li key={row.pick.key} className={styles.row} data-chosen={chosen || undefined}>
                  <div className={styles.rowLine}>
                    <label className={styles.rowCheck}>
                      <input
                        type="checkbox"
                        checked={chosen}
                        aria-label={row.name}
                        aria-describedby={row.facts ? factsId : undefined}
                        disabled={blocked}
                        onChange={() => onChange(pressPick(picks, row.pick, count))}
                      />
                    </label>
                    {row.detail ? (
                      <button
                        type="button"
                        className={styles.rowMain}
                        aria-expanded={open}
                        aria-controls={open ? detailId : undefined}
                        aria-labelledby={nameId}
                        aria-describedby={row.facts ? factsId : undefined}
                        onClick={() => setOpenKey(open ? null : row.pick.key)}
                      >
                        {text}
                        {open ? <FiChevronDown aria-hidden="true" /> : <FiChevronRight aria-hidden="true" />}
                      </button>
                    ) : (
                      <div className={styles.rowMain}>{text}</div>
                    )}
                  </div>
                  {open && row.detail && (
                    <div id={detailId} className={styles.rowDetail}>
                      <Button
                        size="sm"
                        variant={chosen ? "secondary" : "primary"}
                        aria-label={chosen ? `Remove ${row.name} from your choices` : `Choose ${row.name}`}
                        disabled={blocked}
                        onClick={() => onChange(pressPick(picks, row.pick, count))}
                      >
                        {chosen ? "Remove" : "Choose"}
                      </Button>
                      {row.detail()}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {footer}
    </div>
  );
}
