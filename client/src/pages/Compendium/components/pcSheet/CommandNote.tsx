import { Button } from "src/components/Button/Button.js";
import type { CommandState } from "./useCommand.js";
import styles from "./play/PlayTab.module.css";

/** The inline note beside a control after a conflict, rejection or failed transport (surfaces U3). */
export function CommandNote({ command, label }: { command: CommandState; label?: string }) {
  const { note } = command;
  if (!note) return null;
  return (
    <div className={`${styles.note} ${note.kind === "conflict" ? styles.noteConflict : styles.noteError}`}>
      <span>{note.message}</span>
      {note.kind === "failed" ? (
        <Button size="sm" variant="ghost" disabled={command.pending} onClick={() => void command.retry()}>
          Retry{label ? ` ${label}` : ""}
        </Button>
      ) : (
        <Button size="sm" variant="ghost" onClick={command.dismiss}>
          Dismiss
        </Button>
      )}
    </div>
  );
}
