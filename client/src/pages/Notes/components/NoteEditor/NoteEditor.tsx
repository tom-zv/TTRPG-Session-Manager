import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type ClipboardEvent,
  type Dispatch,
  type KeyboardEvent,
  type SetStateAction,
} from "react";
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
import type { NoteDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import { uploadNoteImage, type NoteImageContentType } from "../../api/uploadNoteImage.js";
import { NOTE_KEYS } from "../../api/query/keys.js";
import { isNoteChangedError, useReloadNote, useSaveNote } from "../../api/query/useNoteQueries.js";
import { recoveryProblemText, useDraftRecoveryContext } from "../../hooks/useDraftRecovery.js";
import { applyTextareaEdit, sourceOffset, textareaValue, useStoredNoteDraft, type DraftState } from "../../hooks/useNoteDraft.js";
import { rebindToVault, withDraft, type NoteEditSession } from "../../services/noteTabSession.js";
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

type PasteState =
  | { kind: "uploading" }
  | { kind: "pending"; link: string }
  | { kind: "error"; message: string }
  | null;

interface PasteSnapshot {
  state: PasteState;
  notice: string | null;
}

interface PasteEntry {
  subscribers: number;
  mountGeneration: number;
  inFlight: boolean;
  snapshot: PasteSnapshot;
  listeners: Set<() => void>;
}

const MAX_PASTED_IMAGE_BYTES = 8 * 1024 * 1024;
const IDLE_PASTE_SNAPSHOT: PasteSnapshot = { state: null, notice: null };
const pasteEntries = new Map<symbol, PasteEntry>();

function pasteEntry(sessionId: symbol): PasteEntry {
  let entry = pasteEntries.get(sessionId);
  if (!entry) {
    entry = {
      subscribers: 0,
      mountGeneration: 0,
      inFlight: false,
      snapshot: IDLE_PASTE_SNAPSHOT,
      listeners: new Set(),
    };
    pasteEntries.set(sessionId, entry);
  }
  return entry;
}

function publishPasteSnapshot(entry: PasteEntry, state: PasteState, notice: string | null = null) {
  entry.snapshot = { state, notice };
  entry.listeners.forEach(listener => listener());
}

function subscribeToPasteSession(sessionId: symbol, listener: () => void) {
  const entry = pasteEntry(sessionId);
  entry.listeners.add(listener);
  entry.subscribers += 1;
  entry.mountGeneration += 1;
  return () => {
    entry.listeners.delete(listener);
    entry.subscribers = Math.max(0, entry.subscribers - 1);
    if (entry.subscribers !== 0 || entry.inFlight) return;
    queueMicrotask(() => {
      if (pasteEntries.get(sessionId) === entry && entry.subscribers === 0 && !entry.inFlight) {
        pasteEntries.delete(sessionId);
      }
    });
  };
}

function clearPasteSession(sessionId: symbol) {
  const entry = pasteEntries.get(sessionId);
  if (!entry) return;
  pasteEntries.delete(sessionId);
  entry.snapshot = IDLE_PASTE_SNAPSHOT;
  entry.listeners.forEach(listener => listener());
}

function usePasteSession(sessionId: symbol) {
  const subscribe = useCallback(
    (listener: () => void) => subscribeToPasteSession(sessionId, listener),
    [sessionId],
  );
  const getSnapshot = useCallback(
    () => pasteEntries.get(sessionId)?.snapshot ?? IDLE_PASTE_SNAPSHOT,
    [sessionId],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const isImageType = (type: string): type is NoteImageContentType =>
  type === "image/png" || type === "image/jpeg";

const comparePaths = (a: string, b: string) => {
  const lowerA = a.toLowerCase();
  const lowerB = b.toLowerCase();
  return lowerA < lowerB ? -1 : lowerA > lowerB ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

const encodePathSegment = (segment: string) =>
  encodeURIComponent(segment).replace(/\(/g, "%28").replace(/\)/g, "%29");

function imageLink(notePath: string, assetPath: string): string {
  const noteSegments = notePath.split("/");
  const assetSegments = assetPath.split("/");
  noteSegments.pop();
  let shared = 0;
  while (shared < noteSegments.length && shared < assetSegments.length
    && noteSegments[shared] === assetSegments[shared]) shared += 1;
  const relative = [
    ...Array<string>(noteSegments.length - shared).fill(".."),
    ...assetSegments.slice(shared),
  ];
  return "![](" + relative.map(encodePathSegment).join("/") + ")";
}

function pastedImage(data: DataTransfer): { file: File; contentType: NoteImageContentType } | null {
  for (const item of Array.from(data.items)) {
    if (item.kind !== "file" || !isImageType(item.type)) continue;
    const file = item.getAsFile();
    if (file) return { file, contentType: item.type };
  }
  const file = Array.from(data.files).find(candidate => isImageType(candidate.type));
  return file ? { file, contentType: file.type as NoteImageContentType } : null;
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
  const queryClient = useQueryClient();
  const pasteSnapshot = usePasteSession(session.id);
  const draftRevisionRef = useRef(0);
  const updateDraft = useCallback((update: SetStateAction<DraftState>) => {
    updateSession(current => {
      const draft = typeof update === "function" ? update(current.draft) : update;
      if (draft === current.draft) return current;
      draftRevisionRef.current += 1;
      return withDraft(current, draft);
    });
  }, [updateSession]);
  const { draft, baseHash, eol, isDirty, setDraft, reset, markSaved } = useStoredNoteDraft(note, session.draft, updateDraft);
  const { path, busy, saved, changedOnDisk, restoreWarning, error, copy, textarea: position } = session;
  type Status = Pick<NoteEditSession, "busy" | "saved" | "changedOnDisk" | "restoreWarning" | "error" | "copy">;
  const updateStatus = (next: Partial<Status>) => updateSession(current => ({ ...current, ...next }));
  const recovery = useDraftRecoveryContext();
  const saveNote = useSaveNote();
  const reloadNote = useReloadNote();
  const textarea = useRef<HTMLTextAreaElement>(null);
  // State lags behind a second call made before the next render.
  const inFlight = useRef(false);
  /** The text area's value when text was last selected in it; null with only a cursor. */
  const [selectionIn, setSelectionIn] = useState<string | null>(null);
  const [insertion, setInsertion] = useState<Insertion | null>(null);
  const pendingCaret = useRef<number | null>(null);
  const handledPasteEvents = useRef(new WeakSet<object>());
  const mountedRef = useRef(true);
  const latestSessionIdRef = useRef(session.id);
  const latestDraftRef = useRef(draft);
  const latestRevisionRef = useRef(session.revision);
  const latestBusyRef = useRef(busy);
  const latestActiveRef = useRef(isActive);
  const activeRevisionRef = useRef(0);
  const selectionRevisionRef = useRef(0);
  const lastSelectionRef = useRef<[number, number] | null>(null);
  if (latestActiveRef.current && !isActive) activeRevisionRef.current += 1;
  latestSessionIdRef.current = session.id;
  latestDraftRef.current = draft;
  latestRevisionRef.current = session.revision;
  latestBusyRef.current = busy;
  latestActiveRef.current = isActive;

  useLayoutEffect(() => {
    const field = textarea.current;
    if (pendingCaret.current === null || !field) return;
    field.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  }, [draft]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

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
    const read = () => {
      const selection: [number, number] = [field.selectionStart, field.selectionEnd];
      const previous = lastSelectionRef.current;
      if (previous && (previous[0] !== selection[0] || previous[1] !== selection[1])) {
        selectionRevisionRef.current += 1;
      }
      lastSelectionRef.current = selection;
      setSelectionIn(field.selectionStart === field.selectionEnd ? null : field.value);
    };
    read();
    document.addEventListener("selectionchange", read);
    field.addEventListener("select", read);
    return () => {
      document.removeEventListener("selectionchange", read);
      field.removeEventListener("select", read);
    };
  }, []);

  const currentVaultId = recovery?.currentVaultId ?? null;
  // A draft loaded from a vault can only be saved while the workspace confirms that exact vault.
  const vaultChanged = session.vaultId !== null && currentVaultId !== null && currentVaultId !== session.vaultId;
  const vaultUnverified = recovery !== null && session.vaultId !== null && currentVaultId === null;
  const vaultBlocked = vaultChanged || vaultUnverified;
  const checking = session.restoreChecking;
  /** True while a save or reload is under way, including one started earlier in this render. */
  const isBusy = () => inFlight.current || latestBusyRef.current !== null;

  /** What the draft is when an operation starts, to tell afterwards whether it changed meanwhile. */
  const draftMark = () => ({ revision: session.revision, draft, edits: draftRevisionRef.current });
  const unchangedSince = (mark: ReturnType<typeof draftMark>) =>
    latestRevisionRef.current === mark.revision
    && latestDraftRef.current === mark.draft
    && draftRevisionRef.current === mark.edits;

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

  // A refused save is never retried, and never sent with a newer hash than the draft's. A restored
  // draft waits for its check on disk, and a draft of another vault is never sent to this one.
  const save = (close = false) => {
    if (checking || vaultBlocked) return;
    return run("saving", async () => {
      // A change during the save makes a newer revision, whose recovery copy must outlive this save.
      const started = draftMark();
      const clearRecoveryCopy = recovery?.beginSave(session.draftId);
      try {
        const savedNote = await saveNote.mutateAsync({ path, content: draft, baseHash });
        const unchanged = unchangedSince(started);
        markSaved(savedNote);
        clearRecoveryCopy?.(started.revision);
        updateStatus({ saved: true, changedOnDisk: false, restoreWarning: null, copy: null });
        // A newer edit or an image still waiting to be inserted keeps the editor open.
        const paste = pasteEntries.get(session.id);
        if (close && unchanged && !paste?.inFlight && !paste?.snapshot.state) {
          clearPasteSession(session.id);
          onClose();
        }
      } catch (failure) {
        if (isNoteChangedError(failure)) updateStatus({ changedOnDisk: true });
        else updateStatus({ error: "Your changes were not saved: " + messageOf(failure, "Failed to save the note") });
      }
    });
  };

  const reload = () => {
    if (isDirty && !confirm("Reload this note? Your unsaved changes will be lost.")) return;
    const started = draftMark();
    // Reloading reads the vault the workspace shows now, so the draft belongs to it afterwards.
    const reloadVaultId = currentVaultId;
    void run("reloading", async () => {
      try {
        const loaded = await reloadNote(path);
        if (!unchangedSince(started)) {
          updateStatus({ error: "The note was not reloaded because your text changed while it loaded. Your latest text is kept." });
          return;
        }
        reset(loaded);
        updateSession(current => ({
          ...(reloadVaultId !== null && current.vaultId !== reloadVaultId ? rebindToVault(current, reloadVaultId) : current),
          changedOnDisk: false,
          restoreWarning: null,
          copy: null,
        }));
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
    if (isBusy()) {
      updateStatus({ error: "Nothing was inserted while the note was saving or reloading." });
      return;
    }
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
    latestDraftRef.current = next;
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

  const insertLink = (source: string, start: number, end: number, link: string) => {
    const next = source.slice(0, start) + link + source.slice(end);
    latestDraftRef.current = next;
    setDraft(next);
    pendingCaret.current = textareaValue(source.slice(0, start) + link).length;
  };

  const insertPendingImage = () => {
    const entry = pasteEntries.get(session.id);
    const pending = entry?.snapshot.state;
    // Saving or reloading would not see the link; it stays offered until that finishes.
    if (!entry || pending?.kind !== "pending" || isBusy()) return;
    publishPasteSnapshot(entry, null);
    const field = textarea.current;
    if (!mountedRef.current || !field || !latestActiveRef.current) return;
    const source = latestDraftRef.current;
    insertLink(
      source,
      sourceOffset(source, field.selectionStart),
      sourceOffset(source, field.selectionEnd),
      pending.link,
    );
  };

  const pasteImage = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = pastedImage(event.clipboardData);
    if (!pasted) return;
    event.preventDefault();
    if (handledPasteEvents.current.has(event.nativeEvent)) return;
    const entry = pasteEntry(session.id);
    if (entry.inFlight) {
      publishPasteSnapshot(
        entry,
        entry.snapshot.state,
        "An image paste is already uploading. Wait for it to finish before pasting another image.",
      );
      return;
    }
    if (entry.snapshot.state?.kind === "pending") {
      publishPasteSnapshot(
        entry,
        entry.snapshot.state,
        "An uploaded image is waiting to be inserted. Choose Insert at cursor or Dismiss before pasting another image.",
      );
      return;
    }
    handledPasteEvents.current.add(event.nativeEvent);
    if (pasted.file.size > MAX_PASTED_IMAGE_BYTES) {
      publishPasteSnapshot(entry, {
        kind: "error",
        message: "The pasted image is larger than 8 MiB. Your draft was not changed.",
      });
      return;
    }
    const field = event.currentTarget;
    const editSessionId = session.id;
    const capturedDraft = draft;
    const selectionStart = field.selectionStart;
    const selectionEnd = field.selectionEnd;
    const start = sourceOffset(capturedDraft, selectionStart);
    const end = sourceOffset(capturedDraft, selectionEnd);
    const draftRevision = draftRevisionRef.current;
    const selectionRevision = selectionRevisionRef.current;
    const activeRevision = activeRevisionRef.current;
    const mountGeneration = entry.mountGeneration;
    entry.inFlight = true;
    publishPasteSnapshot(entry, { kind: "uploading" });

    void (async () => {
      try {
        const uploaded = await uploadNoteImage(path, pasted.file, pasted.contentType);
        queryClient.setQueryData<NoteTreeDTO>(NOTE_KEYS.tree(), tree => {
          if (!tree || tree.assets.includes(uploaded.path)) return tree;
          return { ...tree, assets: [...tree.assets, uploaded.path].sort(comparePaths) };
        });
        await queryClient.invalidateQueries({ queryKey: NOTE_KEYS.tree(), exact: true }, { cancelRefetch: false });
        if (pasteEntries.get(editSessionId) !== entry || entry.subscribers === 0) {
          if (pasteEntries.get(editSessionId) === entry) pasteEntries.delete(editSessionId);
          return;
        }

        const link = imageLink(path, uploaded.path);
        if (entry.mountGeneration !== mountGeneration) {
          publishPasteSnapshot(entry, { kind: "pending", link });
          return;
        }
        if (!mountedRef.current || latestSessionIdRef.current !== editSessionId) return;
        const currentField = textarea.current;
        // While saving or reloading the text is read-only: the link waits for Insert at cursor.
        if (
          !isBusy()
          && latestDraftRef.current === capturedDraft
          && draftRevisionRef.current === draftRevision
          && selectionRevisionRef.current === selectionRevision
          && activeRevisionRef.current === activeRevision
          && latestActiveRef.current
          && currentField === field
          && currentField.selectionStart === selectionStart
          && currentField.selectionEnd === selectionEnd
        ) {
          insertLink(capturedDraft, start, end, link);
          publishPasteSnapshot(entry, null);
        } else {
          publishPasteSnapshot(entry, { kind: "pending", link });
        }
      } catch (failure) {
        if (pasteEntries.get(editSessionId) !== entry || entry.subscribers === 0) {
          if (pasteEntries.get(editSessionId) === entry) pasteEntries.delete(editSessionId);
          return;
        }
        publishPasteSnapshot(entry, {
          kind: "error",
          message: "The image could not be pasted: " + messageOf(failure, "Failed to upload the image"),
        });
      } finally {
        entry.inFlight = false;
        if (pasteEntries.get(editSessionId) === entry && entry.subscribers === 0) {
          pasteEntries.delete(editSessionId);
        }
      }
    })();
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    void save();
  };

  const disabled = busy !== null;
  const displayedText = textareaValue(draft);
  const recoveryFailure = session.checkpoint.stored === session.revision ? null : session.checkpoint.failure;

  const stats = useMemo(() => {
    const lines = displayedText ? displayedText.split("\n").length : 0;
    const words = displayedText.trim() ? displayedText.trim().split(/\s+/).length : 0;
    return { lines, words };
  }, [displayedText]);

  const statusText = busy === "saving"
    ? "Saving…"
    : busy === "reloading"
      ? "Reloading…"
      : checking
        ? "Checking note on disk…"
        : isDirty
        ? "Unsaved changes"
        : saved
          ? "Saved"
          : "";

  const statusTone = busy || checking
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
              disabled={disabled || checking || vaultBlocked}
              onClick={() => void save(true)}
            >
              Save and view
            </Button>
            <Button
              size="sm"
              icon={<FiRotateCcw aria-hidden="true" />}
              disabled={disabled || !isDirty}
              onClick={() => {
                // Discard is final: the local recovery copy goes too, so it cannot come back on reload.
                // A failure to remove it is reported by the workspace.
                recovery?.discard(session.draftId);
                reset(note ?? { path, content: session.draft.saved, hash: baseHash });
                updateStatus({ error: null, changedOnDisk: false, restoreWarning: null, copy: null });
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
                if (isDirty && !confirm(
                  "Discard your unsaved changes to this note? They will be lost, and any recovery copy kept in this browser will be deleted.",
                )) return;
                if (isDirty) recovery?.discard(session.draftId);
                clearPasteSession(session.id);
                onClose();
              }}
            >
              Back to note
            </Button>
          </div>
        </div>

        {vaultBlocked && (
          <div role="alert" className={styles.problemCard}>
            <div className={styles.problemHeader}>
              <FiAlertTriangle className={styles.problemIcon} aria-hidden="true" />
              <p>
                {vaultChanged
                  ? "The notes vault changed since this draft was opened, so it cannot be saved here. Copy your text, or reload the note from the current vault. The draft stays recoverable for its own vault."
                  : "The connected notes vault could not be verified right now, so saving is paused to protect your files. Refresh the vault or copy your text."}
              </p>
            </div>
            <div className={styles.problemActions}>
              {vaultChanged && (
                <Button size="sm" icon={<FiRefreshCw aria-hidden="true" />} disabled={disabled} onClick={reload}>
                  Reload
                </Button>
              )}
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

        {!vaultBlocked && (changedOnDisk || restoreWarning) && (
          <div role="alert" className={styles.problemCard}>
            <div className={styles.problemHeader}>
              <FiAlertTriangle className={styles.problemIcon} aria-hidden="true" />
              <p>
                {changedOnDisk
                  ? "This note changed on disk. Your changes were not saved."
                  : restoreWarning === "changed"
                    ? "This note changed on disk after this draft was started. Saving it will be refused, so the other version stays. Reload the note or copy your text."
                    : "This note is no longer in the vault. Saving cannot recreate it, so copy your text to keep it."}
              </p>
            </div>
            <div className={styles.problemActions}>
              {(changedOnDisk || restoreWarning === "changed") && (
                <Button size="sm" icon={<FiRefreshCw aria-hidden="true" />} disabled={disabled} onClick={reload}>
                  Reload
                </Button>
              )}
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

        {recovery?.available && isDirty && recoveryFailure && (
          <div className={styles.pasteCard} role="status">
            No recovery copy of these changes could be kept: {recoveryProblemText(recoveryFailure.kind)}.
            Your text is still here; save it to keep it.
          </div>
        )}

        {pasteSnapshot.state?.kind === "uploading" && (
          <div className={styles.pasteCard} role="status">
            Uploading pasted image…
          </div>
        )}

        {pasteSnapshot.state?.kind === "pending" && (
          <div className={styles.pasteCard} role="status">
            <p>The image was uploaded, but the draft or cursor changed. Insert it at the current cursor?</p>
            <div className={styles.pasteActions}>
              <Button size="sm" disabled={disabled} onClick={insertPendingImage}>Insert at cursor</Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  const entry = pasteEntries.get(session.id);
                  if (entry) publishPasteSnapshot(entry, null);
                }}
              >
                Dismiss
              </Button>
            </div>
          </div>
        )}

        {pasteSnapshot.state?.kind === "error" && (
          <div role="alert" className={styles.problemCard}>
            <div className={styles.problemHeader}>
              <FiAlertTriangle className={styles.problemIcon} aria-hidden="true" />
              <p>{pasteSnapshot.state.message}</p>
            </div>
            <div className={styles.problemActions}>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  const entry = pasteEntries.get(session.id);
                  if (entry) publishPasteSnapshot(entry, null);
                }}
              >
                Dismiss
              </Button>
            </div>
          </div>
        )}

        {pasteSnapshot.notice && (
          <div className={styles.pasteCard} role="status">
            {pasteSnapshot.notice}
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
            onPaste={pasteImage}
            onScroll={event => {
              if (isActive) position.rememberScroll(event.currentTarget);
            }}
          />
          <div className={styles.editorFooter}>
            <span>
              {stats.lines} {stats.lines === 1 ? "line" : "lines"} · {stats.words} {stats.words === 1 ? "word" : "words"}
            </span>
            <span role="status">
              {recovery?.available && isDirty && !recoveryFailure && session.checkpoint.stored !== null
                ? "Recovery copy kept in this browser"
                : ""}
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
