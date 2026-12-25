import { expect, test } from "vitest";
import { currentPathOf } from "./movedPaths.js";
import { createInitialWorkspace, openNoteInPane, renamePaths } from "./workspaceState.js";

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
