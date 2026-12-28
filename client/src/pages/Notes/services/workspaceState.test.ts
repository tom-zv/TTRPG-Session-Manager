import { describe, expect, test } from "vitest";
import {
  MAX_NOTE_PANES,
  activatePane,
  activateTab,
  closePane,
  closeTab,
  createInitialWorkspace,
  openNoteBeside,
  getActiveNotePath,
  moveTabToPane,
  openBlankTab,
  openNoteInPane,
  reorderTab,
  splitPaneWithNote,
  type NotesWorkspaceState,
} from "./workspaceState.js";

/** Every rule the workspace promises, checked after each transition below. */
function expectValid(state: NotesWorkspaceState) {
  expect(state.panes.length).toBeGreaterThanOrEqual(1);
  expect(state.panes.length).toBeLessThanOrEqual(MAX_NOTE_PANES);
  expect(state.panes.map(p => p.id)).toContain(state.activePaneId);
  for (const pane of state.panes) {
    expect(
      pane.tabs.length === 0
        ? pane.activeTabId === null
        : pane.tabs.some(t => t.id === pane.activeTabId)
    ).toBe(true);
    const notePaths = pane.tabs.flatMap(tab => tab.path === null ? [] : [tab.path]);
    expect(new Set(notePaths).size).toBe(notePaths.length);
  }
  const ids = state.panes.flatMap(p => [p.id, ...p.tabs.map(t => t.id)]);
  expect(new Set(ids).size).toBe(ids.length);
  return state;
}

const paths = (state: NotesWorkspaceState, index = 0) => state.panes[index]!.tabs.map(t => t.path);
const tabId = (state: NotesWorkspaceState, index: number, path: string | null) =>
  state.panes[index]!.tabs.find(t => t.path === path)!.id;

/** Pane 0 holds A, B; pane 1 holds C. The active pane is pane 1. */
function twoPanes() {
  let state = createInitialWorkspace("A.md");
  state = openNoteInPane(state, state.activePaneId, "B.md", "new-tab");
  state = splitPaneWithNote(state, state.activePaneId, "right", "C.md");
  return expectValid(state);
}

describe("opening notes", () => {
  test("A workspace starts with one pane that shows the starting note, or an empty pane.", () => {
    const withNote = expectValid(createInitialWorkspace("A.md"));
    expect(getActiveNotePath(withNote)).toBe("A.md");
    const empty = expectValid(createInitialWorkspace(null));
    expect(empty.panes[0]).toMatchObject({ tabs: [], activeTabId: null });
    expect(getActiveNotePath(empty)).toBeNull();
  });

  test("Opening a note that a pane already shows activates its tab instead of adding another.", () => {
    let state = createInitialWorkspace("A.md");
    state = openNoteInPane(state, state.activePaneId, "B.md", "new-tab");
    const a = tabId(state, 0, "A.md");

    state = expectValid(openNoteInPane(state, state.activePaneId, "A.md", "replace-active"));
    expect(paths(state)).toEqual(["A.md", "B.md"]);
    expect(state.panes[0]!.activeTabId).toBe(a);
  });

  test("Replace-active swaps the active tab for a new tab; new-tab appends beside it.", () => {
    let state = createInitialWorkspace("A.md");
    const original = tabId(state, 0, "A.md");

    state = expectValid(openNoteInPane(state, state.activePaneId, "B.md", "replace-active"));
    expect(paths(state)).toEqual(["B.md"]);
    // A new id, so an editor left over from A.md is not reused for B.md.
    expect(state.panes[0]!.activeTabId).not.toBe(original);

    state = expectValid(openNoteInPane(state, state.activePaneId, "C.md", "new-tab"));
    expect(paths(state)).toEqual(["B.md", "C.md"]);
    expect(getActiveNotePath(state)).toBe("C.md");
  });

  test("Replace-active in an empty pane just adds the tab.", () => {
    const state = expectValid(openNoteInPane(createInitialWorkspace(null), "pane-1", "A.md", "replace-active"));
    expect(paths(state)).toEqual(["A.md"]);
    expect(getActiveNotePath(state)).toBe("A.md");
  });

  test("The same note may be open in two panes.", () => {
    const state = expectValid(openNoteInPane(twoPanes(), "pane-1", "C.md", "new-tab"));
    expect(paths(state, 0)).toEqual(["A.md", "B.md", "C.md"]);
    expect(paths(state, 1)).toEqual(["C.md"]);
    expect(state.activePaneId).toBe("pane-1");
  });

  test("An unknown pane changes nothing.", () => {
    const state = createInitialWorkspace("A.md");
    expect(openNoteInPane(state, "nope", "B.md", "new-tab")).toBe(state);
    expect(activatePane(state, "nope")).toBe(state);
    expect(activateTab(state, "pane-1", "nope")).toBe(state);
  });
});

