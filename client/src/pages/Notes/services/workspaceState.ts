/** Pure model of the Notes workspace: panes side by side, each holding tabs of notes. */

/** Where the reader of a note was, by source lines so that another pane width finds it again. */
export interface ReaderPosition {
  scrollTop: number;
  /** The first block in view: its source lines, its place below the view's top and how far into it the top was. */
  passage: { line: number; end: number; offset: number; into: number } | null;
}

/**
 * Where a navigation put a tab: the passage its link names, or the position to go back to, which
 * wins. A new object for each navigation, so the view carries each one out once.
 */
export interface NoteArrival {
  fragment?: string;
  position?: ReaderPosition;
}

/** A place in a tab's history. */
export interface NotePlace {
  path: string;
  fragment?: string;
  position: ReaderPosition;
}

/** Reads where a tab's reader is, for the place a navigation leaves. Undefined while it has shown nothing yet. */
export type PositionOf = (tabId: string) => ReaderPosition | undefined;

export const TOP_POSITION: ReaderPosition = { scrollTop: 0, passage: null };

/** Router state of a link followed in a note, which tells a second click on it from an unrelated render. */
export const NOTE_LINK_STATE = { noteLink: true };

/** What a browser history entry showed when it was left. */
export interface NoteEntry {
  /** The tab, followed through the notes that replace one another in it; see `slotOf`. */
  slot: string;
  /** How many steps Back the tab had, which places the entry in its history. */
  depth: number;
  position: ReaderPosition;
}

export interface NoteTab {
  id: string;
  /** The first of the ids this tab has had, set once another note has taken one. */
  slot?: string;
  path: string | null;
  arrival?: NoteArrival;
  back: readonly NotePlace[];
  forward: readonly NotePlace[];
}

export const slotOf = (tab: NoteTab) => tab.slot ?? tab.id;

/** Where the reader of `tab` is, or is about to go when it has shown nothing yet. */
export const placeInTab = (tab: NoteTab, positionOf: PositionOf): ReaderPosition =>
  positionOf(tab.id) ?? tab.arrival?.position ?? TOP_POSITION;

export const entryOf = (tab: NoteTab, positionOf: PositionOf): NoteEntry =>
  ({ slot: slotOf(tab), depth: tab.back.length, position: placeInTab(tab, positionOf) });

export interface NotePane {
  id: string;
  tabs: NoteTab[];
  activeTabId: string | null;
}

export interface NotesWorkspaceState {
  panes: NotePane[];
  activePaneId: string;
  /** Source of new pane and tab ids, so every transition stays pure. */
  nextId: number;
}

export const MAX_NOTE_PANES = 3;
/** Screens too narrow for panes side by side, where none can be split. */
export const NARROW_PANES_QUERY = "(max-width: 768px)";

export type OpenMode = "replace-active" | "new-tab";
export type SplitSide = "left" | "right";
export type NoteHistoryDirection = "back" | "forward";

const newTab = (id: string, path: string | null, arrival?: NoteArrival): NoteTab =>
  ({ id, path, ...(arrival && { arrival }), back: [], forward: [] });

const placeOf = (tab: NoteTab, path: string, positionOf: PositionOf): NotePlace =>
  ({ path, fragment: tab.arrival?.fragment, position: placeInTab(tab, positionOf) });

const atTop: PositionOf = () => TOP_POSITION;

/** `firstId` is the `nextId` of a workspace this one follows, so that no id is used twice. */
export function createInitialWorkspace(initialPath: string | null, fragment?: string, firstId = 1): NotesWorkspaceState {
  const paneId = `pane-${firstId}`;
  const tabs = initialPath === null ? [] : [newTab(`tab-${firstId + 1}`, initialPath, fragment ? { fragment } : undefined)];
  return {
    panes: [{ id: paneId, tabs, activeTabId: tabs[0]?.id ?? null }],
    activePaneId: paneId,
    nextId: firstId + 2,
  };
}

const findPane = (state: NotesWorkspaceState, paneId: string) =>
  state.panes.find(pane => pane.id === paneId);

