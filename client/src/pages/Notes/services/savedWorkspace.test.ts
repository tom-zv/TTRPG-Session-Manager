import { describe, expect, test } from "vitest";
import type { StorageLike } from "./draftRecovery.js";
import {
  fromRecord,
  loadWorkspace,
  restoreWorkspace,
  saveWorkspace,
  takeOverOldRecents,
  toRecord,
  type RestoreContext,
  type WorkspaceRecord,
} from "./savedWorkspace.js";
import {
  createInitialWorkspace,
  getActiveTab,
  openBlankTab,
  openNoteInPane,
  splitPaneWithNote,
  TOP_POSITION,
  type NotesWorkspaceState,
  type ReaderPosition,
} from "./workspaceState.js";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const storage: StorageLike = {
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
  };
  return { values, storage, get: () => storage };
}

const scope = { accountId: "gm:1", vaultId: "vault/a" };
const KEY = "ttrpg:notes:workspace:v1:gm%3A1:vault%2Fa";
const OLD = "ttrpg:notes:recent";

const at = (line: number): ReaderPosition =>
  ({ scrollTop: line * 20, passage: { line, end: line + 2, offset: 4, into: 1 } });

/** Three panes: Session (read from Map, with a place forward), Npc with a blank tab, and Map. */
function threePanes(): NotesWorkspaceState {
  let state = createInitialWorkspace("Map.md");
  state = openNoteInPane(state, "pane-1", "Session.md", "replace-active", undefined, {
    arrival: { fragment: "Secrets" },
    positionOf: () => at(3),
  });
  const [first] = state.panes[0]!.tabs;
  state = {
    ...state,
    panes: [{ ...state.panes[0]!, tabs: [{ ...first!, forward: [{ path: "Npc.md", position: at(7) }] }] }],
  };
  state = splitPaneWithNote(state, "pane-1", "right", "Npc.md");
  state = openBlankTab(state, state.activePaneId);
  state = splitPaneWithNote(state, state.activePaneId, "right", "Map.md");
  return { ...state, activePaneId: state.panes[1]!.id };
}

function recordOf(state = threePanes(), recent = ["Session.md", "Npc.md"]) {
  const [a, b, c] = state.panes;
  return toRecord(state, {
    widths: { [a!.id]: 50, ...(b && { [b.id]: 30 }), ...(c && { [c.id]: 20 }) },
    recent,
    positionOf: () => at(11),
  });
}

const ALL = new Set(["Session.md", "Npc.md", "Map.md", "Other.md", "New.md"]);
const context = (changes: Partial<RestoreContext> = {}): RestoreContext =>
  ({ notePaths: ALL, isComplete: true, address: { path: null }, nextId: 100, ...changes });

const restore = (record: WorkspaceRecord, changes: Partial<RestoreContext> = {}) => {
  const restored = restoreWorkspace(record, context(changes));
  return { ...restored, state: restored.state! };
};

const paths = (state: NotesWorkspaceState) => state.panes.map(pane => pane.tabs.map(tab => tab.path));

/** A record of one pane holding one tab per path. */
const onePane = (tabPaths: (string | null)[], activeTab = 0): WorkspaceRecord => ({
  version: 1,
  panes: [{ width: 100, activeTab, tabs: tabPaths.map(path => ({ path, position: TOP_POSITION, back: [], forward: [] })) }],
  activePane: 0,
  recent: [],
});

