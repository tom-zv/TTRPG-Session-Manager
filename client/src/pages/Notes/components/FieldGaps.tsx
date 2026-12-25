import { FiAlertTriangle } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import type { SessionFields } from "../hooks/useSessionFields.js";
import styles from "./FieldGaps.module.css";

/** Names the fields of a template that will stay as written, and why. */
export function FieldGaps({ fields: { gaps, isLoading, retry } }: { fields: SessionFields }) {
  if (isLoading) return <p className={styles.waiting} role="status">Reading the party…</p>;
  if (gaps.length === 0) return null;
  return (
    <div className={styles.gaps} role="status">
      <FiAlertTriangle className={styles.icon} aria-hidden="true" />
      <div>
        <p>{gaps.length === 1 ? "This field stays as written:" : "These fields stay as written:"}</p>
        <ul>
          {gaps.map(({ field, reason }) => <li key={field}><code>{`{{${field}}}`}</code>: {reason}</li>)}
        </ul>
      </div>
      {gaps.some(({ canRetry }) => canRetry) && <Button type="button" size="sm" onClick={retry}>Try again</Button>}
    </div>
  );
}
