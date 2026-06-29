import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  FiAlertTriangle,
  FiArrowLeft,
  FiCheck,
  FiCopy,
  FiLink,
  FiRefreshCw,
  FiRotateCcw,
  FiZap,
} from "react-icons/fi";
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
  isVisible?: boolean;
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
export function NoteEditor({ note, isVisible = true, onClose, onUnsavedChange }: NoteEditorProps) {
  const isActive = useLocation().pathname === "/notes" && isVisible;
  const { draft, baseHash, eol, isDirty, setDraft, reset, markSaved } = useNoteDraft(note);
  const saveNote = useSaveNote();
  const reloadNote = useReloadNote();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState<"saving" | "reloading" | null>(null);
  // State lags behind a second call made before the next render.
  const inFlight = useRef(false);
  const [saved, setSaved] = useState(false);
  const [changedOnDisk, setChangedOnDisk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copy, setCopy] = useState<"copied" | "failed" | null>(null);
  /** The text area's value when text was last selected in it; null with only a cursor. */
  const [selectionIn, setSelectionIn] = useState<string | null>(null);
  const [insertion, setInsertion] = useState<Insertion | null>(null);

  // The dialog is rendered in a portal and must close when the editor is hidden.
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
  const save = (close = false) => run("saving", async () => {
    try {
      markSaved(await saveNote.mutateAsync({ path: note.path, content: draft, baseHash }));
      setSaved(true);
      if (close) onClose();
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
  const displayedText = textareaValue(draft);

  const stats = useMemo(() => {
    const lines = displayedText ? displayedText.split("\n").length : 0;
    const words = displayedText.trim() ? displayedText.trim().split(/\s+/).length : 0;
    return { lines, words };
  }, [displayedText]);

  const statusText = busy === "saving"
    ? "Saving…"
    : busy === "reloading"
      ? "Reloading…"
      : isDirty
        ? "Unsaved changes"
        : saved
          ? "Saved"
          : "";

  const statusTone = busy
    ? "busy"
    : isDirty
      ? "dirty"
      : saved
        ? "saved"
        : undefined;

  return (
    <>
      {/* The listener watches the keys of the controls inside; the div itself is not a control. */}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div className={styles.editor} onKeyDown={handleKeyDown}>
        <div className={styles.toolbar}>
          <div className={styles.toolbarGroup}>
            <Button
              variant="primary"
              size="sm"
              icon={<FiCheck aria-hidden="true" />}
              disabled={disabled}
              onClick={() => void save(true)}
            >
              Save and view
            </Button>
            <Button
              size="sm"
              icon={<FiRotateCcw aria-hidden="true" />}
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
          </div>

          <span className={styles.toolbarDivider} aria-hidden="true" />

          <div className={styles.toolbarGroup}>
            <Button
              size="sm"
              icon={<FiZap aria-hidden="true" />}
              disabled={disabled}
              onClick={() => openDialog(false)}
            >
              Insert action
            </Button>
            <Button
              size="sm"
              icon={<FiLink aria-hidden="true" />}
              disabled={disabled || selectionIn !== displayedText}
              onClick={() => openDialog(true)}
            >
              Make action link
            </Button>
          </div>

          <div className={styles.toolbarTrail}>
            <p className={styles.status} data-tone={statusTone} role="status">
              {statusText}
            </p>
            <Button
              size="sm"
              variant="ghost"
              icon={<FiArrowLeft aria-hidden="true" />}
              disabled={disabled}
              onClick={() => {
                if (!isDirty || confirm("Discard your unsaved changes to this note?")) onClose();
              }}
            >
              Back to note
            </Button>
          </div>
        </div>

        {changedOnDisk && (
          <div role="alert" className={styles.problemCard}>
            <div className={styles.problemHeader}>
              <FiAlertTriangle className={styles.problemIcon} aria-hidden="true" />
              <p>This note changed on disk. Your changes were not saved.</p>
            </div>
            <div className={styles.problemActions}>
              <Button size="sm" icon={<FiRefreshCw aria-hidden="true" />} disabled={disabled} onClick={reload}>
                Reload
              </Button>
              <Button size="sm" icon={<FiCopy aria-hidden="true" />} onClick={() => void copyDraft()}>
                Copy my text
              </Button>
              {copy === "copied" && <span className={styles.copiedNote}>Copied.</span>}
            </div>
            {copy === "failed" && (
              <label className={styles.fallback}>
                Copying failed. Select your text here and copy it.
                <textarea className={styles.text} readOnly rows={8} value={displayedText} />
              </label>
            )}
          </div>
        )}

        {error && (
          <div role="alert" className={styles.problemCard}>
            <div className={styles.problemHeader}>
              <FiAlertTriangle className={styles.problemIcon} aria-hidden="true" />
              <p>{error}</p>
            </div>
          </div>
        )}

        <div className={styles.canvas}>
          <textarea
            ref={textarea}
            className={`${styles.text} ${styles.main}`}
            aria-label="Note text"
            spellCheck={false}
            readOnly={disabled}
            value={displayedText}
            onChange={event => setDraft(applyTextareaEdit(draft, event.target.value, eol))}
          />
          <div className={styles.editorFooter}>
            <span>
              {stats.lines} {stats.lines === 1 ? "line" : "lines"} · {stats.words} {stats.words === 1 ? "word" : "words"}
            </span>
            <span className={styles.shortcutHint}>
              <kbd>Ctrl</kbd>+<kbd>S</kbd> to save in place
            </span>
          </div>
        </div>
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
