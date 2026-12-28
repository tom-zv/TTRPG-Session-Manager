import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router-dom";
import { passageHash, readPassageHash } from "shared/domain/notes/linkTarget.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import {
  activatePane,
  activateTab,
  closePane,
  closePaths,
  closeTab,
  createInitialWorkspace,
  entryOf,
  findSlot,
  findTabByPath,
  getActivePane,
  getActiveTab,
  moveTabToPane,
  openBlankTab,
  openNoteBeside,
  openNoteInPane,
  placeInTab,
  renamePaths,
  reorderTab,
  showPassage,
  slotOf,
  splitPaneWithNote,
  stepNoteHistory,
  TOP_POSITION,
  type NoteEntry,
  type NoteHistoryDirection,
  type NotesWorkspaceState,
  type NoteTab,
  type OpenMode,
  type PositionOf,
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
  /** The note of a followed address, held until the answer. */
  heldPath?: string;
  protection: LeaveProtection;
  onLeave: () => void;
  onStay?: () => void;
}

/** The open leave question, for a `ConfirmDialog`. */
interface LeaveQuestion {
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
  /** The passage to show in the note: a heading chain or a `^block` ID. */
  fragment?: string;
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

/** A note and the passage in it, as one value to compare. */
const addressOf = (path: string | null, fragment: string | undefined) =>
  path === null ? null : JSON.stringify([path, fragment ?? ""]);

const addressOfActive = (state: NotesWorkspaceState) => {
  const tab = getActiveTab(state);
  return addressOf(tab?.path ?? null, tab?.arrival?.fragment);
};

const isFollowedLink = (state: unknown) =>
  typeof state === "object" && state !== null && (state as { noteLink?: unknown }).noteLink === true;

/**
 * Names a history entry. An entry written by replacing another keeps its name in its state, since
 * one pushed over it at once leaves its key unseen.
 */
const entryId = ({ key, state }: { key: string; state: unknown }) => {
  const id = typeof state === "object" && state !== null ? (state as { noteEntry?: unknown }).noteEntry : undefined;
  return typeof id === "string" ? id : key;
};

/** The tab `entry` showed, while it still shows the note at `path`. */
function entryOwner(state: NotesWorkspaceState, entry: NoteEntry | undefined, path: string | null) {
  const owner = entry && findSlot(state, entry.slot);
  return owner && owner.tab.path === path ? owner : undefined;
}

/**
 * The state after the address turned to `path` in `paneId`. A followed link or typed address is a
 * new step. A browser Back or Forward (`pop`) that knows its `entry` returns that entry's tab to
 * its place and reading position, stepping the tab's own history when the entry is next to it
 * there; `returning` from another page to the passage it is on leaves its reader alone. No other
 * tab takes the position: one that shows the note instead keeps its reader where it is.
 */
function followAddress(
  state: NotesWorkspaceState,
  paneId: string,
  path: string,
  fragment: string | undefined,
  { pop, returning = false, entry, positionOf }:
    { pop: boolean; returning?: boolean; entry: NoteEntry | undefined; positionOf: PositionOf },
): NotesWorkspaceState {
  const owner = pop ? entryOwner(state, entry, path) : undefined;
  if (owner && entry) {
    const { pane, tab } = owner;
    const active = activateTab(state, pane.id, tab.id);
    if (returning && tab.arrival?.fragment === fragment) return active;
    const steps = (direction: NoteHistoryDirection, depth: number) => {
      const place = tab[direction].at(-1);
      return entry.depth === depth && place?.path === path && place.fragment === fragment;
    };
    if (steps("back", tab.back.length - 1)) return stepNoteHistory(active, pane.id, "back", positionOf, entry.position);
    if (steps("forward", tab.back.length + 1)) return stepNoteHistory(active, pane.id, "forward", positionOf, entry.position);
    return showPassage(active, pane.id, tab.id, { fragment, position: entry.position });
  }
  const pane = state.panes.find(p => p.id === paneId);
  if (!pane) return state;
  const shown = findTabByPath(pane, path);
  // A repeated link in the active reader still leaves a scroll position for browser Back.
  if (!pop && shown && shown.id === pane.activeTabId && fragment !== undefined) {
    return showPassage(activateTab(state, paneId, shown.id), paneId, shown.id, { fragment }, positionOf);
  }
  if (!shown || !pop) {
    const replaced = pane.tabs.find(tab => tab.id === pane.activeTabId);
    const position = pop && replaced && entry?.slot === slotOf(replaced) ? entry.position : undefined;
    const arrival = fragment !== undefined || position ? { fragment, position } : undefined;
    return openNoteInPane(state, paneId, path, "replace-active", undefined, { arrival, positionOf });
  }
  const active = activateTab(state, paneId, shown.id);
  if (shown.arrival?.fragment === fragment) return active;
  return showPassage(active, paneId, shown.id, { fragment, ...(entry && { position: placeInTab(shown, positionOf) }) });
}

/**
 * The Notes workspace: panes of tabs, with `?note=` following the active pane's active tab and the
 * hash naming the passage that tab was sent to.
 * A plain open replaces the active tab and asks first when that tab has unsaved changes.
 * Switching tabs or panes and moving a tab keep its draft and never ask.
 * Closing a dirty tab or pane asks before the draft is dropped. `describeLeave` says whether those
 * drafts stay recoverable, which the question then tells the GM.
 * The question is `leaveQuestion`, one at a time: a new request replaces it. What a request does once
 * the GM agrees runs then; without a draft it runs at once, in the caller's tick. `settleDrafts` saves
 * the drafts being left first, so the GM is asked only when that was not possible.
 */
export function useNotesWorkspace(
  dirtyTabIds: ReadonlySet<string> = new Set(),
  describeLeave?: (tabIds: string[]) => LeaveProtection,
  positionOf: PositionOf = () => TOP_POSITION,
  /** Resolves to true once these tabs have no unsaved changes. Null when their drafts wait for the GM. */
  settleDrafts?: (tabIds: string[]) => Promise<boolean> | null,
) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const isActive = location.pathname === "/notes";
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const urlPath = isActive ? searchParams.get("note") || null : null;
  const urlFragment = urlPath === null ? undefined : readPassageHash(location.hash);
  const urlAddress = addressOf(urlPath, urlFragment);
  const [state, setState] = useState<NotesWorkspaceState>(() => createInitialWorkspace(urlPath, urlFragment));
  const [previous, setPrevious] = useState({ address: urlAddress, key: location.key, id: entryId(location), isActive });
  /** What each browser history entry showed, for Back and Forward; see `entryId`. */
  const [entries] = useState(() => new Map<string, NoteEntry>());
  // Actions in one event all start from the latest state, not the one this render saw.
  const latest = useRef(state);
  const latestUrl = useRef(urlAddress);
  /**
   * The state as it was given: at the start, by `takeState`, or by following a change of files made
   * elsewhere; or as it was last kept.
   * It differs from `latest` once the address changed it, and is null once the GM changed it here.
   */
  const given = useRef<NotesWorkspaceState | null>(state);
  const describeLeaveRef = useRef(describeLeave);
  useLayoutEffect(() => {
    describeLeaveRef.current = describeLeave;
  }, [describeLeave]);
  useLayoutEffect(() => {
    latest.current = state;
  }, [state]);
  // A workspace render can land before a URL change scheduled by React Router.
  useLayoutEffect(() => {
    latestUrl.current = urlAddress;
  }, [location, urlAddress]);

