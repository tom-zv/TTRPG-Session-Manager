import { useQueryClient } from "@tanstack/react-query";
import { Component, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject, type SetStateAction } from "react";
import {
  FiAlertTriangle,
  FiBookOpen,
  FiClock,
  FiCompass,
  FiEdit3,
  FiFileText,
  FiInbox,
  FiList,
  FiSidebar,
  FiX,
  FiZap,
} from "react-icons/fi";
import { LuNewspaper } from "react-icons/lu";
import { useLocation } from "react-router-dom";
import { deleteAction, moveAction, placeAction } from "shared/domain/notes/actionEdit.js";
import { formatActionMarker, formatLinkCloseMarker } from "shared/domain/notes/actionMarker.js";
import { describePicture, pictureAt } from "shared/domain/notes/fileLink.js";
import { findPassageLine } from "shared/domain/notes/linkTarget.js";
import { spliceLink } from "shared/domain/notes/linkText.js";
import { referenceWords, replaceReference, rewordReference } from "shared/domain/notes/referenceEdit.js";
import { isFoundAction, listHeadings, scanActions, scanObsidianSpans, type FoundAction, type FoundCompendiumReference, type MarkerProblem } from "shared/domain/notes/actionScanner.js";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import type { ActionPlacement, CompendiumReference, NoteAction, ParseResult } from "shared/domain/notes/types.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import type { PopoverAnchor } from "src/components/Popover/Popover.js";
import { NotesApiError } from "../api/notesApi.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { useNote, useNoteTree, useReloadNote } from "../api/query/useNoteQueries.js";
import { useCuePlacement } from "../hooks/useCuePlacement.js";
import { useDraftRecoveryContext } from "../hooks/useDraftRecovery.js";
import { useNoteEdits, type EditStatus } from "../hooks/useNoteEdits.js";
import type { CueTarget, RenderedNote } from "../services/cueTargets.js";
import type { DraftRecoveryRecord } from "../services/draftRecovery.js";
import { movedLine } from "../services/movedPassage.js";
import { clearMarkedLines, markLines, selectedSourceLines } from "../services/markedLines.js";
import {
  isEditDirty,
  NOTHING_PENDING,
  createLoneSession,
  startNoteEdit,
  startRestoredNoteEdit,
  withDraft,
  type ActionEditFailure,
  type NoteEditSession,
  type NoteTabSessionControl,
} from "../services/noteTabSession.js";
import { replaceSource, showPassage, type Passage, type ReferenceEdit } from "../services/noteSurface.js";
import type { NoteArrival, ReaderPosition } from "../services/workspaceState.js";
import { ActionDialog } from "./ActionDialog/ActionDialog.js";
import { CreateLinkedNote } from "./CreateLinkedNote.js";
import { canLinkPhrase, CuePlacementBar, CueTargetMark, SelectionCue } from "./CuePlacement.js";
import { CueShelf } from "./CueShelf.js";
import { NoteEditor } from "./NoteEditor/NoteEditor.js";
import { HistoryDialog, type ShownText } from "./NoteHistory/HistoryDialog.js";
import { HistoryNotice } from "./NoteHistory/HistoryNotice.js";
import { NoteReaderActions, type NoteReaderAction } from "./NoteReaderActions.js";
import styles from "./Notes.module.css";
import { LinkPopover } from "./NoteLinkList.js";
import { PictureDescription } from "./PictureDescription.js";
import { nameReference } from "./NoteMarkdown/CompendiumReference.js";
import { NoteMarkdown } from "./NoteMarkdown/NoteMarkdown.js";
import { NoteLinkContext } from "./NoteMarkdown/NotePreview.js";
import { ReferencePicker } from "./ReferencePicker.js";
import { ReferenceWords } from "./ReferenceWords.js";

/**
 * A one-time request for the tab that shows `path`: reveal a source line in the rendered note,
 * start editing a note that was just created, or continue a recovered draft in the editor.
 * `token` tells repeated requests apart, so a second jump within the open note runs again while an
 * unrelated render never repeats one.
 */
export type NoteIntent = NoteIntentRequest & { token: number };
export type NoteIntentRequest = { path: string } & (
  | { kind: "reveal"; line: number }
  | { kind: "edit"; initialDraft?: string }
  | { kind: "restore"; record: DraftRecoveryRecord }
);

/** How long a revealed passage stays marked. */
const REVEAL_MARK_MS = 1600;

/**
 * The rendered block that best shows source `line`: the innermost block covering it, otherwise
 * the next block after it (a hidden frontmatter or comment line), otherwise the last one before it.
 */
function findSourceBlock(container: HTMLElement, line: number): HTMLElement | null {
  let covering: { element: HTMLElement; start: number; end: number } | null = null;
  let after: HTMLElement | null = null;
  let before: HTMLElement | null = null;
  for (const element of container.querySelectorAll<HTMLElement>("[data-source-line]")) {
    const start = Number(element.dataset.sourceLine);
    const end = Number(element.dataset.sourceEndLine ?? start);
    if (!Number.isFinite(start)) continue;
    if (start <= line && line <= end) {
      // Later starts and shorter spans are deeper; on a tie the later element is the nested one.
      if (!covering || start > covering.start || (start === covering.start && end <= covering.end)) {
        covering = { element, start, end };
      }
    } else if (start > line) {
      after ??= element;
    } else {
      before = element;
    }
  }
  return covering?.element ?? after ?? before;
}

/** A revealed or shown block; an empty anchor stands for its callout. */
const shownBlock = (block: HTMLElement) =>
  block.hasAttribute("data-source-anchor") ? block.closest<HTMLElement>("aside") ?? block : block;

/**
 * The passage the GM is reading in `body`, to start the editor there. A block holding the reader's
 * own text selection or caret wins. Otherwise it is the first block in view in source order; with
 * two columns side by side the first heading in view comes first, since the left column's top is
 * usually the end of the previous section. A block that starts above the view gives the line at
 * the view's top. Null when no rendered block is in view.
 */
function blocksInView(body: HTMLElement) {
  const view = body.getBoundingClientRect();
  const seen: { element: HTMLElement; start: number; end: number; rect: DOMRect }[] = [];
  for (const element of body.querySelectorAll<HTMLElement>("[data-source-line]")) {
    if (element.hasAttribute("data-source-anchor")) continue;
    const start = Number(element.dataset.sourceLine);
    const end = Number(element.dataset.sourceEndLine ?? start);
    if (!Number.isFinite(start)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.height <= 0 || rect.bottom <= view.top || rect.top >= view.bottom) continue;
    seen.push({ element, start, end: Number.isFinite(end) ? Math.max(end, start) : start, rect });
  }
  return { view, seen };
}

type SeenBlock = ReturnType<typeof blocksInView>["seen"][number];

/** Earlier first; for one start line the shorter (inner) block. */
const bySource = (a: SeenBlock, b: SeenBlock) => a.start - b.start || a.end - b.end;

/** The first block in view, or with two columns side by side the first heading in view. */
function topBlock(body: HTMLElement, view: DOMRect, seen: SeenBlock[]): SeenBlock | undefined {
  const lefts = seen.map(({ rect }) => rect.left);
  const sideBySide = body.querySelector('[data-columns="2"]') !== null
    && Math.max(...lefts) - Math.min(...lefts) > view.width / 3;
  const heading = sideBySide
    ? seen.filter(({ element }) => /^H[1-6]$/.test(element.tagName)).sort(bySource)[0]
    : undefined;
  return heading ?? [...seen].sort(bySource)[0];
}