describe("a kept workspace", () => {
  test("Returns three panes with their tabs, history, places, widths and recents under new ids.", () => {
    const store = memoryStorage();
    expect(saveWorkspace(scope, recordOf(), store.get)).toBe(true);
    expect([...store.values.keys()]).toEqual([KEY]);

    const { state, widths, recent } = restore(loadWorkspace(scope, store.get)!);

    expect(paths(state)).toEqual([["Session.md"], ["Npc.md", null], ["Map.md"]]);
    expect(state.activePaneId).toBe(state.panes[1]!.id);
    expect(getActiveTab(state)!.path).toBeNull();
    const session = state.panes[0]!.tabs[0]!;
    expect(session.arrival).toEqual({ fragment: "Secrets", position: at(11) });
    expect(session.back).toEqual([{ path: "Map.md", position: at(3) }]);
    expect(session.forward).toEqual([{ path: "Npc.md", position: at(7) }]);
    expect(state.panes.map(pane => widths![pane.id])).toEqual([50, 30, 20]);
    expect(recent).toEqual(["Session.md", "Npc.md"]);

    const ids = state.panes.flatMap(pane => [pane.id, ...pane.tabs.map(tab => tab.id)]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every(id => Number(id.split("-")[1]) >= 100 && Number(id.split("-")[1]) < state.nextId)).toBe(true);
  });

  test("Keeps the position a tab arrived with until its reader has shown it.", () => {
    const { state } = restore(recordOf());
    const again = toRecord(state, { widths: {}, recent: [], positionOf: () => undefined });
    expect(again.panes[0]!.tabs[0]!.position).toEqual(at(11));
  });

  test("Goes to the linked passage when its reader was saved before getting there.", () => {
    const record = onePane(["Session.md"]);
    record.panes[0]!.tabs[0]!.fragment = "Secrets";
    expect(restore(record).state.panes[0]!.tabs[0]!.arrival).toEqual({ fragment: "Secrets" });
  });

  test("Holds 40 tabs with every active one, and 20 places each way, from a state and from a stored record.", () => {
    const many = Array.from({ length: 5000 }, (_, index) => `n${index}.md`);
    const huge = onePane(many, 4999);
    huge.panes[0]!.tabs[4999]!.back = many.map(path => ({ path, position: TOP_POSITION }));
    huge.panes[0]!.tabs[4999]!.forward = many.map(path => ({ path, position: TOP_POSITION }));
    huge.panes.push(...[1, 2, 3].map(() => onePane(["a.md", "b.md"], 1).panes[0]!));
    huge.recent = many;

    const read = fromRecord(huge)!;

    expect(read.panes).toHaveLength(3);
    expect(read.panes.flatMap(pane => pane.tabs)).toHaveLength(40);
    expect(read.panes.map(pane => pane.tabs[pane.activeTab]!.path)).toEqual(["n4999.md", "b.md", "b.md"]);
    const active = read.panes[0]!.tabs[read.panes[0]!.activeTab]!;
    // The places nearest to the reader are at the end.
    expect([active.back.length, active.back.at(-1)!.path]).toEqual([20, "n4999.md"]);
    expect([active.forward.length, active.forward.at(-1)!.path]).toEqual([20, "n4999.md"]);
    expect(read.recent).toEqual(many.slice(0, 6));

    const { state } = restoreWorkspace(huge, context({ isComplete: false }));
    const written = recordOf(state!, many);
    expect(written.panes.flatMap(pane => pane.tabs)).toHaveLength(40);
    expect(written.recent).toHaveLength(6);
  });
});