  const activePane = getActivePane(state);
  const activeTab = activePane.tabs.find(tab => tab.id === activePane.activeTabId);
  const activePath = activeTab?.path ?? null;

  // Back and Forward can focus a note already visible in another pane.
  // Otherwise an external address acts on the active pane and asks before replacing a draft.
  const pop = navigationType === "POP";
  const newEntry = location.key !== previous.key;
  const followed = !pop && newEntry && isFollowedLink(location.state);
  const entry = pop ? entries.get(entryId(location)) : undefined;
  const changed = urlAddress !== previous.address || followed || (pop && newEntry && entry !== undefined);
  // Our own writes already match the active tab.
  const external = isActive && urlPath !== null && changed
    && (followed || pop || urlAddress !== addressOf(activePath, activeTab?.arrival?.fragment));
  // The entry's own tab, wherever it is, goes back before another one showing the note.
  const owned = external && entryOwner(state, entry, urlPath) !== undefined;
  const alreadyOpen = findTabByPath(activePane, urlPath) !== undefined;
  const matchingPane = external && pop && !owned && !alreadyOpen
    ? state.panes.find(pane => pane.tabs.some(tab => tab.id === pane.activeTabId && tab.path === urlPath))
    : undefined;
  const hasDraft = (tab: NoteTab | undefined): tab is NoteTab => tab !== undefined && tab.path !== null && dirtyTabIds.has(tab.id);
  const heldPath = external && !owned && !alreadyOpen && !matchingPane && hasDraft(activeTab) ? urlPath : null;
  const seen = { address: urlAddress, key: location.key, id: entryId(location), isActive };

