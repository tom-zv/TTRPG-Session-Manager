import type { ReactNode } from "react";
import { hitAmountText, type ChangeDice } from "shared/domain/dnd5e/statChange.js";
import styles from "./ArmorCard.module.css";

interface Reason { source: string; amount?: number | ChangeDice; type?: string; types?: string[] }

const amountOf = ({ amount, type, types }: Reason) => [amount !== undefined && hitAmountText(amount), type ?? types?.join(" or ")].filter(Boolean).join(" ");

/** Why a number is what it is: what it starts from, what counts, what the table has to judge and what does not count. */
export function ReasonCard({ title, note, base, counts, calls, lost, children }: {
  title: string;
  note?: ReactNode;
  base: readonly { source: string; value: ReactNode }[];
  counts: readonly Reason[];
  calls: readonly (Reason & { when: string })[];
  lost: readonly { source: string; why: string }[];
  children?: ReactNode;
}) {
  return (
    <article className={styles.card}>
      <header>
        <strong>{title}</strong>
        {note && <span className={styles.muted}>{note}</span>}
      </header>
      <ul className={styles.rows} aria-label="Counts">
        {base.map((row, index) => <li key={index}><span>{row.source}</span><b>{row.value}</b></li>)}
        {counts.map((row, index) => <li key={`+${index}`}><span>{row.source}</span><b>{amountOf(row)}</b></li>)}
      </ul>
      {calls.length > 0 && (
        <ul className={styles.rows} aria-label="Not in the total, for the table to judge">
          {calls.map((row, index) => (
            <li key={index}>
              <span>{row.source}<small>{row.when}</small></span>
              {row.amount !== undefined && <span className={styles.muted}>{amountOf(row)}</span>}
            </li>
          ))}
        </ul>
      )}
      {lost.length > 0 && (
        <ul className={styles.rows} aria-label="Does not count">
          {lost.map((row, index) => <li key={index} className={styles.muted}><span>{row.source}<small>{row.why}</small></span></li>)}
        </ul>
      )}
      {children}
    </article>
  );
}
