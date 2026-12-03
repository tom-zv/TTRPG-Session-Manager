import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FC, type ReactNode } from "react";
import { FiAlertCircle, FiBookOpen, FiFolder, FiLock } from "react-icons/fi";
import { Group, Panel, Separator } from "react-resizable-panels";
import { useLocation } from "react-router-dom";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { Button } from "src/components/Button/Button.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { useMediaQuery } from "src/hooks/useMediaQuery.js";
import type { NoteSearchHitDTO } from "shared/DTO/notes/types.js";
import { useCreateNote, useNoteTree, useOpenNote, useRefreshNotes } from "../api/query/useNoteQueries.js";
import { useNotesWorkspace } from "../hooks/useNotesWorkspace.js";
import { createNoteTabSessions, type NoteTabSession } from "../services/noteTabSession.js";
import { getActivePane, MAX_NOTE_PANES, type NotePane as Pane } from "../services/workspaceState.js";
import { NotePane } from "./NotePane.js";
import { NoteTree } from "./NoteTree.js";
import type { NoteIntent, NoteIntentRequest } from "./NoteView.js";
import styles from "./Notes.module.css";

const RECENT_STORAGE_KEY = "ttrpg:notes:recent";
const READER_COLUMNS_KEY = "ttrpg:notes:readerColumns";
const MAX_RECENT = 6;
const NARROW_PANES_QUERY = "(max-width: 768px)";

function readRecentPaths(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function writeRecentPaths(paths: string[]): void {
  try {
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(paths));
  } catch {
    // Ignore storage quota or private browsing failures.
  }
}

interface SplitNotePanesProps {
  panes: Pane[];
  activePaneId: string;
  activatePane: (paneId: string) => void;
  renderPane: (pane: Pane, index: number) => ReactNode;
}

