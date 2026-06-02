import React from "react";
import styles from "./EmptyState.module.css";

type EmptyStateProps = {
  icon?: React.ReactNode;
  title: string;
  /** One or two sentences on why it is empty or what to do. */
  children?: React.ReactNode;
  /** A button or link that fills the space. */
  action?: React.ReactNode;
  /** Less padding, for panes and lists rather than whole pages. */
  compact?: boolean;
  /** Heading level of the title, to fit the surrounding outline. */
  headingLevel?: 2 | 3 | 4;
  className?: string;
};

/** What a page, pane or list shows when it has nothing to show yet. */
export const EmptyState: React.FC<EmptyStateProps> = ({ icon, title, children, action, compact = false, headingLevel = 2, className }) => {
  const Heading = `h${headingLevel}` as const;
  return (
    <div className={[styles.emptyState, compact && styles.compact, className].filter(Boolean).join(" ")}>
      {icon && <div className={styles.icon} aria-hidden="true">{icon}</div>}
      <Heading className={styles.title}>{title}</Heading>
      {children && <div className={styles.body}>{children}</div>}
      {action && <div className={styles.action}>{action}</div>}
    </div>
  );
};