describe("blank tabs", () => {
  test("Each new tab creates a separate welcome tab and activates it in its pane.", () => {
    let state = twoPanes();
    const [first, second] = state.panes;
    state = expectValid(openBlankTab(state, first!.id));
    const blank = tabId(state, 0, null);
    expect(paths(state)).toEqual(["A.md", "B.md", null]);
    expect(getActiveNotePath(state)).toBeNull();

    state = activateTab(state, first!.id, tabId(state, 0, "B.md"));
    state = activatePane(state, second!.id);
    state = expectValid(openBlankTab(state, first!.id));
    expect(state.activePaneId).toBe(first!.id);
    const secondBlank = state.panes[0]!.tabs.at(-1)!;
    expect(state.panes[0]!.activeTabId).toBe(secondBlank.id);
    expect(secondBlank.id).not.toBe(blank);
    expect(paths(state)).toEqual(["A.md", "B.md", null, null]);
  });

  test("A plain open fills only the selected blank tab, while a new-tab open leaves both blank.", () => {
    const initial = openBlankTab(openBlankTab(createInitialWorkspace("A.md"), "pane-1"), "pane-1");
    const blank = initial.panes[0]!.activeTabId;
    const filled = expectValid(openNoteInPane(initial, "pane-1", "B.md", "replace-active"));
    expect(paths(filled)).toEqual(["A.md", null, "B.md"]);
    expect(tabId(filled, 0, "B.md")).toBe(blank);
    expect(getActiveNotePath(filled)).toBe("B.md");

    const appended = expectValid(openNoteInPane(initial, "pane-1", "B.md", "new-tab"));
    expect(paths(appended)).toEqual(["A.md", null, null, "B.md"]);
    expect(getActiveNotePath(appended)).toBe("B.md");
  });

  test("Moving a blank tab works even when the destination already has a blank tab.", () => {
    let state = twoPanes();
    const [first, second] = state.panes;
    state = openBlankTab(openBlankTab(state, first!.id), second!.id);
    const moving = tabId(state, 0, null);
    state = expectValid(moveTabToPane(state, first!.id, moving, second!.id));
    expect(paths(state)).toEqual(["A.md", "B.md"]);
    expect(paths(state, 1)).toEqual(["C.md", null, null]);
    expect(state.panes[1]!.activeTabId).toBe(moving);
    expect(getActiveNotePath(state)).toBeNull();

    state = expectValid(closeTab(state, second!.id, moving));
    expect(paths(state, 1)).toEqual(["C.md", null]);
  });
});

describe("splitting", () => {
  test("A split puts a new pane on the chosen side and focuses it.", () => {
    const base = createInitialWorkspace("A.md");
    const right = expectValid(splitPaneWithNote(base, "pane-1", "right", "B.md"));
    expect(right.panes.map(p => p.tabs[0]!.path)).toEqual(["A.md", "B.md"]);
    expect(getActiveNotePath(right)).toBe("B.md");

    const left = expectValid(splitPaneWithNote(base, "pane-1", "left", "B.md"));
    expect(left.panes.map(p => p.tabs[0]!.path)).toEqual(["B.md", "A.md"]);
    expect(getActiveNotePath(left)).toBe("B.md");
  });

  test("Splitting stops at the pane limit and opens a tab in the target pane instead.", () => {
    let state = createInitialWorkspace("A.md");
    state = splitPaneWithNote(state, state.activePaneId, "right", "B.md");
    state = splitPaneWithNote(state, state.activePaneId, "right", "C.md");
    expect(state.panes).toHaveLength(MAX_NOTE_PANES);

    const full = expectValid(splitPaneWithNote(state, state.panes[0]!.id, "left", "D.md"));
    expect(full.panes).toHaveLength(MAX_NOTE_PANES);
    expect(paths(full, 0)).toEqual(["A.md", "D.md"]);
    expect(full.activePaneId).toBe(state.panes[0]!.id);
  });
});

