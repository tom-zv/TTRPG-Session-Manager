import type { FC, ReactNode } from "react";
import type { PreparedAction } from "shared/domain/notes/obsidian.js";
import styles from "./NoteMarkdown.module.css";

interface ActionPlaceholderProps {
  action: PreparedAction;
  /** Link form only: the wrapped phrase, shown in place of the label. */
  children?: ReactNode;
}

/** Inert until step 09 gives the buttons something to run. */
export const ActionPlaceholder: FC<ActionPlaceholderProps> = ({ action, children }) => {
  if (action.kind === "invalid") {
    return (
      <span role="note" className={styles.actionInvalid}>
        Invalid action: {action.reason}
      </span>
    );
  }
  return (
    <button type="button" disabled className={styles.action} data-form={action.form}>
      {action.form === "link" ? children ?? action.action.label : action.action.label}
    </button>
  );
};