function readerPassage(body: HTMLElement): Passage | null {
  const { view, seen } = blocksInView(body);
  if (seen.length === 0) return null;
  const focus = document.getSelection()?.focusNode;
  const selected = focus && body.contains(focus)
    ? seen.filter(({ element }) => element.contains(focus)).sort((a, b) => b.start - a.start || a.end - b.end)[0]
    : undefined;
  const pick = selected ?? topBlock(body, view, seen)!;

  if (pick.rect.top < view.top && pick.end > pick.start) {
    const share = (view.top - pick.rect.top) / pick.rect.height;
    return { line: Math.min(pick.end, pick.start + Math.floor(share * (pick.end - pick.start + 1))), top: view.top };
  }
  return { line: pick.start, top: Math.max(view.top, pick.rect.top) };
}

/**
 * Scrolls `body` so the rendered block for `passage.line` sits where the passage was on screen,
 * kept within the upper half of the view. False when the note has no rendered block.
 */
function showReaderPassage(body: HTMLElement, passage: Passage): boolean {
  const block = findSourceBlock(body, passage.line);
  if (!block) return false;
  const view = body.getBoundingClientRect();
  const at = Math.min(Math.max(passage.top, view.top), view.top + view.height / 2);
  body.scrollTop += shownBlock(block).getBoundingClientRect().top - at;
  return true;
}

/** Where the reader is, for a tab's history. A selection does not count: Back returns to the same view. */
function historyPassage(body: HTMLElement): ReaderPosition["passage"] {
  const { view, seen } = blocksInView(body);
  const pick = topBlock(body, view, seen);
  if (!pick) return null;
  const { start: line, end, rect } = pick;
  return { line, end, offset: Math.max(0, rect.top - view.top), into: Math.max(0, view.top - rect.top) / rect.height };
}

/** Puts a remembered position back, by its passage where the note still has that block. */
function restorePosition(body: HTMLElement, { scrollTop, passage }: ReaderPosition) {
  const block = passage && (
    [...body.querySelectorAll<HTMLElement>(
      `[data-source-line="${passage.line}"][data-source-end-line="${passage.end}"]:not([data-source-anchor])`,
    )].at(-1) ?? findSourceBlock(body, passage.line));
  if (!passage || !block) {
    body.scrollTop = scrollTop;
    return;
  }
  const rect = shownBlock(block).getBoundingClientRect();
  body.scrollTop += rect.top + passage.into * rect.height - body.getBoundingClientRect().top - passage.offset;
}

interface PassageKeeperProps {
  content: string;
  /** Where the reader is, or null when it is to stay as it is. */
  read: () => ReaderPosition | null;
  /** Puts the reader back after `content` replaced `before`. */
  restore: (position: ReaderPosition, before: string) => void;
  children: ReactNode;
}

/** Keeps the passage in view when the file's text is replaced. Only a class can measure the text that is about to go. */
class PassageKeeper extends Component<PassageKeeperProps> {
  override getSnapshotBeforeUpdate(previous: PassageKeeperProps): ReaderPosition | null {
    return previous.content === this.props.content ? null : this.props.read();
  }

  override componentDidUpdate(previous: PassageKeeperProps, _state: unknown, position: ReaderPosition | null) {
    if (position) this.props.restore(position, previous.content);
  }

  override render() {
    return this.props.children;
  }
}

interface NoteViewProps {
  path: string | null;
  /** Where the latest navigation put this tab. */
  arrival?: NoteArrival;
  notePaths: string[];
  assetPaths: string[];
  recentPaths?: string[];
  onSelectNote?: (path: string) => void;
  /** Opens a note in a new tab of this pane, in the editor when `edit` is set. */
  onOpenNewTab?: (path: string, edit: boolean, fragment?: string) => void;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  twoColumns?: boolean;
  onToggleColumns?: () => void;
  /** Whether this tab is visible in its pane. */
  isVisible?: boolean;
  /** Whether this pane is the active pane in the Notes workspace. */
  isActivePane?: boolean;
  /** Told when the editor starts or stops holding changes that are not saved. */
  onUnsavedChange?: (hasUnsavedChanges: boolean) => void;
  tabSession?: NoteTabSessionControl;
  /** A reveal or edit request for this tab's note; see `NoteIntent`. */
  intent?: NoteIntent | null;
  /** Told once a request was carried out or cannot be. */
  onIntentDone?: (token: number) => void;
  /** Shows a linked passage in the pane beside. */
  onOpenBeside?: (path: string, fragment: string | undefined) => void;
}

type DialogTarget =
  | { offset: number; headingLabel?: string }
  /** The selected phrase, which stays marked while the picker is open. */
  | { phrase: CueTarget }
  | { shelf: true }
  | { target: FoundAction | MarkerProblem };

/** An open action picker, with its button and the note version its offset or target was read from. */
type DialogState = { path: string; hash: string; anchor: PopoverAnchor } & DialogTarget;

interface OutlineHeading {
  line: string;
  label: string;
  level: number;
  children: OutlineHeading[];
}

/** A link's own label is optional: its phrase is the label when it has none. */
function dialogAction(target: FoundAction, content: string): { initial: NoteAction; labelOptional: boolean } {
  if (!target.wrapped) return { initial: target.action, labelOptional: false };
  const phrase = content.slice(target.wrapped.start, target.wrapped.end).trim();
  const label = target.action.label === phrase ? "" : target.action.label;
  return { initial: { ...target.action, label }, labelOptional: true };
}

/** Nests each heading under the nearest earlier one with fewer `#`. */
function nestOutline(headings: Iterable<{ line: string; label: string; level: number }>) {
  const sections: OutlineHeading[] = [];
  const parents: OutlineHeading[] = [];
  let count = 0;
  for (const { line, label, level } of headings) {
    const heading: OutlineHeading = { line, label, level, children: [] };
    while (parents.length && parents[parents.length - 1].level >= level) parents.pop();
    (parents.at(-1)?.children ?? sections).push(heading);
    parents.push(heading);
    count++;
  }
  return { sections, count };
}

function readOutline(container: HTMLElement) {
  const headings = [...container.querySelectorAll<HTMLHeadingElement>("[data-heading-label]")].flatMap(target => {
    const { headingLabel: label, headingLine: line } = target.dataset;
    return label && line ? [{ line, label, level: Number(target.tagName.slice(1)) }] : [];
  });
  return nestOutline(headings);
}

/** The outline of a draft being edited, from its source headings, so it follows the text as typed. */
const sourceOutline = (text: string) =>
  nestOutline(listHeadings(text).flatMap(({ level, text: heading, line }) => {
    // Without markers and comments, as it reads.
    const label = heading.replace(/%%.*?%%/g, "").trim();
    return label ? [{ line: String(line), label, level }] : [];
  }));

function OutlineList({ headings, onSelect }: { headings: OutlineHeading[]; onSelect: (line: string) => void }) {
  return (
    <ul className={styles.outlineList}>
      {headings.map(({ line, label, children }) => (
        <li key={line}>
          <button
            type="button"
            className={styles.outlineItem}
            onClick={() => onSelect(line)}
          >
            {label}
          </button>
          {children.length > 0 && <OutlineList headings={children} onSelect={onSelect} />}
        </li>
      ))}
    </ul>
  );
}

const noteTitleOf = (notePath: string) => notePath.split("/").at(-1)?.replace(/\.md$/, "") ?? notePath;
const noteFolderOf = (notePath: string) => (notePath.includes("/") ? notePath.slice(0, notePath.lastIndexOf("/")) : "");

