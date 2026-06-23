import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { useLocation } from "react-router-dom";
import { formatActionMarker, formatLinkCloseMarker } from "shared/domain/notes/actionMarker.js";
import type { FoundAction, MarkerProblem } from "shared/domain/notes/actionScanner.js";
import type { NoteAction } from "shared/domain/notes/types.js";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { Button } from "src/components/Button/Button.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { useNote } from "../api/query/useNoteQueries.js";
import { useNoteEdits, type EditStatus } from "../hooks/useNoteEdits.js";
import { ActionDialog } from "./ActionDialog/ActionDialog.js";
import { NoteEditor } from "./NoteEditor/NoteEditor.js";
import styles from "./Notes.module.css";
import { NoteMarkdown } from "./NoteMarkdown/NoteMarkdown.js";

interface NoteViewProps {
  path: string | null;
  notePaths: string[];
  assetPaths: string[];
  /** Told when the editor starts or stops holding changes that are not saved. */
  onUnsavedChange?: (hasUnsavedChanges: boolean) => void;
}

/** An open action dialog, with the note version its offset or target was read from. */
type DialogState = { path: string; hash: string } & (
  | { offset: number }
  | { target: FoundAction | MarkerProblem }
);

interface Failure {
  path: string;
  error: NonNullable<EditStatus["error"]>;
  /** The action the GM wrote and that was not saved, as marker text. */
  unsaved?: string;
}

/** A link's own label is optional: its phrase is the label when it has none. */
function dialogAction(target: FoundAction, content: string): { initial: NoteAction; labelOptional: boolean } {
  if (!target.wrapped) return { initial: target.action, labelOptional: false };
  const phrase = content.slice(target.wrapped.start, target.wrapped.end).trim();
  const label = target.action.label === phrase ? "" : target.action.label;
  return { initial: { ...target.action, label }, labelOptional: true };
}

export function NoteView({ path, notePaths, assetPaths, onUnsavedChange }: NoteViewProps) {
  const isActive = useLocation().pathname === "/notes";
  const [unsaved, setUnsaved] = useState(false);
  // A draft with changes keeps its own text: activating the page or Refresh does not read the note.
  const note = useNote(path, { enabled: isActive && !unsaved });
  const queryClient = useQueryClient();
  const editable = useAuth().currentUser?.isGm === true;
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const edits = useNoteEdits(dialog?.path ?? path, dialog?.hash ?? note.data?.hash);

  /** The note as it was when Edit was pressed; non-null while editing. */
  const [editSession, setEditSession] = useState<NoteDTO | null>(null);
  if (editSession && editSession.path !== path) setEditSession(null);
  // The editor stays open, with its draft, when the note can no longer be read.
  const editorNote = editSession && editSession.path === path ? note.data ?? editSession : null;

  const reportUnsaved = useCallback((value: boolean) => {
    setUnsaved(value);
    onUnsavedChange?.(value);
  }, [onUnsavedChange]);

  // Leaving the note closes its dialog: it must not float over another note or page.
  if (dialog && (!isActive || dialog.path !== path)) setDialog(null);

  const open = (at: { offset: number } | { target: FoundAction | MarkerProblem }) => {
    if (note.data) setDialog({ path: note.data.path, hash: note.data.hash, ...at });
  };

  const report = (notePath: string, status: EditStatus, action?: NoteAction, isLink = false) => {
    if (!status.error) return;
    const unsaved = action && (isLink ? formatLinkCloseMarker : formatActionMarker)(action);
    setFailure({ path: notePath, error: status.error, unsaved });
  };

  const save = async (action: NoteAction) => {
    if (!dialog) return;
    setDialog(null);
    setFailure(null);
    const status = "offset" in dialog
      ? await edits.addBlockAt(dialog.offset, action)
      : await edits.edit(dialog.target, action);
    const isLink = "target" in dialog && "form" in dialog.target && dialog.target.form === "link";
    report(dialog.path, status, action, isLink);
  };

  const remove = async (target: FoundAction | MarkerProblem) => {
    if (!note.data) return;
    const notePath = note.data.path;
    setFailure(null);
    report(notePath, await edits.remove(target));
  };

  const reload = async (notePath: string) => {
    try {
      await queryClient.refetchQueries({ queryKey: NOTE_KEYS.note(notePath), exact: true }, { throwOnError: true });
      setFailure(null);
    } catch (error) {
      // The note cannot be read (renamed, for example): keep the bar, now with a way to dismiss it.
      const reason = error instanceof Error ? error.message : "The note could not be reloaded";
      setFailure(current => current && { ...current, error: reason });
    }
  };

  const editing = dialog && "target" in dialog && "form" in dialog.target && note.data
    ? dialogAction(dialog.target, note.data.content)
    : null;

  return (
    <section className={styles.reader} aria-label="Selected note">
      {failure && (
        <div role="alert" className={styles.error}>
          <p>
            {failure.error === "changed"
              ? "Note changed on disk. Your change was not saved."
              : "Your change was not saved: " + failure.error}
            {failure.path !== path && ` (${failure.path})`}
          </p>
          {failure.unsaved && <p>Unsaved action: <code>{failure.unsaved}</code></p>}
          <p>
            {failure.error === "changed" ? (
              <Button size="sm" onClick={() => void reload(failure.path)}>Reload</Button>
            ) : (
              <Button size="sm" onClick={() => setFailure(null)}>Dismiss</Button>
            )}
          </p>
        </div>
      )}
      {edits.pending && <p className={styles.status} role="status">Saving…</p>}
      {editable && !editorNote && path !== null && (
        <div className={styles.readerActions}>
          <Button
            size="sm"
            disabled={!note.data || note.isError || edits.pending}
            onClick={() => note.data && setEditSession(note.data)}
          >
            Edit
          </Button>
        </div>
      )}
      {editorNote ? (
        <>
          {note.isError && <p className={styles.error} role="alert">{note.error.message}</p>}
          <NoteEditor
            key={editorNote.path}
            note={editorNote}
            onClose={() => setEditSession(null)}
            onUnsavedChange={reportUnsaved}
          />
        </>
      ) : path === null ? (
        <p className={styles.status}>Select a note</p>
      ) : note.isPending ? (
        <p className={styles.status} role="status">Loading note…</p>
      ) : note.isError ? (
        <p className={styles.error} role="alert">{note.error.message}</p>
      ) : (
        <NoteMarkdown
          path={note.data.path}
          content={note.data.content}
          notePaths={notePaths}
          assetPaths={assetPaths}
          editable={editable}
          editsDisabled={edits.pending}
          onAddAction={offset => open({ offset })}
          onEditAction={target => open({ target })}
          onDeleteAction={target => void remove(target)}
        />
      )}
      <ActionDialog
        isOpen={dialog !== null}
        // An invalid marker has nothing to start from, but is still being edited.
        initial={dialog && "target" in dialog ? editing?.initial ?? { label: "", effects: [] } : undefined}
        labelOptional={editing?.labelOptional}
        onSave={action => void save(action)}
        onClose={() => setDialog(null)}
      />
    </section>
  );
}
