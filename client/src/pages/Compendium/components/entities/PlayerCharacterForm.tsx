import React, { useId, useState } from "react";
import { validatePlayerCharacter, type PlayerCharacterInput } from "shared/domain/encounters/dnd5e/playerCharacter.js";
import { ENTITY_LIMITS } from "shared/domain/encounters/dnd5e/entityValidation.js";
import type { WriteIssue } from "shared/domain/writeValidation.js";
import { Button } from "src/components/Button/Button.js";
import { WriteValidationError } from "src/api/writeFailure.js";
import styles from "./PlayerCharacterForm.module.css";

type PlayerCharacterFormProps = {
  /** Everything the server needs besides the name (the creation defaults); sent with the typed name. */
  defaults: PlayerCharacterInput;
  title: string;
  intro?: React.ReactNode;
  submitLabel: string;
  pending: boolean;
  /** The last failed save. A name issue is shown at the field, anything else above the buttons. */
  error: Error | null;
  onSubmit: (input: PlayerCharacterInput) => void;
  /** Omitted when there is nothing to go back to (a player's first character). */
  onCancel?: () => void;
  /** Puts the cursor in Name on open: for a form the person asked for, not one a tab lands on. */
  focusName?: boolean;
  /** Hears the typed name, for a host that may remount the form and pass it back in `defaults`. */
  onNameChange?: (name: string) => void;
};

/**
 * A new character asks for its name only (design §1, J1 step 1): the rest is chosen in Build, on the
 * Level 1 and Origin stops, or in Details. The server still needs every field, so the defaults go with it.
 */
export const PlayerCharacterForm: React.FC<PlayerCharacterFormProps> = ({
  defaults, title, intro, submitLabel, pending, error, onSubmit, onCancel, focusName = false, onNameChange,
}) => {
  const id = useId();
  const [name, setName] = useState(defaults.name);
  const [localIssues, setLocalIssues] = useState<WriteIssue[]>([]);
  const serverIssues = error instanceof WriteValidationError ? error.issues : [];
  const issues = localIssues.length > 0 ? localIssues : serverIssues;
  const nameIssue = issues.find(issue => issue.path === "name")?.message;
  // Issues on the defaults cannot be fixed here; they read as a general failure.
  const otherIssues = issues.filter(issue => issue.path !== "name").map(issue => issue.message);
  const generalError = error && !(error instanceof WriteValidationError) ? error.message : null;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const result = validatePlayerCharacter({ ...defaults, name });
    if (!result.ok) {
      setLocalIssues(result.issues);
      if (result.issues.some(issue => issue.path === "name")) document.getElementById(`${id}-name`)?.focus();
      return;
    }
    setLocalIssues([]);
    onSubmit(result.value);
  };

  return (
    <form className={styles.form} onSubmit={submit} aria-labelledby={`${id}-title`} noValidate>
      <div className={styles.heading}>
        <h2 id={`${id}-title`} className={styles.title}>{title}</h2>
        {intro && <p className={styles.intro}>{intro}</p>}
      </div>

      <div className={styles.field}>
        <label className={styles.label} htmlFor={`${id}-name`}>Name</label>
        <input
          id={`${id}-name`}
          autoFocus={focusName}
          aria-invalid={nameIssue ? true : undefined}
          aria-describedby={nameIssue ? `${id}-name-issue` : undefined}
          value={name}
          maxLength={ENTITY_LIMITS.name}
          autoComplete="off"
          onChange={event => {
            setName(event.target.value);
            onNameChange?.(event.target.value);
          }}
        />
        {nameIssue && <span id={`${id}-name-issue`} className={styles.issue}>{nameIssue}</span>}
      </div>

      <div className={styles.actions}>
        {(generalError || otherIssues.length > 0) && (
          <p className={styles.error} role="alert">{generalError ?? otherIssues.join(" ")}</p>
        )}
        {onCancel && <Button variant="ghost" className={styles.button} onClick={onCancel} disabled={pending}>Cancel</Button>}
        <Button type="submit" variant="primary" className={styles.button} loading={pending}>{submitLabel}</Button>
      </div>
    </form>
  );
};
