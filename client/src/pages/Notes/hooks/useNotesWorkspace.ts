import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import {
  activatePane,
  activateTab,
  closePane,
  closeTab,
  createInitialWorkspace,
  findTabByPath,
  getActiveNotePath,
  getActivePane,
  moveTabToPane,
  openNoteInPane,
  reorderTab,
  splitPaneWithNote,
  type NotesWorkspaceState,
  type OpenMode,
  type SplitSide,
} from "../services/workspaceState.js";

const confirmDiscard = (count = 1) =>
  confirm(
    count > 1 ? `Discard your unsaved changes to ${count} notes?` : "Discard your unsaved changes to this note?",
  );

function withNote(params: URLSearchParams, path: string | null): URLSearchParams {
  const next = new URLSearchParams(params);
  if (path === null) next.delete("note");
  else next.set("note", path);
  return next;
}

/**
 * The Notes workspace: panes of tabs, with `?note=` following the active pane's active tab.
 * A plain open replaces the active tab and asks first when that tab has unsaved changes.
 * Switching tabs or panes and moving a tab never ask: the tab stays mounted, so its draft survives.
 * Closing a dirty tab or pane asks before the draft is dropped.
 */
export function useNotesWorkspace(dirtyTabIds: ReadonlySet<string> = new Set()) {
  const isActive = useLocation().pathname === "/notes";
  const [searchParams, setSearchParams] = useSearchParams();
  const urlPath = isActive ? searchParams.get("note") || null : null;
  const [state, setState] = useState<NotesWorkspaceState>(() => createInitialWorkspace(urlPath));
  const [previousUrlPath, setPreviousUrlPath] = useState(urlPath);
  // Actions in one event all start from the latest state, not the one this render saw.
  const latest = useRef(state);
  const latestUrl = useRef(urlPath);
  useLayoutEffect(() => {
    latest.current = state;
    latestUrl.current = urlPath;
  });

  const activePane = getActivePane(state);
  const activeTab = activePane.tabs.find(tab => tab.id === activePane.activeTabId);
  const activePath = activeTab?.path ?? null;

  // An address change that is not a pick here (Back, a link) acts on the active pane.
  // It waits only where it would replace a tab that has a draft; a note already open there is just shown.
  const external = isActive && urlPath !== null && urlPath !== previousUrlPath && urlPath !== activePath;
  const alreadyOpen = urlPath !== null && findTabByPath(activePane, urlPath) !== undefined;
  const heldPath = external && !alreadyOpen && activeTab && dirtyTabIds.has(activeTab.id) ? urlPath : null;

  // Tracked while away too (as null), so coming back to the address last seen is still a change.
  if (heldPath === null && urlPath !== previousUrlPath) {
    setPreviousUrlPath(urlPath);
    if (external) setState(openNoteInPane(state, activePane.id, urlPath, "replace-active"));
  }

  // Back at /notes without a note in the address: restore the active tab's.
  useEffect(() => {
    if (isActive && urlPath === null && activePath !== null) {
      setSearchParams(params => withNote(params, activePath), { replace: true });
    }
  }, [isActive, urlPath, activePath, setSearchParams]);

  useEffect(() => {
    if (heldPath === null) return;
    // The GM's answer is outside input, which only an effect can ask for here.
    if (confirmDiscard()) setState(current => openNoteInPane(current, current.activePaneId, heldPath, "replace-active"));
    else setSearchParams(params => withNote(params, activePath), { replace: true });
  }, [heldPath, activePath, setSearchParams]);

  /** Apply `update` to the latest state and point the address at the result's active note (a new history entry unless `replace`, as when a close picks the next note). */
  const commit = (update: (current: NotesWorkspaceState) => NotesWorkspaceState, replace = false) => {
    const current = latest.current;
    const next = update(current);
    if (next === current) return;
    latest.current = next;
    setState(next);
    const path = getActiveNotePath(next);
    if (isActive && path !== latestUrl.current) {
      latestUrl.current = path;
      setSearchParams(params => withNote(params, path), { replace });
    }
  };

  const hasDraft = (...tabIds: string[]) => tabIds.some(id => dirtyTabIds.has(id));

  /** Open a note in a pane (the active one by default). `replace-active` is the plain click. */
  const openNote = (path: string, mode: OpenMode = "replace-active", paneId?: string) => {
    const current = latest.current;
    const pane = current.panes.find(p => p.id === (paneId ?? current.activePaneId));
    if (!pane) return;
    const replaced = pane.tabs.find(tab => tab.id === pane.activeTabId);
    const replacesDraft =
      mode === "replace-active" && replaced && !findTabByPath(pane, path) && hasDraft(replaced.id);
    if (replacesDraft && !confirmDiscard()) return;
    commit(s => openNoteInPane(s, pane.id, path, mode));
  };

  const closeNoteTab = (paneId: string, tabId: string) => {
    if (hasDraft(tabId) && !confirmDiscard()) return;
    commit(s => closeTab(s, paneId, tabId), true);
  };

  const closeNotePane = (paneId: string) => {
    const pane = latest.current.panes.find(p => p.id === paneId);
    if (!pane) return;
    const drafts = pane.tabs.filter(tab => dirtyTabIds.has(tab.id)).length;
    if (drafts > 0 && !confirmDiscard(drafts)) return;
    commit(s => closePane(s, paneId), true);
  };

  return {
    state,
    /** The note shown in the active pane, which `?note=` mirrors. */
    activePath,
    openNote,
    splitWithNote: (targetPaneId: string, side: SplitSide, path: string) =>
      commit(s => splitPaneWithNote(s, targetPaneId, side, path)),
    activatePane: (paneId: string) => commit(s => activatePane(s, paneId)),
    activateTab: (paneId: string, tabId: string) => commit(s => activateTab(s, paneId, tabId)),
    closeTab: closeNoteTab,
    closePane: closeNotePane,
    reorderTab: (paneId: string, fromIndex: number, toIndex: number) =>
      commit(s => reorderTab(s, paneId, fromIndex, toIndex)),
    moveTabToPane: (
      fromPaneId: string,
      tabId: string,
      toPaneId: string,
      toIndex?: number,
      splitSide?: SplitSide,
    ) => commit(s => moveTabToPane(s, fromPaneId, tabId, toPaneId, toIndex, splitSide)),
  };
}

