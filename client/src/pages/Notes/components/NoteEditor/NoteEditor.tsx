import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type Dispatch, type KeyboardEvent, type SetStateAction } from "react";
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
import { applyTextareaEdit, sourceOffset, textareaValue, useStoredNoteDraft, type DraftState } from "../../hooks/useNoteDraft.js";
import type { NoteEditSession } from "../../services/noteTabSession.js";
import { ActionDialog } from "../ActionDialog/ActionDialog.js";
import { actionTrigger, caretAnchor } from "./actionTrigger.js";
import styles from "./NoteEditor.module.css";

interface NoteEditorProps {
  note: NoteDTO | undefined;
  session: NoteEditSession;
  updateSession: Dispatch<SetStateAction<NoteEditSession>>;
  isVisible?: boolean;
  onClose: () => void;
}

/** An open action dialog, with the draft its offsets were read from. */
interface Insertion {
  source: string;
  start: number;
  end: number;
  asLink: boolean;
  anchor?: ReturnType<typeof caretAnchor>;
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
export function NoteEditor({ note, session, updateSession, isVisible = true, onClose }: NoteEditorProps) {
  const isActive = useLocation().pathname === "/notes" && isVisible;
  const updateDraft = useCallback((update: SetStateAction<DraftState>) => {
    updateSession(current => {
      const draft = typeof update === "function" ? update(current.draft) : update;
      return draft === current.draft ? current : { ...current, draft };
    });
  }, [updateSession]);
  const { draft, baseHash, eol, isDirty, setDraft, reset, markSaved } = useStoredNoteDraft(note, session.draft, updateDraft);
  const { path, busy, saved, changedOnDisk, error, copy, textarea: position } = session;
  const updateStatus = (next: Partial<Pick<NoteEditSession, "busy" | "saved" | "changedOnDisk" | "error" | "copy">>) =>
    updateSession(current => ({ ...current, ...next }));
  const saveNote = useSaveNote();
  const reloadNote = useReloadNote();
  const textarea = useRef<HTMLTextAreaElement>(null);
  // State lags behind a second call made before the next render.
  const inFlight = useRef(false);
  /** The text area's value when text was last selected in it; null with only a cursor. */
  const [selectionIn, setSelectionIn] = useState<string | null>(null);
  const [insertion, setInsertion] = useState<Insertion | null>(null);
  const pendingCaret = useRef<number | null>(null);

  useLayoutEffect(() => {
    const field = textarea.current;
    if (pendingCaret.current === null || !field) return;
    field.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [draft]);

  // The dialog is rendered in a portal and must close when the editor is hidden.
  if (insertion && !isActive) setInsertion(null);

  useLayoutEffect(() => {
    const field = textarea.current;
    if (!isActive || !field) return;
    position.restore(field);
    return () => position.rememberSelection(field);
  }, [isActive, position]);

  // React's `onSelect` misses some selection changes in a text area, so listen to the browser's own.
  useEffect(() => {
    const field = textarea.current;
    if (!field) return;
    const read = () => setSelectionIn(field.selectionStart === field.selectionEnd ? null : field.value);
    read();
    document.addEventListener("selectionchange", read);
    field.addEventListener("select", read);
    return () => {
      document.removeEventListener("selectionchange", read);
      field.removeEventListener("select", read);
    };
  }, []);

  const run = async (kind: "saving" | "reloading", task: () => Promise<void>) => {
    if (busy || inFlight.current) return;
    inFlight.current = true;
    updateStatus({ busy: kind, error: null });
    try {
      await task();
    } finally {
      inFlight.current = false;
      updateStatus({ busy: null });
    }
  };

  // A refused save is never retried, and never sent with a newer hash than the draft's.
  const save = (close = false) => run("saving", async () => {
    try {
      markSaved(await saveNote.mutateAsync({ path, content: draft, baseHash }));
      updateStatus({ saved: true, changedOnDisk: false, copy: null });
      if (close) onClose();
    } catch (failure) {
      if (isNoteChangedError(failure)) updateStatus({ changedOnDisk: true });
      else updateStatus({ error: "Your changes were not saved: " + messageOf(failure, "Failed to save the note") });
    }
  });

  const reload = () => {
    if (isDirty && !confirm("Reload this note? Your unsaved changes will be lost.")) return;
    void run("reloading", async () => {
      try {
        reset(await reloadNote(path));
        updateStatus({ changedOnDisk: false, copy: null });
      } catch (failure) {
        updateStatus({ error: "The note could not be reloaded: " + messageOf(failure, "Failed to load the note") });
      }
    });
  };

  const copyDraft = async () => {
    try {
      await navigator.clipboard.writeText(draft);
      updateStatus({ copy: "copied" });
    } catch {
      updateStatus({ copy: "failed" });
    }
  };

  const openDialog = (asLink: boolean) => {
    const field = textarea.current;
    if (!field) return;
    updateStatus({ error: null });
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
      updateStatus({ error: "The note changed while the dialog was open. Nothing was inserted." });
      return;
    }
    const result = insertion.anchor
      ? insertInlineAction(source.slice(0, start) + source.slice(end), start, action)
      : asLink
        ? wrapAsLink(draft, start, end, action)
        : insertAtCursor(draft, start, action);
    if (!result.ok) {
      updateStatus({ error: result.error });
      return;
    }
    if (insertion.anchor) {
      const tailLength = source.length - end;
      pendingCaret.current = textareaValue(result.value.slice(0, result.value.length - tailLength)).length;
    }
    setDraft(result.value);
  };

  const changeText = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const field = event.currentTarget;
    const next = applyTextareaEdit(draft, field.value, eol);
    setDraft(next);
    const input = event.nativeEvent as InputEvent;
    const caret = field.selectionStart;
    if (input.inputType !== "insertText" || input.isComposing || input.data !== "%" || caret !== field.selectionEnd
      || field.value.slice(0, caret - 1) + field.value.slice(caret) !== displayedText) return;
    const range = actionTrigger(next, caret);
    if (!range) return;
    updateStatus({ error: null });
    setInsertion({ source: next, ...range, asLink: false, anchor: caretAnchor(field, caret) });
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
                reset(note ?? { path, content: session.draft.saved, hash: baseHash });
                updateStatus({ error: null, changedOnDisk: false, copy: null });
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
            onChange={changeText}
            onScroll={event => {
              if (isActive) position.rememberScroll(event.currentTarget);
            }}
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
        mode={insertion?.asLink ? "link" : "add"}
        linkText={insertion?.asLink ? insertion.source.slice(insertion.start, insertion.end).trim() : undefined}
        labelOptional={insertion?.asLink}
        anchor={insertion?.anchor}
        returnFocusRef={insertion?.anchor ? textarea : undefined}
        onSave={insert}
        onClose={() => setInsertion(null)}
      />
    </>
  );
}