describe("closing", () => {
  test("Closing the active tab selects the tab that takes its place, else the one before.", () => {
    let state = createInitialWorkspace("A.md");
    for (const path of ["B.md", "C.md"]) state = openNoteInPane(state, "pane-1", path, "new-tab");
    const [a, b, c] = state.panes[0]!.tabs.map(t => t.id) as [string, string, string];

    state = expectValid(activateTab(state, "pane-1", b));
    state = expectValid(closeTab(state, "pane-1", b));
    expect(state.panes[0]!.activeTabId).toBe(c);
    state = expectValid(closeTab(state, "pane-1", c));
    expect(state.panes[0]!.activeTabId).toBe(a);
  });

  test("Closing a tab that is not active leaves the active tab alone.", () => {
    let state = createInitialWorkspace("A.md");
    state = openNoteInPane(state, "pane-1", "B.md", "new-tab");
    const active = state.panes[0]!.activeTabId;
    state = expectValid(closeTab(state, "pane-1", tabId(state, 0, "A.md")));
    expect(state.panes[0]!.activeTabId).toBe(active);
  });

  test("Closing the last tab of a second pane removes it and focuses the pane before.", () => {
    const state = twoPanes();
    const next = expectValid(closeTab(state, state.activePaneId, tabId(state, 1, "C.md")));
    expect(next.panes).toHaveLength(1);
    expect(next.activePaneId).toBe("pane-1");
    expect(getActiveNotePath(next)).toBe("B.md");
  });

  test("Closing the last tab of the first pane focuses the pane that follows.", () => {
    let state = splitPaneWithNote(createInitialWorkspace("A.md"), "pane-1", "right", "B.md");
    state = activatePane(state, "pane-1");
    const next = expectValid(closeTab(state, "pane-1", tabId(state, 0, "A.md")));
    expect(next.panes).toHaveLength(1);
    expect(getActiveNotePath(next)).toBe("B.md");
  });

  test("Emptying a pane that is not active keeps the active pane.", () => {
    const state = activatePane(twoPanes(), "pane-1");
    const next = expectValid(closeTab(state, state.panes[1]!.id, tabId(state, 1, "C.md")));
    expect(next.panes).toHaveLength(1);
    expect(next.activePaneId).toBe("pane-1");
  });

  test("Closing the last tab of the only pane leaves one empty pane.", () => {
    const state = createInitialWorkspace("A.md");
    const next = expectValid(closeTab(state, "pane-1", tabId(state, 0, "A.md")));
    expect(next.panes).toHaveLength(1);
    expect(next.panes[0]).toMatchObject({ tabs: [], activeTabId: null });
  });

  test("Closing a pane removes it, or empties the only pane.", () => {
    const state = twoPanes();
    const next = expectValid(closePane(state, state.activePaneId));
    expect(next.panes).toHaveLength(1);
    expect(next.activePaneId).toBe("pane-1");

    const emptied = expectValid(closePane(next, "pane-1"));
    expect(emptied.panes).toHaveLength(1);
    expect(emptied.panes[0]).toMatchObject({ tabs: [], activeTabId: null });
  });
});