const mapPane = (
  state: NotesWorkspaceState,
  paneId: string,
  update: (pane: NotePane) => NotePane,
): NotePane[] => state.panes.map(pane => (pane.id === paneId ? update(pane) : pane));

export function getActivePane(state: NotesWorkspaceState): NotePane {
  return findPane(state, state.activePaneId) ?? state.panes[0]!;
}

export function getActiveNotePath(state: NotesWorkspaceState): string | null {
  const pane = getActivePane(state);
  return pane.tabs.find(tab => tab.id === pane.activeTabId)?.path ?? null;
}

export function getActiveTab(state: NotesWorkspaceState): NoteTab | undefined {
  const pane = getActivePane(state);
  return pane.tabs.find(tab => tab.id === pane.activeTabId);
}

/**
 * Puts tab `tabId` at `arrival`. With `positionOf` the place it leaves becomes a step Back, as a
 * jump within the note does.
 */
export function showPassage(
  state: NotesWorkspaceState,
  paneId: string,
  tabId: string,
  arrival: NoteArrival,
  positionOf?: PositionOf,
): NotesWorkspaceState {
  const pane = findPane(state, paneId);
  if (!pane?.tabs.some(tab => tab.id === tabId)) return state;
  return {
    ...state,
    panes: mapPane(state, paneId, p => ({
      ...p,
      tabs: p.tabs.map(tab => tab.id !== tabId || tab.path === null ? tab : {
        ...tab,
        arrival,
        ...(positionOf && { back: [...tab.back, placeOf(tab, tab.path, positionOf)], forward: [] }),
      }),
    })),
  };
}

/** The tab of `slot` and its pane, unless it has been closed. */
export function findSlot(state: NotesWorkspaceState, slot: string): { pane: NotePane; tab: NoteTab } | undefined {
  for (const pane of state.panes) {
    const tab = pane.tabs.find(tab => slotOf(tab) === slot);
    if (tab) return { pane, tab };
  }
  return undefined;
}

/** The pane's tab that shows `path`, if any. */
export const findTabByPath = (pane: NotePane, path: string | null) => {
  if (path === null) return undefined;
  // History can return to a note now open in a sibling tab.
  return pane.tabs.find(tab => tab.id === pane.activeTabId && tab.path === path)
    ?? pane.tabs.find(tab => tab.path === path);
};

/** The pane that stays when `index` is removed from `panes`: the one before it, else the one after. */
const neighbourPaneId = (panes: NotePane[], index: number) => (panes[index - 1] ?? panes[index + 1])?.id;

export function activatePane(state: NotesWorkspaceState, paneId: string): NotesWorkspaceState {
  if (!findPane(state, paneId) || state.activePaneId === paneId) return state;
  return { ...state, activePaneId: paneId };
}

export function activateTab(state: NotesWorkspaceState, paneId: string, tabId: string): NotesWorkspaceState {
  const pane = findPane(state, paneId);
  if (!pane?.tabs.some(tab => tab.id === tabId)) return state;
  if (state.activePaneId === paneId && pane.activeTabId === tabId) return state;
  return {
    ...state,
    activePaneId: paneId,
    panes: mapPane(state, paneId, p => ({ ...p, activeTabId: tabId })),
  };
}

