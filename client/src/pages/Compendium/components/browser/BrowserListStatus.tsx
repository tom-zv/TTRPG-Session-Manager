import React from "react";
import styles from "./Browser.module.css";

type BrowserListStatusProps = {
  /** The record noun in the plural, e.g. "spells": the texts "Loading spells…", "Retry spells" and "No spells match." use it. */
  plural: string;
  loading?: boolean;
  /** The list's read failed; Retry reads it again. */
  failed?: { message: string; onRetry: () => void };
  /** The catalog has no records. `hint` is for GMs only (pass nothing for a player); `action` is the create button. */
  empty?: { text: string; hint?: React.ReactNode; action?: React.ReactNode };
  /** The catalog has records, but none passes the filters. */
  noMatch?: boolean;
  /** The open record is not in the list because of the filters; "Show in list" clears them. */
  hidden?: { name: string; onShow: () => void };
};

/**
 * What a record list shows instead of rows: loading, a failed read with Retry, an empty catalog
 * nothing matching, and the open record hidden by the filters. The browser decides which states hold (each list reads its data its own
 * way); every state that holds is drawn, in this order.
 */
export const BrowserListStatus: React.FC<BrowserListStatusProps> = ({ plural, loading, failed, empty, noMatch, hidden }) => (
  <>
    {hidden && (
      <p className={styles.hiddenNotice}>
        {hidden.name} is hidden by the current filters.
        <button type="button" className={styles.secondaryButton} onClick={hidden.onShow}>
          Show in list
        </button>
      </p>
    )}
    {failed && (
      <div className={styles.status}>
        <p className={styles.statusError} role="alert">{failed.message}</p>
        <button type="button" className={styles.secondaryButton} onClick={failed.onRetry}>
          Retry {plural}
        </button>
      </div>
    )}
    {loading && <p className={styles.status}>Loading {plural}…</p>}
    {empty && (
      <div className={styles.status}>
        <p>{empty.text}</p>
        {empty.hint && <p className={styles.hint}>{empty.hint}</p>}
        {empty.action}
      </div>
    )}
    {noMatch && <p className={styles.status}>No {plural} match.</p>}
  </>
);