describe("reordering and moving", () => {
  test("Reordering moves a tab to its new index and clamps an index past the end.", () => {
    let state = createInitialWorkspace("A.md");
    for (const path of ["B.md", "C.md"]) state = openNoteInPane(state, "pane-1", path, "new-tab");

    state = expectValid(reorderTab(state, "pane-1", 0, 2));
    expect(paths(state)).toEqual(["B.md", "C.md", "A.md"]);
    state = expectValid(reorderTab(state, "pane-1", 2, 0));
    expect(paths(state)).toEqual(["A.md", "B.md", "C.md"]);
    state = expectValid(reorderTab(state, "pane-1", 0, 99));
    expect(paths(state)).toEqual(["B.md", "C.md", "A.md"]);
  });

  test("A moved tab keeps its id, joins the target pane at the index and becomes active.", () => {
    const state = twoPanes();
    const a = tabId(state, 0, "A.md");
    const next = expectValid(moveTabToPane(state, "pane-1", a, state.panes[1]!.id, 0));

    expect(paths(next, 0)).toEqual(["B.md"]);
    expect(paths(next, 1)).toEqual(["A.md", "C.md"]);
    expect(tabId(next, 1, "A.md")).toBe(a);
    expect(next.activePaneId).toBe(state.panes[1]!.id);
    expect(next.panes[1]!.activeTabId).toBe(a);
  });

  test("Moving the last tab out of a pane removes that pane.", () => {
    const state = twoPanes();
    const c = tabId(state, 1, "C.md");
    const next = expectValid(moveTabToPane(state, state.panes[1]!.id, c, "pane-1"));

    expect(next.panes).toHaveLength(1);
    expect(paths(next)).toEqual(["A.md", "B.md", "C.md"]);
    expect(tabId(next, 0, "C.md")).toBe(c);
    expect(next.activePaneId).toBe("pane-1");
  });

  test("Dropping a tab on the edge of a pane moves it into a new pane there, keeping its id.", () => {
    const state = twoPanes();
    const a = tabId(state, 0, "A.md");
    const next = expectValid(moveTabToPane(state, "pane-1", a, state.panes[1]!.id, undefined, "right"));

    expect(next.panes.map(p => p.tabs.map(t => t.path))).toEqual([["B.md"], ["C.md"], ["A.md"]]);
    expect(tabId(next, 2, "A.md")).toBe(a);
    expect(getActiveNotePath(next)).toBe("A.md");
  });

  test("A split drop falls back to a plain move at the pane limit, and does nothing for a pane's only tab.", () => {
    let full = splitPaneWithNote(createInitialWorkspace("A.md"), "pane-1", "right", "B.md");
    full = splitPaneWithNote(full, full.activePaneId, "right", "C.md");
    full = openNoteInPane(full, full.panes[0]!.id, "D.md", "new-tab");
    const d = tabId(full, 0, "D.md");
    const moved = expectValid(moveTabToPane(full, full.panes[0]!.id, d, full.panes[2]!.id, undefined, "right"));
    expect(moved.panes).toHaveLength(MAX_NOTE_PANES);
    expect(paths(moved, 2)).toEqual(["C.md", "D.md"]);

    const single = createInitialWorkspace("A.md");
    expect(moveTabToPane(single, "pane-1", tabId(single, 0, "A.md"), "pane-1", undefined, "left")).toBe(single);
  });

  test("A target pane that already shows the note keeps its own tab and the source tab stays put.", () => {
    const state = openNoteInPane(twoPanes(), "pane-1", "C.md", "new-tab");
    const copy = tabId(state, 0, "C.md");
    const next = expectValid(moveTabToPane(state, "pane-1", copy, state.panes[1]!.id));

    expect(paths(next, 0)).toEqual(["A.md", "B.md", "C.md"]);
    expect(paths(next, 1)).toEqual(["C.md"]);
    expect(next.activePaneId).toBe(state.panes[1]!.id);
  });

  test("Dropping a tab on its own pane at an index reorders it.", () => {
    const state = twoPanes();
    const a = tabId(state, 0, "A.md");
    const next = expectValid(moveTabToPane(state, "pane-1", a, "pane-1", 1));
    expect(paths(next, 0)).toEqual(["B.md", "A.md"]);
    expect(next.panes[0]!.activeTabId).toBe(a);
  });
});

test("Opening beside uses the pane to the right, else the left, in a new tab or the one there already, and splits a single pane.", () => {
  const one = createInitialWorkspace("A.md");
  const split = openNoteBeside(one, one.activePaneId, "B.md", "Secrets");
  expect(split.panes.map(pane => pane.tabs.map(tab => tab.path))).toEqual([["A.md"], ["B.md"]]);
  expect(split.panes[1]!.tabs[0]!.arrival).toEqual({ fragment: "Secrets" });

  const back = openNoteBeside(split, split.panes[1]!.id, "C.md", undefined);
  expect(back.panes.map(pane => pane.tabs.map(tab => tab.path))).toEqual([["A.md", "C.md"], ["B.md"]]);
  expect(back.activePaneId).toBe(split.panes[0]!.id);

  const again = openNoteBeside(back, back.panes[0]!.id, "B.md", "Gold");
  expect(again.panes[1]!.tabs.map(tab => tab.path)).toEqual(["B.md"]);
  expect(again.panes[1]!.tabs[0]!.arrival).toEqual({ fragment: "Gold" });
  const repeated = openNoteBeside(again, back.panes[0]!.id, "B.md", "Gold");
  expect(repeated.panes[1]!.tabs[0]!.back).toMatchObject([{ fragment: "Secrets" }]);
});