export function openNoteInPane(
  state: NotesWorkspaceState,
  paneId: string,
  path: string,
  mode: OpenMode,
  toIndex?: number,
  { arrival, positionOf = atTop }: { arrival?: NoteArrival; positionOf?: PositionOf } = {},
): NotesWorkspaceState {
  const pane = findPane(state, paneId);
  if (!pane) return state;
  const existing = findTabByPath(pane, path);
  if (existing) {
    const shown = activateTab(state, paneId, existing.id);
    if (arrival) {
      // Repeat the jump, but only a different passage adds a step Back.
      const repeated = existing.arrival?.fragment === arrival.fragment;
      return showPassage(shown, paneId, existing.id, arrival, repeated ? undefined : positionOf);
    }
    // A note opened by name has no passage in its address.
    return existing.arrival?.fragment === undefined ? shown : showPassage(shown, paneId, existing.id, {});
  }

  const replaced = mode === "replace-active" ? pane.tabs.find(tab => tab.id === pane.activeTabId) : undefined;
  // Filling a blank keeps its id. Replacing a note gets a fresh editor.
  const fillsBlank = replaced?.path === null;
  const tab = newTab(fillsBlank ? replaced.id : `tab-${state.nextId}`, path, arrival);
  if (replaced && replaced.path !== null) {
    tab.slot = slotOf(replaced);
    tab.back = [...replaced.back, placeOf(replaced, replaced.path, positionOf)];
  }
  const index = clamp(toIndex ?? pane.tabs.length, 0, pane.tabs.length);
  const tabs = replaced
    ? pane.tabs.map(t => (t.id === replaced.id ? tab : t))
    : [...pane.tabs.slice(0, index), tab, ...pane.tabs.slice(index)];
  return {
    ...state,
    activePaneId: paneId,
    nextId: fillsBlank ? state.nextId : state.nextId + 1,
    panes: mapPane(state, paneId, p => ({ ...p, tabs, activeTabId: tab.id })),
  };
}

export function stepNoteHistory(
  state: NotesWorkspaceState,
  paneId: string,
  direction: NoteHistoryDirection,
  positionOf: PositionOf = atTop,
  /** A position known for this step, such as the browser's own entry, in place of the recorded one. */
  position?: ReaderPosition,
): NotesWorkspaceState {
  const pane = findPane(state, paneId);
  const current = pane?.tabs.find(tab => tab.id === pane.activeTabId);
  const place = current?.[direction].at(-1);
  if (!pane || !current || current.path === null || !place) return state;
  const { path, fragment } = place;
  const sameNote = path === current.path;

  const opposite = direction === "back" ? "forward" : "back";
  // Keep the tab's history and position, but give another note its own editor session. A step
  // within one note keeps the tab, its editor and its draft.
  const tab: NoteTab = {
    ...current,
    id: sameNote ? current.id : `tab-${state.nextId}`,
    ...(!sameNote && { slot: slotOf(current) }),
    path,
    arrival: { fragment, position: position ?? place.position },
    [direction]: current[direction].slice(0, -1),
    [opposite]: [...current[opposite], placeOf(current, current.path, positionOf)],
  };
  return {
    ...state,
    activePaneId: paneId,
    nextId: sameNote ? state.nextId : state.nextId + 1,
    panes: mapPane(state, paneId, p => ({
      ...p,
      tabs: p.tabs.map(t => t.id === current.id ? tab : t),
      activeTabId: tab.id,
    })),
  };
}

export function openBlankTab(state: NotesWorkspaceState, paneId: string): NotesWorkspaceState {
  if (!findPane(state, paneId)) return state;

  const tab = newTab(`tab-${state.nextId}`, null);
  return {
    ...state,
    activePaneId: paneId,
    nextId: state.nextId + 1,
    panes: mapPane(state, paneId, p => ({ ...p, tabs: [...p.tabs, tab], activeTabId: tab.id })),
  };
}

function insertPane(state: NotesWorkspaceState, targetPaneId: string, side: SplitSide, pane: NotePane) {
  const at = state.panes.findIndex(p => p.id === targetPaneId);
  const index = side === "left" ? at : at + 1;
  return [...state.panes.slice(0, index), pane, ...state.panes.slice(index)];
}

export function splitPaneWithNote(
  state: NotesWorkspaceState,
  targetPaneId: string,
  side: SplitSide,
  path: string,
): NotesWorkspaceState {
  if (!findPane(state, targetPaneId)) return state;
  if (state.panes.length >= MAX_NOTE_PANES) return openNoteInPane(state, targetPaneId, path, "new-tab");
  const tab = newTab(`tab-${state.nextId}`, path);
  const pane: NotePane = { id: `pane-${state.nextId + 1}`, tabs: [tab], activeTabId: tab.id };
  return {
    panes: insertPane(state, targetPaneId, side, pane),
    activePaneId: pane.id,
    nextId: state.nextId + 2,
  };
}

