import React, { useState } from "react";
import Dialog from "src/components/Dialog/Dialog.js";
import { useAsyncAction } from "./useAsyncAction.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./Provenance.module.css";

export type DuplicateInput = { name?: string; source?: string };

type DuplicateDialogProps = {
  name: string;
  noun: string;
  /** Creates the copy; leaving a field empty takes the server's default ("<name> (copy)", "homebrew"). */
  duplicate: (input: DuplicateInput) => Promise<unknown>;
  onClose: () => void;
  /** After the copy exists; the caller closes the dialog and shows it. */
  onDuplicated: (answer: unknown) => void;
};

/** "Duplicate": makes a homebrew copy through the server, with an optional name and source. */
export const DuplicateDialog: React.FC<DuplicateDialogProps> = ({ name, noun, duplicate, onClose, onDuplicated }) => {
  const [copyName, setCopyName] = useState("");
  const [source, setSource] = useState("");
  const action = useAsyncAction();
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const result = await action.run(() => duplicate({
      ...(copyName.trim() ? { name: copyName.trim() } : {}),
      ...(source.trim() ? { source: source.trim() } : {}),
    }));
    if (result.ok) onDuplicated(result.answer);
  };
  return (
    <Dialog isOpen onClose={onClose} title={`Duplicate ${name}`}>
      <form className={`${styles.dialog} ${styles.form}`} onSubmit={event => void submit(event)}>
        <p>The copy is a homebrew {noun}, hidden from players until you show it.</p>
        <label className={styles.field}>
          Name of the copy
          <input value={copyName} placeholder={`${name} (copy)`} maxLength={128} onChange={event => setCopyName(event.target.value)} />
        </label>
        <label className={styles.field}>
          Source
          <input value={source} placeholder="homebrew" maxLength={32} onChange={event => setSource(event.target.value)} />
        </label>
        {action.error && <p className={browserStyles.statusError} role="alert">{action.error.message}</p>}
        <div className={browserStyles.actionRow}>
          <button type="button" className={browserStyles.secondaryButton} onClick={onClose}>Cancel</button>
          <button type="submit" className={browserStyles.primaryButton} disabled={action.pending}>
            {action.pending ? "Duplicating…" : "Duplicate"}
          </button>
        </div>
      </form>
    </Dialog>
  );
};
