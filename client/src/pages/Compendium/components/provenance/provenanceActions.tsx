import React from "react";
import { MdContentCopy, MdDelete, MdSettingsBackupRestore } from "react-icons/md";
import type { ActionMenuItem } from "../ActionMenu/ActionMenu.js";
import { DeleteRecordDialog } from "./DeleteRecordDialog.js";
import { DuplicateDialog, type DuplicateInput } from "./DuplicateDialog.js";
import type { RecordOrigin } from "./OriginBadge.js";
import { ResetDialog } from "./ResetDialog.js";

export type ProvenanceOverlay = "reset" | "duplicate" | "delete";

/**
 * What the four browsers differ in: the words, how the official version is read and how each action
 * writes. Everything else (dialogs, menu entries, errors) is shared.
 */
export type ProvenanceAdapter = {
  /** "spell", "item", "entity" or "option". */
  noun: string;
  name: string;
  /** The record in the shape `loadOfficial` returns, for the diff. */
  current: unknown;
  optionalKeys?: readonly string[];
  officialKey: readonly unknown[];
  loadOfficial: () => Promise<unknown>;
  /** Each action is given only where the family offers it; a dialog without its action renders nothing. */
  reset?: () => Promise<unknown>;
  duplicate?: (input: DuplicateInput) => Promise<unknown>;
  remove?: (options: { cascade: boolean; expected?: number }) => Promise<void>;
  /** What else the delete changes (a family's specifics, creatures that name a spell). */
  deleteNote?: React.ReactNode;
  /** The delete note is still loading: the delete waits for it. */
  deleteWaiting?: boolean;
  /** Records already known to belong to this one, so the delete's first screen names them. */
  deleteDependants?: { count: number; atLeast?: boolean };
};

/** The shared GM entries, in the order every menu shows them. Reset is offered only for an edited official record. */
export function provenanceActions(options: {
  origin: RecordOrigin;
  open: (overlay: ProvenanceOverlay) => void;
  /** An entry a family cannot offer (a player character has no copy) is left out. */
  without?: readonly ProvenanceOverlay[];
}): { reset: ActionMenuItem[]; duplicate: ActionMenuItem[]; remove: ActionMenuItem[] } {
  const { origin, open, without = [] } = options;
  const allowed = (overlay: ProvenanceOverlay) => !without.includes(overlay);
  return {
    reset: origin === "edited" && allowed("reset")
      ? [{ label: "Reset to official…", icon: <MdSettingsBackupRestore />, onSelect: () => open("reset") }]
      : [],
    duplicate: allowed("duplicate") ? [{ label: "Duplicate…", icon: <MdContentCopy />, onSelect: () => open("duplicate") }] : [],
    remove: allowed("delete") ? [{ label: "Delete…", icon: <MdDelete />, danger: true, ruleBefore: true, onSelect: () => open("delete") }] : [],
  };
}

/** The dialog for the open overlay; each callback runs after its action succeeded. */
export const ProvenanceDialogs: React.FC<{
  overlay: ProvenanceOverlay | null;
  adapter: ProvenanceAdapter;
  onClose: () => void;
  onReset?: (answer: unknown) => void;
  onDuplicated?: (answer: unknown) => void;
  onDeleted?: () => void;
}> = ({ overlay, adapter, onClose, onReset, onDuplicated, onDeleted }) => {
  switch (overlay) {
    case "reset":
      if (!adapter.reset) return null;
      return (
        <ResetDialog
          name={adapter.name}
          noun={adapter.noun}
          current={adapter.current}
          optionalKeys={adapter.optionalKeys}
          officialKey={adapter.officialKey}
          loadOfficial={adapter.loadOfficial}
          reset={adapter.reset}
          onClose={onClose}
          onReset={answer => { onClose(); onReset?.(answer); }}
        />
      );
    case "duplicate":
      if (!adapter.duplicate) return null;
      return (
        <DuplicateDialog
          name={adapter.name}
          noun={adapter.noun}
          duplicate={adapter.duplicate}
          onClose={onClose}
          onDuplicated={answer => { onClose(); onDuplicated?.(answer); }}
        />
      );
    case "delete":
      if (!adapter.remove) return null;
      return (
        <DeleteRecordDialog
          name={adapter.name}
          noun={adapter.noun}
          remove={adapter.remove}
          waiting={adapter.deleteWaiting}
          knownDependants={adapter.deleteDependants}
          onClose={onClose}
          onDeleted={() => { onClose(); onDeleted?.(); }}
        >
          {adapter.deleteNote}
        </DeleteRecordDialog>
      );
    case null:
      return null;
  }
};
