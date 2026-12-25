import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type KeyboardEvent,
  type SetStateAction,
} from "react";
import {
  FiAlertTriangle,
  FiArrowLeft,
  FiCheck,
  FiClock,
  FiCode,
  FiColumns,
  FiCopy,
  FiLink,
  FiRefreshCw,
  FiRotateCcw,
  FiZap,
} from "react-icons/fi";
import { createPortal, flushSync } from "react-dom";
import { useLocation } from "react-router-dom";
import { deleteAction, insertBlockAction, insertInlineAction, placeAction, replaceAction, wrapAsLink } from "shared/domain/notes/actionEdit.js";
import { isFoundAction, scanActions, type FoundAction, type FoundCompendiumReference } from "shared/domain/notes/actionScanner.js";
import { describePicture, encodePath, pictureAt, relativePathTo, spliceFile } from "shared/domain/notes/fileLink.js";
import { isTableRow, spliceLink } from "shared/domain/notes/linkText.js";
import { isImageTarget, resolveVaultImage, resolveWikiTarget } from "shared/domain/notes/noteReferences.js";
import { insertReference, referenceWords, replaceReference, rewordReference } from "shared/domain/notes/referenceEdit.js";
import { hasRecap, type PlacedRecap } from "shared/domain/notes/recapBlock.js";
import type { CompendiumReference, NoteAction, ParseResult } from "shared/domain/notes/types.js";
import { isPdfPath } from "shared/domain/notes/vaultPath.js";
import type { NoteDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { Popover, type PopoverAnchor } from "src/components/Popover/Popover.js";
import { useDebouncedValue } from "src/hooks/useDebouncedValue.js";
import { uploadNoteImage, type NoteImageContentType } from "../../api/uploadNoteImage.js";
import { NOTE_KEYS } from "../../api/query/keys.js";
import { refreshReferences, useReloadNote } from "../../api/query/useNoteQueries.js";
import { recoveryProblemText, useDraftRecoveryContext } from "../../hooks/useDraftRecovery.js";
import { sourceOffset, textareaValue, useStoredNoteDraft, type DraftState } from "../../hooks/useNoteDraft.js";
import { useNoteSaving } from "../../hooks/useAutosave.js";
import { useAutosaveMode } from "../../services/autosaveMode.js";
import { autosaveProblem, editHandle, isChangedOnDisk, vaultProblem } from "../../services/noteSaver.js";
import { isWriting, writesSettled } from "../../services/noteWrites.js";
import { isEditDirty, NOTHING_PENDING, rebindToVault, withDraft, withText, type NoteEditSession } from "../../services/noteTabSession.js";
import { linkCount, useLinkRows } from "../../hooks/useLinkRows.js";
import { existingLink, linkAllowed, linkContext, type LinkRow } from "../../services/linkCompletion.js";
import { ActionDialog } from "../ActionDialog/ActionDialog.js";
import { CreateLinkedNote } from "../CreateLinkedNote.js";
import { LinkListbox, linkOptionId, LinkPopover } from "../NoteLinkList.js";
import { PictureDescription } from "../PictureDescription.js";
import { ReferencePicker } from "../ReferencePicker.js";
import { ReferenceWords } from "../ReferenceWords.js";
import {
  replaceSource,
  type ImageLookup,
  type NoteSurface,
  type ReferenceEdit,
  type SurfaceEdit,
  type SurfaceEvents,
  type SurfaceSettings,
} from "../../services/noteSurface.js";
import { useSourceMode } from "../../services/sourceMode.js";
import { clearMarkedLines, markSelection } from "../../services/markedLines.js";
import { actionTrigger } from "./actionTrigger.js";
import { linkKindIn, useEditorLinks } from "./EditorLinks.js";
import { InsertMenu } from "./InsertMenu.js";
import { SurfaceSlots, createSlots } from "./SurfaceSlots.js";
import { TableMenu, TableToolbar } from "./TableToolbar.js";
import { RecapDialog, type RecapPlace } from "./RecapDialog.js";
import { TemplateDialog } from "./TemplateDialog.js";
import { VaultFilePicker, type PickedFile } from "./VaultFilePicker.js";
import { loadedSurface, loadSurface } from "./surface/loadSurface.js";
import type { EditorTableState, TableCommand } from "./surface/noteSurface.js";
import { ConflictDialog, type Conflict } from "../NoteHistory/ConflictDialog.js";
import linkStyles from "../NoteLinkList.module.css";
import styles from "./NoteEditor.module.css";

interface NoteEditorProps {
  note: NoteDTO | undefined;
  session: NoteEditSession;
  /** Changes the session at once, or not at all when it is over. */
  updateSession: Dispatch<SetStateAction<NoteEditSession>>;
  isVisible?: boolean;
  onClose: () => void;
  /** Opens a note in a new tab of this pane, in the editor when `edit` is set, at `fragment`. */
  onOpenNewTab?: (path: string, edit: boolean, fragment?: string) => void;
  /** Shows a linked passage in the pane beside. */
  onOpenBeside?: (path: string, fragment: string | undefined) => void;
  /** Where the editing commands go, such as the note's header; they stay above the text without it. */
  commandsSlot?: HTMLElement | null;
  /** Opens the note's earlier versions; without it there is no such command. */
  onOpenHistory?: (button: HTMLButtonElement) => void;
  /** Seed the initial undo step from `session.draft.saved` when opening a newly templated note. */
  initialUndoFromEmpty?: boolean;
  /** A dialog of the view around it is open over the text, which then stays as it is. */
  isCovered?: boolean;
  /** Why the note could not be read, shown with the editor's other notices. */
  loadError?: string | null;
}

/** The bolt over a line, as an action link is drawn in the text. */
function ActionLinkIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13 2 5 11.5h6L10 18l8-9.5h-6z" />
      <path d="M4 22h16" />
    </svg>
  );
}

/** An open action picker, with the draft its offsets were read from. */
interface Insertion {
  source: string;
  start: number;
  end: number;
  asLink: boolean;
  anchor: PopoverAnchor;
  /** Opened by typing `%%`, which the action replaces. */
  inline: boolean;
  /** The action being edited, instead of a new one. */
  editing?: FoundAction;
}

/** An open completion list, with the draft its link was read from. */
interface Completion {
  source: string;
  sessionId: symbol;
  /** Where the link starts, and the caret, as offsets in the shown text. */
  start: number;
  caret: number;
  /** Selected text that typing `[[` put back after the caret, to be the label. */
  label?: string;
  anchor: PopoverAnchor;
}

/** The open **Link to note** list: what it replaces, as offsets in the shown text. */
interface LinkCommand {
  source: string;
  sessionId: symbol;
  start: number;
  end: number;
  embed: boolean;
  label?: string;
  query: string;
  anchor: PopoverAnchor;
}

/** The note a link names but the vault lacks, being created; offsets are the shown text's. */
interface Creating {
  source: string;
  sessionId: symbol;
  start: number;
  end: number;
  name: string;
  embed: boolean;
  label?: string;
  /** Asked for by following the link, which is written already. */
  isWritten?: boolean;
}

/** The open **Insert template** dialog: the draft and selection it was opened on. */
interface TemplateInsertion {
  source: string;
  sessionId: symbol;
  start: number;
  end: number;
  isEmptyNote: boolean;
}

/** The open **Insert picture or PDF** dialog: the draft it was opened on, and the selection as offsets in the shown text. */
interface FileInsertion {
  source: string;
  sessionId: symbol;
  start: number;
  end: number;
  /** The selected words, when a link can have them. */
  label?: string;
}

/** A picture whose description is being edited: its link's offset in the draft it was opened on. */
interface Describing {
  source: string;
  sessionId: symbol;
  offset: number;
  picture: string;
  description: string;
}

/** Words about to refer to a record of the Compendium, or a reference being changed, in the draft it was opened on. */
type Referring = { source: string; sessionId: symbol } & (
  /** Offsets in the source, and the selected words, if any. */
  | { edit: "insert"; start: number; end: number; words?: string }
  | { edit: "record" | "words"; target: FoundCompendiumReference; words: string }
);

/** Text a link label cannot hold. */
const NOT_A_LABEL = /[[\]|\r\n]/;

/** A link to place: what it writes and the note it must lead to. */
type ChosenLink = Parameters<Parameters<typeof LinkPopover>[0]["onPick"]>[0];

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

const imageLink = (notePath: string, assetPath: string) => `![](${encodePath(relativePathTo(assetPath, notePath))})`;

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
  if (text.slice(lineStart, offset).trim()) return insertInlineAction(text, offset, action);
  // Between two quoted lines the cue takes their quote marks, so that a quote or round stays whole.
  return /^[ \t]*>/.test(text.slice(lineStart))
    ? placeAction(text, { at: "row", offset: lineStart }, action)
    : insertBlockAction(text, lineStart, action);
}

