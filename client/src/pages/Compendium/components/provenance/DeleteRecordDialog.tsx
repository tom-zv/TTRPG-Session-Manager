import React, { useState } from "react";
import Dialog from "src/components/Dialog/Dialog.js";
import { useAsyncAction } from "./useAsyncAction.js";
import browserStyles from "../browser/Browser.module.css";
import styles from "./Provenance.module.css";

/** The server refused a delete because other records belong to this one; a second, explicit delete takes them along. */
export class DependantsError extends Error {
  constructor(readonly count: number) {
    super(`${count} other ${count === 1 ? "record belongs" : "records belong"} to it.`);
    this.name = "DependantsError";
  }
}

type DeleteRecordDialogProps = {
  name: string;
  noun: string;
  /** What else the delete changes, after the standard sentence. */
  children?: React.ReactNode;
  /** Still finding out what else the delete changes: it cannot be confirmed yet. */
  waiting?: boolean;
  /**
   * Dependants the caller already knows of (an option's children), so the first screen names them and one
   * click deletes them too. `atLeast`: some may sit deeper than the ones counted. The server's refusal
   * still replaces the count when it differs.
   */
  knownDependants?: { count: number; atLeast?: boolean };
  /** Deletes the record. Throw `DependantsError` to ask for the cascade; it is then called again with `cascade`.
   * A cascade carries `expected`, the number of dependants the button named, so the caller can refuse when it differs. */
  remove: (options: { cascade: boolean; expected?: number }) => Promise<void>;
  onClose: () => void;
  onDeleted: () => void;
};

/** One delete confirmation for all four families. A delete is soft: the record leaves the lists, ids in sheets stay valid. */
export const DeleteRecordDialog: React.FC<DeleteRecordDialogProps> = ({ name, noun, children, waiting = false, knownDependants, remove, onClose, onDeleted }) => {
  const [dependants, setDependants] = useState<number | null>(null);
  const action = useAsyncAction();
  const known = knownDependants && knownDependants.count > 0 ? knownDependants : undefined;
  // A server count of 0 (the last dependant went meanwhile) means an ordinary delete, not a cascade of none.
  const count = (dependants ?? known?.count) || null;
  const asksCascade = count !== null;
  const atLeast = dependants === null && known?.atLeast === true;
  const confirm = async () => {
    const result = await action.run(() => remove(count !== null ? { cascade: true, expected: count } : { cascade: false }));
    if (result.ok) onDeleted();
    else if (result.error instanceof DependantsError) setDependants(result.error.count);
  };
  return (
    <Dialog isOpen onClose={onClose} title={`Delete ${name}?`}>
      <div className={styles.dialog}>
        <p>{name} leaves the compendium for everyone. Characters and encounters that already use it keep what they stored.</p>
        {children}
        {asksCascade && (
          <p role="alert">
            {atLeast ? "At least " : ""}{count} other {noun}{count === 1 ? "" : "s"} belong{count === 1 ? "s" : ""} to {name} and
            {count === 1 ? " is" : " are"} deleted with it.
          </p>
        )}
        {action.error && !(action.error instanceof DependantsError) && (
          <p className={browserStyles.statusError} role="alert">{action.error.message}</p>
        )}
        <div className={browserStyles.actionRow}>
          <button type="button" className={browserStyles.secondaryButton} onClick={onClose}>Cancel</button>
          <button type="button" className={browserStyles.dangerButton} disabled={action.pending || waiting} onClick={() => void confirm()}>
            {action.pending ? "Deleting…" : asksCascade ? (atLeast ? "Delete all" : `Delete all ${(count ?? 0) + 1}`) : `Delete ${noun}`}
          </button>
        </div>
      </div>
    </Dialog>
  );
};
