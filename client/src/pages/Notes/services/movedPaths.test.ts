import { expect, test } from "vitest";
import { currentPathOf, isGoneAfter } from "./movedPaths.js";
import { closePaths, createInitialWorkspace, openNoteInPane, renamePaths } from "./workspaceState.js";

const moves = [{ from: "A/One.md", to: "B/One.md" }, { from: "A/Two.md", to: "B/Two.md" }];
const at = (state: Parameters<typeof currentPathOf>[0]["state"], existing: string[], path: string) =>
  currentPathOf({ state, moves }, new Set(existing))?.(path) ?? path;

test("a path follows the move that the tree confirms, and only that one", () => {
  expect(at("verified", ["B/One.md", "B/Two.md"], "A/One.md")).toBe("B/One.md");
  expect(at("verified", ["B/One.md", "B/Two.md"], "Other.md")).toBe("Other.md");
  // The tree is from before the move, or a new note has the old name.
  expect(at("verified", ["A/One.md", "A/Two.md"], "A/One.md")).toBe("A/One.md");
  expect(at("verified", ["A/One.md", "B/One.md"], "A/One.md")).toBe("A/One.md");
  // Stopped half way: only the first was moved.
  expect([at("needs-recovery", ["B/One.md", "A/Two.md"], "A/One.md"), at("needs-recovery", ["B/One.md", "A/Two.md"], "A/Two.md")])
    .toEqual(["B/One.md", "A/Two.md"]);
  expect(at("running", ["B/One.md"], "A/One.md")).toBe("A/One.md");
});

test("after Put back a path returns", () => {
  expect(at("restored", ["A/One.md", "A/Two.md"], "B/One.md")).toBe("A/One.md");
  expect(at("verified", ["A/One.md", "A/Two.md"], "B/One.md")).toBe("B/One.md");
});

test("tabs and their history get the new path, and a tab with a draft keeps its own", () => {
  let state = openNoteInPane(createInitialWorkspace("A/One.md"), "pane-1", "Plain.md", "replace-active");
  state = openNoteInPane(state, "pane-1", "A/Two.md", "new-tab");
  const rename = (path: string) => path.replace("A/", "B/");
  const [plain, two] = renamePaths(state, rename).panes[0]!.tabs;
  expect([plain!.path, plain!.back[0]!.path, two!.path]).toEqual(["Plain.md", "B/One.md", "B/Two.md"]);
  expect(renamePaths(state, rename, new Set([two!.id])).panes[0]!.tabs[1]!.path).toBe("A/Two.md");
  expect(renamePaths(state, path => path)).toBe(state);
});

test("only what the tree no longer lists went to the trash, a folder with everything in it", () => {
  const entries = [{ id: "1", path: "A" }, { id: "2", path: "Log.md" }];
  const gone = (state: Parameters<typeof isGoneAfter>[0]["state"], kind: "trash" | "restore", ...paths: string[]) =>
    paths.filter(path => isGoneAfter({ kind, state, entries }, new Set(["A/Kept.md", "AB/Two.md"]))?.(path));
  const all = ["A/One.md", "A/Kept.md", "AB/Two.md", "AB/Three.md", "Log.md"];
  expect(gone("verified", "trash", ...all)).toEqual(["A/One.md", "Log.md"]);
  expect(gone("needs-recovery", "trash", ...all)).toEqual(["A/One.md", "Log.md"]);
  expect([gone("running", "trash", ...all), gone("restored", "trash", ...all), gone("failed", "trash", ...all), gone("verified", "restore", ...all)])
    .toEqual([[], [], [], []]);
});

test("tabs of gone notes close and leave the history of the others, and a tab with a draft stays", () => {
  let state = openNoteInPane(createInitialWorkspace("A/One.md"), "pane-1", "Plain.md", "replace-active");
  state = openNoteInPane(state, "pane-1", "A/Two.md", "new-tab");
  const isGone = (path: string) => path.startsWith("A/");
  const closed = closePaths(state, isGone, new Set());
  expect(closed.panes[0]!.tabs.map(tab => [tab.path, tab.back.length])).toEqual([["Plain.md", 0]]);
  expect(closed.panes[0]!.activeTabId).toBe(closed.panes[0]!.tabs[0]!.id);
  const draft = state.panes[0]!.tabs[1]!.id;
  expect(closePaths(state, isGone, new Set([draft])).panes[0]!.tabs.map(tab => tab.path)).toEqual(["Plain.md", "A/Two.md"]);
  expect(closePaths(state, () => false, new Set())).toBe(state);
});
