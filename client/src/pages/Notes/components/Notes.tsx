import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type FC } from "react";
import { FiAlertCircle, FiBookOpen, FiFolder, FiLock } from "react-icons/fi";
import { useLocation } from "react-router-dom";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { Button } from "src/components/Button/Button.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { useNoteTree, useOpenNote, useRefreshNotes } from "../api/query/useNoteQueries.js";
import { useNotesWorkspace } from "../hooks/useNotesWorkspace.js";
import { getActivePane } from "../services/workspaceState.js";
import { NoteTabBar } from "./NoteTabBar.js";
import { NoteTree } from "./NoteTree.js";
import { NoteView } from "./NoteView.js";
import styles from "./Notes.module.css";

const RECENT_STORAGE_KEY = "ttrpg:notes:recent";
const MAX_RECENT = 6;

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

interface NoteTabBodyProps extends ComponentProps<typeof NoteView> {
  tabId: string;
  isVisible: boolean;
  onTabDirtyChange: (tabId: string, dirty: boolean) => void;
}

function NoteTabBody({ tabId, isVisible, onTabDirtyChange, ...viewProps }: NoteTabBodyProps) {
  const reportDirty = useCallback((dirty: boolean) => onTabDirtyChange(tabId, dirty), [tabId, onTabDirtyChange]);
  return (
    <div
      role="tabpanel"
      id={`notes-panel-${tabId}`}
      aria-labelledby={`notes-tab-${tabId}`}
      className={styles.tabBody}
      hidden={!isVisible}
      tabIndex={0}
    >
      <NoteView {...viewProps} isVisible={isVisible} onUnsavedChange={reportDirty} />
    </div>
  );
}

export const Notes: FC = () => {
  const { currentUser, isLoading } = useAuth();
  const isGm = currentUser?.isGm === true;
  const isActive = useLocation().pathname === "/notes";
  const enabled = isActive && isGm;
  const [dirtyTabIds, setDirtyTabIds] = useState<ReadonlySet<string>>(() => new Set());
  const hasUnsavedChanges = dirtyTabIds.size > 0;
  const reportTabDirty = useCallback((tabId: string, dirty: boolean) => {
    setDirtyTabIds(current => {
      if (current.has(tabId) === dirty) return current;
      const next = new Set(current);
      if (dirty) next.add(tabId);
      else next.delete(tabId);
      return next;
    });
  }, []);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [recentPaths, setRecentPaths] = useState<string[]>(readRecentPaths);
  const workspace = useNotesWorkspace(dirtyTabIds);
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
  const refresh = useRefreshNotes();
  const wasEnabled = useRef(false);
  const notes = tree.data?.notes;
  const notePaths = useMemo(() => notes?.map(note => note.path) ?? [], [notes]);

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

  const validRecentPaths = useMemo(() => {
    if (notePaths.length === 0) return [];
    const set = new Set(notePaths);
    return recentPaths.filter(path => set.has(path));
  }, [notePaths, recentPaths]);

  const selectNote = (path: string) => {
    if (path === selectedPath && pane.activeTabId && !dirtyTabIds.has(pane.activeTabId)) void fetchNote(path);
    workspace.openNote(path);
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
    onSelectNote: selectNote,
    sidebarCollapsed,
    onToggleSidebar: () => setSidebarCollapsed(value => !value),
  };

  return (
    <div className={styles.workspace}>
      <div className={styles.columns} data-sidebar-collapsed={sidebarCollapsed}>
        <NoteTree
          notes={tree.data?.notes ?? []}
          truncated={tree.data?.truncated ?? false}
          selectedPath={selectedPath}
          onSelect={selectNote}
          onOpenNewTab={path => workspace.openNote(path, "new-tab")}
          collapsed={sidebarCollapsed}
          onRefresh={() => void refresh()}
          isRefreshing={tree.isFetching}
        />
        <div className={styles.tabWorkspace}>
          <NoteTabBar
            pane={pane}
            dirtyTabIds={dirtyTabIds}
            onSelectTab={tabId => workspace.activateTab(pane.id, tabId)}
            onCloseTab={tabId => workspace.closeTab(pane.id, tabId)}
            onNewTab={() => workspace.openBlankTab(pane.id)}
          />
          {/* Keep tab bodies as siblings so moving a tab to another pane keeps its editor mounted. */}
          {workspace.state.panes.flatMap(owner => owner.tabs.map(tab => (
            <NoteTabBody
              key={tab.id}
              {...viewProps}
              tabId={tab.id}
              path={tab.path}
              isVisible={owner.id === pane.id && tab.id === owner.activeTabId}
              onTabDirtyChange={reportTabDirty}
            />
          )))}
          {pane.activeTabId === null && <NoteView {...viewProps} path={null} />}
        </div>
      </div>
    </div>
  );
};
