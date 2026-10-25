import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router-dom";
import { useStableCallback } from "src/hooks/useStableCallback.js";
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
 * The question asked before tabs with unsaved changes close or show another note. Leaving keeps a
 * draft that has a local recovery copy, unlike Discard in the editor; without one the changes are lost.
 */
function leaveWords(count: number, protection: LeaveProtection) {
  const many = count > 1;
  switch (protection) {
    case "recoverable":
      return {
        title: many ? "Leave unsaved notes?" : "Leave unsaved note?",
        message: many
          ? `Leave ${count} notes with unsaved changes? Their drafts stay recoverable in this browser until you restore or discard them.`
          : "Leave this note with unsaved changes? The draft stays recoverable in this browser until you restore or discard it.",
        confirmLabel: "Leave",
        danger: false,
      };
    case "unprotected":
      return {
        title: "Discard unsaved changes?",
        message: many
          ? `Discard your unsaved changes to ${count} notes? Recovery copies could not be kept in this browser, so the changes will be lost.`
          : "Discard your unsaved changes to this note? A recovery copy could not be kept in this browser, so the changes will be lost.",
        confirmLabel: "Discard",
        danger: true,
      };
    default:
      return {
        title: "Discard unsaved changes?",
        message: many ? `Discard your unsaved changes to ${count} notes?` : "Discard your unsaved changes to this note?",
        confirmLabel: "Discard",
        danger: true,
      };
  }
}

/** A leave the GM is being asked about, with what runs on each answer. */
interface PendingLeave {
  paneId: string;
  /** The tabs being left. The question is void once one is gone or none has a draft any more. */
  tabIds: string[];
  /** It replaces the pane's active tab, so it is void once another tab is active there. */
  replacesActive: boolean;
  /** A followed address, held until the answer. */
  heldPath?: string;
  protection: LeaveProtection;
  onLeave: () => void;
  onStay?: () => void;
}

