import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FC, type ReactNode } from "react";
import { FiAlertCircle, FiAlertTriangle, FiBookOpen, FiFolder, FiLifeBuoy, FiLock } from "react-icons/fi";
import { Group, Panel, Separator, type LayoutChangedMeta } from "react-resizable-panels";
import { useLocation, useNavigate } from "react-router-dom";
import { AiChatDock, AiFeature, renameAiPins, type AiChatArea } from "src/ai/index.js";
import { MAX_AI_MARKED_TEXT } from "shared/domain/ai/chat.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useCampaignLoadFailure, useCampaignScope } from "src/app/contexts/CampaignSelectionContext.js";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { Badge } from "src/components/Badge/Badge.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { useHistoryButtons } from "src/hooks/useHistoryButtons.js";
import { useMediaQuery } from "src/hooks/useMediaQuery.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import type { NoteDTO, NoteOperationDTO, NoteSearchHitDTO } from "shared/DTO/notes/types.js";
import { fillTemplate, noteTitleFromPath } from "shared/domain/notes/noteTemplate.js";
import { sessionFieldsIn } from "shared/domain/notes/sessionFields.js";
import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import { NotesApi, NotesApiError } from "../api/notesApi.js";
import {
  isNoteChangedError, useAddToVault, useCreateNote, useNoteOperations, useNoteTree, useOpenNote, useRefreshNotes, useReloadNote, useSaveNote,
} from "../api/query/useNoteQueries.js";
import {
  createDraftRecoveryController,
  DraftRecoveryContext,
  recoveryProblemText,
  useDraftRecovery,
  type DraftRecoverySnapshot,
} from "../hooks/useDraftRecovery.js";
import { NoteSavingContext, useAutosave } from "../hooks/useAutosave.js";
import { textareaValue } from "../hooks/useNoteDraft.js";
import { useResumeFromHome } from "../hooks/useSessionResume.js";
import { ResumeProblem, selectSessionTab } from "../services/sessionResume.js";
import { useNotesWorkspace } from "../hooks/useNotesWorkspace.js";
import { useVaultChanges } from "../hooks/useVaultChanges.js";
import type { DraftRecoveryRecord, DraftRecoveryScope } from "../services/draftRecovery.js";
import { currentPathOf, isGoneAfter } from "../services/movedPaths.js";
import { createNoteTabSessions, isEditDirty, type NoteTabSession } from "../services/noteTabSession.js";
import { useMarkedLines } from "../services/markedLines.js";
import { hasNoteDragPayload, readNoteDragPayload } from "../services/noteDrag.js";
import { renameSessionNotes, setSessionNote, useSessionNote } from "../services/sessionNote.js";
import { type RestoreContext, loadWorkspace, MAX_SAVED_RECENT, restoreWorkspace, saveWorkspace, takeOverOldRecents, toRecord } from "../services/savedWorkspace.js";
import {
  createInitialWorkspace, findTabByPath, getActivePane, MAX_NOTE_PANES, NARROW_PANES_QUERY, TOP_POSITION,
  type NotePane as Pane,
} from "../services/workspaceState.js";
import { NotePane } from "./NotePane.js";
import { NotePdf, PdfLinksContext, pdfState, readPdfState } from "./NotePdf.js";
import { NoteTree, type ChosenTemplate, type VaultView } from "./NoteTree.js";
import { SessionLog } from "./SessionLog.js";
import type { NoteIntent, NoteIntentRequest } from "./NoteView.js";
import { vaultFolders } from "../services/vaultFolders.js";
import { VaultBackups } from "./VaultBackups.js";
import { VaultImages } from "./VaultImages.js";
import { VaultMove, type VaultRequest } from "./VaultMove.js";
import { VaultTrash } from "./VaultTrash.js";
import styles from "./Notes.module.css";

const READER_COLUMNS_KEY = "ttrpg:notes:readerColumns";
/** How long the layout and the places read rest before they are kept. */
const KEEP_AFTER_MS = 500;

type Widths = Readonly<Record<string, number>>;

interface SplitNotePanesProps {
  /** Whether the Notes page is showing. A hidden page's resize handles would still catch presses made elsewhere. */
  isActive: boolean;
  panes: Pane[];
  activePaneId: string;
  activatePane: (paneId: string) => void;
  renderPane: (pane: Pane, index: number) => ReactNode;
  /** The last known percentages by pane id, which wide panes start from. */
  widths: { readonly current: Widths };
  onWidths: (widths: Widths, meta: LayoutChangedMeta) => void;
}

type WideNotePanesProps = Pick<SplitNotePanesProps, "isActive" | "panes" | "renderPane" | "widths" | "onWidths">;

function WideNotePanes({ isActive, panes, renderPane, widths, onWidths }: WideNotePanesProps) {
  const [initial] = useState(() => widths.current);
  // The group shares the space out by itself once other panes are there.
  const fits = Object.keys(initial).length === panes.length && panes.every(pane => pane.id in initial);
  return (
    <Group
      orientation="horizontal"
      className={styles.paneGroup}
      disabled={!isActive}
      defaultLayout={fits ? initial : undefined}
      onLayoutChanged={onWidths}
    >
      {panes.map((pane, index) => (
        <Fragment key={pane.id}>
          {index > 0 && <Separator aria-label={`Resize panes ${index} and ${index + 1}`} className={styles.resizeHandle} />}
          <Panel id={pane.id} minSize="22%">
            {renderPane(pane, index)}
          </Panel>
        </Fragment>
      ))}
    </Group>
  );
}

function SplitNotePanes({ activePaneId, activatePane, ...wide }: SplitNotePanesProps) {
  const { panes, renderPane } = wide;
  const isNarrow = useMediaQuery(NARROW_PANES_QUERY);
  if (isNarrow) {
    const activeIndex = panes.findIndex(pane => pane.id === activePaneId);
    return (
      <>
        <div className={styles.paneSwitcher} role="group" aria-label="Switch note pane">
          {panes.map((pane, index) => (
            <Button
              key={pane.id}
              variant="ghost"
              size="sm"
              className={styles.panePill}
              aria-pressed={index === activeIndex}
              onClick={() => activatePane(pane.id)}
            >
              Pane {index + 1}
            </Button>
          ))}
        </div>
        {renderPane(panes[activeIndex]!, activeIndex)}
      </>
    );
  }
  return <WideNotePanes {...wide} />;
}

/** Only the chat follows what is marked, so that marking lines draws nothing else anew. */
const NotesChat = ({ userId, area }: { userId: number; area: AiChatArea }) => {
  const { activeNote } = area;
  const marked = useMarkedLines(activeNote?.path ?? null);
  const markedArea = useMemo<AiChatArea>(() => (activeNote && marked
    ? { ...area, activeNote: { ...activeNote, lines: { from: marked.from, to: marked.to }, text: marked.text.slice(0, MAX_AI_MARKED_TEXT) } }
    : area), [activeNote, area, marked]);
  return <AiChatDock userId={userId} area={markedArea} />;
};

/** The page with the AI chat at its right, for a GM who uses AI. For everyone the page is in the same place of the tree, so the switch never takes it down. */
const BesideChat = ({ userId, isActive, area, children }: { userId: number | null; isActive: boolean; area: AiChatArea; children: ReactNode }) => (
  <Group orientation="horizontal" className={styles.besideChat} disabled={!isActive}>
    <Panel id="notes" minSize="35%">{children}</Panel>
    {userId !== null && <AiFeature><NotesChat key={userId} userId={userId} area={area} /></AiFeature>}
  </Group>
);

const draftTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
/** The largest time a `Date` can hold, in milliseconds either side of 1970. */
const MAX_DATE_MS = 8_640_000_000_000_000;

/** When a draft was last stored; a damaged timestamp gets a label instead of breaking the list. */
function DraftTime({ updatedAt }: { updatedAt: number }) {
  const date = Number.isFinite(updatedAt) && Math.abs(updatedAt) <= MAX_DATE_MS ? new Date(updatedAt) : null;
  if (!date || Number.isNaN(date.getTime())) {
    return <span className={styles.recoveryTime}>Edited at an unknown time</span>;
  }
  return (
    <time className={styles.recoveryTime} dateTime={date.toISOString()}>
      Edited {draftTime.format(date)}
    </time>
  );
}
const noteTitle = (notePath: string) => notePath.split("/").at(-1)?.replace(/\.md$/, "") ?? notePath;
const noteFolder = (notePath: string) => (notePath.includes("/") ? notePath.slice(0, notePath.lastIndexOf("/")) : "");

interface RecoveryPanelProps {
  snapshot: DraftRecoverySnapshot;
  /** Note paths in the vault, or null when the listing is cut short and absence proves nothing. */
  notePaths: ReadonlySet<string> | null;
  onRestore: (record: DraftRecoveryRecord) => void;
  /** Removes a listed or damaged copy; a failure shows in `snapshot.removal`. */
  onDiscard: (draftId: string) => void;
  onRetryRemoval: () => void;
}

const problemMessage = ({ kind, action }: NonNullable<DraftRecoverySnapshot["problem"]>) => {
  const reason = recoveryProblemText(kind);
  if (action === "checkpoint") return `Unsaved changes could not be kept for recovery: ${reason}. Save them to keep them.`;
  if (action === "list") return `Recoverable drafts could not be read: ${reason}.`;
  return `A recovery copy could not be removed: ${reason}.`;
};

const removalMessage = ({ kind, path, reason }: NonNullable<DraftRecoverySnapshot["removal"]>) => {
  const problem = recoveryProblemText(kind);
  const copy = path === null ? "A damaged recovery copy" : `The recovery copy of ${path}`;
  if (reason === "save" && path !== null) {
    return `${path} was saved to the vault. Its recovery copy could not be removed from this browser: ${problem}.`;
  }
  if (reason === "discard") return `${copy} could not be discarded: ${problem}. It is still kept in this browser.`;
  return `${copy} is no longer needed but could not be removed: ${problem}.`;
};

/**
 * Drafts kept in this browser that no tab is editing: from a reload, a crash, a closed tab or an
 * earlier visit. Restore opens one in the editor; nothing is written to the vault until it is saved.
 */
