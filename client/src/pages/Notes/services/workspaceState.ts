/** Pure model of the Notes workspace: panes side by side, each holding tabs of notes. */

export interface NoteTab {
  id: string;
  path: string | null;
  back: readonly string[];
  forward: readonly string[];
}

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

export type OpenMode = "replace-active" | "new-tab";
export type SplitSide = "left" | "right";
export type NoteHistoryDirection = "back" | "forward";

const newTab = (id: string, path: string | null): NoteTab => ({ id, path, back: [], forward: [] });

export function createInitialWorkspace(initialPath: string | null): NotesWorkspaceState {
  const tabs = initialPath === null ? [] : [newTab("tab-2", initialPath)];
  return {
    panes: [{ id: "pane-1", tabs, activeTabId: tabs[0]?.id ?? null }],
    activePaneId: "pane-1",
    nextId: 3,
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
): NotesWorkspaceState {
  const pane = findPane(state, paneId);
  if (!pane) return state;
  const existing = findTabByPath(pane, path);
  if (existing) return activateTab(state, paneId, existing.id);

  const replaced = mode === "replace-active" ? pane.tabs.find(tab => tab.id === pane.activeTabId) : undefined;
  // Filling a blank keeps its id. Replacing a note gets a fresh editor.
  const fillsBlank = replaced?.path === null;
  const tab = newTab(fillsBlank ? replaced.id : `tab-${state.nextId}`, path);
  if (replaced && replaced.path !== null) tab.back = [...replaced.back, replaced.path];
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
): NotesWorkspaceState {
  const pane = findPane(state, paneId);
  const current = pane?.tabs.find(tab => tab.id === pane.activeTabId);
  const path = current?.[direction].at(-1);
  if (!pane || !current || current.path === null || path === undefined) return state;

  const opposite = direction === "back" ? "forward" : "back";
  // Keep the tab's history and position, but give the destination its own editor session.
  const tab = {
    ...current,
    id: `tab-${state.nextId}`,
    path,
    [direction]: current[direction].slice(0, -1),
    [opposite]: [...current[opposite], current.path],
  };
  return {
    ...state,
    activePaneId: paneId,
    nextId: state.nextId + 1,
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
