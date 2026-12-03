import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigationType, useSearchParams } from "react-router-dom";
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
  openBlankTab,
  openNoteInPane,
  reorderTab,
  splitPaneWithNote,
  stepNoteHistory,
  type NoteHistoryDirection,
  type NotesWorkspaceState,
  type NoteTab,
  type OpenMode,
  type SplitSide,
} from "../services/workspaceState.js";
import type { LeaveProtection } from "./useDraftRecovery.js";

/**
 * Asks before tabs with unsaved changes close or show another note. Leaving keeps a draft that has
 * a local recovery copy, unlike Discard in the editor; without one the changes are lost.
 */
function confirmLeave(count: number, protection: LeaveProtection) {
  const many = count > 1;
  switch (protection) {
    case "recoverable":
      return confirm(many
        ? `Leave ${count} notes with unsaved changes? Their drafts stay recoverable in this browser until you restore or discard them.`
        : "Leave this note with unsaved changes? The draft stays recoverable in this browser until you restore or discard it.");
    case "unprotected":
      return confirm(many
        ? `Discard your unsaved changes to ${count} notes? Recovery copies could not be kept in this browser, so the changes will be lost.`
        : "Discard your unsaved changes to this note? A recovery copy could not be kept in this browser, so the changes will be lost.");
    default:
      return confirm(many ? `Discard your unsaved changes to ${count} notes?` : "Discard your unsaved changes to this note?");
  }
}

function withNote(params: URLSearchParams, path: string | null): URLSearchParams {
  const next = new URLSearchParams(params);
  if (path === null) next.delete("note");
  else next.set("note", path);
  return next;
}

/**
 * The Notes workspace: panes of tabs, with `?note=` following the active pane's active tab.
 * A plain open replaces the active tab and asks first when that tab has unsaved changes.
 * Switching tabs or panes and moving a tab keep its draft and never ask.
 * Closing a dirty tab or pane asks before the draft is dropped. `describeLeave` says whether those
 * drafts stay recoverable, which the question then tells the GM.
 */