  // Tracked while away too (as null), so coming back to the address last seen is still a change.
  if (heldPath === null && (urlAddress !== previous.address || newEntry)) {
    setPrevious(seen);
    // The entry being left keeps the tab it showed and where that was read.
    if (newEntry && activeTab && (pop || external)) entries.set(previous.id, entryOf(activeTab, positionOf));
    if (matchingPane) {
      const shown = activatePane(state, matchingPane.id);
      // Only the address's passage moves to the focused tab, not its reader.
      setState(urlFragment === getActiveTab(shown)?.arrival?.fragment
        ? shown
        : followAddress(shown, matchingPane.id, urlPath!, urlFragment, { pop, entry, positionOf }));
    } else if (external) {
      const returning = !previous.isActive;
      setState(followAddress(state, activePane.id, urlPath, urlFragment, { pop, returning, entry, positionOf }));
    }
  }

  useEffect(() => {
    if (urlPath === null) return;
    const recheckReturnedNote = () => {
      // Back can return to the same rendered address before the intervening push reaches React.
      const { pathname, search, hash } = window.location;
      if (latestUrl.current !== urlAddress && pathname === location.pathname &&
        search === location.search && hash === location.hash) {
        latestUrl.current = urlAddress;
        setPrevious({ address: null, key: location.key, id: entryId(location), isActive });
      }
    };
    window.addEventListener("popstate", recheckReturnedNote);
    return () => window.removeEventListener("popstate", recheckReturnedNote);
  }, [isActive, location, urlAddress, urlPath]);

  const addressFor = (tab: NoteTab | undefined, params = searchParams) => {
    const fragment = tab?.arrival?.fragment;
    const search = withNote(params, tab?.path ?? null).toString();
    return { pathname: "/notes", search: search && "?" + search, hash: fragment ? passageHash(fragment) : "" };
  };

  /** Point the address at the active tab of `shown`, with its passage in the hash. */
  const writeAddress = useStableCallback((shown: NotesWorkspaceState, replace: boolean) => {
    const tab = getActiveTab(shown);
    const to = addressFor(tab);
    if (!replace) return void navigate(to);
    const noteEntry = Math.random().toString(36).slice(2);
    // Recorded now: a link followed in the same click pushes over this entry before it renders.
    if (tab) entries.set(noteEntry, entryOf(tab, positionOf));
    navigate(to, { replace, state: { noteEntry } });
  });

  /**
   * Adds a history entry with the same address for something shown over the page, named by `state`. Back
   * leaves it and finds the note at the passage it was read at.
   */
  const pushOver = useStableCallback((over: object) => {
    const tab = getActiveTab(latest.current);
    if (tab) entries.set(entryId(location), entryOf(tab, positionOf));
    navigate(addressFor(tab), { state: over });
  });

  // Back at /notes without a note in the address: restore the active tab's.
  useEffect(() => {
    if (isActive && urlPath === null && latestUrl.current === null && activePath !== null) {
      writeAddress(latest.current, true);
    }
  }, [isActive, urlPath, activePath, writeAddress]);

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