/** The width a note keeps for itself, and that of the outline beside it (14rem). */
const NOTE_NEEDS_PX = 700;
const OUTLINE_PX = 224;

/** Whether the outline would leave the note too little room. */
function useIsCramped(ref: RefObject<HTMLElement | null>): boolean {
  const [isCramped, setIsCramped] = useState(false);
  useLayoutEffect(() => {
    const reader = ref.current;
    if (!reader) return;
    const measure = () => {
      // A hidden tab has no width, and is measured when it shows.
      if (reader.offsetWidth > 0) setIsCramped(reader.offsetWidth - OUTLINE_PX < NOTE_NEEDS_PX);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(reader);
    return () => observer.disconnect();
  }, [ref]);
  return isCramped;
}

export function NoteView({
  path,
  arrival,
  notePaths,
  assetPaths,
  recentPaths = [],
  onSelectNote,
  onOpenNewTab,
  sidebarCollapsed = false,
  onToggleSidebar,
  twoColumns = false,
  onToggleColumns,
  isVisible = true,
  isActivePane = true,
  onUnsavedChange,
  tabSession,
  intent,
  onIntentDone,
  onOpenBeside,
}: NoteViewProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const isActive = useLocation().pathname === "/notes" && isVisible;
  // Not React state, which can put a change off: a save has to know at once whether its edit is over.
  const [loneSession] = useState(createLoneSession);
  const loneEdit = useSyncExternalStore(loneSession.subscribe, loneSession.getSnapshot).edit;
  const editSession = tabSession ? tabSession.state.edit : loneEdit;
  const { updateEdit } = tabSession ?? loneSession;
  const currentEdit = editSession?.path === path ? editSession : null;
  const isOtherNote = loneEdit !== null && loneEdit.path !== path;
  useLayoutEffect(() => {
    if (isOtherNote) loneSession.updateEdit(null);
  }, [isOtherNote, loneSession]);
  const unsaved = isEditDirty(currentEdit);
  const [localOutlineOpen, setLocalOutlineOpen] = useState(true);
  const [outline, setOutline] = useState<{ sections: OutlineHeading[]; count: number; of: RenderedNote | null }>({ sections: [], count: 0, of: null });
  const wantsOutline = tabSession?.state.outlineOpen ?? localOutlineOpen;
  const changeWish = tabSession?.toggleOutline ?? (() => setLocalOutlineOpen(open => !open));
  const readerRef = useRef<HTMLElement>(null);
  const isCramped = useIsCramped(readerRef);
  // Without room it closes by itself. The GM can still open it, and with room again their choice counts.
  const [openedCramped, setOpenedCramped] = useState(false);
  if (!isCramped && openedCramped) setOpenedCramped(false);
  const outlineOpen = isCramped ? openedCramped : wantsOutline;
  const toggleOutline = () => {
    if (isCramped) setOpenedCramped(!outlineOpen);
    if (!isCramped || (!outlineOpen && !wantsOutline)) changeWish();
  };
  // A draft with changes keeps its own text: activating the page or Refresh does not read the note.
  const note = useNote(path, { enabled: isActive && !unsaved });
  const isReading = !currentEdit && Boolean(note.data) && !note.isError;
  const queryClient = useQueryClient();
  const reloadNote = useReloadNote();
  // A new edit belongs to the vault the workspace shows now.
  const recovery = useDraftRecoveryContext();
  const hasRecovery = recovery !== null;
  const vaultId = recovery?.currentVaultId ?? null;
  const editable = useAuth().currentUser?.isGm === true;
  const [dialog, setDialog] = useState<DialogState | null>(null);
  /** Selected text being turned into a note link, with the version its offsets were read from. */
  const [linking, setLinking] = useState<{ path: string; hash: string; phrase: CueTarget; anchor: PopoverAnchor } | null>(null);
  /** The picture whose description is being edited: its link's offset, in the version it was read from. */
  const [describing, setDescribing] = useState<{ path: string; hash: string; offset: number; picture: string; description: string } | null>(null);
  /** The reference that gets another record or other words, in the version it was read from. */
  const [rereferring, setRereferring] = useState<{
    path: string; hash: string; target: FoundCompendiumReference; words: string; edit: "record" | "words";
  } | null>(null);
  /** A missing link whose note is being created. */
  const [creating, setCreating] = useState<{ path: string; name: string; embed: boolean } | null>(null);
  /** The note whose history is open. */
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  const historyButton = useRef<HTMLButtonElement | null>(null);
  const createReturnRef = useRef<HTMLElement | null>(null);
  // A link is only missing while the whole list is at hand: not loading, failed or cut.
  const tree = useNoteTree({ enabled: false });
  const linksCanBeMissing = tree.isSuccess && tree.data.configured && !tree.data.truncated;
  const [commandsSlot, setCommandsSlot] = useState<HTMLDivElement | null>(null);
  const [localFailure, setLocalFailure] = useState<ActionEditFailure | null>(null);
  const failure = tabSession ? tabSession.state.failure : localFailure;
  const setFailure = tabSession?.updateFailure ?? setLocalFailure;
  const edits = useNoteEdits(
    dialog?.path ?? linking?.path ?? describing?.path ?? rereferring?.path ?? path,
    dialog?.hash ?? linking?.hash ?? describing?.hash ?? rereferring?.hash ?? note.data?.hash,
  );
  const renderedRef = useRef<RenderedNote | null>(null);
  // Open while it holds something, until the GM opens or closes it.
  const [shelfChoice, setShelfChoice] = useState<boolean | null>(null);

  // A passage the reader was just put at stays there while what is above it, such as an embed, is
  // still loading, until the GM takes over.
  const landing = useRef<(() => void) | null>(null);
  const holdLanding = (land: () => void) => {
    land();
    landing.current = land;
  };
  const watchSheet = useCallback((sheet: HTMLDivElement | null) => {
    if (!sheet) return;
    const release = () => { landing.current = null; };
    const observer = new ResizeObserver(() => {
      // A hidden tab has no heights to measure.
      if (bodyRef.current?.clientHeight) landing.current?.();
    });
    observer.observe(sheet);
    const takenOver = ["wheel", "touchstart", "pointerdown", "keydown"];
    for (const type of takenOver) document.addEventListener(type, release, { capture: true, passive: true });
    return () => {
      observer.disconnect();
      for (const type of takenOver) document.removeEventListener(type, release, { capture: true });
      release();
    };
  }, []);

  const readContent = currentEdit ? null : note.data?.content ?? null;
  // The lines marked while reading. In the editor it tells them itself.
  useEffect(() => {
    if (path === null || readContent === null || !isActivePane) return;
    const onSelection = () => {
      const selection = document.getSelection();
      const body = bodyRef.current;
      // A selection that went elsewhere, as into the chat, leaves what was marked.
      if (!body || !selection?.anchorNode || !body.contains(selection.anchorNode)) return;
      const lines = selection.isCollapsed ? null : selectedSourceLines(body, selection.getRangeAt(0));
      if (lines) markLines(path, readContent, lines.from, lines.to);
      else clearMarkedLines(path);
    };
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, [isActivePane, path, readContent]);
  // They were lines of this text.
  useEffect(() => () => { if (path !== null) clearMarkedLines(path); }, [path, readContent]);

  const editId = currentEdit?.id;
  const updateCurrentEdit = useCallback((update: SetStateAction<NoteEditSession>) => {
    updateEdit(current => current && current.id === editId
      ? (typeof update === "function" ? update(current) : update)
      : current);
  }, [editId, updateEdit]);
  // The passage handed from one view to the other when the editor opens or closes.
  const focusEditorFor = useRef<{ id: symbol; passage: Passage | null } | null>(null);
  const returnPassage = useRef<{ path: string | null; passage: Passage | null } | null>(null);
  const openEditor = () => {
    if (!note.data) return;
    const passage = bodyRef.current ? readerPassage(bodyRef.current) : null;
    // The button goes away; the text takes focus once it is there.
    titleRef.current?.focus();
    const started = startNoteEdit(note.data, vaultId);
    focusEditorFor.current = { id: started.id, passage };
    updateEdit(started);
  };
  // The pane's visibility as of the latest render; a save that finishes late reads it, not the render it started in.
  const paneInUse = useRef(false);
  paneInUse.current = isActive && isActivePane;
  const closeEditor = () => {
    returnPassage.current = { path, passage: currentEdit?.place.surface?.passage() ?? null };
    updateEdit(current => current?.id === editId ? null : current);
    // Focus lost while a save ran (the disabled Save and view button drops it to BODY) comes back too,
    // unless the GM has since moved to another pane or tab: focusing here would make this pane active again.
    if (!paneInUse.current) return;
    const active = document.activeElement;
    if (!active || active === document.body || bodyRef.current?.contains(active) || commandsSlot?.contains(active)) {
      titleRef.current?.focus();
    }
  };

  useLayoutEffect(() => onUnsavedChange?.(unsaved), [onUnsavedChange, unsaved]);
  useLayoutEffect(() => () => onUnsavedChange?.(false), [onUnsavedChange]);

  const readerPosition = tabSession?.reader;
  const hasNote = note.data !== undefined;
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (isActive && hasNote && !editId && body) readerPosition?.restore(body);
  }, [editId, hasNote, isActive, path, readerPosition]);

  // Back from the editor, the passage it showed wins over the remembered reader position.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    const pending = returnPassage.current;
    if (!pending) return;
    if (pending.path !== path) {
      returnPassage.current = null;
      return;
    }
    if (editId || !hasNote || !body) return;
    returnPassage.current = null;
    const { passage } = pending;
    if (passage && showReaderPassage(body, passage)) {
      holdLanding(() => showReaderPassage(body, passage));
      readerPosition?.remember(body, historyPassage(body));
    }
  }, [editId, hasNote, path, readerPosition]);

  // One request per token; see `NoteIntent`.
  const handledIntent = useRef<number | null>(null);
  const revealMark = useRef<{ element: HTMLElement; timer: ReturnType<typeof setTimeout> } | null>(null);
  const clearRevealMark = () => {
    if (!revealMark.current) return;
    clearTimeout(revealMark.current.timer);
    revealMark.current.element.removeAttribute("data-revealed");
    revealMark.current = null;
  };
  const markRevealed = (target: Element) => {
    clearRevealMark();
    target.setAttribute("data-revealed", "");
    revealMark.current = { element: target as HTMLElement, timer: setTimeout(clearRevealMark, REVEAL_MARK_MS) };
  };

  // Without a tab session the view itself remembers what it carried out.
  const localArrived = useRef<{ arrival: NoteArrival; missing: boolean } | null>(null);
  /** The arrival whose passage the note does not have, while its notice shows. */
  const [missingFrom, setMissingFrom] = useState(() => {
    const done = readerPosition?.arrived();
    return done?.missing ? done.arrival : null;
  });
  const finishArrival = (done: NoteArrival, missing: boolean) => {
    if (readerPosition) readerPosition.arrive(done, missing);
    else localArrived.current = { arrival: done, missing };
    if (missing) setMissingFrom(done);
  };

  // After the reader position is restored, so an arrival wins over the remembered scroll.
  useLayoutEffect(() => {
    if (!arrival || !isActive || (readerPosition?.arrived() ?? localArrived.current)?.arrival === arrival) return;
    // The source editor has no rendered passage; its caret and draft stay.
    if (currentEdit) return finishArrival(arrival, false);
    const body = bodyRef.current;
    const { fragment, position } = arrival;
    // A place to go back to waits until the note can be read again.
    if (note.isError) return position ? undefined : finishArrival(arrival, false);
    // A link's passage is looked for in the current file, not in a copy about to be replaced.
    if (!note.data || !body || (!position && note.isFetching)) return;
    // The outline takes width from the text, and two columns then reflow: go there once it is shown.
    if (outline.of !== renderedRef.current) return;
    let missing = false;
    landing.current = null;
    if (position) {
      holdLanding(() => restorePosition(body, position));
    } else if (fragment !== undefined) {
      const line = findPassageLine(note.data.content, fragment);
      const found = line === null ? null : findSourceBlock(body, line);
      if (line !== null && found) {
        holdLanding(() => {
          const at = findSourceBlock(body, line);
          if (at) shownBlock(at).scrollIntoView({ block: "start" });
        });
        markRevealed(shownBlock(found));
      } else {
        body.scrollTop = 0;
        missing = true;
      }
    }
    if (position || fragment !== undefined) readerPosition?.remember(body, historyPassage(body));
    finishArrival(arrival, missing);
  });

  const pendingIntentFor = (kind: NoteIntent["kind"]) =>
    intent?.kind === kind && intent.path === path && isActive && handledIntent.current !== intent.token
      ? intent
      : null;
  const finishIntent = (token: number) => {
    handledIntent.current = token;
    onIntentDone?.(token);
  };

  // After the reader position is restored, so a reveal wins over the remembered scroll.
  useLayoutEffect(() => {
    const pendingIntent = pendingIntentFor("reveal");
    if (pendingIntent?.kind !== "reveal") return;
    // The source editor has no rendered blocks; the hit stays a search result.
    if (currentEdit || note.isError) return finishIntent(pendingIntent.token);
    // Wait for the current file, since the hit's line comes from the saved text.
    if (!note.data || note.isFetching || !bodyRef.current) return;
    const body = bodyRef.current;
    const found = findSourceBlock(body, pendingIntent.line);
    if (found) {
      holdLanding(() => {
        const at = findSourceBlock(body, pendingIntent.line);
        if (at) shownBlock(at).scrollIntoView({ block: "center" });
      });
      markRevealed(shownBlock(found));
    }
    finishIntent(pendingIntent.token);
  });

  // A passive effect: a new tab's session only accepts changes once the page has committed it.
  const undoBaseFor = useRef<symbol | null>(null);
  useEffect(() => {
    const pendingIntent = pendingIntentFor("edit");
    if (pendingIntent?.kind !== "edit" || (!note.data && !note.isError)) return;
    if (note.data && !currentEdit) {
      let started = startNoteEdit(note.data, vaultId);
      if (pendingIntent.initialDraft && pendingIntent.initialDraft !== started.draft.saved) {
        started = {
          ...withDraft(started, { ...started.draft, draft: pendingIntent.initialDraft }),
          templateText: pendingIntent.initialDraft,
        };
        undoBaseFor.current = started.id;
      }
      focusEditorFor.current = { id: started.id, passage: null };
      updateEdit(started);
    }
    finishIntent(pendingIntent.token);
  });

  /**
   * Before any save, tells the GM whether the file moved on from the draft's base or is gone. The
   * editor refuses to save until this settles.
   */
  const checkRestoredDraft = async (restored: NoteEditSession) => {
    let found: Partial<Pick<NoteEditSession, "restoreWarning" | "error">>;
    let onDisk: NoteDTO | null = null;
    try {
      const current = await reloadNote(restored.path);
      onDisk = current;
      found = { restoreWarning: current.hash === restored.draft.baseHash ? null : "changed" };
    } catch (failure) {
      if (failure instanceof NotesApiError && failure.status === 404) {
        found = { restoreWarning: "missing" };
      } else {
        const reason = failure instanceof Error ? failure.message : "Failed to load the note";
        found = { error: "Could not check this note on disk: " + reason };
      }
    }
    // A warning only while the draft still starts from the same base: a reload in the meantime decides.
    updateEdit(current => {
      if (current?.id !== restored.id) return current;
      const sameBase = current.draft.baseHash === restored.draft.baseHash;
      // Its last save had reached the file before the page went away.
      if (sameBase && onDisk?.content === current.draft.draft) {
        return {
          ...withDraft(current, { ...current.draft, saved: onDisk.content, baseHash: onDisk.hash, seen: null }),
          ...NOTHING_PENDING,
          unanswered: [],
          restoreChecking: false,
          saved: true,
        };
      }
      return { ...current, ...(sameBase || found.error ? found : {}), restoreChecking: false };
    });
  };

  // A recovered draft replaces whatever this tab holds (Notes picks a tab without other changes or
  // asks first) and keeps its own text and base hash; nothing is written until the GM saves.
  useEffect(() => {
    const pendingIntent = pendingIntentFor("restore");
    if (pendingIntent?.kind !== "restore") return;
    const restored = startRestoredNoteEdit(pendingIntent.record);
    focusEditorFor.current = { id: restored.id, passage: null };
    updateEdit(restored);
    finishIntent(pendingIntent.token);
    void checkRestoredDraft(restored);
  });

  const editPlace = currentEdit?.place;
  // A new edit starts at the passage the reader showed, or at the top. An edit that already had a
  // position (another tab, a pane move) keeps its own caret, selection and scroll.
  useLayoutEffect(() => {
    const pending = focusEditorFor.current;
    if (!editId || pending?.id !== editId) return;
    focusEditorFor.current = null;
    if (editPlace) showPassage(editPlace, pending.passage ?? {});
  }, [editId, editPlace]);

  // Only the pending timer needs clearing when the view goes away.
  useEffect(() => clearRevealMark, []);

  const noteRendered = useCallback((rendered: RenderedNote) => {
    renderedRef.current = rendered;
    setOutline({ ...readOutline(rendered.container), of: rendered });
  }, []);

  const readPosition = (): ReaderPosition | null => {
    const body = bodyRef.current;
    // The top of a note stays its top, and a hidden tab has no heights to measure.
    if (!body?.clientHeight || body.scrollTop === 0) return null;
    return { scrollTop: body.scrollTop, passage: historyPassage(body) };
  };
  const keepPosition = ({ scrollTop, passage }: ReaderPosition, before: string) => {
    const body = bodyRef.current;
    if (!body || !note.data) return;
    const line = passage && movedLine(before, note.data.content, passage.line);
    const kept: ReaderPosition = {
      scrollTop,
      passage: passage && line !== null ? { ...passage, line, end: line + passage.end - passage.line } : null,
    };
    holdLanding(() => restorePosition(body, kept));
    readerPosition?.remember(body, historyPassage(body));
  };

  const scrollToHeading = (line: string) => {
    if (currentEdit) return showPassage(currentEdit.place, { line: Number(line) });
    const target = bodyRef.current?.querySelector(`[data-heading-line="${line}"]`);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  // Leaving the note closes its dialog: it must not float over another note or page.
  if (dialog && (!isActive || !isActivePane || currentEdit || dialog.path !== path)) setDialog(null);
  if (linking && (!isActive || !isActivePane || currentEdit || linking.path !== path)) setLinking(null);
  if (describing && (!isActive || !isActivePane || currentEdit || describing.path !== path)) setDescribing(null);
  if (rereferring && (!isActive || !isActivePane || currentEdit || rereferring.path !== path)) setRereferring(null);
  if (creating && (!isActive || currentEdit || creating.path !== path)) setCreating(null);

  if (historyOf !== null && (!isActive || historyOf !== path)) setHistoryOf(null);

  const openHistory = (button: HTMLButtonElement) => {
    historyButton.current = button;
    setHistoryOf(path);
  };
  const shownTextOf = (edit: NoteEditSession | null): ShownText | null =>
    edit
      ? { content: edit.draft.draft, hash: edit.draft.baseHash, isDirty: isEditDirty(edit) }
      : note.data ? { content: note.data.content, hash: note.data.hash, isDirty: false } : null;
  const latestEdit = () => {
    const { edit } = (tabSession ?? loneSession).getSnapshot();
    return edit?.path === path ? edit : null;
  };
  const shownText = shownTextOf(currentEdit);
  const historyBlocked = currentEdit?.restoreChecking
    ? "This draft is still being checked against the file on disk. Nothing can be restored until then."
    : hasRecovery && currentEdit && currentEdit.vaultId !== null && currentEdit.vaultId !== vaultId
      ? "This draft may belong to another vault, so nothing can be restored here."
      : null;
  const putInDraft = (content: string): boolean => {
    const edit = latestEdit();
    return edit !== null && edit.busy === null && replaceSource(edit.place, content);
  };

  const open = (anchor: PopoverAnchor, at: DialogTarget) => {
    // Only the open picker's own button can be pressed without closing it first.
    if (dialog) setDialog(null);
    else if (note.data) setDialog({ path: note.data.path, hash: note.data.hash, anchor, ...at });
  };

  const addAtTop = (anchor: HTMLElement) => {
    if (!note.data) return;
    const { content } = note.data;
    const [first] = scanObsidianSpans(content);
    const offset = first?.kind === "frontmatter" ? first.end : Number(content.startsWith("\uFEFF"));
    open(anchor, { offset });
  };

  const report = (notePath: string, status: EditStatus, action?: NoteAction, isLink = false) => {
    if (!status.error) return;
    const unsavedMarker = action && (isLink ? formatLinkCloseMarker : formatActionMarker)(action);
    setFailure({ path: notePath, error: status.error, unsaved: unsavedMarker });
  };

  const cuePlacement = useCuePlacement({
    path,
    note: note.data,
    bodyRef,
    renderedRef,
    enabled: editable && isReading && isActive && !edits.pending,
    hasKeyboard: isActivePane,
    apply: edits.apply,
    onResult: (notePath, status, action) => {
      setFailure(null);
      report(notePath, status, action);
    },
  });
  const isPlacing = cuePlacement.placing;
  const movingCue = cuePlacement.carried !== null;
  // A preview floats over the page, so it must go when this note is no longer on it.
  const previewsOff = movingCue || !isActive;
  const linkOptions = useMemo(() => ({ previewsOff, onOpenBeside }), [previewsOff, onOpenBeside]);
  const { putDown } = cuePlacement;
  const isNotesPage = useLocation().pathname === "/notes";
  useEffect(() => {
    if (!isNotesPage) putDown();
  }, [isNotesPage, putDown]);

  const phraseAnchor = (phrase: CueTarget): PopoverAnchor => {
    const body = bodyRef.current;
    // The place of the phrase, not of the selection bar, which goes when the picker takes focus.
    const anchorRect = () => {
      const [first] = phrase.rects;
      const origin = renderedRef.current?.container.getBoundingClientRect();
      const left = (origin?.left ?? 0) + (first?.left ?? 0);
      const top = (origin?.top ?? 0) + (first?.top ?? 0);
      return { left, right: left + (first?.width ?? 0), top, bottom: top + (first?.height ?? 0) };
    };
    return {
      getBoundingClientRect: anchorRect,
      contains: () => false,
      focus: options => (titleRef.current ?? body)?.focus(options),
    };
  };
  const openForPhrase = (phrase: CueTarget) => open(phraseAnchor(phrase), { phrase });
  const openLinkFor = (phrase: CueTarget) => {
    if (note.data) setLinking({ path: note.data.path, hash: note.data.hash, phrase, anchor: phraseAnchor(phrase) });
  };

  /** Writes the chosen link over the selected text, in the version it was selected in. */
  const writeSelectionLink = (link: Parameters<Parameters<typeof LinkPopover>[0]["onPick"]>[0]) => {
    if (!linking || linking.phrase.placement.at !== "phrase") return;
    const { phrase, path: fromPath } = linking;
    const { start, end } = linking.phrase.placement;
    setLinking(null);
    setFailure(null);
    void cuePlacement.commitText(content => {
      if (!canLinkPhrase(content, phrase)) return { ok: false, error: "The selected text is not that text in the note" };
      const spliced = spliceLink(content, {
        range: { start, end },
        path: link.path,
        fromPath,
        vault: { notePaths, assetPaths },
        parts: { ...link.parts, label: phrase.phrase },
        passage: link.passage,
      });
      return spliced.ok ? { ok: true, value: spliced.value.source } : spliced;
    }, `Linked “${phrase.phrase}”`);
  };

  const openDescription = (offset: number) => {
    if (!note.data) return;
    const { content, hash, path: notePath } = note.data;
    const found = pictureAt(content, offset, { notePaths, assetPaths }, notePath);
    setFailure(found.ok ? null : { path: notePath, error: `${found.error}. Nothing was changed.` });
    if (found.ok) setDescribing({ path: notePath, hash, offset, picture: found.value.path, description: found.value.description });
  };

  /** Writes the description into the version it was opened on; a note changed since is refused. */
  const saveDescription = (description: string): string | null => {
    if (!describing || !note.data) return "The note is not loaded";
    const { offset, path: fromPath, hash } = describing;
    const change = (content: string) => describePicture(content, offset, description, { notePaths, assetPaths }, fromPath);
    const tried = note.data.hash === hash ? change(note.data.content) : null;
    if (tried && !tried.ok) return tried.error;
    setDescribing(null);
    setFailure(null);
    void cuePlacement.commitText(change, description.trim() ? "Description saved" : "Description taken away");
    return null;
  };

  const editReference = (target: FoundCompendiumReference, edit: ReferenceEdit) => {
    if (!note.data) return;
    const { content, hash, path: notePath } = note.data;
    setFailure(null);
    if (edit === "remove") void cuePlacement.commitText(text => deleteAction(text, target), "Reference removed, the words stay");
    else setRereferring({ path: notePath, hash, target, words: referenceWords(content, target), edit });
  };

  /** Writes the change into the version it was opened on; a note changed since is refused. */
  const saveReference = (message: string, change: (content: string, target: FoundCompendiumReference) => ParseResult<string>): string | null => {
    if (!rereferring || !note.data) return "The note is not loaded";
    const { target, hash } = rereferring;
    const tried = note.data.hash === hash ? change(note.data.content, target) : null;
    if (tried && !tried.ok) return tried.error;
    setRereferring(null);
    setFailure(null);
    void cuePlacement.commitText(content => change(content, target), message);
    return null;
  };
  const saveWords = (words: string) => saveReference("Words changed", (content, target) => rewordReference(content, target, words));
  const saveRecord = (reference: CompendiumReference) =>
    saveReference(`Now refers to ${nameReference(reference)}`, (content, target) => replaceReference(content, target, reference));

  const save = async (action: NoteAction) => {
    if (!dialog) return;
    setDialog(null);
    setFailure(null);
    if ("phrase" in dialog || "shelf" in dialog) {
      const placement: ActionPlacement = "phrase" in dialog ? dialog.phrase.placement : { at: "shelf" };
      await cuePlacement.commit(
        action,
        placement,
        content => placeAction(content, placement, action),
        { phrase: "phrase" in dialog ? dialog.phrase.phrase : undefined },
      );
      return;
    }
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

  const cues = useMemo(() => note.data ? scanActions(note.data.content).actions.filter(isFoundAction) : [], [note.data]);
  const actionCount = cues.length;
  const shelf = useMemo(() => cues.filter(cue => cue.form === "shelf"), [cues]);
  const shelfOpen = shelfChoice ?? shelf.length > 0;
  const phraseTarget = dialog && "phrase" in dialog ? dialog.phrase : null;
  const addingAtTop = dialog && "offset" in dialog && dialog.headingLabel === undefined;
  const dialogSubtitle = dialog && "offset" in dialog
    ? addingAtTop ? "Top of note" : `Under ${dialog.headingLabel}`
    : dialog && "shelf" in dialog ? "On the shelf" : undefined;
  const dialogLinkText = dialog && "target" in dialog && "form" in dialog.target && dialog.target.wrapped && note.data
    ? note.data.content.slice(dialog.target.wrapped.start, dialog.target.wrapped.end).trim()
    : phraseTarget?.phrase;

  const rootNotes = useMemo(
    () => notePaths.filter(notePath => !notePath.includes("/")).slice(0, 6),
    [notePaths],
  );

  const showEdit = editable && !currentEdit;
  const showColumnsToggle = isReading && onToggleColumns !== undefined;
  const showOutlineToggle = isReading && outline.count >= 2;
  // While editing, the outline follows the draft and the rail keeps the sheet's width.
  // Typing updates it in the background; the first edit render has it at once, so the rail, and with
  // it the text's width, does not change after the editor has placed its passage.
  const draftText = currentEdit?.draft.draft ?? null;
  const deferredText = useDeferredValue(draftText);
  const editedText = deferredText ?? draftText;
  const editOutline = useMemo(() => editedText === null ? null : sourceOutline(editedText), [editedText]);
  const shownOutline = currentEdit ? editOutline : outline;
  const showOutline = outlineOpen && (currentEdit ? editOutline !== null : isReading) && (shownOutline?.count ?? 0) >= 2;
  const shortcutGroupId = useId();
  const canEditOpenNote = showEdit && Boolean(note.data) && !note.isError && !edits.pending;
  useKeyboardShortcuts({
    id: `note-view-active-${shortcutGroupId}`,
    title: "Notes",
    priority: 11,
    enabled: isActive && isVisible && isActivePane,
    shortcuts: [
      ...(canEditOpenNote
        ? [
            {
              id: "notes-edit-note",
              bindings: [{ key: "e" }],
              label: "Edit active note",
              section: "view" as const,
              action: () => { openEditor(); },
            },
          ]
        : []),
      ...(showOutlineToggle
        ? [
            {
              id: "notes-toggle-outline",
              bindings: [{ key: "o" }],
              label: "Toggle outline panel",
              section: "view" as const,
              action: () => { toggleOutline(); },
            },
          ]
        : []),
    ],
  });

  const readerActions: NoteReaderAction[] = [
    ...(showEdit ? [{
      label: "Edit",
      icon: <FiEdit3 aria-hidden="true" />,
      title: "Edit note (e)",
      disabled: !note.data || note.isError || edits.pending,
      onClick: openEditor,
    }, {
      label: "Add action",
      icon: <FiZap aria-hidden="true" />,
      title: "Add action at the top of the note",
      disabled: !canEditOpenNote || note.isFetching || !isActive,
      onClick: addAtTop,
    }, {
      label: "Cue shelf",
      ariaLabel: shelfOpen ? "Hide cue shelf" : "Show cue shelf",
      icon: <FiInbox aria-hidden="true" />,
      title: shelfOpen ? "Hide the cue shelf" : "Show the cue shelf",
      pressed: shelfOpen,
      disabled: !isReading,
      onClick: () => setShelfChoice(!shelfOpen),
    }, {
      label: "History",
      icon: <FiClock aria-hidden="true" />,
      title: "Earlier versions of this note",
      iconOnly: true,
      disabled: !isReading || edits.pending,
      onClick: openHistory,
    }] : []),
    ...(showColumnsToggle ? [{
      label: "Columns",
      ariaLabel: "Toggle two-column reading",
      icon: <LuNewspaper aria-hidden="true" />,
      title: "Use two columns when the pane is wide enough (c)",
      pressed: twoColumns,
      onClick: onToggleColumns,
    }] : []),
    ...(showOutlineToggle ? [{
      label: "Outline",
      ariaLabel: outlineOpen ? "Hide note outline" : "Show note outline",
      icon: <FiList aria-hidden="true" />,
      title: outlineOpen ? "Hide outline panel (o)" : "Show outline panel (o)",
      pressed: outlineOpen,
      onClick: toggleOutline,
      className: styles.outlineToggle,
    }] : []),
  ];

  const documentFolder = path === null ? "" : noteFolderOf(path).replaceAll("/", " › ");
  const documentFilename = path === null ? "" : noteTitleOf(path);
  const documentName = documentFolder ? `${documentFolder} › ${documentFilename}` : documentFilename;

  return (
    <section ref={readerRef} className={styles.reader} aria-label="Selected note">
      <header className={styles.readerHeader} data-blank={(path === null && !sidebarCollapsed) || undefined}>
        <div className={styles.readerHeaderLead}>
          {onToggleSidebar && (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon={<FiSidebar aria-hidden="true" />}
              aria-label={sidebarCollapsed ? "Show vault explorer" : "Hide vault explorer"}
              aria-pressed={sidebarCollapsed}
              aria-keyshortcuts="b"
              title={sidebarCollapsed ? "Show vault explorer (b)" : "Hide vault explorer (b)"}
              onClick={onToggleSidebar}
            />
          )}
          {path !== null && (
            <h2 className={styles.documentName} tabIndex={-1} ref={titleRef} aria-label={documentName} title={documentName}>
              {documentFolder && <span className={styles.documentFolder}>{documentFolder} ›</span>}
              <span className={styles.documentFilename}>{documentFilename}</span>
            </h2>
          )}
          {!currentEdit && actionCount > 0 && (
            <Badge appearance="outline" className={styles.cueBadge}>
              <FiZap aria-hidden="true" />
              {actionCount} {actionCount === 1 ? "cue" : "cues"}
            </Badge>
          )}
        </div>
        {(showEdit || showColumnsToggle || showOutlineToggle) && path !== null && (
          <NoteReaderActions
            actions={readerActions}
            isActive={isActive && isActivePane}
            onClosePicker={addingAtTop ? () => setDialog(null) : undefined}
          />
        )}
        {editable && currentEdit && (
          <Button
            variant="ghost" size="sm" iconOnly icon={<FiClock aria-hidden="true" />}
            aria-label="History" title="Earlier versions of this note"
            disabled={currentEdit.busy !== null}
            onClick={event => openHistory(event.currentTarget)}
          />
        )}
        {/* The editor puts its commands here, where Edit was. */}
        <div ref={setCommandsSlot} className={styles.editorCommands} hidden={!currentEdit} />
      </header>

      {failure && (
        <div role="alert" className={styles.failureBanner}>
          <FiAlertTriangle className={styles.failureIcon} aria-hidden="true" />
          <div className={styles.failureContent}>
            <p className={styles.failureMessage}>
              {failure.error === "changed"
                ? "Note changed on disk. Your change was not saved."
                : "Your change was not saved: " + failure.error}
              {failure.path !== path && ` (${failure.path})`}
            </p>
            {failure.unsaved && (
              <p className={styles.failureMarker}>
                Unsaved action: <code>{failure.unsaved}</code>
              </p>
            )}
          </div>
          <div className={styles.failureActions}>
            {failure.error === "changed" ? (
              <Button size="sm" onClick={() => void reload(failure.path)}>Reload</Button>
            ) : (
              <Button size="sm" onClick={() => setFailure(null)}>Dismiss</Button>
            )}
          </div>
        </div>
      )}

      {edits.pending && (
        <div className={styles.savingStrip} role="status">
          Saving…
        </div>
      )}

      <div className={styles.readerStage}>
        <div className={styles.documentArea}>
          {editable && isReading && (
            <CueShelf
              cues={shelf}
              isOpen={shelfOpen}
              editsDisabled={edits.pending}
              canShelve={cuePlacement.canShelve}
              isOver={cuePlacement.overShelf}
              isGiving={cuePlacement.carried?.kind === "cue" && !cuePlacement.canShelve}
              asStrip={twoColumns}
              dropHandlers={cuePlacement.shelfHandlers}
              onShelve={cuePlacement.shelve}
              onAdd={button => open(button, { shelf: true })}
              onEdit={(cue, button) => open(button, { target: cue })}
              onDelete={cue => void remove(cue)}
              onPickUp={(cue, event) => {
                // Its last cue leaving does not close it, which would move the text.
                setShelfChoice(true);
                cuePlacement.pickUp(cue, event);
              }}
              onPutDown={putDown}
              onClose={() => setShelfChoice(false)}
            />
          )}
          <div
            ref={bodyRef}
            className={styles.documentBody}
            key={path}
            data-placing={isPlacing || undefined}
            {...cuePlacement.bodyHandlers}
            data-editing={Boolean(currentEdit)}
            onScroll={event => {
              if (isActive && path !== null && !currentEdit) {
                readerPosition?.remember(event.currentTarget, historyPassage(event.currentTarget));
              }
            }}
          >
            {currentEdit ? (
              <NoteEditor
                key={currentEdit.path}
                note={note.data}
                session={currentEdit}
                updateSession={updateCurrentEdit}
                isVisible={isVisible}
                isCovered={historyOf !== null}
                onClose={closeEditor}
                onOpenNewTab={onOpenNewTab}
                onOpenBeside={onOpenBeside}
                commandsSlot={commandsSlot}
                initialUndoFromEmpty={currentEdit.id === undoBaseFor.current}
                loadError={note.isError ? note.error.message : null}
              />
            ) : path === null ? (
              <div className={styles.emptyWelcome}>
                <div className={styles.welcomeHero}>
                  <div className={styles.welcomeEmblem} aria-hidden="true">
                    <FiBookOpen />
                  </div>
                  <h2 className={styles.welcomeTitle}>Select a note</h2>
                  <p className={styles.welcomeSubtitle}>
                    Browse your Obsidian vault on the left, or press <kbd>/</kbd> to jump straight to a note during the session.
                  </p>
                </div>

                {onSelectNote && recentPaths.length > 0 && (
                  <div className={styles.quickSection}>
                    <h3 className={styles.quickHeading}>
                      <FiClock aria-hidden="true" />
                      Recently opened
                    </h3>
                    <div className={styles.quickGrid}>
                      {recentPaths.map(notePath => {
                        const folder = noteFolderOf(notePath);
                        return (
                          <button
                            key={notePath}
                            type="button"
                            className={styles.quickCard}
                            onClick={() => onSelectNote(notePath)}
                          >
                            <FiFileText className={styles.quickCardIcon} aria-hidden="true" />
                            <span className={styles.quickCardText}>
                              <span className={styles.quickCardTitle}>{noteTitleOf(notePath)}</span>
                              {folder && <span className={styles.quickCardFolder}>{folder}</span>}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {onSelectNote && rootNotes.length > 0 && (
                  <div className={styles.quickSection}>
                    <h3 className={styles.quickHeading}>
                      <FiCompass aria-hidden="true" />
                      Quick access
                    </h3>
                    <div className={styles.quickGrid}>
                      {rootNotes.map(notePath => (
                        <button
                          key={notePath}
                          type="button"
                          className={styles.quickCard}
                          onClick={() => onSelectNote(notePath)}
                        >
                          <FiFileText className={styles.quickCardIcon} aria-hidden="true" />
                          <span className={styles.quickCardText}>
                            <span className={styles.quickCardTitle}>{noteTitleOf(notePath)}</span>
                            <span className={styles.quickCardFolder}>Vault root</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : note.isPending ? (
              <div className={styles.noteSkeleton} role="status" aria-label="Loading note…">
                <span className="visually-hidden">Loading note…</span>
                <div className={`skeleton ${styles.skeletonTitle}`} />
                <div className={`skeleton ${styles.skeletonLine}`} />
                <div className={`skeleton ${styles.skeletonLineShort}`} />
                <div className={`skeleton ${styles.skeletonBlock}`} />
                <div className={`skeleton ${styles.skeletonLine}`} />
              </div>
            ) : note.isError ? (
              <div className={styles.errorState}>
                <FiAlertTriangle className={styles.errorStateIcon} aria-hidden="true" />
                <p className={styles.error} role="alert">{note.error.message}</p>
              </div>
            ) : (
              <div className={styles.documentSheet} data-columns={twoColumns ? "2" : "1"} ref={watchSheet}>
                <NoteLinkContext.Provider value={linkOptions}>
                  <PassageKeeper key={note.data.path} content={note.data.content} read={readPosition} restore={keepPosition}>
                    <NoteMarkdown
                      path={note.data.path}
                      content={note.data.content}
                      notePaths={notePaths}
                      assetPaths={assetPaths}
                      editable={editable}
                      editsDisabled={edits.pending}
                      onRendered={noteRendered}
                      onAddAction={(offset, headingLabel, button) => open(button, { offset, headingLabel })}
                      onEditAction={(target, button) => open(button, { target })}
                      onDeleteAction={target => void remove(target)}
                      onDescribePicture={openDescription}
                      onEditReference={editReference}
                      onPickUpAction={cuePlacement.pickUp}
                      onPutDownAction={putDown}
                      onCreateNote={editable && linksCanBeMissing && onOpenNewTab
                        ? (name, embed, link) => {
                          createReturnRef.current = link;
                          setCreating({ path: note.data.path, name, embed });
                        }
                        : undefined}
                    />
                  </PassageKeeper>
                </NoteLinkContext.Provider>
                {(cuePlacement.target ?? phraseTarget ?? linking?.phrase) && (
                  <CueTargetMark
                    target={(cuePlacement.target ?? phraseTarget ?? linking?.phrase)!}
                    effect={cuePlacement.carried?.kind === "cue" ? cuePlacement.carried.action.effects[0]?.type : undefined}
                  />
                )}
                {editable && (
                  <SelectionCue
                    renderedRef={renderedRef}
                    disabled={!isActive || dialog !== null || linking !== null || describing !== null || rereferring !== null || cuePlacement.carried !== null || edits.pending}
                    shelf={shelf}
                    onMake={openForPhrase}
                    onMakeLink={openLinkFor}
                    onEditPassage={openEditor}
                    onUse={(cue, { placement, phrase }) => void cuePlacement.commit(
                      cue.action, placement, content => moveAction(content, cue, placement), { phrase },
                    )}
                  />
                )}
              </div>
            )}
          </div>
          {arrival?.fragment !== undefined && missingFrom === arrival && isReading && (
            <div role="status" className={styles.passageNotice}>
              <span>
                {arrival.fragment.startsWith("^") ? "No block" : "No heading"} “{arrival.fragment}” in this note.
              </span>
              <Button
                variant="ghost" size="sm" iconOnly icon={<FiX aria-hidden="true" />}
                aria-label="Dismiss"
                onClick={() => {
                  readerPosition?.arrive(arrival, false);
                  setMissingFrom(null);
                }}
              />
            </div>
          )}
          {editable && <HistoryNotice path={path} />}
          {editable && isReading && (
            <CuePlacementBar
              placing={isPlacing && isActivePane ? cuePlacement.carried : null}
              notice={cuePlacement.notice}
              onCancel={putDown}
              onUndo={() => void cuePlacement.undo()}
              onDismiss={cuePlacement.dismissNotice}
            />
          )}
        </div>

        {showOutline && (
          <nav className={styles.outlineRail} aria-label="On this page">
            <p className={styles.outlineTitle}>On this page</p>
            <OutlineList headings={shownOutline?.sections ?? []} onSelect={scrollToHeading} />
          </nav>
        )}
      </div>

      {historyOf !== null && shownText && (
        <HistoryDialog
          path={historyOf}
          shown={shownText}
          getShown={() => shownTextOf(latestEdit())}
          blocked={historyBlocked}
          onUseInDraft={putInDraft}
          returnFocusRef={historyButton}
          onClose={() => setHistoryOf(null)}
        />
      )}
      {linking && note.data && (
        <LinkPopover
          anchor={linking.anchor}
          fromPath={linking.path}
          content={note.data.content}
          onPick={writeSelectionLink}
          onClose={() => setLinking(null)}
        />
      )}
      {describing && (
        <PictureDescription
          path={describing.picture}
          initial={describing.description}
          returnFocusRef={titleRef}
          onSave={saveDescription}
          onClose={() => setDescribing(null)}
        />
      )}
      {rereferring?.edit === "record" && (
        <ReferencePicker
          title="Choose again"
          words={rereferring.words}
          current={rereferring.target.reference}
          returnFocusRef={titleRef}
          onPick={saveRecord}
          onClose={() => setRereferring(null)}
        />
      )}
      {rereferring?.edit === "words" && (
        <ReferenceWords
          reference={rereferring.target.reference}
          initial={rereferring.words}
          returnFocusRef={titleRef}
          onSave={saveWords}
          onClose={() => setRereferring(null)}
        />
      )}
      {creating && (
        <CreateLinkedNote
          name={creating.name}
          embed={creating.embed}
          fromPath={creating.path}
          returnFocusRef={createReturnRef}
          onCreated={notePath => {
            setCreating(null);
            onOpenNewTab?.(notePath, true);
          }}
          onOpenExisting={notePath => {
            setCreating(null);
            onOpenNewTab?.(notePath, false);
          }}
          onClose={() => setCreating(null)}
        />
      )}
      <ActionDialog
        isOpen={dialog !== null}
        anchor={dialog?.anchor ?? null}
        returnFocusRef={titleRef}
        // An invalid marker has nothing to start from, but is still being edited.
        initial={dialog && "target" in dialog ? editing?.initial ?? { label: "", effects: [] } : undefined}
        mode={dialog && "target" in dialog ? "edit" : phraseTarget ? "link" : "add"}
        subtitle={dialogSubtitle}
        linkText={dialogLinkText}
        labelOptional={editing?.labelOptional ?? phraseTarget !== null}
        onSave={action => void save(action)}
        onClose={() => setDialog(null)}
      />
    </section>
  );
}
