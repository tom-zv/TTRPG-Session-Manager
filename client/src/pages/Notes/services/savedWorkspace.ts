/** The Notes workspace as this browser keeps it for one account and vault, to open it again after a reload. */

import { validateNotePath } from "shared/domain/notes/vaultPath.js";
import type { DraftRecoveryScope, StorageLike } from "./draftRecovery.js";
import {
  activateTab,
  findTabByPath,
  getActivePane,
  MAX_NOTE_PANES,
  openNoteInPane,
  placeInTab,
  showPassage,
  TOP_POSITION,
  type NotePane,
  type NotePlace,
  type NotesWorkspaceState,
  type NoteTab,
  type PositionOf,
  type ReaderPosition,
} from "./workspaceState.js";

export const MAX_SAVED_TABS = 40;
export const MAX_SAVED_PLACES = 20;
export const MAX_SAVED_RECENT = 6;

const KEY_PREFIX = "ttrpg:notes:workspace:v1:";
/** The list of recent notes from before it belonged to an account and vault. */
const OLD_RECENT_KEY = "ttrpg:notes:recent";

export interface SavedTab {
  path: string | null;
  fragment?: string;
  position: ReaderPosition;
  back: NotePlace[];
  forward: NotePlace[];
}

export interface SavedPane {
  /** Percentage of the pane group, or null when none was measured. */
  width: number | null;
  activeTab: number;
  tabs: SavedTab[];
}

export interface WorkspaceRecord {
  version: 1;
  panes: SavedPane[];
  activePane: number;
  recent: string[];
}

export interface WorkspaceExtras {
  /** Pane id to percentage, as the pane group reports its layout. */
  widths: Readonly<Record<string, number>>;
  recent: readonly string[];
  /** Undefined for a tab whose reader has not shown it, which keeps the position it arrived with. */
  positionOf: PositionOf;
}

export interface RestoreContext {
  notePaths: ReadonlySet<string>;
  /** False when the list is cut short, so a note that is not in it may still exist. */
  isComplete: boolean;
  address: { path: string | null; fragment?: string };
  /** From `currentPathOf`, for notes moved since the record was written. */
  rename?: ((path: string) => string) | null;
  /** The workspace's `nextId`, so that no restored pane or tab takes an id already used. */
  nextId: number;
}

export interface RestoredWorkspace {
  /** Null when the record holds no panes. */
  state: NotesWorkspaceState | null;
  /** By restored pane id, or null when not every pane has a width. */
  widths: Record<string, number> | null;
  recent: string[];
}

/** Keeps `MAX_SAVED_TABS`, never dropping the active tab of a pane. */
function limitTabs(panes: SavedPane[]): SavedPane[] {
  let spare = MAX_SAVED_TABS - panes.length;
  return panes.map(pane => {
    const tabs = pane.tabs.filter((_, index) => index === pane.activeTab || spare-- > 0);
    return { ...pane, tabs, activeTab: Math.max(0, tabs.indexOf(pane.tabs[pane.activeTab]!)) };
  });
}