/**
 * Shows a note in the pane beside `paneId`: the one to its right, else to its left, in a new tab
 * unless a tab there shows the note already; a single pane is split. No tab is replaced.
 */
export function openNoteBeside(
  state: NotesWorkspaceState,
  paneId: string,
  path: string,
  fragment: string | undefined,
  positionOf: PositionOf = atTop,
): NotesWorkspaceState {
  const at = state.panes.findIndex(pane => pane.id === paneId);
  if (at < 0) return state;
  const beside = state.panes[at + 1] ?? state.panes[at - 1];
  const arrival = fragment === undefined ? undefined : { fragment };
  if (beside) return openNoteInPane(state, beside.id, path, "new-tab", undefined, { arrival, positionOf });
  const opened = splitPaneWithNote(state, paneId, "right", path);
  const tab = getActiveTab(opened);
  return tab && arrival ? showPassage(opened, opened.activePaneId, tab.id, arrival) : opened;
}

/** Drop the pane at `paneId`; the active pane moves to a neighbour only if it was the one removed. */
function withoutPane(state: NotesWorkspaceState, paneId: string): NotesWorkspaceState {
  const index = state.panes.findIndex(p => p.id === paneId);
  const panes = state.panes.filter(p => p.id !== paneId);
  const activePaneId =
    state.activePaneId === paneId ? (neighbourPaneId(state.panes, index) ?? panes[0]!.id) : state.activePaneId;
  return { ...state, panes, activePaneId };
}

export function closeTab(state: NotesWorkspaceState, paneId: string, tabId: string): NotesWorkspaceState {
  const pane = findPane(state, paneId);
  const index = pane?.tabs.findIndex(tab => tab.id === tabId) ?? -1;
  if (!pane || index < 0) return state;

  const tabs = pane.tabs.filter(tab => tab.id !== tabId);
  if (tabs.length === 0 && state.panes.length > 1) return withoutPane(state, paneId);

  const activeTabId =
    pane.activeTabId === tabId ? (tabs[index] ?? tabs[index - 1])?.id ?? null : pane.activeTabId;
  return { ...state, panes: mapPane(state, paneId, p => ({ ...p, tabs, activeTabId })) };
}

