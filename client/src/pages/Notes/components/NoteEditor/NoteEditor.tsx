import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useLocation } from "react-router-dom";
import { insertBlockAction, insertInlineAction, wrapAsLink } from "shared/domain/notes/actionEdit.js";
import type { NoteAction, ParseResult } from "shared/domain/notes/types.js";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import { isNoteChangedError, useReloadNote, useSaveNote } from "../../api/query/useNoteQueries.js";
import { applyTextareaEdit, sourceOffset, textareaValue, useNoteDraft } from "../../hooks/useNoteDraft.js";
import { ActionDialog } from "../ActionDialog/ActionDialog.js";
import styles from "./NoteEditor.module.css";

interface NoteEditorProps {
  note: NoteDTO;
  onClose: () => void;
  onUnsavedChange?: (hasUnsavedChanges: boolean) => void;
}

/** An open action dialog, with the draft its offsets were read from. */
interface Insertion {
  source: string;
  start: number;
  end: number;
  asLink: boolean;
}

/** A block marker when only whitespace precedes the cursor on its line, otherwise an inline one. */
function insertAtCursor(text: string, offset: number, action: NoteAction): ParseResult<string> {
  const textStart = sourceOffset(text, 0);
  let lineStart = offset;
  while (lineStart > textStart && !/[\r\n]/.test(text.charAt(lineStart - 1))) lineStart -= 1;
  return text.slice(lineStart, offset).trim()
    ? insertInlineAction(text, offset, action)
    : insertBlockAction(text, lineStart, action);
}

const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/** A plain text editor for one note. Mount it with the note's path as its key. */
export function NoteEditor({ note, onClose, onUnsavedChange }: NoteEditorProps) {
  const isActive = useLocation().pathname === "/notes";
  const { draft, baseHash, eol, isDirty, setDraft, reset, markSaved } = useNoteDraft(note);
  const saveNote = useSaveNote();
  const reloadNote = useReloadNote();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState<"saving" | "reloading" | null>(null);
  // State lags behind a second call made before the next render.
  const inFlight = useRef(false);
  const [changedOnDisk, setChangedOnDisk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copy, setCopy] = useState<"copied" | "failed" | null>(null);
  /** The text area's value when text was last selected in it; null with only a cursor. */
  const [selectionIn, setSelectionIn] = useState<string | null>(null);
  const [insertion, setInsertion] = useState<Insertion | null>(null);

  // The dialog must not float over another page.
  if (insertion && !isActive) setInsertion(null);

  useLayoutEffect(() => onUnsavedChange?.(isDirty), [isDirty, onUnsavedChange]);
  useLayoutEffect(() => () => onUnsavedChange?.(false), [onUnsavedChange]);

  // React's `onSelect` misses some selection changes in a text area, so listen to the browser's own.
  useEffect(() => {
    const field = textarea.current;
    if (!field) return;
    const read = () => setSelectionIn(field.selectionStart === field.selectionEnd ? null : field.value);
    document.addEventListener("selectionchange", read);
    field.addEventListener("select", read);
    return () => {
      document.removeEventListener("selectionchange", read);
      field.removeEventListener("select", read);
    };
  }, []);

  const run = async (kind: "saving" | "reloading", task: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(kind);
    setError(null);
    try {
      await task();
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  // A refused save is never retried, and never sent with a newer hash than the draft's.
  const save = () => run("saving", async () => {
    try {
      markSaved(await saveNote.mutateAsync({ path: note.path, content: draft, baseHash }));
      setChangedOnDisk(false);
      setCopy(null);
    } catch (failure) {
      if (isNoteChangedError(failure)) setChangedOnDisk(true);
      else setError("Your changes were not saved: " + messageOf(failure, "Failed to save the note"));
    }
  });

  const reload = () => {
    if (isDirty && !confirm("Reload this note? Your unsaved changes will be lost.")) return;
    void run("reloading", async () => {
      try {
        reset(await reloadNote(note.path));
        setChangedOnDisk(false);
        setCopy(null);
      } catch (failure) {
        setError("The note could not be reloaded: " + messageOf(failure, "Failed to load the note"));
      }
    });
  };

  const copyDraft = async () => {
    try {
      await navigator.clipboard.writeText(draft);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };

  const openDialog = (asLink: boolean) => {
    const field = textarea.current;
    if (!field) return;
    setError(null);
    setInsertion({
      source: draft,
      start: sourceOffset(draft, field.selectionStart),
      end: sourceOffset(draft, field.selectionEnd),
      asLink,
    });
  };

  const insert = (action: NoteAction) => {
    if (!insertion) return;
    setInsertion(null);
    const { source, start, end, asLink } = insertion;
    // An untouched draft can be replaced by a refetch under the open dialog.
    if (source !== draft) {
      setError("The note changed while the dialog was open. Nothing was inserted.");
      return;
    }
    const result = asLink ? wrapAsLink(draft, start, end, action) : insertAtCursor(draft, start, action);
    if (result.ok) setDraft(result.value);
    else setError(result.error);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    void save();
  };

  const disabled = busy !== null;

  return (
    <>
      {/* The listener watches the keys of the controls inside; the div itself is not a control. */}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div className={styles.editor} onKeyDown={handleKeyDown}>
        <div className={styles.toolbar}>
          <Button variant="primary" size="sm" disabled={disabled} onClick={() => void save()}>Save</Button>
          <Button
            size="sm"
            disabled={disabled || !isDirty}
            onClick={() => {
              reset(note);
              setError(null);
              setChangedOnDisk(false);
              setCopy(null);
            }}
          >
            Discard
          </Button>
          <Button size="sm" disabled={disabled} onClick={() => openDialog(false)}>Insert action</Button>
          <Button size="sm" disabled={disabled || selectionIn !== textareaValue(draft)} onClick={() => openDialog(true)}>
            Make action link
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={styles.close}
            disabled={disabled}
            onClick={() => {
              if (!isDirty || confirm("Discard your unsaved changes to this note?")) onClose();
            }}
          >
            View
          </Button>
        </div>
        <p className={styles.status} role="status">
          {busy === "saving" ? "Saving…" : busy === "reloading" ? "Reloading…" : isDirty ? "Unsaved changes" : ""}
        </p>
        {changedOnDisk && (
          <div role="alert" className={styles.problem}>
            <p>This note changed on disk. Your changes were not saved.</p>
            <div className={styles.toolbar}>
              <Button size="sm" disabled={disabled} onClick={reload}>Reload</Button>
              <Button size="sm" onClick={() => void copyDraft()}>Copy my text</Button>
              {copy === "copied" && <span>Copied.</span>}
            </div>
            {copy === "failed" && (
              <label className={styles.fallback}>
                Copying failed. Select your text here and copy it.
                <textarea className={styles.text} readOnly rows={8} value={textareaValue(draft)} />
              </label>
            )}
          </div>
        )}
        {error && <p role="alert" className={styles.problem}>{error}</p>}
        <textarea
          ref={textarea}
          className={`${styles.text} ${styles.main}`}
          aria-label="Note text"
          spellCheck={false}
          readOnly={disabled}
          value={textareaValue(draft)}
          onChange={event => setDraft(applyTextareaEdit(draft, event.target.value, eol))}
        />
      </div>
      <ActionDialog
        isOpen={insertion !== null}
        labelOptional={insertion?.asLink}
        onSave={insert}
        onClose={() => setInsertion(null)}
      />
    </>
  );
}