  type Leave = Pick<PendingLeave, "replacesActive" | "heldPath" | "onLeave" | "onStay">;
  /** The leave that waits for its drafts to be saved. */
  const settling = useRef<Leave | null>(null);
  /** Leaves the tabs once their drafts are saved, or asks. Only the last leave asked for counts. */
  const ask = useStableCallback((paneId: string, tabIds: string[], leave: Leave) => {
    const before = settling.current;
    settling.current = null;
    if (before && !(before.heldPath !== undefined && leave.heldPath !== undefined)) before.onStay?.();
    const saving = settleDrafts?.(tabIds) ?? null;
    if (!saving) return askNow(paneId, tabIds, leave);
    settling.current = leave;
    void saving.then(isSaved => {
      if (settling.current !== leave) return;
      settling.current = null;
      const pane = latest.current.panes.find(({ id }) => id === paneId);
      if (!pane || !tabIds.every(id => pane.tabs.some(tab => tab.id === id))) return;
      if (leave.replacesActive && pane.activeTabId !== tabIds[0]) return;
      if (!isSaved) askNow(paneId, tabIds, leave);
      // A followed address is no longer held without a draft, and is followed by itself.
      else if (leave.heldPath === undefined) leave.onLeave();
    });
  });

  /** Ask before leaving the tabs; a question already open is replaced, and the GM stays where that one asked. */
  const askNow = useStableCallback((paneId: string, tabIds: string[], leave: Leave) => {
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
    else writeAddress(latest.current, true);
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
  const heldFragment = heldPath === null ? undefined : urlFragment;
  /** Run when the GM agrees to leave, while the address is still the held one. */
  const leaveForHeld = useStableCallback((path: string, fragment: string | undefined) => {
    // The draft's entry is recorded before its tab goes, and the address is followed here only.
    if (activeTab) entries.set(previous.id, entryOf(activeTab, positionOf));
    setPrevious(seen);
    setState(current => followAddress(current, current.activePaneId, path, fragment, { pop, entry, positionOf }));
  });
  useEffect(() => {
    if (heldPath === null || heldTabId === null) return;
    // The address changed outside the app, so only an effect can ask about it.
    ask(heldPaneId, [heldTabId], {
      replacesActive: true,
      heldPath,
      onLeave: () => leaveForHeld(heldPath, heldFragment),
      onStay: returnToStay,
    });
  }, [ask, heldPath, heldFragment, heldPaneId, heldTabId, leaveForHeld, returnToStay, missedReturns]);

  /** Apply `update` to the latest state and point the address at the result's active note (a new history entry unless `replace`, as when a close picks the next note). `isGiven`: not by the GM. */
  const commit = (update: (current: NotesWorkspaceState) => NotesWorkspaceState, replace = false, isGiven = false) => {
    const current = latest.current;
    const next = update(current);
    if (next === current) return;
    if (!isGiven) given.current = null;
    else if (given.current === current) given.current = next;
    const left = getActiveTab(current);
    latest.current = next;
    setState(next);
    const address = addressOfActive(next);
    if (isActive && address !== latestUrl.current) {
      latestUrl.current = address;
      if (left && !replace) entries.set(entryId(location), entryOf(left, positionOf));
      writeAddress(next, replace);
    }
  };

  /**
   * Open a note in a pane (the active one by default). `replace-active` is the plain click, which
   * asks first when it would replace a draft. `onOpen` runs once the note is that pane's active tab.
   */
  const openNote = (path: string, mode: OpenMode = "replace-active", { paneId, toIndex, onOpen, fragment }: OpenNoteOptions = {}) => {
    const current = latest.current;
    const pane = current.panes.find(p => p.id === (paneId ?? current.activePaneId));
    if (!pane) return;
    const open = () => {
      commit(s => openNoteInPane(s, pane.id, path, mode, toIndex, {
        positionOf,
        arrival: fragment === undefined ? undefined : { fragment },
      }));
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
    const place = tab?.[direction].at(-1);
    if (!tab || !place) return;
    const step = () => commit(s => stepNoteHistory(s, paneId, direction, positionOf), true);
    // A step within the note leaves no draft behind.
    if (hasDraft(tab) && place.path !== tab.path) ask(paneId, [tab.id], { replacesActive: true, onLeave: step });
    else step();
  };

  const closeNoteTab = (paneId: string, tabId: string) => {
    const tab = latest.current.panes.find(pane => pane.id === paneId)?.tabs.find(tab => tab.id === tabId);
    const close = () => commit(s => closeTab(s, paneId, tabId), true);
    if (hasDraft(tab)) ask(paneId, [tab.id], { replacesActive: false, onLeave: close });
    else close();
  };

  /** Closes several tabs with one question about all their drafts. */
  const closeNoteTabs = (paneId: string, tabIds: readonly string[]) => {
    const drafts = latest.current.panes.find(pane => pane.id === paneId)?.tabs.filter(tab => tabIds.includes(tab.id) && hasDraft(tab)) ?? [];
    const close = () => commit(s => tabIds.reduce((state, tabId) => closeTab(state, paneId, tabId), s), true);
    if (drafts.length > 0) ask(paneId, drafts.map(tab => tab.id), { replacesActive: false, onLeave: close });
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

  /** Follows files that got another path, in the address too. The tabs in `keep` hold a draft of the old one. `byGm`: moved here. */
  const followRenames = useStableCallback((rename: (path: string) => string, keep: ReadonlySet<string>, byGm: boolean) =>
    commit(s => renamePaths(s, rename, keep), true, !byGm));

  /** Closes notes that are gone, without asking: the tabs in `keep` hold a draft and stay. */
  const closeGone = useStableCallback((isGone: (path: string) => boolean, keep: ReadonlySet<string>, byGm: boolean) =>
    commit(s => closePaths(s, isGone, keep), true, !byGm));

  /** Shows a workspace kept from before. The address follows it with one replacement. */
  const takeState = useStableCallback((next: NotesWorkspaceState) => {
    given.current = latest.current;
    commit(() => next, true, true);
  });

  /** Whether all there is came from the address, so that a kept workspace may take its place. */
  const isUntouched = useStableCallback(() => {
    const [first, ...others] = latest.current.panes;
    return given.current !== null && others.length === 0 && first!.tabs.length <= 1
      && first!.tabs.every(tab => tab.back.length === 0 && tab.forward.length === 0)
      && heldPath === null && pendingRef.current === null && settling.current === null;
  });

  /** Whether the GM changed anything since the state was given or kept. */
  const hasChanged = useStableCallback(() => given.current !== latest.current);
  /** `kept` is stored, so that following another window's change does not store this layout over that one's. */
  const markKept = useStableCallback((kept: NotesWorkspaceState) => { given.current = kept; });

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
    /** What the address names now, whether or not the workspace shows it yet. */
    address: { path: urlPath, fragment: urlFragment },
    pushOver,
    takeState,
    /** Home has no Notes address to update. Select first so activation sees an already matching tab. */
    resumeFromHome(next: NotesWorkspaceState) {
      commit(() => next);
      navigate(addressFor(getActiveTab(next), new URLSearchParams()));
    },
    isUntouched,
    hasChanged,
    markKept,
    openNote,
    navigateNoteHistory,
    openBlankTab: (paneId?: string) => commit(s => openBlankTab(s, paneId ?? s.activePaneId)),
    /** Shows a passage beside `paneId`; returns the tab that shows it. */
    openBeside: (paneId: string, path: string, fragment: string | undefined) => {
      let shown: string | undefined;
      commit(s => {
        const next = openNoteBeside(s, paneId, path, fragment, positionOf);
        shown = getActiveTab(next)?.id;
        return next;
      });
      return shown;
    },
    splitWithNote: (targetPaneId: string, side: SplitSide, path: string) =>
      commit(s => splitPaneWithNote(s, targetPaneId, side, path)),
    activatePane: (paneId: string) => commit(s => activatePane(s, paneId), true),
    /** Select a tab; `replace` keeps keyboard scrubbing through tabs to one history entry. */
    activateTab: (paneId: string, tabId: string, replace = false) => commit(s => activateTab(s, paneId, tabId), replace),
    closeTab: closeNoteTab,
    closeTabs: closeNoteTabs,
    closePane: closeNotePane,
    renamePaths: followRenames,
    closePaths: closeGone,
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

