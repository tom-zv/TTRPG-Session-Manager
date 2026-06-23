import { useState, type FC, type ReactNode } from "react";
import type { PreparedAction } from "shared/domain/notes/obsidian.js";
import type { NoteAction, NoteActionForm, NoteEffect } from "shared/domain/notes/types.js";
import { useRunState } from "../../hooks/useActionRunner.js";
import { describeEffect } from "../../services/actionRunner.js";
import styles from "./NoteMarkdown.module.css";

interface ActionControlProps {
  action: PreparedAction;
  /** Link form only: the wrapped phrase, shown in place of the label. */
  children?: ReactNode;
}

/** For example "Plays Playlist #3 + Ambience #5 + Opens Encounter #12". */
function summarize(effects: NoteEffect[]): string {
  return effects
    .map((effect, index) => {
      const opens = effect.type === "encounter";
      const sameVerb = index > 0 && (effects[index - 1].type === "encounter") === opens;
      const verb = sameVerb ? "" : opens ? "Opens " : "Plays ";
      return verb + describeEffect(effect);
    })
    .join(" + ");
}

interface ActionButtonProps {
  action: NoteAction;
  form: NoteActionForm;
  children?: ReactNode;
}

const ActionButton: FC<ActionButtonProps> = ({ action, form, children }) => {
  const { pending, run } = useRunState();
  const [failures, setFailures] = useState("");

  const handleClick = async () => {
    setFailures("");
    const outcomes = await run(action);
    if (outcomes) setFailures(outcomes.flatMap(outcome => (outcome.ok ? [] : [outcome.message])).join("; "));
  };

  return (
    <>
      <button
        type="button"
        className={styles.action}
        data-form={form}
        // A link with its own label is named by it; otherwise the visible text is the name.
        aria-label={form === "link" && action.label ? action.label : undefined}
        title={summarize(action.effects)}
        disabled={pending}
        onClick={() => void handleClick()}
      >
        {form === "link" ? children ?? action.label : action.label}
      </button>
      {failures && " "}
      <span role="status">{failures}</span>
    </>
  );
};

export const ActionControl: FC<ActionControlProps> = ({ action, children }) => {
  if (action.kind === "invalid") {
    return (
      <span role="note" className={styles.actionInvalid}>
        Invalid action: {action.reason}
      </span>
    );
  }
  return (
    <ActionButton action={action.action} form={action.form}>
      {children}
    </ActionButton>
  );
};
