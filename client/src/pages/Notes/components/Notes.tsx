import { useEffect, useMemo, useRef, useState, type FC } from "react";
import { FiAlertCircle, FiBookOpen, FiFolder, FiLock } from "react-icons/fi";
import { useLocation } from "react-router-dom";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { Button } from "src/components/Button/Button.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { useNoteTree, useOpenNote, useRefreshNotes } from "../api/query/useNoteQueries.js";
import { useSelectedNote } from "../hooks/useSelectedNote.js";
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

export const Notes: FC = () => {
  const { currentUser, isLoading } = useAuth();
  const isGm = currentUser?.isGm === true;
  const isActive = useLocation().pathname === "/notes";
  const enabled = isActive && isGm;
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [recentPaths, setRecentPaths] = useState<string[]>(readRecentPaths);
  const { selectedPath, select } = useSelectedNote(hasUnsavedChanges);
  const [trackedPath, setTrackedPath] = useState<string | null>(null);
  if (selectedPath && selectedPath !== trackedPath) {
    setTrackedPath(selectedPath);
    setRecentPaths(current => [selectedPath, ...current.filter(path => path !== selectedPath)].slice(0, MAX_RECENT));
  }
  const tree = useNoteTree({ enabled });
  const openNote = useOpenNote();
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
    if (path === selectedPath) void openNote(path);
    select(path);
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

  if (tree.isPending) {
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

  return (
    <div className={styles.workspace}>
      <div className={styles.columns} data-sidebar-collapsed={sidebarCollapsed}>
        <NoteTree
          notes={tree.data?.notes ?? []}
          truncated={tree.data?.truncated ?? false}
          selectedPath={selectedPath}
          onSelect={selectNote}
          collapsed={sidebarCollapsed}
          onRefresh={() => void refresh()}
          isRefreshing={tree.isFetching}
        />
        <NoteView
          path={selectedPath}
          notePaths={notePaths}
          assetPaths={tree.data?.assets ?? []}
          recentPaths={validRecentPaths}
          onSelectNote={selectNote}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={() => setSidebarCollapsed(value => !value)}
          onUnsavedChange={setHasUnsavedChanges}
        />
      </div>
    </div>
  );
};