export function toRecord(state: NotesWorkspaceState, { widths, recent, positionOf }: WorkspaceExtras): WorkspaceRecord {
  const savedTab = (tab: NoteTab): SavedTab => ({
    path: tab.path,
    ...(tab.arrival?.fragment !== undefined && { fragment: tab.arrival.fragment }),
    position: placeInTab(tab, positionOf),
    back: tab.back.slice(-MAX_SAVED_PLACES),
    forward: tab.forward.slice(-MAX_SAVED_PLACES),
  });
  return {
    version: 1,
    panes: limitTabs(state.panes.map(pane => ({
      width: widths[pane.id] ?? null,
      activeTab: Math.max(0, pane.tabs.findIndex(tab => tab.id === pane.activeTabId)),
      tabs: pane.tabs.map(savedTab),
    }))),
    activePane: Math.max(0, state.panes.findIndex(pane => pane.id === state.activePaneId)),
    recent: recent.slice(0, MAX_SAVED_RECENT),
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const isNotePath = (value: unknown): value is string => validateNotePath(value) === null;

const readIndex = (value: unknown, length: number) =>
  isNumber(value) && Number.isInteger(value) && value >= 0 && value < length ? value : 0;

const readFragment = (value: unknown) => (typeof value === "string" && value !== "" ? { fragment: value } : {});

function readPosition(value: unknown): ReaderPosition {
  if (!isObject(value) || !isNumber(value.scrollTop)) return TOP_POSITION;
  const { scrollTop, passage } = value;
  if (!isObject(passage)) return { scrollTop, passage: null };
  const { line, end, offset, into } = passage;
  return {
    scrollTop,
    passage: isNumber(line) && isNumber(end) && isNumber(offset) && isNumber(into) ? { line, end, offset, into } : null,
  };
}

const readPlaces = (value: unknown): NotePlace[] =>
  listOf(value)
    .flatMap(place => isObject(place) && isNotePath(place.path)
      ? [{ path: place.path, ...readFragment(place.fragment), position: readPosition(place.position) }]
      : [])
    .slice(-MAX_SAVED_PLACES);

function readTab(value: unknown): SavedTab | null {
  if (!isObject(value) || !(value.path === null || isNotePath(value.path))) return null;
  return {
    path: value.path,
    ...readFragment(value.fragment),
    position: readPosition(value.position),
    back: readPlaces(value.back),
    forward: readPlaces(value.forward),
  };
}

function readPane(value: unknown): SavedPane {
  const pane = isObject(value) ? value : {};
  const saved = listOf(pane.tabs);
  const read = saved.map(readTab);
  const tabs = read.filter(tab => tab !== null);
  const active = read[readIndex(pane.activeTab, read.length)];
  return {
    width: isNumber(pane.width) && pane.width > 0 && pane.width <= 100 ? pane.width : null,
    // By the tab and not its number, which a dropped tab before it would shift.
    activeTab: active ? tabs.indexOf(active) : 0,
    tabs,
  };
}

const readRecent = (value: unknown): string[] =>
  [...new Set(listOf(value).filter(isNotePath))].slice(0, MAX_SAVED_RECENT);

/** The record in `value` with everything unreadable left out, or null when it is not a record at all. */
export function fromRecord(value: unknown): WorkspaceRecord | null {
  if (!isObject(value) || value.version !== 1) return null;
  const panes = limitTabs(listOf(value.panes).slice(0, MAX_NOTE_PANES).map(readPane));
  return {
    version: 1,
    panes,
    activePane: readIndex(value.activePane, panes.length),
    recent: readRecent(value.recent),
  };
}

const storageKey = ({ accountId, vaultId }: DraftRecoveryScope) =>
  `${KEY_PREFIX}${encodeURIComponent(accountId)}:${encodeURIComponent(vaultId)}`;

const browserStorage = (): StorageLike => window.localStorage;

export function loadWorkspace(scope: DraftRecoveryScope, getStorage = browserStorage): WorkspaceRecord | null {
  try {
    const stored = getStorage().getItem(storageKey(scope));
    return stored === null ? null : fromRecord(JSON.parse(stored));
  } catch {
    return null;
  }
}

/** False when the browser refused, which the GM is not told about. */
export function saveWorkspace(scope: DraftRecoveryScope, record: WorkspaceRecord, getStorage = browserStorage): boolean {
  try {
    getStorage().setItem(storageKey(scope), JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

/**
 * Moves the old browser-wide recents into the record of `scope`, unless it has its own. The old list
 * is removed only once stored, so it is taken over once and by one account and vault.
 */
export function takeOverOldRecents(scope: DraftRecoveryScope, getStorage = browserStorage): string[] | undefined {
  try {
    const storage = getStorage();
    const old = storage.getItem(OLD_RECENT_KEY);
    if (old === null) return;
    const record = loadWorkspace(scope, getStorage) ?? { version: 1, panes: [], activePane: 0, recent: [] };
    if (record.recent.length > 0) return;
    const recent = readRecent(JSON.parse(old));
    if (!saveWorkspace(scope, { ...record, recent }, getStorage)) return;
    storage.removeItem(OLD_RECENT_KEY);
    return recent;
  } catch {
    // Refused storage or a damaged old list: there is nothing to take over.
  }
}

/** The record as a workspace for the notes there are now, with the note the address names shown. */
export function restoreWorkspace(
  record: WorkspaceRecord,
  { notePaths, isComplete, address, rename, nextId }: RestoreContext,
): RestoredWorkspace {
  const current = (path: string) => rename?.(path) ?? path;
  const exists = (path: string) => !isComplete || notePaths.has(path);
  const places = (saved: NotePlace[]) =>
    saved.map(place => ({ ...place, path: current(place.path) })).filter(place => exists(place.path));
  const recent = [...new Set(record.recent.map(current))].filter(exists);
  if (record.panes.length === 0) return { state: null, widths: null, recent };

  let id = nextId;
  const restoredTab = ({ path, fragment, position, back, forward }: SavedTab): NoteTab => {
    const tabId = `tab-${id++}`;
    if (path === null) return { id: tabId, path, back: places(back), forward: places(forward) };
    // A reader that never got to the passage of its link was saved at the top: the passage says more.
    const unread = fragment !== undefined && position.passage === null && position.scrollTop === 0;
    return {
      id: tabId,
      path: current(path),
      arrival: { ...(fragment !== undefined && { fragment }), ...(!unread && { position }) },
      back: places(back),
      forward: places(forward),
    };
  };

  const restored = record.panes.map(saved => {
    const kept = (tab: SavedTab) => tab.path === null || exists(current(tab.path));
    const tabs = saved.tabs.filter(kept).map(restoredTab);
    // The active tab, else the one that took its place, else the one before it.
    const at = Math.min(saved.tabs.slice(0, saved.activeTab).filter(kept).length, tabs.length - 1);
    const pane: NotePane = { id: `pane-${id++}`, tabs, activeTabId: tabs[at]?.id ?? null };
    return { pane, width: saved.width };
  });
  let shown = restored.filter(({ pane }) => pane.tabs.length > 0);
  if (shown.length === 0) {
    const tab: NoteTab = { id: `tab-${id++}`, path: null, back: [], forward: [] };
    const { pane, width } = restored[record.activePane]!;
    shown = [{ pane: { ...pane, tabs: [tab], activeTabId: tab.id }, width }];
  }

  // The active pane, else the nearest one left before it, else the first.
  const before = restored.slice(0, record.activePane + 1).filter(entry => shown.includes(entry)).length;
  const panes = shown.map(entry => entry.pane);
  const state: NotesWorkspaceState = { panes, activePaneId: panes[Math.max(0, before - 1)]!.id, nextId: id };

  const total = shown.reduce((sum, { width }) => sum + (width ?? 0), 0);
  const widths = shown.every(({ width }) => width !== null)
    ? Object.fromEntries(shown.map(({ pane, width }) => [pane.id, (width! * 100) / total]))
    : null;

  return { state: showAddress(state, address), widths, recent };
}

/** A note named in the address is selected in the active pane, or added to it; no tab is replaced. */
function showAddress(state: NotesWorkspaceState, { path, fragment }: RestoreContext["address"]): NotesWorkspaceState {
  if (path === null) return state;
  const pane = getActivePane(state);
  const tab = findTabByPath(pane, path);
  const arrival = fragment === undefined ? undefined : { fragment };
  if (!tab) return openNoteInPane(state, pane.id, path, "new-tab", undefined, { arrival });
  const selected = activateTab(state, pane.id, tab.id);
  // The kept passage in the address is a reload, which returns to where the reading was.
  return arrival && tab.arrival?.fragment !== fragment ? showPassage(selected, pane.id, tab.id, arrival) : selected;
}
