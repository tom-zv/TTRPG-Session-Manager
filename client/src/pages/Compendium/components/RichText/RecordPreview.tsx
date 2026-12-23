import React, { useId } from "react";
import type { CompendiumSection } from "../../hooks/useCompendiumUrl.js";
import { CompendiumLink } from "./CompendiumLink.js";
import { RetryButton, useClosePreview } from "./ReferencePreview.js";
import previewStyles from "./ReferencePreview.module.css";
import styles from "./RecordPreview.module.css";

type RecordPreviewProps = {
  /** "item", "option" or "creature", for the wording. */
  noun: string;
  section: CompendiumSection;
  id: number;
  name: string;
  subtitle: string;
  source: string;
  /** GM: players do not see the record. */
  hidden?: boolean;
  /** The read behind the preview; null data: the record is not available to this viewer. */
  query: { data: unknown; error: Error | null; isPending: boolean; isFetching: boolean; errorUpdateCount: number; refetch: () => unknown };
  /** The record's text, with its own references as plain text: previews never nest. */
  children?: React.ReactNode;
};

/** What a ReferencePreview shows for a Compendium record: its heading, text and a link to its page. */
export const RecordPreview: React.FC<RecordPreviewProps> = ({ noun, section, id, name, subtitle, source, hidden, query, children }) => {
  const headingId = useId();
  const onNavigate = useClosePreview();
  // A retry clears the error of a record that was never read; its button stays until there is an answer.
  const failed = query.error !== null || (query.isPending && query.errorUpdateCount > 0);
  return (
    <article className={styles.preview} aria-labelledby={headingId}>
      <header>
        <h3 id={headingId} className={styles.name}>{name}</h3>
        <p className={styles.subtitle}>{subtitle}</p>
        <p className={styles.source}>{source}</p>
        {hidden && <p className={styles.hidden}>Hidden from players.</p>}
      </header>
      {query.isPending && <p className={styles.status}>Loading…</p>}
      {query.data === null && <p className={styles.status}>That {noun} is not available.</p>}
      {query.error && <p className={styles.status} role="alert">{query.error.message}</p>}
      {children}
      <div className={previewStyles.footer}>
        <RetryButton shown={failed} busy={query.isFetching} onRetry={() => void query.refetch()}>Retry {noun}</RetryButton>
        <CompendiumLink section={section} id={id} className={previewStyles.compendiumLink} onClick={onNavigate}>
          Open in Compendium
        </CompendiumLink>
      </div>
    </article>
  );
};