export function closePane(state: NotesWorkspaceState, paneId: string): NotesWorkspaceState {
  if (!findPane(state, paneId)) return state;
  if (state.panes.length > 1) return withoutPane(state, paneId);
  return { ...state, panes: mapPane(state, paneId, p => ({ ...p, tabs: [], activeTabId: null })) };
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export function reorderTab(
  state: NotesWorkspaceState,
  paneId: string,
  fromIndex: number,
  toIndex: number,
): NotesWorkspaceState {
  const pane = findPane(state, paneId);
  if (!pane || fromIndex < 0 || fromIndex >= pane.tabs.length) return state;
  const to = clamp(toIndex, 0, pane.tabs.length - 1);
  if (to === fromIndex) return state;
  const tabs = [...pane.tabs];
  const [moved] = tabs.splice(fromIndex, 1);
  tabs.splice(to, 0, moved!);
  return { ...state, panes: mapPane(state, paneId, p => ({ ...p, tabs })) };
}

/**
 * Move an existing tab, keeping its id so a mounted editor and its draft survive the move.
 * With `splitSide` the tab opens in a new pane beside `toPaneId` (when there is room).
 * A target pane that already shows the same note keeps its tab: that tab is activated and nothing moves.
 */
export function moveTabToPane(
  state: NotesWorkspaceState,
  fromPaneId: string,
  tabId: string,
  toPaneId: string,
  toIndex?: number,
  splitSide?: SplitSide,
): NotesWorkspaceState {
  const from = findPane(state, fromPaneId);
  const target = findPane(state, toPaneId);
  const tab = from?.tabs.find(t => t.id === tabId);
  if (!from || !target || !tab) return state;

  const splits = splitSide !== undefined && state.panes.length < MAX_NOTE_PANES;
  if (fromPaneId === toPaneId) {
    if (!splits) {
      if (toIndex === undefined) return state;
      const next = reorderTab(state, fromPaneId, from.tabs.indexOf(tab), toIndex);
      return activateTab(next, fromPaneId, tabId);
    }
    // Splitting a pane off its only tab would just rename the pane.
    if (from.tabs.length === 1) return state;
  } else if (!splits) {
    const duplicate = findTabByPath(target, tab.path);
    if (duplicate) return activateTab(state, toPaneId, duplicate.id);
  }

  const remaining = from.tabs.filter(t => t.id !== tabId);
  const fromIndex = from.tabs.indexOf(tab);
  const fromActive =
    from.activeTabId === tabId ? ((remaining[fromIndex] ?? remaining[fromIndex - 1])?.id ?? null) : from.activeTabId;
  const detached: NotesWorkspaceState = {
    ...state,
    panes: mapPane(state, fromPaneId, p => ({ ...p, tabs: remaining, activeTabId: fromActive })),
  };

  let next: NotesWorkspaceState;
  let destinationId: string;
  if (splits) {
    const pane: NotePane = { id: `pane-${state.nextId}`, tabs: [tab], activeTabId: tab.id };
    next = { ...detached, panes: insertPane(detached, toPaneId, splitSide, pane), nextId: state.nextId + 1 };
    destinationId = pane.id;
  } else {
    const current = findPane(detached, toPaneId)!;
    const index = clamp(toIndex ?? current.tabs.length, 0, current.tabs.length);
    const tabs = [...current.tabs.slice(0, index), tab, ...current.tabs.slice(index)];
    next = { ...detached, panes: mapPane(detached, toPaneId, p => ({ ...p, tabs, activeTabId: tab.id })) };
    destinationId = toPaneId;
  }

  if (remaining.length === 0) next = withoutPane(next, fromPaneId);
  return { ...next, activePaneId: destinationId };
}

/**
 * Every place that names a note gets the path `rename` gives it: tabs and their histories. A tab in
 * `keep` stays as it is, because its draft belongs to the old path.
 */
export function renamePaths(
  state: NotesWorkspaceState,
  rename: (path: string) => string,
  keep: ReadonlySet<string> = new Set(),
): NotesWorkspaceState {
  let changed = false;
  const renamed = (path: string) => {
    const next = rename(path);
    if (next !== path) changed = true;
    return next;
  };
  const places = (list: readonly NotePlace[]) => list.map(place => ({ ...place, path: renamed(place.path) }));
  const panes = state.panes.map(pane => ({
    ...pane,
    tabs: pane.tabs.map(tab => ({
      ...tab,
      path: tab.path === null || keep.has(tab.id) ? tab.path : renamed(tab.path),
      back: places(tab.back),
      forward: places(tab.forward),
    })),
  }));
  return changed ? { ...state, panes } : state;
}

/** Closes the tabs of notes that are gone and takes those notes out of every tab's history. The tabs in `keep` hold a draft. */
export function closePaths(
  state: NotesWorkspaceState,
  isGone: (path: string) => boolean,
  keep: ReadonlySet<string>,
): NotesWorkspaceState {
  const isKept = (place: NotePlace) => !isGone(place.path);
  let next = state;
  if (state.panes.some(pane => pane.tabs.some(tab => !tab.back.every(isKept) || !tab.forward.every(isKept)))) {
    next = {
      ...state,
      panes: state.panes.map(pane => ({
        ...pane,
        tabs: pane.tabs.map(tab => ({ ...tab, back: tab.back.filter(isKept), forward: tab.forward.filter(isKept) })),
      })),
    };
  }
  for (const pane of next.panes) {
    for (const tab of pane.tabs) {
      if (tab.path !== null && !keep.has(tab.id) && isGone(tab.path)) next = closeTab(next, pane.id, tab.id);
    }
  }
  return next;
}