export function useNotesWorkspace(
  dirtyTabIds: ReadonlySet<string> = new Set(),
  describeLeave?: (tabIds: string[]) => LeaveProtection,
) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const isActive = location.pathname === "/notes";
  const [searchParams, setSearchParams] = useSearchParams();
  const urlPath = isActive ? searchParams.get("note") || null : null;
  const [state, setState] = useState<NotesWorkspaceState>(() => createInitialWorkspace(urlPath));
  const [previousUrlPath, setPreviousUrlPath] = useState(urlPath);
  // Actions in one event all start from the latest state, not the one this render saw.
  const latest = useRef(state);
  const latestUrl = useRef(urlPath);
  const describeLeaveRef = useRef(describeLeave);
  useLayoutEffect(() => {
    describeLeaveRef.current = describeLeave;
  }, [describeLeave]);
  useLayoutEffect(() => {
    latest.current = state;
  }, [state]);
  // A workspace render can land before a URL change scheduled by React Router.
  useLayoutEffect(() => {
    latestUrl.current = urlPath;
  }, [location, urlPath]);

  const activePane = getActivePane(state);
  const activeTab = activePane.tabs.find(tab => tab.id === activePane.activeTabId);
  const activePath = activeTab?.path ?? null;

  // Back and Forward can focus a note already visible in another pane.
  // Otherwise an external address acts on the active pane and asks before replacing a draft.
  const external = isActive && urlPath !== null && urlPath !== previousUrlPath && urlPath !== activePath;
  const alreadyOpen = findTabByPath(activePane, urlPath) !== undefined;
  const matchingPane = external && navigationType === "POP" && !alreadyOpen
    ? state.panes.find(pane => pane.tabs.some(tab => tab.id === pane.activeTabId && tab.path === urlPath))
    : undefined;
  const hasDraft = (tab: NoteTab | undefined): tab is NoteTab => tab !== undefined && tab.path !== null && dirtyTabIds.has(tab.id);
  const confirmDiscard = (tabs: NoteTab[]) =>
    confirmLeave(tabs.length, describeLeaveRef.current?.(tabs.map(tab => tab.id)) ?? "unavailable");
  const heldPath = external && !alreadyOpen && !matchingPane && hasDraft(activeTab) ? urlPath : null;

  // Tracked while away too (as null), so coming back to the address last seen is still a change.
  if (heldPath === null && urlPath !== previousUrlPath) {
    setPreviousUrlPath(urlPath);
    if (matchingPane) setState(activatePane(state, matchingPane.id));
    else if (external) setState(openNoteInPane(state, activePane.id, urlPath, "replace-active"));
  }

  useEffect(() => {
    if (urlPath === null) return;
    const recheckReturnedNote = () => {
      // Back can return to the same rendered address before the intervening push reaches React.
      const { pathname, search, hash } = window.location;
      if (latestUrl.current !== urlPath && pathname === location.pathname &&
        search === location.search && hash === location.hash) {
        latestUrl.current = urlPath;
        setPreviousUrlPath(null);
      }
    };
    window.addEventListener("popstate", recheckReturnedNote);
    return () => window.removeEventListener("popstate", recheckReturnedNote);
  }, [location, urlPath]);

  // Back at /notes without a note in the address: restore the active tab's.
  useEffect(() => {
    if (isActive && urlPath === null && latestUrl.current === null && activePath !== null) {
      setSearchParams(params => withNote(params, activePath), { replace: true });
    }
  }, [isActive, urlPath, activePath, setSearchParams]);

  const heldTabId = heldPath === null ? null : activeTab?.id ?? null;
  useEffect(() => {
    if (heldPath === null || heldTabId === null) return;
    // The GM's answer is outside input, which only an effect can ask for here.
    const protection = describeLeaveRef.current?.([heldTabId]) ?? "unavailable";
    if (confirmLeave(1, protection)) setState(current => openNoteInPane(current, current.activePaneId, heldPath, "replace-active"));
    else setSearchParams(params => withNote(params, activePath), { replace: true });
  }, [heldPath, heldTabId, activePath, setSearchParams]);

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

  /**
   * Open a note in a pane (the active one by default). `replace-active` is the plain click.
   * True when the note is now that pane's active tab; false when the GM kept a draft instead.
   */
  const openNote = (path: string, mode: OpenMode = "replace-active", paneId?: string, toIndex?: number): boolean => {
    const current = latest.current;
    const pane = current.panes.find(p => p.id === (paneId ?? current.activePaneId));
    if (!pane) return false;
    const replaced = pane.tabs.find(tab => tab.id === pane.activeTabId);
    if (mode === "replace-active" && !findTabByPath(pane, path) && hasDraft(replaced) && !confirmDiscard([replaced])) {
      return false;
    }
    commit(s => openNoteInPane(s, pane.id, path, mode, toIndex));
    return true;
  };

  const navigateNoteHistory = (paneId: string, direction: NoteHistoryDirection) => {
    const current = latest.current;
    const pane = current.panes.find(p => p.id === paneId);
    const tab = pane?.tabs.find(t => t.id === pane.activeTabId);
    if (!tab?.[direction].length || (hasDraft(tab) && !confirmDiscard([tab]))) return;
    commit(s => stepNoteHistory(s, paneId, direction), true);
  };

  const closeNoteTab = (paneId: string, tabId: string) => {
    const tab = latest.current.panes.find(pane => pane.id === paneId)?.tabs.find(tab => tab.id === tabId);
    if (hasDraft(tab) && !confirmDiscard([tab])) return;
    commit(s => closeTab(s, paneId, tabId), true);
  };

  const closeNotePane = (paneId: string) => {
    const pane = latest.current.panes.find(p => p.id === paneId);
    if (!pane) return;
    const drafts = pane.tabs.filter(hasDraft);
    if (drafts.length > 0 && !confirmDiscard(drafts)) return;
    commit(s => closePane(s, paneId), true);
  };

  return {
    state,
    /** The note shown in the active pane, which `?note=` mirrors. */
    activePath,
    openNote,
    navigateNoteHistory,
    openBlankTab: (paneId?: string) => commit(s => openBlankTab(s, paneId ?? s.activePaneId)),
    splitWithNote: (targetPaneId: string, side: SplitSide, path: string) =>
      commit(s => splitPaneWithNote(s, targetPaneId, side, path)),
    activatePane: (paneId: string) => commit(s => activatePane(s, paneId), true),
    /** Select a tab; `replace` keeps keyboard scrubbing through tabs to one history entry. */
    activateTab: (paneId: string, tabId: string, replace = false) => commit(s => activateTab(s, paneId, tabId), replace),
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