/** The open leave question, for a `ConfirmDialog`. */
export interface LeaveQuestion {
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Options of a note open; `onOpen` runs once the note is the pane's active tab. */
export interface OpenNoteOptions {
  paneId?: string;
  toIndex?: number;
  onOpen?: () => void;
}

/**
 * Where `key`'s entry sits in the browser history, as `BrowserRouter` stores it in `history.state`
 * (its first entry has no key there). Null when the router keeps its own history, as `MemoryRouter`
 * does, or the state belongs to another entry.
 */
function browserHistoryIndex(key: string): number | null {
  const state: unknown = window.history.state;
  if (typeof state !== "object" || state === null) return null;
  const { key: stateKey, idx } = state as { key?: unknown; idx?: unknown };
  return (stateKey ?? "default") === key && typeof idx === "number" ? idx : null;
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
 * The question is `leaveQuestion`, one at a time: a new request replaces it. What a request does once
 * the GM agrees runs then; without a draft it runs at once, in the caller's tick.
 */
export function useNotesWorkspace(
  dirtyTabIds: ReadonlySet<string> = new Set(),
  describeLeave?: (tabIds: string[]) => LeaveProtection,
) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const isActive = location.pathname === "/notes";
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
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

  const [pending, setPending] = useState<PendingLeave | null>(null);
  const pendingRef = useRef(pending);
  useLayoutEffect(() => {
    pendingRef.current = pending;
  }, [pending]);
  // A question whose tabs have gone, lost their drafts or been replaced, or whose address moved on, is void and forgotten.
  const askedPane = pending ? state.panes.find(p => p.id === pending.paneId) : undefined;
  const asked = pending && isActive && askedPane
    && pending.tabIds.every(id => askedPane.tabs.some(tab => tab.id === id))
    && pending.tabIds.some(id => dirtyTabIds.has(id))
    && (!pending.replacesActive || askedPane.activeTabId === pending.tabIds[0])
    // A newer held address replaces it in the effect below; until then it stays, so the dialog never closes in between.
    && (pending.heldPath === undefined || pending.heldPath === heldPath || heldPath !== null)
    ? pending : null;
  if (pending && !asked) setPending(null);

  /** Ask before leaving the tabs; a question already open is replaced, and the GM stays where that one asked. */
  const ask = useStableCallback((paneId: string, tabIds: string[], leave: Pick<PendingLeave, "replacesActive" | "heldPath" | "onLeave" | "onStay">) => {
    const question: PendingLeave = { ...leave, paneId, tabIds, protection: describeLeaveRef.current?.(tabIds) ?? "unavailable" };
    const previous = pendingRef.current;
    pendingRef.current = question;
    setPending(question);
    // A newer followed address already names where the GM is going, so the older one is not written back.
    if (previous && !(previous.heldPath !== undefined && question.heldPath !== undefined)) previous.onStay?.();
  });

  // Another window can remove or make room for a draft's stored copy while the question is open: read
  // the protection again on each storage change, so the text says what Leave does. The question stays.
  const asking = pending !== null;
  useEffect(() => {
    if (!asking) return;
    const reread = () => {
      const current = pendingRef.current;
      if (!current) return;
      const protection = describeLeaveRef.current?.(current.tabIds) ?? "unavailable";
      if (protection === current.protection) return;
      const next = { ...current, protection };
      pendingRef.current = next;
      setPending(next);
    };
    window.addEventListener("storage", reread);
    return () => window.removeEventListener("storage", reread);
  }, [asking]);

  const answer = (yes: boolean) => {
    pendingRef.current = null;
    setPending(null);
    if (!asked) return;
    if (yes) asked.onLeave();
    else asked.onStay?.();
  };

  // The history entry of the Notes address last followed, which a declined leave returns to. It is
  // gone once a newer address is pushed over it or replaces it. An address reached from another page
  // has none, so declining it keeps the GM in Notes.
  const stayIndex = useRef<number | null>(null);
  useLayoutEffect(() => {
    const index = browserHistoryIndex(location.key);
    const stay = stayIndex.current;
    if (heldPath === null) stayIndex.current = isActive ? index : null;
    else if (index === null || stay === null
      || (navigationType === "PUSH" && index <= stay)
      || (navigationType === "REPLACE" && index === stay)) stayIndex.current = null;
  }, [heldPath, isActive, location, navigationType]);

  /**
   * Staying puts the address back on the note being kept: a history step back to its entry when the
   * browser still has it, so the history is as before the leave. Otherwise (a replaced entry, or a
   * router without a readable index) that note is written over the current entry.
   */
  const returnToStay = useStableCallback(() => {
    const here = browserHistoryIndex(location.key);
    const stay = stayIndex.current;
    if (here !== null && stay !== null && stay !== here) navigate(stay - here);
    else setSearchParams(params => withNote(params, getActiveNotePath(latest.current)), { replace: true });
  });

  // After Cancel the address stays held until the step back renders. React Router renders a location
  // in a transition, so a Back or Forward that lands on the held entry again before then commits the
  // same location as before and nothing above changes. So count every pop that lands anywhere but the
  // stay entry, and the effect below asks again. The step's own pop lands on the stay entry and is not
  // counted.
  const [missedReturns, setMissedReturns] = useState(0);
  const awaitingReturn = heldPath !== null && pending === null;
  useEffect(() => {
    if (!awaitingReturn) return;
    const countMissedReturn = () => {
      const stay = stayIndex.current;
      const state: unknown = window.history.state;
      const index = typeof state === "object" && state !== null ? (state as { idx?: unknown }).idx : undefined;
      if (stay !== null && typeof index === "number" && index !== stay) setMissedReturns(count => count + 1);
    };
    window.addEventListener("popstate", countMissedReturn);
    return () => window.removeEventListener("popstate", countMissedReturn);
  }, [awaitingReturn]);

  const heldTabId = heldPath === null ? null : activeTab?.id ?? null;
  const heldPaneId = activePane.id;
  useEffect(() => {
    if (heldPath === null || heldTabId === null) return;
    // The address changed outside the app, so only an effect can ask about it.
    ask(heldPaneId, [heldTabId], {
      replacesActive: true,
      heldPath,
      onLeave: () => setState(current => openNoteInPane(current, current.activePaneId, heldPath, "replace-active")),
      onStay: returnToStay,
    });
  }, [ask, heldPath, heldPaneId, heldTabId, returnToStay, missedReturns]);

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
   * Open a note in a pane (the active one by default). `replace-active` is the plain click, which
   * asks first when it would replace a draft. `onOpen` runs once the note is that pane's active tab.
   */
  const openNote = (path: string, mode: OpenMode = "replace-active", { paneId, toIndex, onOpen }: OpenNoteOptions = {}) => {
    const current = latest.current;
    const pane = current.panes.find(p => p.id === (paneId ?? current.activePaneId));
    if (!pane) return;
    const open = () => {
      commit(s => openNoteInPane(s, pane.id, path, mode, toIndex));
      onOpen?.();
    };
    const replaced = pane.tabs.find(tab => tab.id === pane.activeTabId);
    if (mode === "replace-active" && !findTabByPath(pane, path) && hasDraft(replaced)) {
      ask(pane.id, [replaced.id], { replacesActive: true, onLeave: open });
    } else {
      open();
    }
  };

  const navigateNoteHistory = (paneId: string, direction: NoteHistoryDirection) => {
    const current = latest.current;
    const pane = current.panes.find(p => p.id === paneId);
    const tab = pane?.tabs.find(t => t.id === pane.activeTabId);
    if (!tab?.[direction].length) return;
    const step = () => commit(s => stepNoteHistory(s, paneId, direction), true);
    if (hasDraft(tab)) ask(paneId, [tab.id], { replacesActive: true, onLeave: step });
    else step();
  };

  const closeNoteTab = (paneId: string, tabId: string) => {
    const tab = latest.current.panes.find(pane => pane.id === paneId)?.tabs.find(tab => tab.id === tabId);
    const close = () => commit(s => closeTab(s, paneId, tabId), true);
    if (hasDraft(tab)) ask(paneId, [tab.id], { replacesActive: false, onLeave: close });
    else close();
  };

  const closeNotePane = (paneId: string) => {
    const pane = latest.current.panes.find(p => p.id === paneId);
    if (!pane) return;
    const drafts = pane.tabs.filter(hasDraft);
    const close = () => commit(s => closePane(s, paneId), true);
    if (drafts.length > 0) ask(paneId, drafts.map(tab => tab.id), { replacesActive: false, onLeave: close });
    else close();
  };

  const leaveQuestion: LeaveQuestion | null = asked && {
    ...leaveWords(asked.tabIds.length, asked.protection),
    onConfirm: () => answer(true),
    onCancel: () => answer(false),
  };

  return {
    state,
    /** The note shown in the active pane, which `?note=` mirrors. */
    activePath,
    /** The leave question to show, or null. */
    leaveQuestion,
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