describe("reading a damaged record", () => {
  const damaged = (path: (string | number)[], value: unknown) => {
    const record: unknown = JSON.parse(JSON.stringify(recordOf()));
    let target = record as Record<string | number, unknown>;
    for (const step of path.slice(0, -1)) target = target[step] as Record<string | number, unknown>;
    target[path.at(-1)!] = value;
    return fromRecord(record);
  };
  const tab = ["panes", 0, "tabs", 0];

  test("Is nothing for another version or something that is not a record.", () => {
    for (const value of [null, 3, "x", [], {}, { ...recordOf(), version: 2 }]) expect(fromRecord(value)).toBeNull();
  });

  test.each<[string, (string | number)[], unknown, (record: WorkspaceRecord) => unknown, unknown]>([
    ["panes", ["panes"], {}, r => [r.panes, r.recent.length], [[], 2]],
    ["a pane", ["panes", 0], 5, r => r.panes[0], { width: null, activeTab: 0, tabs: [] }],
    ["a width", ["panes", 0, "width"], "50", r => r.panes[0]!.width, null],
    ["an impossible width", ["panes", 0, "width"], -1, r => r.panes[0]!.width, null],
    ["an active tab", ["panes", 1, "activeTab"], 9, r => r.panes[1]!.activeTab, 0],
    ["the tabs", ["panes", 0, "tabs"], "x", r => r.panes[0]!.tabs, []],
    ["a tab", tab, null, r => r.panes[0]!.tabs, []],
    ["a path", [...tab, "path"], 7, r => r.panes[0]!.tabs, []],
    ["a path out of the vault", [...tab, "path"], "../x.md", r => r.panes[0]!.tabs, []],
    ["a fragment", [...tab, "fragment"], 7, r => "fragment" in r.panes[0]!.tabs[0]!, false],
    ["a position", [...tab, "position"], "top", r => r.panes[0]!.tabs[0]!.position, TOP_POSITION],
    ["a scroll place", [...tab, "position", "scrollTop"], null, r => r.panes[0]!.tabs[0]!.position, TOP_POSITION],
    ["a passage", [...tab, "position", "passage"], 1, r => r.panes[0]!.tabs[0]!.position.passage, null],
    ["a line", [...tab, "position", "passage", "line"], "1", r => r.panes[0]!.tabs[0]!.position.passage, null],
    ["an end", [...tab, "position", "passage", "end"], null, r => r.panes[0]!.tabs[0]!.position.passage, null],
    ["an offset", [...tab, "position", "passage", "offset"], {}, r => r.panes[0]!.tabs[0]!.position.passage, null],
    ["a depth into it", [...tab, "position", "passage", "into"], [], r => r.panes[0]!.tabs[0]!.position.passage, null],
    ["Back", [...tab, "back"], {}, r => r.panes[0]!.tabs[0]!.back, []],
    ["Forward", [...tab, "forward"], 1, r => r.panes[0]!.tabs[0]!.forward, []],
    ["a place", [...tab, "back", 0], null, r => r.panes[0]!.tabs[0]!.back, []],
    ["a place's path", [...tab, "back", 0, "path"], "/etc/x.md", r => r.panes[0]!.tabs[0]!.back, []],
    ["a place's fragment", [...tab, "back", 0, "fragment"], 1, r => "fragment" in r.panes[0]!.tabs[0]!.back[0]!, false],
    ["a place's position", [...tab, "back", 0, "position"], 1, r => r.panes[0]!.tabs[0]!.back[0]!.position, TOP_POSITION],
    ["the active pane", ["activePane"], 1.5, r => r.activePane, 0],
    ["recents", ["recent"], "x", r => r.recent, []],
    ["a recent", ["recent", 0], 4, r => r.recent, ["Npc.md"]],
  ])("Leaves out %s and keeps the rest.", (_, path, value, read, expected) => {
    const record = damaged(path, value)!;
    expect(read(record)).toEqual(expected);
    expect(record.panes.length === 0 || record.panes[2]!.tabs[0]!.path === "Map.md").toBe(true);
  });

  test("Keeps the same tab active when a broken one before it is dropped.", () => {
    const record = onePane(["a.md", "b.md", "c.md"], 1);
    record.panes[0]!.tabs[0]!.path = "../a.md";
    expect(fromRecord(record)!.panes[0]!.activeTab).toBe(0);
  });

  test("Is nothing, without a throw, for broken JSON and for storage that refuses.", () => {
    expect(loadWorkspace(scope, memoryStorage({ [KEY]: "{" }).get)).toBeNull();
    const refused = (): StorageLike => { throw new Error("SecurityError"); };
    expect(loadWorkspace(scope, refused)).toBeNull();
    expect(saveWorkspace(scope, recordOf(), refused)).toBe(false);
    expect(() => takeOverOldRecents(scope, refused)).not.toThrow();
  });
});

describe("notes that are gone or moved", () => {
  test("Lose their tab, history places and recents, and a pane left empty goes with its width shared out.", () => {
    const { state, widths, recent } = restore(recordOf(), { notePaths: new Set(["Session.md"]) });
    expect(paths(state)).toEqual([["Session.md"], [null]]);
    expect(state.panes[0]!.tabs[0]!.back).toEqual([]);
    expect(state.panes[0]!.tabs[0]!.forward).toEqual([]);
    expect(recent).toEqual(["Session.md"]);
    expect(state.panes.map(pane => widths![pane.id])).toEqual([62.5, 37.5]);
  });

  test("Hand the active tab to the next one and the active pane to a neighbour.", () => {
    const tabs = restore(onePane(["a.md", "Map.md", "Npc.md"], 1), { notePaths: new Set(["a.md", "Npc.md"]) });
    expect(getActiveTab(tabs.state)!.path).toBe("Npc.md");

    const record = recordOf();
    record.activePane = 2;
    const panes = restore(record, { notePaths: new Set(["Session.md", "Npc.md"]) }).state;
    expect(panes.activePaneId).toBe(panes.panes[1]!.id);
  });

  test("Leave one blank tab when nothing is left.", () => {
    const { state } = restore(onePane(["a.md", "b.md"], 1), { notePaths: new Set() });
    expect(paths(state)).toEqual([[null]]);
    expect(getActiveTab(state)!.path).toBeNull();
  });

  test("Do not count while the list is cut short.", () => {
    const { state, recent } = restore(recordOf(), { notePaths: new Set(), isComplete: false });
    expect(paths(state)).toEqual([["Session.md"], ["Npc.md", null], ["Map.md"]]);
    expect(recent).toHaveLength(2);
  });

  test("Are followed when the last operation moved them.", () => {
    const rename = (path: string) => (path === "Npc.md" ? "New.md" : path);
    const { state, recent } = restore(recordOf(), {
      rename,
      notePaths: new Set(["Session.md", "New.md", "Map.md"]),
    });
    expect(paths(state)).toEqual([["Session.md"], ["New.md", null], ["Map.md"]]);
    expect(state.panes[0]!.tabs[0]!.forward.map(place => place.path)).toEqual(["New.md"]);
    expect(recent).toEqual(["Session.md", "New.md"]);
  });

  test("Give no state for a record without panes, only its recents.", () => {
    const record: WorkspaceRecord = { version: 1, panes: [], activePane: 0, recent: ["Map.md"] };
    expect(restoreWorkspace(record, context())).toEqual({ state: null, widths: null, recent: ["Map.md"] });
  });
});