function SplitNotePanes({ panes, activePaneId, activatePane, renderPane }: SplitNotePanesProps) {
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
  return (
    <Group orientation="horizontal" className={styles.paneGroup}>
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

export const Notes: FC = () => {
  const { currentUser, isLoading } = useAuth();
  const isGm = currentUser?.isGm === true;
  const isActive = useLocation().pathname === "/notes";
  const enabled = isActive && isGm;
  // Pane layout can remount a body. A tab's session follows its id until the tab closes.
  const [sessionStore] = useState(createNoteTabSessions);
  const [tabSessions, setTabSessions] = useState<ReadonlyMap<string, NoteTabSession>>(() => new Map());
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
  const [recentPaths, setRecentPaths] = useState<string[]>(readRecentPaths);
  const workspace = useNotesWorkspace(dirtyTabIds);
  const { navigateNoteHistory } = workspace;
  const { panes, activePaneId } = workspace.state;
  const openTabIds = useMemo(() => isGm ? panes.flatMap(pane => pane.tabs.map(tab => tab.id)) : [], [isGm, panes]);
  if (openTabIds.length !== tabSessions.size || openTabIds.some(id => !tabSessions.has(id))) {
    setTabSessions(new Map(openTabIds.map(id => [id, tabSessions.get(id) ?? sessionStore.create(id)])));
  }
  useLayoutEffect(() => sessionStore.commitSessions(tabSessions), [sessionStore, tabSessions]);
  const pane = getActivePane(workspace.state);
  const selectedPath = workspace.activePath;
  const [trackedPath, setTrackedPath] = useState<string | null>(null);
  if (selectedPath !== trackedPath) {
    setTrackedPath(selectedPath);
    if (selectedPath) {
      setRecentPaths(current => [selectedPath, ...current.filter(path => path !== selectedPath)].slice(0, MAX_RECENT));
    }
  }
  const tree = useNoteTree({ enabled });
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

  useEffect(() => {
    if (!enabled) return;
    const onSideButton = (event: MouseEvent) => {
      if (!event.cancelable || (event.button !== 3 && event.button !== 4)) return;
      // Chromium handles browser history on an unhandled mouse release.
      event.preventDefault();
      navigateNoteHistory(activePaneId, event.button === 3 ? "back" : "forward");
    };
    window.addEventListener("mouseup", onSideButton, true);
    return () => window.removeEventListener("mouseup", onSideButton, true);
  }, [activePaneId, enabled, navigateNoteHistory]);

  useEffect(() => {
    if (enabled && !wasEnabled.current) void refresh();
    wasEnabled.current = enabled;
  }, [enabled, refresh]);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnsavedChanges]);

  useEffect(() => {
    writeRecentPaths(recentPaths);
  }, [recentPaths]);

  useEffect(() => {
    try {
      localStorage.setItem(READER_COLUMNS_KEY, twoColumns ? "2" : "1");
    } catch {
      // The workspace still shares the preference when storage is unavailable.
    }
  }, [twoColumns]);

  const validRecentPaths = useMemo(() => {
    if (notePaths.length === 0) return [];
    const set = new Set(notePaths);
    return recentPaths.filter(path => set.has(path));
  }, [notePaths, recentPaths]);

  /** True when the note is now the pane's active tab (the GM did not keep a draft instead). */
  const selectNote = (path: string, paneId = activePaneId) => {
    const owner = panes.find(owner => owner.id === paneId);
    const activeTab = owner?.tabs.find(tab => tab.id === owner.activeTabId);
    if (activeTab?.path === path && !dirtyTabIds.has(activeTab.id)) void fetchNote(path);
    return workspace.openNote(path, "replace-active", paneId);
  };

  const openSearchHit = ({ path, line }: NoteSearchHitDTO) => {
    if (selectNote(path)) requestIntent({ kind: "reveal", path, line });
  };

  /** Creating and the first save are separate, so a repeated create can only be refused, never overwrite. */
  const createAndOpen = async (path: string) => {
    const created = await createNote.mutateAsync(path);
    if (workspace.openNote(created.path)) requestIntent({ kind: "edit", path: created.path });
  };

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

  if (tree.isPending && !hasUnsavedChanges) {
    return (
      <div className={styles.centeredState}>
        <div className={styles.loadingCard} role="status">
          <FiBookOpen className={styles.loadingIcon} aria-hidden="true" />
          <p className={styles.status}>Loading notes…</p>
        </div>
      </div>
    );
  }

  if (tree.isError && !hasUnsavedChanges) {
    return (
      <div className={styles.centeredState}>
        <EmptyState
          icon={<FiAlertCircle />}
          title="Could not load vault"
          action={<Button onClick={() => void refresh()}>Retry</Button>}
        >
          <p className={styles.error} role="alert">{tree.error.message}</p>
        </EmptyState>
      </div>
    );
  }

  // A failed or changed tree must not take an unsaved draft off the page.
  if (!tree.data?.configured && !hasUnsavedChanges) {
    return (
      <div className={styles.centeredState}>
        <EmptyState icon={<FiFolder />} title="Connect your Obsidian vault">
          <p>
            Set <code>NOTES_VAULT_DIR</code> in <code>server/.env</code> to the path of your Obsidian vault, then restart the server.
          </p>
        </EmptyState>
      </div>
    );
  }

  const viewProps = {
    notePaths,
    assetPaths: tree.data?.assets ?? [],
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
          onSelectNote: next => void selectNote(next, owner.id),
          intent: owner.id === activePaneId ? intent : null,
          onIntentDone: finishIntent,
        }}
        dirtyTabIds={dirtyTabIds}
        tabSessions={tabSessions}
        isActivePane={hasSplit ? owner.id === activePaneId : undefined}
        onActivatePane={() => workspace.activatePane(owner.id)}
        onSelectTab={(tabId, replace) => workspace.activateTab(owner.id, tabId, replace)}
        onNavigateHistory={direction => navigateNoteHistory(owner.id, direction)}
        onCloseTab={tabId => workspace.closeTab(owner.id, tabId)}
        onNewTab={() => workspace.openBlankTab(owner.id)}
        canSplitOnDrop={() => panes.length < MAX_NOTE_PANES && !window.matchMedia(NARROW_PANES_QUERY).matches}
        onDropOpenNote={(path, toIndex) => workspace.openNote(path, "new-tab", owner.id, toIndex)}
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

  return (
    <div className={styles.workspace}>
      <div className={styles.columns} data-sidebar-collapsed={sidebarCollapsed}>
        <NoteTree
          notes={tree.data?.notes ?? []}
          truncated={tree.data?.truncated ?? false}
          selectedPath={selectedPath}
          onSelect={path => void selectNote(path)}
          onOpenNewTab={path => workspace.openNote(path, "new-tab")}
          collapsed={sidebarCollapsed}
          onRefresh={() => void refresh()}
          isRefreshing={tree.isFetching}
          onCreateNote={createAndOpen}
          onOpenSearchHit={openSearchHit}
          searchEnabled={enabled}
        />
        <div className={styles.tabWorkspace}>
          {hasSplit ? (
            <SplitNotePanes
              panes={panes}
              activePaneId={activePaneId}
              activatePane={workspace.activatePane}
              renderPane={renderPane}
            />
          ) : renderPane(pane, 0)}
        </div>
      </div>
    </div>
  );
};
