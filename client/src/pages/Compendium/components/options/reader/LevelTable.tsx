import type { LevelTableModel } from "./optionPageModel.js";
import { OptionName } from "./OptionName.js";
import styles from "./OptionReader.module.css";

/** A class's or subclass's printed table. It scrolls by itself, with its header and levels in view. */
export function LevelTable({ name, table: { full, columns, rows } }: { name: string; table: LevelTableModel }) {
  const label = `${name} by level`;
  return (
    // Focusable, so the keyboard can scroll it.
    <div className={styles.tableScroll} role="region" aria-label={label} tabIndex={0}>
      <table className={styles.table} aria-label={label}>
        <thead>
          <tr>
            <th scope="col">Level</th>
            {full && <th scope="col"><abbr title="Proficiency Bonus">PB</abbr></th>}
            {full && <th scope="col" className={styles.features}>Features</th>}
            {columns.map(column => (
              <th key={column.key} scope="col">{column.title ? <abbr title={column.title}>{column.label}</abbr> : column.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.level}>
              <th scope="row">{row.level}</th>
              {full && <td>{row.proficiency}</td>}
              {full && (
                <td className={styles.features}>
                  {row.features.length === 0 ? "—" : row.features.map((option, index) => <span key={option.id}>{index > 0 && ", "}<OptionName option={option} /></span>)}
                </td>
              )}
              {row.cells.map((cell, index) => <td key={columns[index].key}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