function RecoveryPanel({ snapshot, notePaths, onRestore, onDiscard, onRetryRemoval }: RecoveryPanelProps) {
  const [copies, setCopies] = useState<ReadonlyMap<string, "copied" | "failed">>(() => new Map());
  /** The draft the GM is being asked about; the answer acts only while that draft is still listed. */
  const [discarding, setDiscarding] = useState<{ draftId: string; label: string } | null>(null);
  const { records, problem, removal, malformedCount, malformedDraftIds } = snapshot;
  // Cleared before the empty panel returns, so a draft that is listed again is not asked about unprompted.
  const asked = discarding && records.some(record => record.draftId === discarding.draftId) ? discarding : null;
  if (discarding && !asked) setDiscarding(null);
  if (records.length === 0 && !problem && !removal && malformedCount === 0) return null;

  const copy = async (record: DraftRecoveryRecord) => {
    let result: "copied" | "failed" = "copied";
    try {
      await navigator.clipboard.writeText(record.draft);
    } catch {
      result = "failed";
    }
    setCopies(current => new Map(current).set(record.draftId, result));
  };

  const confirmDiscard = () => {
    if (!asked) return;
    setDiscarding(null);
    onDiscard(asked.draftId);
  };

  const removeDamaged = () => {
    for (const draftId of malformedDraftIds) onDiscard(draftId);
  };

  const byPath = new Map<string, DraftRecoveryRecord[]>();
  for (const record of records) byPath.set(record.path, [...(byPath.get(record.path) ?? []), record]);

  return (
    <section className={styles.recoveryPanel} aria-labelledby="notes-recovery-title">
      <div className={styles.recoveryHeader}>
        <FiLifeBuoy className={styles.recoveryIcon} aria-hidden="true" />
        <h2 id="notes-recovery-title" className={styles.recoveryTitle}>Recoverable drafts</h2>
        <p className={styles.recoveryHint}>
          Unsaved changes kept in this browser. Restore one to keep editing it; the vault changes only when you save.
        </p>
      </div>
      {removal && (
        <div className={styles.recoveryProblems} role="alert">
          <p className={styles.recoveryProblem}>
            <FiAlertTriangle aria-hidden="true" />
            {removalMessage(removal)}
            <Button size="sm" variant="ghost" onClick={onRetryRemoval}>Retry cleanup</Button>
          </p>
        </div>
      )}
      {(problem || malformedCount > 0) && (
        <div className={styles.recoveryProblems} role="status">
          {problem && (
            <p className={styles.recoveryProblem}>
              <FiAlertTriangle aria-hidden="true" />
              {problemMessage(problem)}
            </p>
          )}
          {malformedCount > 0 && (
            <p className={styles.recoveryProblem}>
              <FiAlertTriangle aria-hidden="true" />
              {malformedCount === 1 ? "1 damaged recovery copy" : `${malformedCount} damaged recovery copies`} could not be read.
              {malformedDraftIds.length > 0 && (
                <Button size="sm" variant="ghost" onClick={removeDamaged}>Remove damaged copies</Button>
              )}
            </p>
          )}
        </div>
      )}
      {records.length > 0 && (
        <ul className={styles.recoveryList}>
          {records.map(record => {
            const siblings = byPath.get(record.path) ?? [record];
            const position = siblings.indexOf(record) + 1;
            const label = siblings.length > 1 ? `${record.path} (draft ${position} of ${siblings.length})` : record.path;
            const folder = noteFolder(record.path);
            const missing = notePaths !== null && !notePaths.has(record.path);
            const copied = copies.get(record.draftId);
            return (
              <li key={record.draftId} className={styles.recoveryItem} aria-label={label}>
                <div className={styles.recoveryInfo}>
                  <span className={styles.recoveryName}>{noteTitle(record.path)}</span>
                  {folder && <span className={styles.recoveryFolder}>{folder}</span>}
                  {siblings.length > 1 && (
                    <Badge appearance="outline">Draft {position} of {siblings.length}</Badge>
                  )}
                  {missing && <Badge tone="warning">Not in the vault</Badge>}
                  <DraftTime updatedAt={record.updatedAt} />
                </div>
                <div className={styles.recoveryActions}>
                  <Button size="sm" variant="primary" onClick={() => onRestore(record)}>Restore</Button>
                  <Button size="sm" onClick={() => void copy(record)}>Copy</Button>
                  <Button size="sm" variant="danger-ghost" onClick={() => setDiscarding({ draftId: record.draftId, label })}>Discard</Button>
                  {copied === "copied" && <span className={styles.recoveryCopied} role="status">Copied.</span>}
                </div>
                {copied === "failed" && (
                  <label className={styles.recoveryFallback}>
                    Copying failed. Select the text here and copy it.
                    <textarea readOnly rows={6} value={textareaValue(record.draft)} />
                  </label>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        isOpen={asked !== null}
        title="Discard recovered draft?"
        message={`Discard the recovered draft of ${asked?.label ?? ""}? Its text will be deleted from this browser and cannot be restored.`}
        confirmLabel="Discard"
        danger
        onConfirm={confirmDiscard}
        onCancel={() => setDiscarding(null)}
      />
    </section>
  );
}

function restoreKept(scope: DraftRecoveryScope, context: RestoreContext) {
  return restoreWorkspace(loadWorkspace(scope) ?? { version: 1, panes: [], activePane: 0, recent: [] }, context);
}

export const Notes: FC = () => {
  const { currentUser, isLoading } = useAuth();
  const isGm = currentUser?.isGm === true;
  const location = useLocation();
  const navigate = useNavigate();
  const isActive = location.pathname === "/notes";
  const enabled = isActive && isGm;
  const accountId = currentUser ? String(currentUser.id) : null;
  // Pane layout can remount a body. A tab's session follows its id until the tab closes.
  const [sessionStore] = useState(createNoteTabSessions);
  const [tabSessions, setTabSessions] = useState<ReadonlyMap<string, NoteTabSession>>(() => new Map());
  const [sessionAccount, setSessionAccount] = useState(accountId);
  const [recoveryController] = useState(createDraftRecoveryController);
  const dirtyTabIds = useSyncExternalStore(sessionStore.subscribeToDirtyTabIds, sessionStore.getDirtyTabIds);
  const hasUnsavedChanges = dirtyTabIds.size > 0;
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [twoColumns, setTwoColumns] = useState(() => {
    try {
      return localStorage.getItem(READER_COLUMNS_KEY) === "2";
    } catch {
      return false;
    }
  });
  const [recentPaths, setRecentPaths] = useState<string[]>([]);
  /** The open draft the GM is asked to make way for a recovered one. */
  const [replacing, setReplacing] = useState<{ record: DraftRecoveryRecord; paneId: string; tabId: string; keepsCopy: boolean } | null>(null);
  const positionOf = (tabId: string) => {
    const position = tabSessions.get(tabId)?.reader.position();
    // The very object a session starts with: its reader has not been anywhere yet.
    return position === TOP_POSITION ? undefined : position;
  };
  const settleDrafts = useRef<(tabIds: Iterable<string>) => Promise<boolean> | null>(() => null);
  const workspace = useNotesWorkspace(dirtyTabIds, recoveryController.describeLeave, positionOf, tabIds => settleDrafts.current(tabIds));
  const { navigateNoteHistory } = workspace;
  const { panes, activePaneId } = workspace.state;
  const openTabIds = useMemo(() => isGm ? panes.flatMap(pane => pane.tabs.map(tab => tab.id)) : [], [isGm, panes]);
  // Another account never inherits this one's open drafts.
  const accountChanged = sessionAccount !== accountId;
  if (accountChanged) setSessionAccount(accountId);
  if (accountChanged || openTabIds.length !== tabSessions.size || openTabIds.some(id => !tabSessions.has(id))) {
    setTabSessions(new Map(openTabIds.map(id => [id, (!accountChanged && tabSessions.get(id)) || sessionStore.create(id)])));
  }
  useLayoutEffect(() => sessionStore.commitSessions(tabSessions), [sessionStore, tabSessions]);
  const pane = getActivePane(workspace.state);
  const selectedPath = workspace.activePath;
  const tree = useNoteTree({ enabled });
  // A failed refresh retains the last successful tree. Only browser copies can use its id.
  const lastVaultId = tree.data?.vaultId ?? null;
  const vaultId = tree.isError ? null : lastVaultId;
  const [vaultView, setVaultView] = useState<VaultView | null>(null);
  const closeView = () => setVaultView(null);
  /** The More menu, or the button that takes its place while the vault cannot be read. */
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const checkpointScope = useMemo<DraftRecoveryScope | null>(
    () => (isGm && accountId !== null && lastVaultId ? { accountId, vaultId: lastVaultId } : null),
    [accountId, isGm, lastVaultId],
  );
  const recoveryScope = tree.isError ? null : checkpointScope;
  /** The account and vault the state on the screen was made for. */
  const [owner, setOwner] = useState<DraftRecoveryScope | null>(null);
  const isOwn = owner !== null && owner.accountId === recoveryScope?.accountId && owner.vaultId === recoveryScope.vaultId;
  /** The page still has to change to this account and vault. */
  const isElsewhere = recoveryScope !== null && !isOwn;
  const [trackedPath, setTrackedPath] = useState<string | null>(null);
  if (selectedPath !== trackedPath && !isElsewhere) {
    setTrackedPath(selectedPath);
    if (selectedPath) {
      setRecentPaths(current => [selectedPath, ...current.filter(path => path !== selectedPath)].slice(0, MAX_SAVED_RECENT));
    }
  }
  const subscribeToSessions = useCallback((listener: () => void) => {
    const ends = [...tabSessions.values()].map(session => session.subscribe(listener));
    return () => ends.forEach(end => end());
  }, [tabSessions]);
  const isEditing = useSyncExternalStore(
    subscribeToSessions,
    () => [...tabSessions.values()].some(session => session.getSnapshot().edit !== null),
  );
  const recovery = useDraftRecovery(recoveryController, { scope: checkpointScope, currentVaultId: vaultId, tabSessions });
  const saving = useAutosave({
    tabSessions,
    shownTabIds: enabled ? panes.flatMap(({ activeTabId }) => activeTabId ?? []) : [],
    currentVaultId: vaultId,
    beginSave: recoveryController.beginSave,
  });
  const { autosave } = saving;
  useLayoutEffect(() => { settleDrafts.current = autosave.flush; }, [autosave]);
  const lookAtVault = useVaultChanges({
    enabled: enabled && vaultId !== null,
    vaultId,
    tabSessions,
    openPaths: () => {
      const tabs = panes.flatMap(owner => owner.tabs.map(tab => ({ path: tab.path, isShown: tab.id === owner.activeTabId })));
      return [...tabs.filter(tab => tab.isShown), ...tabs.filter(tab => !tab.isShown)]
        // An address can name anything. The server refuses the whole question for one path that is no note.
        .flatMap(({ path }) => (path !== null && validateNotePath(path) === null ? path : []));
    },
    onApplied: autosave.wake,
  });
  // A question about a tab that has closed, or a recovered draft no longer listed, is void and forgotten.
  const askedReplace = replacing
    && panes.some(owner => owner.id === replacing.paneId && owner.tabs.some(tab => tab.id === replacing.tabId))
    && recovery.snapshot.records.some(record => record.draftId === replacing.record.draftId)
    ? replacing : null;
  if (replacing && !askedReplace) setReplacing(null);
  const fetchNote = useOpenNote();
  const createNote = useCreateNote();
  // A reveal or edit request for the active pane's note, kept until that note's view carries it out.
  const [intent, setIntent] = useState<NoteIntent | null>(null);
  const nextIntentToken = useRef(0);
  const requestIntent = (request: NoteIntentRequest) => {
    nextIntentToken.current += 1;
    setIntent({ ...request, token: nextIntentToken.current });
  };
  const finishIntent = useCallback(
    (token: number) => setIntent(current => (current?.token === token ? null : current)),
    [],
  );
  const refresh = useRefreshNotes();
  const wasEnabled = useRef(false);
  const notes = tree.data?.notes;
  const notePaths = useMemo(() => notes?.map(note => note.path) ?? [], [notes]);
  const assetPaths = useMemo(() => tree.data?.assets ?? [], [tree.data]);
  const vaultNotePaths = useMemo(
    () => (tree.data && !tree.data.truncated ? new Set(notePaths) : null),
    [notePaths, tree.data],
  );

  const vaultFolderPaths = useMemo(() => vaultFolders(notes ?? [], tree.data?.folders), [notes, tree.data?.folders]);
  const addToVault = useAddToVault();
  const [vaultRequest, setVaultRequest] = useState<VaultRequest | null>(null);
  const nextRequest = useRef(0);
  /** The row to focus when what was asked to be removed is gone. */
  const rowAfterTrash = useRef<string | null>(null);
  const requestChange = (request: VaultRequest, next: string | null = null) => {
    const asked = nextRequest.current += 1;
    // A draft that only waits for its countdown is saved first, or the change would be refused for it.
    const saves = [...sessionStore.getDirtyTabIds()].flatMap(tabId => autosave.flush([tabId]) ?? []);
    const ask = () => {
      if (nextRequest.current !== asked) return;
      rowAfterTrash.current = next;
      setVaultRequest(request);
    };
    if (saves.length === 0) ask();
    else void Promise.all(saves).then(ask);
  };
  const [focusEntry, setFocusEntry] = useState<{ path: string } | null>(null);
  const operations = useNoteOperations({ enabled });
  const lastChange = operations.data?.vaultId === vaultId ? operations.data?.operation : null;
  const trashProblems = operations.data?.trashProblems ?? [];
  const openView = (view: VaultView) => {
    // The backup folder may be there by now, or gone.
    if (view !== "backups") void operations.refetch();
    setVaultView(view);
  };
  const { closePaths, hasChanged, markKept, renamePaths, state, takeState } = workspace;
  // Open tabs, the address and recents follow notes that were moved: here, in another window, or
  // while this page was reloading. The tree says which paths exist, so an old answer changes nothing.
  const rename = useMemo(
    () => (lastChange?.kind === "move" && vaultNotePaths ? currentPathOf(lastChange, vaultNotePaths) : null),
    [lastChange, vaultNotePaths],
  );
  // The same for notes that went to the trash.
  const isGone = useMemo(
    () => (lastChange && lastChange.kind !== "move" && vaultNotePaths ? isGoneAfter(lastChange, vaultNotePaths) : null),
    [lastChange, vaultNotePaths],
  );
  const widths = useRef<Widths>({});
  // Both read since the page was opened. The operation says where a note went that the list does not have.
  const canRestore = tree.isFetchedAfterMount && operations.isFetchedAfterMount
    && (operations.data?.vaultId === vaultId || !operations.isFetching);
  /** Another vault answered for a while, whose notes may have been opened beside the draft that kept the page. */
  const wasElsewhere = useRef(false);
  function adopt(scope: DraftRecoveryScope, recent: string[]) {
    setOwner(scope);
    setTrackedPath(null);
    setRecentPaths(current => [...new Set([...(owner ? [] : current), ...recent])].slice(0, MAX_SAVED_RECENT));
  }

  useResumeFromHome((scope, target, publish) => {
    const own = owner?.accountId === scope.accountId && owner.vaultId === scope.vaultId;
    const editing = [...tabSessions.values()].some(session => session.getSnapshot().edit);
    if (!own && editing) throw new ResumeProblem("Check the vault of the open editor in Notes first.");
    const restore = !own && (owner !== null || workspace.isUntouched());
    const kept = restore ? restoreKept(scope, {
      notePaths: target.paths, isComplete: true, address: { path: null }, rename: target.rename, nextId: state.nextId,
    }) : null;
    const baseline = kept ? kept.state ?? createInitialWorkspace(null, undefined, state.nextId) : state;
    const selected = selectSessionTab(baseline, target, scope, tabSessions, sessionStore.getDirtyTabIds());

    publish(!own);
    if (!own) {
      wasElsewhere.current = false;
      // Migrate only after acceptance. The earlier restore could not see these paths yet.
      const migrated = takeOverOldRecents(scope);
      const recent = migrated?.map(path => target.rename?.(path) ?? path).filter(path => target.paths.has(path));
      adopt(scope, recent ?? kept?.recent ?? []);
      if (kept) {
        widths.current = kept.widths ?? {};
        takeState(baseline);
      }
    }
    workspace.resumeFromHome(selected);
  });

  /** Ordinary Notes activation, including a link opened after a reload. */
  const settleWorkspace = useStableCallback(() => {
    if (!enabled || !recoveryScope) return;
    if (isOwn) {
      if (wasElsewhere.current && vaultNotePaths) closePaths(path => !vaultNotePaths.has(path), sessionStore.getDirtyTabIds(), false);
      wasElsewhere.current = false;
      return;
    }
    const isSwitch = owner !== null;
    wasElsewhere.current = isSwitch;
    // An open edit belongs to the vault it was started in: the page stays with it until it is closed.
    if (!canRestore || (isSwitch && isEditing)) return;
    wasElsewhere.current = false;
    const { path, fragment } = workspace.address;
    const linked = path === null ? null : rename?.(path) ?? path;
    // The address of the state that goes away is no link into this vault, unless it has that note too.
    const address = isSwitch && !notePaths.includes(linked ?? "") ? { path: null } : { path: linked, fragment };
    takeOverOldRecents(recoveryScope);
    const kept = restoreKept(recoveryScope, {
      notePaths: new Set(notePaths),
      isComplete: vaultNotePaths !== null && operations.isSuccess
        && lastChange?.state !== "running" && lastChange?.state !== "needs-recovery",
      address, rename, nextId: state.nextId,
    });
    adopt(recoveryScope, kept.recent);
    if (isSwitch || (!isEditing && workspace.isUntouched())) {
      widths.current = kept.widths ?? {};
      takeState(kept.state ?? (isSwitch ? createInitialWorkspace(address.path, address.fragment, state.nextId) : state));
    }
  });
  // Before it is painted, so that nothing of another account or vault is seen.
  useLayoutEffect(settleWorkspace, [canRestore, enabled, isEditing, isOwn, recoveryScope, settleWorkspace, vaultNotePaths]);

  const keepTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keepWorkspace = useStableCallback(() => {
    clearTimeout(keepTimer.current);
    keepTimer.current = undefined;
    if (!owner || !isOwn) return;
    if (saveWorkspace(owner, toRecord(state, { widths: widths.current, recent: recentPaths, positionOf }))) markKept(state);
  });
  const keepSoon = useCallback(() => {
    clearTimeout(keepTimer.current);
    keepTimer.current = setTimeout(keepWorkspace, KEEP_AFTER_MS);
  }, [keepWorkspace]);
  // What waits is dropped with the account and vault it was for.
  useLayoutEffect(() => {
    const keepNow = () => { if (keepTimer.current !== undefined) keepWorkspace(); };
    window.addEventListener("pagehide", keepNow);
    return () => {
      window.removeEventListener("pagehide", keepNow);
      clearTimeout(keepTimer.current);
      keepTimer.current = undefined;
    };
  }, [isOwn, keepWorkspace, owner]);
  // A window in which the GM changed nothing keeps nothing: another one may hold the layout to come back to.
  useEffect(() => {
    if (isOwn && hasChanged()) keepSoon();
  }, [hasChanged, isOwn, keepSoon, state]);
  // Reading on is a change, a note that scrolls by itself while it loads is not.
  const isHandsOn = useRef(false);
  useEffect(() => {
    if (!enabled) return;
    const handsOn = () => { isHandsOn.current = true; };
    const kinds = ["wheel", "touchstart", "pointerdown", "keydown"];
    for (const kind of kinds) window.addEventListener(kind, handsOn, { capture: true, passive: true });
    return () => { for (const kind of kinds) window.removeEventListener(kind, handsOn, { capture: true }); };
  }, [enabled]);

  /** The operations started in this window. What follows them is the GM's own change. */
  const ownOperations = useRef(new Set<string>());
  useEffect(() => {
    if (!isGone) return;
    const byGm = ownOperations.current.has(lastChange!.id);
    closePaths(isGone, sessionStore.getDirtyTabIds(), byGm);
    if (byGm && recentPaths.some(isGone)) keepSoon();
    setRecentPaths(current => (current.some(isGone) ? current.filter(path => !isGone(path)) : current));
    // A tab that held a draft closes once that is gone.
  }, [closePaths, dirtyTabIds, isGone, keepSoon, lastChange, panes, recentPaths, sessionStore]);
  useEffect(() => {
    if (!rename) return;
    for (const session of tabSessions.values()) {
      const { edit } = session.getSnapshot();
      // An unchanged edit of the old path would keep its tab marked as unsaved for ever.
      if (edit && !isEditDirty(edit) && rename(edit.path) !== edit.path) session.updateEdit(null);
    }
    // Asked now: a draft restored in this very commit is not in `dirtyTabIds` yet.
    const byGm = ownOperations.current.has(lastChange!.id);
    renamePaths(rename, sessionStore.getDirtyTabIds(), byGm);
    if (recoveryScope) renameSessionNotes(recoveryScope, rename);
    if (currentUser) renameAiPins(currentUser.id, rename);
    if (byGm && recentPaths.some(path => rename(path) !== path)) keepSoon();
    setRecentPaths(current => (current.some(path => rename(path) !== path) ? [...new Set(current.map(rename))] : current));
    // A tab that held a draft follows once that is gone.
  }, [dirtyTabIds, keepSoon, lastChange, panes, recentPaths, recoveryScope, rename, renamePaths, sessionStore, tabSessions, currentUser]);

  const unsavedPaths = () => [...tabSessions.values()].flatMap(session => {
    const { edit } = session.getSnapshot();
    return edit && isEditDirty(edit) ? [edit.path] : [];
  });
  /** The text under an unchanged edit was rewritten on disk, so the next edit starts from the file. */
  const finishChange = useCallback((operation: NoteOperationDTO, affected: string[]) => {
    // Known only for one started here. Runs before the tabs follow it.
    if (affected.length > 0) ownOperations.current.add(operation.id);
    // The dialog was closed while it ran, so the row that has the focus goes away under it.
    const focused = document.activeElement?.closest<HTMLElement>("[data-entry-path]")?.dataset.entryPath;
    if (operation.kind === "trash" && operation.state === "verified" && rowAfterTrash.current
      && operation.entries.some(({ path }) => path === focused)) setFocusEntry({ path: rowAfterTrash.current });
    const paths = new Set(affected);
    for (const session of tabSessions.values()) {
      const { edit } = session.getSnapshot();
      if (edit && !isEditDirty(edit) && paths.has(edit.path)) session.updateEdit(null);
    }
  }, [tabSessions]);

  const pdfPaths = tree.data?.pdfs;
  const { pushOver } = workspace;
  const pdf = isActive ? readPdfState(location.state, pdfPaths) : null;
  const pdfLink = useRef<HTMLElement | null>(null);
  const pdfLinks = useMemo(() => ({
    pdfPaths,
    open: (path: string, page: number | null, link: HTMLElement | null) => {
      pdfLink.current = link;
      pushOver(pdfState({ path, page }));
    },
  }), [pdfPaths, pushOver]);
  // One step back for one PDF: a second press before the step has rendered would leave the note too.
  const closedPdf = useRef<string | null>(null);
  const closePdf = useStableCallback(() => {
    if (closedPdf.current === location.key) return;
    closedPdf.current = location.key;
    navigate(-1);
  });
  useEffect(() => { closedPdf.current = null; }, [location.key]);

  const askingLeave = workspace.leaveQuestion !== null;
  const workspaceRef = useRef<HTMLDivElement>(null);
  // A note address followed from another page asks with focus outside Notes, where the dialog has
  // nothing to return it to. Cancel keeps the draft, so focus goes back to that draft's editor, as it
  // does when the question was asked from the editor. Set before the dialog reads it as it opens.
  const leaveReturnFocus = useRef<HTMLElement | null>(null);
  const askedTabId = pane.activeTabId;
  useLayoutEffect(() => {
    if (!askingLeave) return;
    const focused = document.activeElement;
    leaveReturnFocus.current = focused && workspaceRef.current?.contains(focused)
      ? null
      : document.getElementById(`notes-panel-${askedTabId}`)?.querySelector<HTMLElement>('[role="textbox"][aria-label="Note text"]') ?? null;
  }, [askedTabId, askingLeave]);
  // Also at the end of the tab's history, so a press too many does not leave the notes.
  useHistoryButtons("view", direction => {
    navigateNoteHistory(activePaneId, direction);
    return true;
  }, enabled);

  useEffect(() => {
    if (enabled && !wasEnabled.current) void refresh("background");
    wasEnabled.current = enabled;
  }, [enabled, refresh]);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    // One by one, so that a draft that waits for the GM does not hold up the others.
    const saveNow = () => [...sessionStore.getDirtyTabIds()].map(tabId => autosave.flush([tabId]));
    // The save may not get out any more. Then the draft is recovered from this browser, or the GM is asked.
    const warn = (event: BeforeUnloadEvent) => {
      const isSaving = saveNow().every(save => save !== null);
      if (!isSaving || recoveryController.describeLeave([...sessionStore.getDirtyTabIds()]) !== "recoverable") event.preventDefault();
    };
    const hidden = () => { if (document.visibilityState === "hidden") void saveNow(); };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [autosave, hasUnsavedChanges, recoveryController, sessionStore]);

  useEffect(() => {
    try {
      localStorage.setItem(READER_COLUMNS_KEY, twoColumns ? "2" : "1");
    } catch {
      // The workspace still shares the preference when storage is unavailable.
    }
  }, [twoColumns]);

  const validRecentPaths = useMemo(() => {
    if (notePaths.length === 0 || isElsewhere) return [];
    const set = new Set(notePaths);
    return recentPaths.filter(path => set.has(path));
  }, [isElsewhere, notePaths, recentPaths]);

  /** `onOpen` runs once the note is the pane's active tab, not when the GM keeps a draft instead. */
  const selectNote = (path: string, paneId = activePaneId, onOpen?: () => void) => {
    const owner = panes.find(owner => owner.id === paneId);
    const activeTab = owner?.tabs.find(tab => tab.id === owner.activeTabId);
    if (activeTab?.path === path && !dirtyTabIds.has(activeTab.id)) void fetchNote(path);
    workspace.openNote(path, "replace-active", { paneId, onOpen });
  };

  const openSearchHit = ({ path, line }: Pick<NoteSearchHitDTO, "path" | "line">, inNewTab = false) => {
    const onOpen = () => requestIntent({ kind: "reveal", path, line });
    if (inNewTab) workspace.openNote(path, "new-tab", { paneId: activePaneId, onOpen });
    else selectNote(path, activePaneId, onOpen);
  };

  /**
   * Opens a recovered draft in the editor of a tab that holds no other changes to that note: one
   * already showing it, a new tab in a pane without it, or a new pane. Only when every pane holds
   * another draft of it does the active pane's one make way, after the GM agrees.
   */
  const restoreDraft = (record: DraftRecoveryRecord) => {
    recoveryController.flush();
    const ordered = [...panes.filter(owner => owner.id === activePaneId), ...panes.filter(owner => owner.id !== activePaneId)];
    const request = () => requestIntent({ kind: "restore", path: record.path, record });
    for (const owner of ordered) {
      const tab = findTabByPath(owner, record.path);
      if (tab && !dirtyTabIds.has(tab.id)) {
        workspace.activateTab(owner.id, tab.id);
        return request();
      }
    }
    for (const owner of ordered) {
      if (findTabByPath(owner, record.path)) continue;
      const shown = owner.tabs.find(tab => tab.id === owner.activeTabId);
      // Never asks: it fills a blank tab or opens a new one.
      workspace.openNote(record.path, shown?.path === null ? "replace-active" : "new-tab", { paneId: owner.id, onOpen: request });
      return;
    }
    if (panes.length < MAX_NOTE_PANES) {
      workspace.splitWithNote(activePaneId, "right", record.path);
      return request();
    }
    const owner = ordered[0]!;
    const tab = findTabByPath(owner, record.path)!;
    const keepsCopy = recoveryController.describeLeave([tab.id]) === "recoverable";
    setReplacing({ record, paneId: owner.id, tabId: tab.id, keepsCopy });
  };

  /** The GM agreed to replace the open draft: acts only if that tab is still in its pane. */
  const confirmReplace = () => {
    setReplacing(null);
    if (!askedReplace) return;
    workspace.activateTab(askedReplace.paneId, askedReplace.tabId);
    requestIntent({ kind: "restore", path: askedReplace.record.path, record: askedReplace.record });
  };

  /** Creating and the first save are separate, so a repeated create can only be refused, never overwrite. */
  const createAndOpen = async (path: string, chosen?: ChosenTemplate) => {
    let initialDraft: string | undefined;
    if (chosen) {
      const { values, gaps } = chosen.fields;
      let template: NoteDTO;
      try {
        template = await NotesApi.getNote(chosen.path);
      } catch (failure) {
        throw new Error(
          "Could not read template: " + (failure instanceof Error ? failure.message : "Failed to load the template"),
        );
      }
      // The form read an older text, or none, so it did not tell about this field.
      if (sessionFieldsIn(template.content).some(field => values[field] === undefined && !gaps.some(gap => gap.field === field))) {
        throw new Error("The template changed since it was read. Press Create again");
      }
      const filled = fillTemplate(template.content, { title: noteTitleFromPath(path), fields: values });
      initialDraft = filled.startsWith("\uFEFF") ? filled.slice(1) : filled;
    }
    // The ID of the vault whose folders the form listed.
    const created = await createNote.mutateAsync({ path, vaultId: tree.data?.vaultId ?? "" });
    workspace.openNote(created.path, "replace-active", {
      onOpen: () => requestIntent({ kind: "edit", path: created.path, ...(initialDraft !== undefined && { initialDraft }) }),
    });
  };

  const addEntry = async (kind: "folder" | "duplicate", path: string) =>
    (await addToVault.mutateAsync({ kind, path, vaultId: tree.data?.vaultId ?? "" })).path;

  const { ready: isCampaignKnown, campaignId } = useCampaignScope();
  const campaignFailure = useCampaignLoadFailure();
  const sessionNote = useSessionNote(recoveryScope, campaignId);
  const useForSession = (path: string): string | null => {
    if (!isCampaignKnown || campaignFailure || !recoveryScope) {
      return "This session's note was not set, because your campaigns or the vault are not loaded.";
    }
    setSessionNote(recoveryScope, campaignId, path);
    return null;
  };

  const cycleTab = (delta: 1 | -1) => {
    if (pane.tabs.length < 2) return false;
    const currentIndex = pane.tabs.findIndex(tab => tab.id === pane.activeTabId);
    const nextIndex = currentIndex === -1
      ? 0
      : (currentIndex + delta + pane.tabs.length) % pane.tabs.length;
    workspace.activateTab(pane.id, pane.tabs[nextIndex]!.id, true);
  };

  const chatPath = selectedPath !== null && notePaths.includes(selectedPath) ? selectedPath : null;
  const openFromChat = useStableCallback((path: string) => selectNote(path));
  /** An agent reads the files, so the changes that wait for their countdown are saved before it is asked. */
  const settleForChat = useStableCallback(async () => {
    const waiting = [...sessionStore.getDirtyTabIds()];
    if (waiting.length === 0 || await autosave.flush(waiting)) return null;
    const names = new Set(waiting.flatMap(tabId => {
      const edit = tabSessions.get(tabId)?.getSnapshot().edit;
      return edit && isEditDirty(edit) ? [noteTitle(edit.path)] : [];
    }));
    return `The changes in ${[...names].join(", ") || "an open note"} are not saved, so the agent would read the old text. Save or discard them, then send again.`;
  });
  const reloadNote = useReloadNote();
  const { mutateAsync: writeNote } = useSaveNote();
  const readForChat = useStableCallback(async (path: string) => {
    try {
      return await reloadNote(path);
    } catch (error) {
      if (error instanceof NotesApiError && error.status === 404) return null;
      throw error;
    }
  });
  const saveForChat = useStableCallback(async (path: string, content: string, baseHash: string) => {
    try {
      await writeNote({ path, content, baseHash, reason: "restore" });
      return true;
    } catch (error) {
      if (!isNoteChangedError(error)) throw error;
      // The reply of the first try can have been lost.
      return (await readForChat(path))?.content === content;
    }
  });
  const chatArea = useMemo<AiChatArea>(() => ({
    id: "notes",
    activeNote: chatPath === null ? null : { path: chatPath },
    notePaths, assetPaths,
    isNoteDrag: hasNoteDragPayload,
    readDroppedNote: data => readNoteDragPayload(data)?.path ?? null,
    openNote: openFromChat, settle: settleForChat, look: lookAtVault, readNote: readForChat, saveNote: saveForChat,
  }), [assetPaths, chatPath, lookAtVault, notePaths, openFromChat, readForChat, saveForChat, settleForChat]);

  const isOpening = tree.isPending ? !hasUnsavedChanges : isElsewhere && !isEditing;
  /** The page shows its panes, not a message in their place. */
  const showsPanes = !isOpening && (hasUnsavedChanges || (!tree.isError && tree.data?.configured === true));
  const canSplitRight = Boolean(selectedPath && panes.length < MAX_NOTE_PANES);
  const canSwitchPane = panes.length > 1;
  const activeTab = pane.tabs.find(tab => tab.id === pane.activeTabId);

  useKeyboardShortcuts({
    id: "notes-workspace",
    title: "Notes",
    priority: 10,
    // A key pressed before there are panes must not put an empty workspace in place of the kept one.
    enabled: enabled && !askingLeave && showsPanes,
    shortcuts: [
      {
        id: "notes-toggle-sidebar",
        bindings: [{ key: "b" }],
        label: "Toggle Vault sidebar",
        section: "view",
        action: () => { setSidebarCollapsed(value => !value); },
      },
      {
        id: "notes-toggle-columns",
        bindings: [{ key: "c" }],
        label: "Toggle two-column reading",
        section: "view",
        action: () => { setTwoColumns(value => !value); },
      },
      {
        id: "notes-new-tab",
        bindings: [{ key: "t" }],
        label: "New tab",
        section: "view",
        action: () => { workspace.openBlankTab(activePaneId); },
      },
      ...(pane.activeTabId !== null
        ? [
            {
              id: "notes-close-tab",
              bindings: [{ key: "x" }],
              label: "Close active tab",
              section: "view" as const,
              action: () => {
                if (pane.activeTabId) workspace.closeTab(activePaneId, pane.activeTabId);
              },
            },
          ]
        : []),
      ...(pane.tabs.length > 1
        ? [
            {
              id: "notes-prev-tab",
              bindings: [{ key: "," }],
              label: "Previous tab",
              section: "view" as const,
              action: () => cycleTab(-1),
            },
            {
              id: "notes-next-tab",
              bindings: [{ key: "." }],
              label: "Next tab",
              section: "view" as const,
              action: () => cycleTab(1),
            },
          ]
        : []),
      ...(activeTab?.back.length
        ? [
            {
              id: "notes-history-back",
              bindings: [{ key: "ArrowLeft", shift: true }],
              label: "Tab history back",
              section: "view" as const,
              action: () => { navigateNoteHistory(activePaneId, "back"); },
            },
          ]
        : []),
      ...(activeTab?.forward.length
        ? [
            {
              id: "notes-history-forward",
              bindings: [{ key: "ArrowRight", shift: true }],
              label: "Tab history forward",
              section: "view" as const,
              action: () => { navigateNoteHistory(activePaneId, "forward"); },
            },
          ]
        : []),
      ...(canSplitRight
        ? [
            {
              id: "notes-split-right",
              bindings: [{ key: "s" }],
              label: "Split pane right",
              section: "view" as const,
              action: () => {
                if (selectedPath) workspace.splitWithNote(activePaneId, "right", selectedPath);
              },
            },
          ]
        : []),
      ...(canSwitchPane
        ? [
            {
              id: "notes-switch-pane",
              bindings: [{ key: "p" }],
              label: "Switch active pane",
              section: "view" as const,
              action: () => {
                const index = panes.findIndex(item => item.id === activePaneId);
                const next = panes[(index + 1) % panes.length];
                if (next) workspace.activatePane(next.id);
              },
            },
          ]
        : []),
    ],
  });

  if (isLoading) {
    return (
      <div className={styles.centeredState}>
        <p className={styles.status} role="status">Loading…</p>
      </div>
    );
  }

  if (!isGm) {
    return (
      <div className={styles.centeredState}>
        <EmptyState icon={<FiLock />} title="GM access required">
          <p>Notes are for the GM.</p>
        </EmptyState>
      </div>
    );
  }

  const sessionLog = accountId !== null && <SessionLog key={accountId} accountId={accountId} tabSessions={tabSessions} autosave={autosave} />;
  /** Another state of the page, with the session log at the same place, so that a line being typed outlives the change. */
  const inPlace = (content: ReactNode) => (
    <DraftRecoveryContext.Provider value={recovery.editorControl}>
      {sessionLog}
      {content}
    </DraftRecoveryContext.Provider>
  );

  if (isOpening) {
    return inPlace(
      <div className={styles.centeredState}>
        <div className={styles.loadingCard} role="status">
          <FiBookOpen className={styles.loadingIcon} aria-hidden="true" />
          <p className={styles.status}>Loading notes…</p>
        </div>
      </div>,
    );
  }

  const vaultBackups = (
    <VaultBackups
      key={vaultId ?? ""}
      vaultId={vaultId}
      enabled={enabled}
      isOpen={vaultView === "backups"}
      onOpen={() => openView("backups")}
      onClose={closeView}
      openerRef={moreButtonRef}
    />
  );

  if (tree.isError && !hasUnsavedChanges) {
    return inPlace(
      <div className={styles.workspace}>
        {vaultBackups}
        <div className={styles.centeredState}>
          <EmptyState
            icon={<FiAlertCircle />}
            title="Could not load vault"
            action={(
              <div className={styles.vaultErrorActions}>
                <Button onClick={() => void refresh()}>Retry</Button>
                <Button ref={moreButtonRef} aria-haspopup="dialog" onClick={() => openView("backups")}>Vault backups</Button>
              </div>
            )}
          >
            <p className={styles.error} role="alert">{tree.error.message}</p>
            <p>Drafts kept in this browser stay here. When the same vault is available again, choose Retry to recover them.</p>
          </EmptyState>
        </div>
      </div>,
    );
  }

  // A failed or changed tree must not take an unsaved draft off the page.
  if (!tree.data?.configured && !hasUnsavedChanges) {
    return inPlace(
      <div className={styles.centeredState}>
        <EmptyState icon={<FiFolder />} title="Connect your Obsidian vault">
          <p>
            Set <code>NOTES_VAULT_DIR</code> in <code>server/.env</code> to the path of your Obsidian vault, then restart the server.
          </p>
        </EmptyState>
      </div>,
    );
  }

  const openBeside = (paneId: string) => (path: string, fragment: string | undefined) => {
    const tabId = workspace.openBeside(paneId, path, fragment);
    // The preview that held the focus is gone.
    requestAnimationFrame(() => document.getElementById(`notes-panel-${tabId}`)?.focus({ preventScroll: true }));
  };
  const viewProps = {
    notePaths,
    assetPaths,
    recentPaths: validRecentPaths,
    sidebarCollapsed,
    onToggleSidebar: () => setSidebarCollapsed(value => !value),
    twoColumns,
    onToggleColumns: () => setTwoColumns(value => !value),
  };
  const hasSplit = panes.length > 1;
  const renderPane = (owner: Pane, index: number) => {
    const path = owner.tabs.find(tab => tab.id === owner.activeTabId)?.path;
    return (
      <NotePane
        key={owner.id}
        pane={owner}
        index={index}
        viewProps={{
          ...viewProps,
          onSelectNote: next => selectNote(next, owner.id),
          // A note made from a link, or one found to exist, opens beside the note that names it.
          onOpenNewTab: (next, edit, fragment) => workspace.openNote(next, "new-tab", {
            paneId: owner.id,
            fragment,
            onOpen: edit ? () => requestIntent({ kind: "edit", path: next }) : undefined,
          }),
          intent: owner.id === activePaneId ? intent : null,
          onOpenBeside: openBeside(owner.id),
          onIntentDone: finishIntent,
          isActivePane: owner.id === activePaneId,
        }}
        dirtyTabIds={dirtyTabIds}
        tabSessions={tabSessions}
        isActivePane={hasSplit ? owner.id === activePaneId : undefined}
        onActivatePane={() => workspace.activatePane(owner.id)}
        onSelectTab={(tabId, replace) => workspace.activateTab(owner.id, tabId, replace)}
        onNavigateHistory={direction => navigateNoteHistory(owner.id, direction)}
        onCloseTab={tabId => workspace.closeTab(owner.id, tabId)}
        onCloseTabs={tabIds => workspace.closeTabs(owner.id, tabIds)}
        onSplitWithNote={panes.length < MAX_NOTE_PANES ? note => workspace.splitWithNote(owner.id, "right", note) : undefined}
        onNewTab={() => workspace.openBlankTab(owner.id)}
        canSplitOnDrop={() => panes.length < MAX_NOTE_PANES && !window.matchMedia(NARROW_PANES_QUERY).matches}
        onDropOpenNote={(path, toIndex) => workspace.openNote(path, "new-tab", { paneId: owner.id, toIndex })}
        onDropSplitNote={(path, side) => workspace.splitWithNote(owner.id, side, path)}
        onDropMoveTab={(fromPaneId, tabId, toIndex, side) =>
          workspace.moveTabToPane(fromPaneId, tabId, owner.id, toIndex, side)}
        onDropReorderTab={(fromIndex, toIndex) => workspace.reorderTab(owner.id, fromIndex, toIndex)}
        onSplitRight={path && panes.length < MAX_NOTE_PANES
          ? () => workspace.splitWithNote(owner.id, "right", path)
          : undefined}
        onClosePane={hasSplit ? () => workspace.closePane(owner.id) : undefined}
      />
    );
  };

  // The draft being restored is no longer offered, even before its tab takes it.
  const restoringDraftId = intent?.kind === "restore" ? intent.record.draftId : null;
  const recoverySnapshot = restoringDraftId === null
    ? recovery.snapshot
    : { ...recovery.snapshot, records: recovery.snapshot.records.filter(record => record.draftId !== restoringDraftId) };

  return (
    <DraftRecoveryContext.Provider value={recovery.editorControl}>
      {sessionLog}
      <BesideChat userId={currentUser?.id ?? null} isActive={isActive} area={chatArea}>
        <div className={styles.workspace} ref={workspaceRef} onScrollCapture={() => { if (isHandsOn.current) keepSoon(); }}>
          {(tree.isError || tree.data?.configured) && vaultBackups}
          <VaultTrash
            vaultId={vaultId}
            isOpen={vaultView === "trash"}
            problems={trashProblems}
            onClose={closeView}
            onRestore={requestChange}
          />
          <VaultImages
            vaultId={vaultId}
            isOpen={vaultView === "images"}
            problems={trashProblems}
            hasUnsavedNotes={hasUnsavedChanges}
            onClose={closeView}
            onTrash={requestChange}
            onOpenNote={place => {
              closeView();
              openSearchHit(place);
            }}
          />
          <VaultMove
            key={`move ${vaultId ?? ""}`}
            vaultId={vaultId}
            enabled={enabled}
            request={vaultRequest}
            folders={vaultFolderPaths}
            unsavedPaths={unsavedPaths}
            onRequestDone={() => setVaultRequest(null)}
            onEnded={finishChange}
            onSeen={operation => {
              // The focus goes back into the list it was started from.
              if (vaultView !== null) return;
              const isDone = operation.state === "verified" || operation.state === "accepted";
              const path = operation.kind === "move" ? (isDone ? operation.destination : operation.source)
                : operation.kind === "trash" && isDone ? rowAfterTrash.current
                  : operation.entries[0]?.path;
              if (path) setFocusEntry({ path });
            }}
          />
          {recovery.snapshot.available && (
            <RecoveryPanel
              key={recoveryScope ? `${recoveryScope.accountId}:${recoveryScope.vaultId}` : ""}
              snapshot={recoverySnapshot}
              notePaths={vaultNotePaths}
              onRestore={restoreDraft}
              onDiscard={recoveryController.discard}
              onRetryRemoval={recoveryController.retryRemoval}
            />
          )}
          <div className={styles.columns} data-sidebar-collapsed={sidebarCollapsed}>
            <NoteTree
              notes={tree.data?.notes ?? []}
              listedFolders={tree.data?.folders}
              images={tree.data?.assets}
              truncated={tree.data?.truncated ?? false}
              selectedPath={selectedPath}
              onSelect={path => selectNote(path)}
              onOpenNewTab={path => workspace.openNote(path, "new-tab")}
              collapsed={sidebarCollapsed}
              onRefresh={() => void refresh()}
              isRefreshing={tree.isFetching}
              onCreateNote={createAndOpen}
              onCreateFolder={async path => void await addEntry("folder", path)}
              onDuplicateNote={path => addEntry("duplicate", path)}
              onUseForSession={useForSession}
              sessionNotePath={sessionNote.path}
              onMoveEntry={requestChange}
              focusEntry={focusEntry}
              onOpenSearchHit={openSearchHit}
              searchEnabled={enabled}
              vaultId={vaultId}
              onOpenView={openView}
              moreButtonRef={moreButtonRef}
            />
            <div className={styles.tabWorkspace}>
              <PdfLinksContext.Provider value={pdfLinks}>
                <NoteSavingContext.Provider value={saving}>
                  {hasSplit ? (
                    <SplitNotePanes
                      key={owner ? `${owner.accountId}:${owner.vaultId}` : ""}
                      isActive={isActive}
                      panes={panes}
                      activePaneId={activePaneId}
                      activatePane={workspace.activatePane}
                      renderPane={renderPane}
                      widths={widths}
                      onWidths={(next, { isUserInteraction }) => {
                        widths.current = next;
                        if (isUserInteraction) keepSoon();
                      }}
                    />
                  ) : renderPane(pane, 0)}
                </NoteSavingContext.Provider>
              </PdfLinksContext.Provider>
            </div>
          </div>
        </div>
      </BesideChat>
      {pdf && <NotePdf key={location.key} {...pdf} returnFocusRef={pdfLink} onClose={closePdf} />}
      <ConfirmDialog
        isOpen={askedReplace !== null}
        title="Replace open draft?"
        message={askedReplace
          ? `Replace the draft of ${askedReplace.record.path} open in this pane? ${askedReplace.keepsCopy ? "It stays recoverable in this browser." : "Its unsaved changes will be lost."}`
          : ""}
        confirmLabel="Replace"
        danger
        onConfirm={confirmReplace}
        onCancel={() => setReplacing(null)}
      />
      <ConfirmDialog
        isOpen={workspace.leaveQuestion !== null}
        title={workspace.leaveQuestion?.title ?? ""}
        message={workspace.leaveQuestion?.message ?? ""}
        confirmLabel={workspace.leaveQuestion?.confirmLabel ?? ""}
        danger={workspace.leaveQuestion?.danger}
        onConfirm={() => workspace.leaveQuestion?.onConfirm()}
        onCancel={() => workspace.leaveQuestion?.onCancel()}
        returnFocusRef={leaveReturnFocus}
        historyButtons="hold"
      />
    </DraftRecoveryContext.Provider>
  );
};