/** What the picker starts from: a link without a label of its own shows none. */
function editedAction(source: string, { action, wrapped }: FoundAction): NoteAction {
  const phrase = wrapped && source.slice(wrapped.start, wrapped.end).trim();
  return action.label === phrase ? { ...action, label: "" } : action;
}

const messageOf = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/** Longer notes are counted when typing pauses. */
const COUNT_AT_ONCE = 100_000;

/** Up to this header width the table commands stand behind one button; as icons the whole bar takes about 830px. */
const COMPACT_COMMANDS_WIDTH = 980;

/** The Markdown editor for one note. Mount it with the note's path as its key. */
export function NoteEditor({
  note,
  session,
  updateSession,
  isVisible = true,
  onClose,
  onOpenNewTab,
  onOpenBeside,
  commandsSlot,
  onOpenHistory,
  initialUndoFromEmpty = false,
  isCovered = false,
  loadError,
}: NoteEditorProps) {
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
  const { path, busy, saved, changedOnDisk, restoreWarning, error, copy, place } = session;
  const [composing, setComposing] = useState(false);
  const [insertion, setInsertion] = useState<Insertion | null>(null);
  const [completion, setCompletion] = useState<Completion | null>(null);
  const [command, setCommand] = useState<LinkCommand | null>(null);
  const [creating, setCreating] = useState<Creating | null>(null);
  const [templateDialog, setTemplateDialog] = useState<TemplateInsertion | null>(null);
  const [filePicker, setFilePicker] = useState<FileInsertion | null>(null);
  const [describing, setDescribing] = useState<Describing | null>(null);
  const [referring, setReferring] = useState<Referring | null>(null);
  const [recapping, setRecapping] = useState<RecapPlace & { sessionId: symbol } | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  /** The question the GM is asked about this note's unsaved changes; it is void once another note or tab takes the editor. */
  const [asking, setAsking] = useState<{ kind: "reload" | "back"; sessionId: symbol; path: string } | null>(null);
  /** Something was started on the text as it is. Neither a newer file nor an autosave comes between. */
  const isHolding = isCovered || pasteSnapshot.state?.kind === "uploading" || asking !== null
    || [insertion, command, creating, templateDialog, filePicker, describing, referring, recapping, conflict].some(open => open !== null);
  /** The file may hold a text that was sent. Until that is known, this text is unsaved whatever it equals. */
  const isUnsettled = session.autosaving || session.unanswered.length > 0;
  // A newer file read during a composition waits: the composed text belongs to the version it was typed in.
  const settledNote = useRef(note);
  if (!composing && !place.surface?.isComposing() && !isHolding && !isUnsettled) settledNote.current = note;
  const { draft, eol, isDirty: isTextChanged, reset } = useStoredNoteDraft(isUnsettled ? undefined : settledNote.current, session.draft, updateDraft);
  const isDirty = isTextChanged || isEditDirty(session);
  type Status = Pick<NoteEditSession, "busy" | "saved" | "changedOnDisk" | "restoreWarning" | "error" | "copy">;
  const updateStatus = (next: Partial<Status>) => updateSession(current => ({ ...current, ...next }));
  const recovery = useDraftRecoveryContext();
  const { saver, autosave } = useNoteSaving();
  const [isAutosaveOn, setAutosaveOn] = useAutosaveMode();
  const reloadNote = useReloadNote();
  const [editor, setEditor] = useState(loadedSurface);
  const [editorFailure, setEditorFailure] = useState<string | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const textBox = useRef<HTMLElement | null>(null);
  const [slots] = useState(createSlots);
  const [sourceMode, setSourceMode] = useSourceMode();
  // State lags behind a second call made before the next render.
  const inFlight = useRef(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [tableState, setTableState] = useState<EditorTableState | null>(null);
  const [isCompact, setIsCompact] = useState(false);
  /** A picture that finishes uploading waits then, so the compared draft stays as it is. */
  const comparing = useRef(false);
  useLayoutEffect(() => { comparing.current = conflict !== null; });
  /** Set by Escape until the next `[[`. */
  const dismissed = useRef(false);
  /** A selection the first `[` replaced, to be put back after the second, and the text that `[` left. */
  const overSelection = useRef<{ at: number; text: string; source: string | null } | null>(null);
  /** The words a `[[` typed over them keeps as its label. */
  const typedOver = useRef<string | undefined>(undefined);
  /** Texts on their way from the editor to the session, oldest first. */
  const sentDrafts = useRef<string[]>([]);
  /** A save asked for during a composition; `close` as for `save`. */
  const waitingSave = useRef<{ close: boolean } | null>(null);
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
  useLayoutEffect(() => {
    if (latestActiveRef.current && !isActive) activeRevisionRef.current += 1;
    latestSessionIdRef.current = session.id;
    latestRevisionRef.current = session.revision;
    latestBusyRef.current = busy;
    latestActiveRef.current = isActive;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useLayoutEffect(() => {
    autosave?.hold(session.id, isHolding);
    return () => autosave?.hold(session.id, false);
  }, [autosave, isHolding, session.id]);

  // The picker is rendered in a portal and must close when the editor is hidden.
  if (insertion && !isActive) setInsertion(null);

  // A list belongs to the draft it was opened on; anything else that changes the text voids it.
  const listOwner = isActive && busy === null && insertion === null;
  if (completion && !(listOwner && completion.sessionId === session.id && (composing || completion.source === draft))) {
    setCompletion(null);
  }
  if (creating && !(isActive && creating.sessionId === session.id)) setCreating(null);
  if (command && !(listOwner && command.sessionId === session.id && command.source === draft)) setCommand(null);
  if (conflict && !(isActive && conflict.sessionId === session.id)) setConflict(null);
  if (templateDialog && !(listOwner && templateDialog.sessionId === session.id && templateDialog.source === draft)) {
    setTemplateDialog(null);
  }
  if (filePicker && !(listOwner && filePicker.sessionId === session.id && filePicker.source === draft)) setFilePicker(null);
  if (describing && !(listOwner && describing.sessionId === session.id && describing.source === draft)) setDescribing(null);
  if (recapping && !(listOwner && recapping.sessionId === session.id && recapping.source === draft)) setRecapping(null);
  if (referring && !(listOwner && referring.sessionId === session.id && referring.source === draft)) setReferring(null);

  const context = useMemo(
    () => (completion ? linkContext(completion.source, completion.caret, completion.label) : null),
    [completion],
  );
  const links = useLinkRows(context, path, completion?.source ?? draft, true);
  const listId = useId();
  const popupId = useId();
  const completionAnchor = useRef<PopoverAnchor | null>(null);
  completionAnchor.current = completion?.anchor ?? null;

  /** Opens or follows the list for the link at the caret, after the GM typed or deleted in it. */
  const followTyping = (source: string, caret: number, label?: string) => {
    if (dismissed.current || hasSelectedText()) {
      setCompletion(null);
      return;
    }
    setCompletion(current => {
      const kept = label ?? current?.label;
      const found = linkContext(source, caret, kept);
      if (!found || !place.surface) return null;
      const same = current?.start === found.start;
      return {
        source,
        sessionId: session.id,
        start: found.start,
        caret,
        ...(found.label !== undefined && found.label === kept && (same || label !== undefined) && { label: kept }),
        anchor: same ? current.anchor : place.surface.anchorAt(found.start + (found.embed ? 3 : 2)),
      };
    });
  };

  const hasSelectedText = () => {
    const selection = place.surface?.selection();
    return selection !== undefined && selection.start !== selection.end;
  };

  /** A caret that moves inside the open link is followed; one that leaves it closes the list. */
  const followCaret = ({ start, end }: { start: number; end: number }) => {
    const source = latestDraftRef.current;
    setCompletion(current => {
      if (!current || current.source !== source) return current;
      if (start !== end) return null;
      if (start === current.caret) return current;
      const found = linkContext(current.source, start, current.label);
      return found?.start === current.start && found.label === (current.label ?? found.label) ? { ...current, caret: start } : null;
    });
  };

  const replaceText = (from: number, to: number, text: string) => place.surface?.replace(from, to, text);

  /** Writes `link` over the text area span, or says why nothing was changed. */
  const writeLink = (link: ChosenLink, span: { start: number; end: number; embed: boolean; label?: string }, vault = links.vault) => {
    if (!vault) return;
    const source = latestDraftRef.current;
    const spliced = spliceLink(source, {
      range: { start: sourceOffset(source, span.start), end: sourceOffset(source, span.end) },
      path: link.path,
      fromPath: path,
      vault,
      parts: { ...link.parts, embed: span.embed, label: span.label },
      passage: link.passage,
    });
    if (!spliced.ok) {
      updateStatus({ error: `${spliced.error}. Nothing was changed.` });
      return;
    }
    updateStatus({ error: null });
    const { range } = spliced.value;
    replaceText(span.start, span.end, spliced.value.source.slice(range.start, range.end));
  };

  const pickRow = (row: LinkRow) => {
    if (!completion || !context || composing || completion.source !== latestDraftRef.current) return;
    if (row.kind === "create") {
      setCompletion(null);
      setCreating({ ...context, source: completion.source, sessionId: session.id, name: row.name });
      return;
    }
    const link = links.link(row);
    if (!link) return;
    setCompletion(null);
    writeLink(link, context);
  };

  /** The note exists: completes the link that asked for it, if its draft is as it was, and opens it. */
  const createdFromLink = (from: Creating, notePath: string) => {
    // The dialog has to be gone for the text to take the focus and the link.
    flushSync(() => setCreating(null));
    const vault = links.vault;
    if (from.isWritten) {
      // The link leads there already.
    } else if (vault && !isBusy() && mountedRef.current && latestSessionIdRef.current === from.sessionId
      && latestDraftRef.current === from.source) {
      writeLink({ path: notePath, parts: { target: from.name } }, from, { ...vault, notePaths: [...vault.notePaths, notePath] });
    } else {
      updateStatus({ error: `${notePath} was created. The text changed meanwhile, so the link was left as typed.` });
    }
    onOpenNewTab?.(notePath, true);
  };

  /** Typing `[[` over a selection keeps the selected text, as the link's label. */
  const keepSelection = (from: number, to: number, typed: string): boolean => {
    const { surface } = place;
    if (typed !== "[" || !surface) return false;
    const shown = textareaValue(surface.source());
    if (from < to) {
      overSelection.current = { at: from, text: shown.slice(from, to), source: null };
      return false;
    }
    const replaced = overSelection.current;
    overSelection.current = null;
    if (!replaced || replaced.source !== surface.source() || from !== replaced.at + 1) return false;
    if (!linkContext(`${shown.slice(0, from)}[${shown.slice(from)}`, from + 1)) return false;
    const { at, text } = replaced;
    // Spaces around the selection stay around the link, not inside its label.
    const core = text.trim();
    const usable = core !== "" && !NOT_A_LABEL.test(core);
    const lead = usable ? text.slice(0, text.indexOf(core)) : "";
    dismissed.current = false;
    typedOver.current = usable ? core : undefined;
    surface.replace(at, at + 1, `${lead}[[${usable ? text.slice(lead.length) : text}`, at + lead.length + 2);
    typedOver.current = undefined;
    return true;
  };

  const currentVaultId = recovery?.currentVaultId ?? null;
  // A draft loaded from a vault can only be saved while the workspace confirms that exact vault.
  const vaultBlocked = recovery !== null && vaultProblem(session, currentVaultId) !== null;
  const vaultChanged = vaultBlocked && currentVaultId !== null;
  const checking = session.restoreChecking;
  /** True while a save or reload is under way, including one started earlier in this render. */
  const isBusy = () => inFlight.current || comparing.current || latestBusyRef.current !== null;

  /** What the draft is when an operation starts, to tell afterwards whether it changed meanwhile. */
  const draftMark = () => {
    const mark = { revision: session.revision, draft: latestDraftRef.current, edits: draftRevisionRef.current };
    // An edit made since the last render is in the session already.
    updateSession(current => {
      mark.revision = current.revision;
      mark.edits = draftRevisionRef.current;
      return current;
    });
    return mark;
  };
  const unchangedSince = (mark: ReturnType<typeof draftMark>) =>
    latestRevisionRef.current === mark.revision
    && latestDraftRef.current === mark.draft
    && draftRevisionRef.current === mark.edits;

  const run = async (kind: "saving" | "reloading", task: () => Promise<void>) => {
    if (busy || inFlight.current) return;
    inFlight.current = true;
    // Locked at once: a key pressed before the next render would be left out of the save.
    configureEditor();
    updateStatus({ busy: kind, error: null });
    try {
      await task();
    } finally {
      inFlight.current = false;
      updateStatus({ busy: null });
    }
  };

  /** This edit for the saver, which also works on it after this view is gone. */
  const handle = editHandle(updateSession);

  // A refused save is never retried, and never sent with a newer hash than the draft's. A restored
  // draft waits for its check on disk, and a draft of another vault is never sent to this one.
  const save = (close = false) => {
    if (checking || vaultBlocked) return;
    // Half a word is not saved: the save runs once when the composition ends.
    if (place.surface?.isComposing()) {
      waitingSave.current = { close: close || waitingSave.current?.close === true };
      return;
    }
    return run("saving", async () => {
      const outcome = await saver.save(handle, "save");
      // A newer edit or an image still waiting to be inserted keeps the editor open.
      const paste = pasteEntries.get(session.id);
      if (close && outcome.kind === "saved" && outcome.text === latestDraftRef.current && !paste?.inFlight && !paste?.snapshot.state) {
        clearPasteSession(session.id);
        onClose();
      }
    });
  };

  // Void once a save that took long has worked after all: nothing is left to discard.
  const question = asking && isDirty && asking.sessionId === session.id && asking.path === path ? asking.kind : null;
  if (asking && !question) setAsking(null);

  const reload = () => {
    if (isDirty) setAsking({ kind: "reload", sessionId: session.id, path });
    else reloadNow();
  };

  const reloadNow = () => {
    // Reloading reads the vault the workspace shows now, so the draft belongs to it afterwards.
    const reloadVaultId = currentVaultId;
    const asked = latestDraftRef.current;
    void run("reloading", async () => {
      try {
        // An autosave that is under way changes the draft's base. Nothing can be typed meanwhile.
        await writesSettled(queryClient, path);
        const started = { ...draftMark(), draft: asked };
        const loaded = await reloadNote(path);
        if (!unchangedSince(started)) {
          updateStatus({ error: "The note was not reloaded because your text changed while it loaded. Your latest text is kept." });
          return;
        }
        reset(loaded);
        updateSession(current => ({
          ...(reloadVaultId !== null && current.vaultId !== reloadVaultId ? rebindToVault(current, reloadVaultId) : current),
          ...NOTHING_PENDING,
          replacedTexts: [],
          unanswered: [],
          copy: null,
        }));
      } catch (failure) {
        updateStatus({ error: "The note could not be reloaded: " + messageOf(failure, "Failed to load the note") });
      }
    });
  };

  /** Reads the file as it is now and opens it beside the draft. */
  const compareWithDisk = () => run("reloading", async () => {
    try {
      const disk = await reloadNote(path);
      const now = handle.read();
      // The tab was closed or took another draft meanwhile: nobody waits for this comparison.
      if (now) setConflict({ sessionId: session.id, disk, draft: latestDraftRef.current, saved: now.draft.saved, eol });
    } catch (failure) {
      updateStatus({ error: "The note on disk could not be read: " + messageOf(failure, "Failed to load the note") });
    }
  });

  /** Takes the text made of both. The next save goes against the file as it was shown, so a newer one is refused again. */
  const takeComparedText = (text: string): boolean => {
    if (!conflict || conflict.draft !== latestDraftRef.current || !replaceSource(place, text)) return false;
    const { disk } = conflict;
    updateDraft(current => ({ ...current, draft: text, saved: disk.content, baseHash: disk.hash, seen: null }));
    updateSession(current => ({
      ...current,
      ...NOTHING_PENDING,
      unconfirmed: true,
      // Undo brings the text from before back, and with it takes what was on disk out again.
      replacedTexts: [...current.replacedTexts, textareaValue(conflict.draft)],
      unanswered: [],
      error: null,
      copy: null,
    }));
    return true;
  };

  const copyDraft = async () => {
    try {
      await navigator.clipboard.writeText(latestDraftRef.current);
      updateStatus({ copy: "copied" });
    } catch {
      updateStatus({ copy: "failed" });
    }
  };

  const openPicker = (asLink: boolean, anchor: HTMLElement) => {
    const { surface } = place;
    if (!surface) return;
    // Only the open picker's own button can be pressed without closing it first.
    if (insertion) {
      setInsertion(null);
      return;
    }
    updateStatus({ error: null });
    const source = surface.source();
    const { start, end } = surface.selection();
    setInsertion({
      source,
      start: sourceOffset(source, start),
      end: sourceOffset(source, end),
      asLink,
      anchor,
      inline: false,
    });
  };

  /** Opens the picker on an action of the text, to change it in place. */
  const editCue: SurfaceEvents["editCue"] = ({ from }, button): void => {
    const { surface } = place;
    if (!surface || isBusy() || surface.isComposing()) return;
    if (insertion) {
      setInsertion(null);
      return;
    }
    const source = surface.source();
    const start = sourceOffset(source, from);
    const editing = scanActions(source).actions.find(({ range }) => range.start === start);
    if (!editing) return;
    if (!isFoundAction(editing)) return editReference({ from }, "record");
    updateStatus({ error: null });
    const anchor = surface.anchorAt(from);
    setInsertion({
      source, start, end: editing.range.end, asLink: false, inline: false, editing,
      // Its own button closes the picker again.
      anchor: { ...anchor, contains: node => button?.contains(node) === true },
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
    // An untouched draft can be replaced by a refetch under the open picker.
    if (source !== latestDraftRef.current) {
      updateStatus({ error: "The note changed while the dialog was open. Nothing was inserted." });
      return;
    }
    const result = insertion.editing
      ? replaceAction(source, insertion.editing, action)
      : insertion.inline
        ? insertInlineAction(source.slice(0, start) + source.slice(end), start, action)
        : asLink
          ? wrapAsLink(source, start, end, action)
          : insertAtCursor(source, start, action);
    if (!result.ok) {
      updateStatus({ error: result.error });
      return;
    }
    const tailLength = source.length - end;
    place.surface?.editSource(
      result.value,
      insertion.inline ? textareaValue(result.value.slice(0, result.value.length - tailLength)).length : undefined,
    );
  };

  /** **Link to note**: the same list at the caret, for the selection or the link the caret is in. */
  const openLinkCommand = (button: HTMLElement) => {
    const { surface } = place;
    if (!surface) return;
    if (command) {
      setCommand(null);
      return;
    }
    const source = surface.source();
    let { start, end } = surface.selection();
    const found = existingLink(source, start);
    let target: Pick<LinkCommand, "start" | "end" | "embed" | "label" | "query">;
    if (found && sourceOffset(source, end) <= found.range.end) {
      const offset = (at: number) => textareaValue(source.slice(0, at)).length;
      target = { start: offset(found.range.start), end: offset(found.range.end), embed: found.embed, label: found.label, query: found.query };
    } else {
      const selected = textareaValue(source).slice(start, end);
      const core = selected.trim();
      if (NOT_A_LABEL.test(core)) {
        updateStatus({ error: "A link label cannot hold [, ], | or a line break, so the selection was left as it is." });
        return;
      }
      if (core) {
        start += selected.indexOf(core);
        end = start + core.length;
      } else {
        end = start;
      }
      target = { start, end, embed: false, label: core || undefined, query: "" };
    }
    if (!linkAllowed(source, sourceOffset(source, target.start))) {
      updateStatus({ error: "A link cannot go inside code, a comment or an action." });
      return;
    }
    updateStatus({ error: null });
    setInsertion(null);
    setCompletion(null);
    const caret = surface.anchorAt(target.start);
    setCommand({
      source,
      sessionId: session.id,
      ...target,
      // A press on the button is not outside the list, so its click closes the list instead of opening it again.
      anchor: { ...caret, contains: node => button.contains(node) || caret.contains(node) },
    });
  };
  const commandAnchor = command?.anchor ?? null;

  /** The session has every edit at once, so whatever closes the note or the page knows the text. */
  const keepEdit = (source: string) => {
    latestDraftRef.current = source;
    sentDrafts.current.push(source);
    draftRevisionRef.current += 1;
    updateSession(current => withText(current, source));
  };

  /** Takes an edit into the draft, and opens or follows a list or the picker where it was typed. */
  const takeEdit = ({ source, caret, typing, typed }: Omit<SurfaceEdit, "composing">) => {
    keepEdit(source);
    if (overSelection.current?.source === null) overSelection.current.source = source;
    const range = typed === "%" ? actionTrigger(source, caret) : null;
    if (range && place.surface) {
      updateStatus({ error: null });
      setInsertion({ source, ...range, asLink: false, anchor: place.surface.anchorAt(caret), inline: true });
      return;
    }
    // Only typing and deleting open the list; a paste, a drop or an undo closes it.
    if (!typing) {
      setCompletion(null);
      return;
    }
    if (typed === "[" && textareaValue(source).slice(caret - 2, caret) === "[[") dismissed.current = false;
    followTyping(source, caret, typedOver.current);
  };

  /** The composition is over: the list looks at its text, and a save that waited for it runs. */
  const endComposition = () => {
    const { surface } = place;
    setComposing(false);
    if (!surface) return;
    followTyping(surface.source(), surface.selection().end);
    const waiting = waitingSave.current;
    waitingSave.current = null;
    if (waiting) void save(waiting.close);
  };

  const insertLink = (source: string, start: number, end: number, link: string) => {
    const before = source.slice(0, start) + link;
    place.surface?.editSource(before + source.slice(end), textareaValue(before).length);
  };

  const insertPendingImage = () => {
    const entry = pasteEntries.get(session.id);
    const pending = entry?.snapshot.state;
    // Saving or reloading would not see the link; it stays offered until that finishes.
    if (!entry || pending?.kind !== "pending" || isBusy() || place.surface?.isComposing()) return;
    publishPasteSnapshot(entry, null);
    const { surface } = place;
    if (!mountedRef.current || !surface || !latestActiveRef.current) return;
    const source = surface.source();
    const selection = surface.selection();
    insertLink(
      source,
      sourceOffset(source, selection.start),
      sourceOffset(source, selection.end),
      pending.link,
    );
    // The pressed button is gone; typing goes on after the picture.
    surface.focus();
  };

  /** Uploads a pasted picture and links it at the caret; false for a paste without one. */
  const pasteImage = (event: ClipboardEvent): boolean => {
    const { surface } = place;
    const pasted = event.clipboardData && pastedImage(event.clipboardData);
    if (!pasted || !surface) return false;
    if (handledPasteEvents.current.has(event)) return true;
    const entry = pasteEntry(session.id);
    if (entry.inFlight) {
      publishPasteSnapshot(
        entry,
        entry.snapshot.state,
        "An image paste is already uploading. Wait for it to finish before pasting another image.",
      );
      return true;
    }
    if (entry.snapshot.state?.kind === "pending") {
      publishPasteSnapshot(
        entry,
        entry.snapshot.state,
        "An uploaded image is waiting to be inserted. Choose Insert at cursor or Dismiss before pasting another image.",
      );
      return true;
    }
    handledPasteEvents.current.add(event);
    if (pasted.file.size > MAX_PASTED_IMAGE_BYTES) {
      publishPasteSnapshot(entry, {
        kind: "error",
        message: "The pasted image is larger than 8 MiB. Your draft was not changed.",
      });
      return true;
    }
    const editSessionId = session.id;
    const capturedDraft = surface.source();
    const { start: selectionStart, end: selectionEnd } = surface.selection();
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
        void refreshReferences(queryClient);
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
        const selection = surface.selection();
        // While saving or reloading the text is read-only: the link waits for Insert at cursor.
        if (
          !isBusy()
          && !surface.isComposing()
          && latestDraftRef.current === capturedDraft
          && draftRevisionRef.current === draftRevision
          && selectionRevisionRef.current === selectionRevision
          && activeRevisionRef.current === activeRevision
          && latestActiveRef.current
          && place.surface === surface
          && selection.start === selectionStart
          && selection.end === selectionEnd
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
    return true;
  };

  /** The keys the open list takes from the text; everything else stays the editor's. */
  const takeListKey = (event: globalThis.KeyboardEvent): boolean => {
    if (!context || composing || event.isComposing || event.keyCode === 229) return false;
    const { key, ctrlKey, metaKey, altKey, shiftKey } = event;
    const plain = !ctrlKey && !metaKey && !altKey;
    const { active } = links;
    if (plain && !shiftKey && (key === "ArrowDown" || key === "ArrowUp")) {
      if (!active) return false;
      links.move(key === "ArrowDown" ? 1 : -1);
      return true;
    } else if (plain && !shiftKey && (key === "Enter" || key === "Tab")) {
      if (!active) return false;
      pickRow(active);
      return true;
    } else if (key === "#" || key === "|") {
      const name = links.completesTo();
      if (name === null || !active) return false;
      // The highlighted note is taken first: `#` then lists its headings, `|` starts its label.
      if (key === "|" && context.label !== undefined) {
        pickRow(active);
        return true;
      }
      const from = context.start + (context.embed ? 3 : 2);
      const pipe = key === "|" && isTableRow(latestDraftRef.current, sourceOffset(latestDraftRef.current, from)) ? "\\|" : key;
      replaceText(from, completion!.caret, name + pipe);
      return true;
    }
    return false;
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    void save();
  };

  const disabled = busy !== null;
  const displayedText = useMemo(() => textareaValue(draft), [draft]);
  const isLong = displayedText.length > COUNT_AT_ONCE;
  const settledText = useDebouncedValue(isLong ? displayedText : "", 300);
  const countedText = isLong ? settledText : displayedText;
  const recoveryFailure = session.checkpoint.stored === session.revision ? null : session.checkpoint.failure;

  const stats = useMemo(() => {
    const lines = countedText ? countedText.split("\n").length : 0;
    const words = countedText.trim() ? countedText.trim().split(/\s+/).length : 0;
    return { lines, words };
  }, [countedText]);

  const { vault } = links;
  const imageFor = useCallback<ImageLookup>((embed, target) => {
    if (!vault) return undefined;
    if (!embed) return resolveVaultImage(target, vault.assetPaths, path, true) ?? (isImageTarget(target) ? null : undefined);
    const { kind, resolution } = resolveWikiTarget(true, { target, hasHash: false }, vault, path);
    if (kind !== "image") return undefined;
    if (resolution?.status === "resolved") return resolution.path;
    // The reader shows the first of several too.
    return resolution?.status === "ambiguous" ? resolution.candidates[0]! : null;
  }, [path, vault]);
  const linkKind = useMemo(() => linkKindIn(vault, links.truncated, path), [links.truncated, path, vault]);
  const editorLinks = useEditorLinks({
    path,
    place,
    draft,
    vault,
    isCut: links.truncated,
    previewsOff: !isActive || disabled || composing || isCovered || completion !== null || command !== null || creating !== null
      || insertion !== null || conflict !== null || templateDialog !== null || filePicker !== null || describing !== null
      || referring !== null || recapping !== null || question !== null,
    isActive,
    onOpenNewTab,
    onOpenBeside,
    onCreate: (name, embed) => setCreating({ source: draft, sessionId: session.id, start: 0, end: 0, name, embed, isWritten: true }),
    onProblem: problem => updateStatus({ error: problem }),
  });
  const activeOption = context && links.active ? linkOptionId(listId, links.active) : null;
  const attributes = useMemo((): Record<string, string> => ({
    ...(disabled && { "aria-readonly": "true" }),
    ...(context && { "aria-autocomplete": "list", "aria-controls": listId }),
    ...(activeOption && { "aria-activedescendant": activeOption }),
  }), [activeOption, context, disabled, listId]);
  const settings = (): SurfaceSettings =>
    ({ readOnly: disabled || inFlight.current, lineEnding: eol, sourceMode, imageFor, linkKind, attributes });
  const configureEditor = () => place.surface?.configure(settings());

  // The header the commands stand in is as wide as the pane.
  useLayoutEffect(() => {
    const header = commandsSlot?.parentElement;
    if (!header) return;
    const measure = () => {
      const { width } = header.getBoundingClientRect();
      if (width > 0) setIsCompact(width <= COMPACT_COMMANDS_WIDTH);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, [commandsSlot]);

  const syncTableState = (surface: NoteSurface | null = place.surface, loaded = editor) => {
    const next = surface && loaded ? loaded.tableStateOf(surface) : null;
    setTableState(current => {
      if (current === next) return current;
      if (
        current
        && next
        && current.inTable === next.inTable
        && current.insertTableDisabledReason === next.insertTableDisabledReason
        && current.actions?.alignment === next.actions?.alignment
        && current.actions?.insertRowAbove === next.actions?.insertRowAbove
        && current.actions?.insertRowBelow === next.actions?.insertRowBelow
        && current.actions?.deleteRow === next.actions?.deleteRow
        && current.actions?.insertColumnLeft === next.actions?.insertColumnLeft
        && current.actions?.insertColumnRight === next.actions?.insertColumnRight
        && current.actions?.deleteColumn === next.actions?.deleteColumn
        && current.actions?.setAlignment === next.actions?.setAlignment
      ) {
        return current;
      }
      return next;
    });
  };

  const runTableCommand = (command: TableCommand) => {
    const { surface } = place;
    if (!surface || !editor || isBusy() || surface.isComposing()) return;
    const result = editor.runTableCommand(surface, command);
    if (!result.ok) {
      updateStatus({ error: result.error });
    } else {
      updateStatus({ error: null });
    }
    syncTableState(surface, editor);
  };

  const focusText = useCallback(() => place.surface?.focus(), [place]);

  const insertNewTable = () => {
    const { surface } = place;
    if (!surface || !editor || isBusy() || surface.isComposing()) return;
    if (tableState?.insertTableDisabledReason) return;
    const result = editor.insertTableIn(surface);
    if (!result.ok) {
      updateStatus({ error: result.error });
    } else {
      updateStatus({ error: null });
    }
    syncTableState(surface, editor);
  };

  const insertNewRound = () => {
    const { surface } = place;
    if (!surface || !editor || isBusy() || surface.isComposing()) return;
    const result = editor.insertRoundIn(surface);
    if (!result.ok) {
      updateStatus({ error: result.error });
    } else {
      updateStatus({ error: null });
    }
    syncTableState(surface, editor);
  };

  const openTemplateDialog = () => {
    const { surface } = place;
    if (!surface || isBusy() || surface.isComposing()) return;
    const source = surface.source();
    const { start, end } = surface.selection();
    updateStatus({ error: null });
    setInsertion(null);
    setCompletion(null);
    setCommand(null);
    setTemplateDialog({
      source,
      sessionId: session.id,
      start,
      end,
      isEmptyNote: textareaValue(source).length === 0,
    });
  };

  const insertTemplateText = (text: string) => {
    if (!templateDialog) return;
    const target = templateDialog;
    setTemplateDialog(null);
    const { surface } = place;
    if (!surface || isBusy() || surface.isComposing()) {
      updateStatus({ error: "Nothing was inserted while the note was saving, reloading, or composing." });
      return;
    }
    if (target.source !== latestDraftRef.current) {
      updateStatus({ error: "The note changed while the dialog was open. Nothing was inserted." });
      return;
    }
    updateStatus({ error: null });
    surface.replace(target.start, target.end, text);
    syncTableState(surface, editor);
  };

  const openFilePicker = () => {
    const { surface } = place;
    if (!surface || isBusy() || surface.isComposing()) return;
    const source = surface.source();
    const { start, end } = surface.selection();
    const selected = textareaValue(source).slice(start, end);
    const label = selected.trim();
    updateStatus({ error: null });
    setInsertion(null);
    setCompletion(null);
    setCommand(null);
    setFilePicker({
      source,
      sessionId: session.id,
      start,
      end,
      ...(label && !NOT_A_LABEL.test(label) && { label }),
    });
  };

  /** Puts the file where the caret was. A picture goes behind selected text; a PDF's link takes it as its words. */
  const insertFile = ({ path: filePath, description, page }: PickedFile): string | null => {
    const { surface } = place;
    if (!filePicker || !vault || !surface) return "The list of files is not loaded";
    if (isBusy() || surface.isComposing()) return "The note is saving or reloading";
    const { source, label } = filePicker;
    if (source !== surface.source()) return "The note changed while the dialog was open";
    let { start, end } = filePicker;
    if (label !== undefined && isPdfPath(filePath)) {
      start += textareaValue(source).slice(start, end).indexOf(label);
      end = start + label.length;
    } else {
      start = end;
    }
    const spliced = spliceFile(source, {
      range: { start: sourceOffset(source, start), end: sourceOffset(source, end) },
      path: filePath,
      fromPath: path,
      vault,
      description,
      page,
      ...(start !== end && { label }),
    });
    if (!spliced.ok) return spliced.error;
    setFilePicker(null);
    surface.editSource(spliced.value.source, textareaValue(spliced.value.source.slice(0, spliced.value.range.end)).length);
    return null;
  };

  const openDescription: SurfaceEvents["describePicture"] = from => {
    const { surface } = place;
    if (!surface || !vault || isBusy() || surface.isComposing()) return;
    const source = surface.source();
    const offset = sourceOffset(source, from);
    const found = pictureAt(source, offset, vault, path);
    updateStatus({ error: found.ok ? null : `${found.error}. Nothing was changed.` });
    if (!found.ok) return;
    setInsertion(null);
    setCompletion(null);
    setCommand(null);
    setDescribing({ source, sessionId: session.id, offset, picture: found.value.path, description: found.value.description });
  };

  const saveDescription = (description: string): string | null => {
    const { surface } = place;
    if (!describing || !vault || !surface) return "The list of files is not loaded";
    if (isBusy() || surface.isComposing()) return "The note is saving or reloading";
    if (describing.source !== surface.source()) return "The note changed while the dialog was open";
    const described = describePicture(describing.source, describing.offset, description, vault, path);
    if (!described.ok) return described.error;
    setDescribing(null);
    if (described.value !== describing.source) surface.editSource(described.value);
    return null;
  };

  const fileBlockedReason = () => {
    const { surface } = place;
    if (composing) return "Finish composing text first";
    if (!surface || !editor) return null;
    if (!vault) return "The list of files is not loaded";
    const source = surface.source();
    return editor.linkBlockedReasonOf(surface)
      ?? (linkAllowed(source, sourceOffset(source, surface.selection().end)) ? null : "Cannot insert inside code, a comment or an action");
  };

  /** Where a reference goes: around the selected words without the spaces beside them, or at the caret. */
  const referencePlace = (surface: NoteSurface) => {
    const source = surface.source();
    let { start, end } = surface.selection();
    const selected = textareaValue(source).slice(start, end);
    const words = selected.trim();
    start = words ? start + selected.indexOf(words) : end;
    end = start + words.length;
    return { source, start: sourceOffset(source, start), end: sourceOffset(source, end), ...(words && { words }) };
  };

  const referenceBlockedReason = () => {
    const { surface } = place;
    if (composing) return "Finish composing text first";
    if (!surface || !editor) return null;
    const blocked = editor.linkBlockedReasonOf(surface);
    if (blocked) return blocked;
    const { source, start, end } = referencePlace(surface);
    // Whether any record could go here.
    const tried = insertReference(source, { start, end }, "Name", { kind: "creature", name: "Name" });
    return tried.ok ? null : tried.error;
  };

  const openReferencePicker = () => {
    const { surface } = place;
    if (!surface || isBusy() || surface.isComposing()) return;
    const blocked = referenceBlockedReason();
    updateStatus({ error: blocked && `${blocked}. Nothing was inserted.` });
    if (blocked) return;
    setInsertion(null);
    setCompletion(null);
    setCommand(null);
    setReferring({ ...referencePlace(surface), sessionId: session.id, edit: "insert" });
  };

  const editReference = ({ from }: { from: number }, edit: ReferenceEdit) => {
    const { surface } = place;
    if (!surface || isBusy() || surface.isComposing()) return;
    const source = surface.source();
    const start = sourceOffset(source, from);
    const target = scanActions(source).actions.find(({ range }) => range.start === start);
    if (target?.form !== "reference") return;
    updateStatus({ error: null });
    if (edit === "remove") {
      const removed = deleteAction(source, target);
      if (!removed.ok) return updateStatus({ error: `${removed.error}. Nothing was changed.` });
      surface.editSource(removed.value);
      surface.focus();
      return;
    }
    setInsertion(null);
    setCompletion(null);
    setCommand(null);
    setReferring({ source, sessionId: session.id, edit, target, words: referenceWords(source, target) });
  };

  /** One undo step on the draft the dialog was opened on, or the reason why nothing was written. */
  const writeReference = (change: (from: Referring) => ParseResult<{ text: string; caret?: number }>): string | null => {
    const { surface } = place;
    if (!referring || !surface) return "The editor is not open";
    if (isBusy() || surface.isComposing()) return "The note is saving or reloading";
    if (referring.source !== surface.source()) return "The note changed while the dialog was open";
    const written = change(referring);
    if (!written.ok) return written.error;
    setReferring(null);
    const { text, caret } = written.value;
    if (text !== referring.source) surface.editSource(text, caret);
    return null;
  };
  const asText = (result: ParseResult<string>): ParseResult<{ text: string }> =>
    (result.ok ? { ok: true, value: { text: result.value } } : result);

  const pickReference = (reference: CompendiumReference) => writeReference(from => {
    if (from.edit !== "insert") return asText(replaceReference(from.source, from.target, reference));
    const written = insertReference(from.source, from, reference.name, reference);
    if (!written.ok) return written;
    const { source, range } = written.value;
    return { ok: true, value: { text: source, caret: textareaValue(source.slice(0, range.end)).length } };
  });
  const saveReferenceWords = (words: string) => writeReference(from =>
    asText(from.edit === "insert" ? { ok: true, value: from.source } : rewordReference(from.source, from.target, words)));

  const recapBlocked = (surface: NoteSurface) => editor?.linkBlockedReasonOf(surface, { asBlock: true }) ?? null;
  const recapBlockedReason = () => {
    const { surface } = place;
    if (composing) return "Finish composing text first";
    // One that is there already can be brought up to date from anywhere in the note.
    return surface && !hasRecap(surface.source()) ? recapBlocked(surface) : null;
  };

  const openRecapDialog = () => {
    const { surface } = place;
    if (!surface || isBusy() || surface.isComposing()) return;
    const source = surface.source();
    updateStatus({ error: null });
    setInsertion(null);
    setCompletion(null);
    setCommand(null);
    setRecapping({ source, offset: sourceOffset(source, surface.selection().end), blocked: recapBlocked(surface), sessionId: session.id });
  };

  const writeRecap = (placed: ParseResult<PlacedRecap>): string | null => {
    const { surface } = place;
    if (!placed.ok) return placed.error;
    if (!recapping || !surface) return "The editor is not open";
    if (isBusy() || surface.isComposing()) return "The note is saving or reloading";
    if (recapping.source !== surface.source()) return "The note changed while the dialog was open";
    setRecapping(null);
    const { source, range } = placed.value;
    surface.editSource(source, textareaValue(source.slice(0, range.end)).length);
    return null;
  };

  const events: SurfaceEvents = {
    // No list or picker opens while text is composed.
    edited: edit => {
      editorLinks.interrupt();
      clearMarkedLines(session.path);
      if (edit.composing) keepEdit(edit.source);
      else takeEdit(edit);
      syncTableState();
    },
    selected: () => {
      const selection = place.surface?.selection();
      if (!selection) return;
      const previous = lastSelectionRef.current;
      if (previous && (previous[0] !== selection.start || previous[1] !== selection.end)) selectionRevisionRef.current += 1;
      lastSelectionRef.current = [selection.start, selection.end];
      markSelection(session.path, place.surface!.source(), selection.start, selection.end);
      setHasSelection(selection.start !== selection.end);
      followCaret(selection);
      editorLinks.selected(selection);
      syncTableState();
    },
    keyPressed: takeListKey,
    pasted: pasteImage,
    typing: keepSelection,
    composing: active => {
      if (active) setComposing(true);
      else endComposition();
    },
    scrolled: () => {
      editorLinks.scrolled();
      if (isActive) place.surface?.rememberScroll();
    },
    followLink: editorLinks.follow,
    hoverLink: editorLinks.hover,
    pressed: editorLinks.interrupt,
    editCue,
    insertReference: openReferencePicker,
    editReference,
    describePicture: openDescription,
    slot: slots.set,
  };

  useLayoutEffect(() => { place.events.current = events; });

  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    if (editor) return;
    let waiting = true;
    loadSurface().then(
      loaded => { if (waiting) setEditor(loaded); },
      (failure: unknown) => { if (waiting) setEditorFailure(messageOf(failure, "Failed to load it")); },
    );
    return () => { waiting = false; };
  }, [editor, loadAttempt]);

  const shown = useRef({ place, settings, initialBase: initialUndoFromEmpty ? session.draft.saved : undefined });
  useLayoutEffect(() => {
    // Another edit of the same note, such as a restored draft, takes over this view.
    if (shown.current.place !== place) latestDraftRef.current = draft;
    shown.current = { place, settings, initialBase: initialUndoFromEmpty ? session.draft.saved : undefined };
  });
  useLayoutEffect(() => {
    if (!editor || !frame.current) return;
    const { events: handlers } = place;
    const surface: NoteSurface = editor.createNoteSurface(
      frame.current,
      place,
      latestDraftRef.current,
      shown.current.settings(),
      shown.current.initialBase,
    );
    textBox.current = surface.element;
    sentDrafts.current = [];
    lastSelectionRef.current = [surface.selection().start, surface.selection().end];
    setHasSelection(lastSelectionRef.current[0] !== lastSelectionRef.current[1]);
    syncTableState(surface, editor);
    return () => {
      surface.destroy();
      // Its text is in the session; a composition or a save that waited for it ends with this view.
      setComposing(false);
      setTableState(null);
      waitingSave.current = null;
      handlers.current = null;
      textBox.current = null;
    };
  }, [editor, place]);

  useLayoutEffect(() => {
    if (editor && isActive) place.surface?.restoreScroll();
  }, [editor, isActive, place]);

  useLayoutEffect(configureEditor);

  // The draft goes into the editor only when something else than the editor changed it.
  useLayoutEffect(() => {
    const { surface } = place;
    const sent = sentDrafts.current;
    if (!surface) {
      latestDraftRef.current = draft;
      return;
    }
    if (draft === surface.source()) {
      sentDrafts.current = [];
      return;
    }
    // An older text of its own: a newer one is on its way here. A composition is never disturbed.
    if (surface.isComposing() || sent.lastIndexOf(draft) >= 0) return;
    sentDrafts.current = [];
    latestDraftRef.current = draft;
    surface.adopt(draft);
    syncTableState(surface, editor);
  }, [composing, draft, editor, place]);

  // A file read between an own save and this render is marked as seen without being shown.
  useLayoutEffect(() => {
    const held = settledNote.current;
    if (!held || held !== note || held.path !== path || held.hash === session.draft.baseHash) return;
    if (isDirty || busy !== null || isWriting(queryClient, path)) return;
    if (queryClient.getQueryData(NOTE_KEYS.note(path)) === held) reset(held);
  });

  /** Read before a save was refused. While one is under way it decides nothing. */
  const differsOnDisk = isDirty && !session.changedOnDisk && restoreWarning === null && isChangedOnDisk(session, note);
  const pausedBy = !isAutosaveOn || !isDirty || !autosave
    ? null
    : autosaveProblem(session, currentVaultId, note) ?? (session.retry && `${session.retry.reason}, next try in ${session.retry.seconds} s`);

  const statusText = busy === "saving" || session.autosaving
    ? "Saving…"
    : busy === "reloading"
      ? "Reloading…"
      : checking
        ? "Checking note on disk…"
        : pausedBy !== null
          ? "Autosave paused"
          : isDirty
            ? "Unsaved changes"
            : saved
              ? "Saved"
              : "";

  const statusTone = busy || checking || session.autosaving
    ? "busy"
    : isDirty
      ? "dirty"
      : saved
        ? "saved"
        : undefined;

  const discard = () => {
    if (!isWriting(queryClient, path)) return discardNow();
    // What an autosave is sending cannot be called back; the rest goes once it has answered.
    void run("reloading", async () => {
      await writesSettled(queryClient, path);
      discardNow();
    });
  };

  const discardNow = () => {
    const now = handle.read();
    // Left while the save before it ran: the copy that the leave question promised to keep stays.
    if (!now) return;
    // Discard is final: the local recovery copy goes too, so it cannot come back on reload.
    // A failure to remove it is reported by the workspace.
    recovery?.discard(session.draftId);
    const { draft: kept } = now;
    reset(queryClient.getQueryData<NoteDTO>(NOTE_KEYS.note(path)) ?? note ?? { path, content: kept.saved, hash: kept.baseHash });
    updateSession(current => ({ ...current, ...NOTHING_PENDING, replacedTexts: [], unanswered: [], error: null, copy: null }));
  };

  const backToNote = () => {
    if (!isDirty) return closeNow();
    const saving = autosave?.flushEdit(session.id) ?? null;
    if (!saving) return setAsking({ kind: "back", sessionId: session.id, path });
    void saving.then(isSaved => {
      if (!mountedRef.current || latestSessionIdRef.current !== session.id) return;
      if (isSaved) closeNow();
      else if (latestActiveRef.current) setAsking({ kind: "back", sessionId: session.id, path });
    });
  };

  const discardAndClose = () => {
    if (isDirty) recovery?.discard(session.draftId);
    closeNow();
  };

  const closeNow = () => {
    clearPasteSession(session.id);
    onClose();
  };

  const dismissPaste = () => {
    const entry = pasteEntries.get(session.id);
    if (entry) publishPasteSnapshot(entry, null);
  };

  /** A command's label; it gives way to the icon alone when the pane is narrow. */
  const label = (text: string) => <span className={styles.commandLabel}>{text}</span>;

  const copyFallback = copy === "failed" && (
    <label className={styles.fallback}>
      Copying failed. Select your text here and copy it.
      <textarea className={styles.text} readOnly rows={8} value={displayedText} />
    </label>
  );

  const tableTools = tableState?.inTable && tableState.actions && {
    actions: tableState.actions,
    busyReason: disabled ? "Saving or reloading the note" : composing ? "Finish composing text first" : null,
    onCommand: runTableCommand,
  };

  const commands = (
    <div className={styles.commands} role="group" aria-label="Editing commands">
      {/* Read out only what the GM asked for or has to know, not every autosave. */}
      <p
        className={styles.status}
        data-tone={statusTone}
        role="status"
        aria-live={isAutosaveOn && autosave && pausedBy === null && busy === null ? "off" : undefined}
        title={pausedBy ? `Autosave paused: ${pausedBy}` : undefined}
      >
        {statusText && <span className={styles.statusText}>{statusText}</span>}
      </p>
      <div className={styles.commandGroup}>
        <Button
          size="sm"
          variant="ghost"
          icon={<FiZap aria-hidden="true" />}
          title="Insert action"
          disabled={disabled || !editor}
          aria-haspopup="dialog"
          aria-expanded={insertion?.inline === false && insertion.asLink === false && !insertion.editing}
          onClick={event => openPicker(false, event.currentTarget)}
        >
          {label("Insert action")}
        </Button>
        <InsertMenu
          disabled={disabled || !editor}
          label={label("Insert")}
          roundBlockedReason={() => composing ? "Finish composing text first" : place.surface && editor ? editor.roundBlockedReasonOf(place.surface) : null}
          fileBlockedReason={fileBlockedReason}
          referenceBlockedReason={referenceBlockedReason}
          recapBlockedReason={recapBlockedReason}
          insertTableDisabledReason={composing ? "Finish composing text first" : (tableState?.insertTableDisabledReason ?? null)}
          insertTemplateDisabledReason={composing ? "Finish composing text first" : null}
          onInsertRound={insertNewRound}
          onInsertFile={openFilePicker}
          onInsertReference={openReferencePicker}
          onInsertTable={insertNewTable}
          onInsertTemplate={openTemplateDialog}
          onInsertRecap={openRecapDialog}
          focusText={focusText}
        />
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon={<FiLink aria-hidden="true" />}
          aria-label="Link to note"
          title="Link to note"
          disabled={disabled || !editor}
          aria-haspopup="dialog"
          aria-expanded={command !== null}
          onClick={event => openLinkCommand(event.currentTarget)}
        />
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon={<ActionLinkIcon />}
          aria-label="Make action link"
          title="Make action link from the selected text"
          disabled={disabled || !hasSelection}
          aria-haspopup="dialog"
          aria-expanded={insertion?.inline === false && insertion.asLink === true}
          onClick={event => openPicker(true, event.currentTarget)}
        />
        {tableTools && isCompact && <TableMenu {...tableTools} focusText={focusText} />}
      </div>
      {tableTools && !isCompact && <TableToolbar {...tableTools} />}
      <span className={styles.commandDivider} aria-hidden="true" />
      <div className={styles.commandGroup}>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon={<FiCode aria-hidden="true" />}
          aria-label="Source"
          title="Source mode: show the text without pictures and cue chips"
          aria-pressed={sourceMode}
          onClick={() => setSourceMode(!sourceMode)}
        />
        {onOpenHistory && (
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon={<FiClock aria-hidden="true" />}
            aria-label="History"
            title="Earlier versions of this note"
            disabled={busy !== null}
            onClick={event => onOpenHistory(event.currentTarget)}
          />
        )}
        {autosave && (
          <Button
            size="sm"
            variant="ghost"
            className={styles.autosave}
            icon={<span className={styles.switch} aria-hidden="true" />}
            title={isAutosaveOn ? "Autosave is on: changes are saved two seconds after you stop typing" : "Autosave is off"}
            aria-pressed={isAutosaveOn}
            onClick={() => setAutosaveOn(!isAutosaveOn)}
          >
            {label("Autosave")}
          </Button>
        )}
      </div>
      <span className={styles.commandDivider} aria-hidden="true" />
      <div className={styles.commandGroup}>
        <Button
          size="sm"
          variant="ghost"
          icon={<FiRotateCcw aria-hidden="true" />}
          title="Discard"
          disabled={disabled || !isDirty}
          onClick={discard}
        >
          {label("Discard")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<FiArrowLeft aria-hidden="true" />}
          title="Back to note"
          disabled={disabled}
          onClick={backToNote}
        >
          {label("Back to note")}
        </Button>
        <Button
          variant="primary"
          size="sm"
          className={styles.save}
          icon={<FiCheck aria-hidden="true" />}
          title="Save and view"
          disabled={disabled || checking || vaultBlocked}
          onClick={() => void save(true)}
        >
          {label("Save and view")}
        </Button>
      </div>
    </div>
  );

  return (
    <>
      {/* The listener watches the keys of the controls inside; the div itself is not a control. */}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div className={styles.editor} onKeyDown={handleKeyDown}>
        {/* Rendered in the note's header; React still delivers its keys to the listener above. */}
        {commandsSlot ? createPortal(commands, commandsSlot) : commands}

        <div className={styles.canvas}>
          <div
            ref={frame}
            className={styles.surface}
            // The suggestions belong to the text: they close when Find or a chip's button takes the focus.
            onFocus={event => { if (event.target !== textBox.current) setCompletion(null); }}
          >
            {!editor && !editorFailure && <p className={styles.loading} role="status">Loading the editor…</p>}
          </div>
          <SurfaceSlots slots={slots} />

          {/* Notices float over the bottom of the text, so the text never moves when one comes or goes. */}
          <div className={styles.notices}>
            {loadError && (
              <div role="alert" className={styles.problemCard}>
                <div className={styles.problemHeader}>
                  <FiAlertTriangle className={styles.problemIcon} aria-hidden="true" />
                  <p>{loadError}</p>
                </div>
              </div>
            )}

            {!editor && editorFailure && (
              <div role="alert" className={styles.problemCard}>
                <div className={styles.problemHeader}>
                  <FiAlertTriangle className={styles.problemIcon} aria-hidden="true" />
                  <p>The editor could not be loaded: {editorFailure}. Your text is kept.</p>
                </div>
                <div className={styles.problemActions}>
                  <Button
                    size="sm"
                    icon={<FiRefreshCw aria-hidden="true" />}
                    onClick={() => {
                      setEditorFailure(null);
                      setLoadAttempt(attempt => attempt + 1);
                    }}
                  >
                    Try again
                  </Button>
                  <Button size="sm" icon={<FiCopy aria-hidden="true" />} onClick={() => void copyDraft()}>
                    Copy my text
                  </Button>
                  {copy === "copied" && <span className={styles.copiedNote}>Copied.</span>}
                </div>
                {copyFallback}
              </div>
            )}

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
                {copyFallback}
              </div>
            )}

            {!vaultBlocked && (changedOnDisk || restoreWarning || differsOnDisk) && (
              <div role={differsOnDisk ? "status" : "alert"} className={differsOnDisk ? styles.noticeCard : styles.problemCard}>
                <div className={styles.problemHeader}>
                  <FiAlertTriangle className={styles.problemIcon} aria-hidden="true" />
                  <p>
                    {differsOnDisk
                      ? "This note changed on disk after you started writing. Your text is kept here and not saved over it."
                      : changedOnDisk
                      ? "This note changed on disk. Your changes were not saved."
                      : restoreWarning === "changed"
                        ? "This note changed on disk after this draft was started. Saving it will be refused, so the other version stays. Reload the note or copy your text."
                        : "This note is no longer in the vault. Saving cannot recreate it, so copy your text to keep it."}
                  </p>
                </div>
                <div className={styles.problemActions}>
                  {(differsOnDisk || changedOnDisk || restoreWarning === "changed") && isDirty && (
                    <Button size="sm" variant="primary" icon={<FiColumns aria-hidden="true" />} disabled={disabled || checking || !editor} onClick={() => void compareWithDisk()}>
                      Compare
                    </Button>
                  )}
                  {(differsOnDisk || changedOnDisk || restoreWarning === "changed") && (
                    <Button size="sm" icon={<FiRefreshCw aria-hidden="true" />} disabled={disabled} onClick={reload}>
                      Reload
                    </Button>
                  )}
                  <Button size="sm" icon={<FiCopy aria-hidden="true" />} onClick={() => void copyDraft()}>
                    Copy my text
                  </Button>
                  {copy === "copied" && <span className={styles.copiedNote}>Copied.</span>}
                </div>
                {copyFallback}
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
                  <Button size="sm" variant="ghost" onClick={dismissPaste}>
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
                  <Button size="sm" variant="ghost" onClick={dismissPaste}>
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
          </div>
        </div>

        <div className={styles.editorFooter}>
          <span>
            {stats.lines} {stats.lines === 1 ? "line" : "lines"} · {stats.words} {stats.words === 1 ? "word" : "words"}
          </span>
          <span role="status" className={styles.footerNote} title={pausedBy ?? undefined}>
            {pausedBy !== null ? `Autosave paused: ${pausedBy}` : recovery?.available && isDirty && !recoveryFailure && session.checkpoint.stored !== null
              ? "Recovery copy kept in this browser"
              : ""}
          </span>
          <span className={styles.shortcutHint}>
            <kbd>Ctrl</kbd>+<kbd>S</kbd> to save in place
          </span>
        </div>
      </div>
      {editorLinks.layers}
      <span className="visually-hidden" aria-live="polite">{context ? linkCount(links) : ""}</span>
      {context && (
        <Popover
          id={popupId}
          label="Link suggestions"
          anchorRef={completionAnchor}
          className={linkStyles.popover}
          onClose={returnFocus => {
            // Escape leaves what was typed and keeps the list closed until the next `[[`.
            if (returnFocus) dismissed.current = true;
            setCompletion(null);
          }}
        >
          <LinkListbox id={listId} links={links} onPick={pickRow} />
        </Popover>
      )}
      {command && commandAnchor && (
        <LinkPopover
          anchor={commandAnchor}
          fromPath={path}
          content={command.source}
          initialQuery={command.query}
          embed={command.embed}
          onCreate={name => {
            setCommand(null);
            setCreating({ ...command, name });
          }}
          onPick={link => {
            setCommand(null);
            if (command.source === latestDraftRef.current && !isBusy()) writeLink(link, command);
          }}
          onClose={() => setCommand(null)}
        />
      )}
      {creating && (
        <CreateLinkedNote
          name={creating.name}
          embed={creating.embed}
          fromPath={path}
          returnFocusRef={textBox}
          onCreated={notePath => createdFromLink(creating, notePath)}
          onOpenExisting={notePath => {
            setCreating(null);
            onOpenNewTab?.(notePath, false);
          }}
          onClose={() => setCreating(null)}
        />
      )}
      {conflict && (
        <ConflictDialog
          conflict={conflict}
          onUse={takeComparedText}
          returnFocusRef={textBox}
          onClose={() => setConflict(null)}
        />
      )}
      {templateDialog && (
        <TemplateDialog
          isOpen
          notePath={path}
          notePaths={vault?.notePaths ?? []}
          assetPaths={vault?.assetPaths ?? []}
          isEmptyNote={templateDialog.isEmptyNote}
          returnFocusRef={textBox}
          onInsert={insertTemplateText}
          onClose={() => setTemplateDialog(null)}
        />
      )}
      {recapping && (
        <RecapDialog place={recapping} notePath={path} returnFocusRef={textBox} onWrite={writeRecap} onClose={() => setRecapping(null)} />
      )}
      {filePicker && vault && (
        <VaultFilePicker
          notePath={path}
          vaultId={links.vaultId}
          imagePaths={vault.assetPaths}
          pdfPaths={vault.pdfPaths ?? []}
          isCut={links.truncated}
          label={filePicker.label}
          returnFocusRef={textBox}
          onInsert={insertFile}
          onClose={() => setFilePicker(null)}
        />
      )}
      {describing && (
        <PictureDescription
          path={describing.picture}
          initial={describing.description}
          returnFocusRef={textBox}
          onSave={saveDescription}
          onClose={() => setDescribing(null)}
        />
      )}
      {referring && referring.edit !== "words" && (
        <ReferencePicker
          title={referring.edit === "insert" ? "From the Compendium" : "Choose again"}
          words={referring.words}
          current={referring.edit === "insert" ? undefined : referring.target.reference}
          returnFocusRef={textBox}
          onPick={pickReference}
          onClose={() => setReferring(null)}
        />
      )}
      {referring?.edit === "words" && (
        <ReferenceWords
          reference={referring.target.reference}
          initial={referring.words}
          returnFocusRef={textBox}
          onSave={saveReferenceWords}
          onClose={() => setReferring(null)}
        />
      )}
      <ActionDialog
        isOpen={insertion !== null}
        mode={insertion?.editing ? "edit" : insertion?.asLink ? "link" : "add"}
        initial={insertion?.editing && editedAction(insertion.source, insertion.editing)}
        linkText={insertion?.asLink ? insertion.source.slice(insertion.start, insertion.end).trim() : undefined}
        labelOptional={insertion?.asLink || insertion?.editing?.form === "link"}
        anchor={insertion?.anchor ?? null}
        inline={insertion?.inline}
        returnFocusRef={textBox}
        onSave={insert}
        onClose={() => setInsertion(null)}
      />
      <ConfirmDialog
        isOpen={question !== null}
        title={question === "reload" ? "Reload note?" : "Discard changes?"}
        message={question === "reload"
          ? "Reload this note? Your unsaved changes will be lost."
          : "Discard your unsaved changes to this note? They will be lost, and any recovery copy kept in this browser will be deleted."}
        confirmLabel={question === "reload" ? "Reload" : "Discard"}
        danger
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          setAsking(null);
          if (question === "reload") reloadNow();
          else if (question === "back") discardAndClose();
        }}
      />
    </>
  );
}