describe("a note named in the address", () => {
  const record = () => {
    const kept = onePane(["Session.md", "Npc.md"], 0);
    Object.assign(kept.panes[0]!.tabs[0]!, { fragment: "Secrets", position: at(5) });
    Object.assign(kept.panes[0]!.tabs[1]!, { position: at(9) });
    return kept;
  };

  test("Changes nothing on a reload of the active tab's passage.", () => {
    const { state } = restore(record(), { address: { path: "Session.md", fragment: "Secrets" } });
    expect(getActiveTab(state)!.arrival).toEqual({ fragment: "Secrets", position: at(5) });
  });

  test("Is selected where the pane has it, at its kept position or the address's passage.", () => {
    const plain = restore(record(), { address: { path: "Npc.md" } }).state;
    expect(paths(plain)).toEqual([["Session.md", "Npc.md"]]);
    expect(getActiveTab(plain)!.arrival).toEqual({ position: at(9) });

    const linked = restore(record(), { address: { path: "Npc.md", fragment: "Voice" } }).state;
    expect(getActiveTab(linked)!.arrival).toEqual({ fragment: "Voice" });
  });

  test("Opens in a new tab of the active pane otherwise, replacing nothing.", () => {
    const { state } = restore(record(), { address: { path: "Other.md", fragment: "Loot" } });
    expect(paths(state)).toEqual([["Session.md", "Npc.md", "Other.md"]]);
    expect(getActiveTab(state)).toMatchObject({ path: "Other.md", arrival: { fragment: "Loot" } });
  });
});

describe("the old browser-wide recents", () => {
  test("Go to the first account and vault that has none, once.", () => {
    const store = memoryStorage({ [OLD]: JSON.stringify(["Map.md", "../x.md", 3]) });
    takeOverOldRecents(scope, store.get);
    takeOverOldRecents({ accountId: "gm:2", vaultId: "vault/a" }, store.get);
    expect(store.values.has(OLD)).toBe(false);
    expect([...store.values.keys()]).toEqual([KEY]);
    expect(loadWorkspace(scope, store.get)!.recent).toEqual(["Map.md"]);
  });

  test("Join a kept layout without replacing it, and stay when there are recents already.", () => {
    const store = memoryStorage({ [OLD]: JSON.stringify(["Map.md"]) });
    saveWorkspace(scope, recordOf(), store.get);
    takeOverOldRecents(scope, store.get);
    expect(store.values.has(OLD)).toBe(true);

    saveWorkspace(scope, recordOf(threePanes(), []), store.get);
    takeOverOldRecents(scope, store.get);
    const taken = loadWorkspace(scope, store.get)!;
    expect(taken.recent).toEqual(["Map.md"]);
    expect(taken.panes).toEqual(recordOf().panes);
  });

  test("Stay when they cannot be stored.", () => {
    const store = memoryStorage({ [OLD]: JSON.stringify(["Map.md"]) });
    store.storage.setItem = () => { throw new Error("quota"); };
    takeOverOldRecents(scope, store.get);
    expect(store.values.has(OLD)).toBe(true);
  });
});
