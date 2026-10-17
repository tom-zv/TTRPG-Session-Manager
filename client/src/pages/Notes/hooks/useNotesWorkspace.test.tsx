import { act, renderHook } from "@testing-library/react";
import { BrowserRouter, useLocation, useNavigate } from "react-router-dom";
import { beforeEach, expect, test, vi } from "vitest";
import { renderHookWithProviders } from "src/test/render.js";
import { getActiveNotePath } from "../services/workspaceState.js";
import type { LeaveProtection } from "./useDraftRecovery.js";
import { useNotesWorkspace } from "./useNotesWorkspace.js";

const noteUrl = (path: string) => "/notes?" + new URLSearchParams({ note: path }).toString();

let dirty = new Set<string>();
let describeLeave: ((tabIds: string[]) => LeaveProtection) | undefined;

beforeEach(() => {
  dirty = new Set();
  describeLeave = undefined;
});

function renderWorkspace(route = "/notes") {
  return renderHookWithProviders(
    () => {
      const workspace = useNotesWorkspace(dirty, describeLeave);
      const location = useLocation();
      return { workspace, location, navigate: useNavigate() };
    },
    { route },
  );
}

const url = (result: { current: { location: { pathname: string; search: string } } }) =>
  result.current.location.pathname + result.current.location.search;
const tabs = (result: { current: { workspace: ReturnType<typeof useNotesWorkspace> } }, pane = 0) =>
  result.current.workspace.state.panes[pane]!.tabs.map(t => t.path);
type Rendered = ReturnType<typeof renderWorkspace>["result"];
const question = (result: Rendered) => result.current.workspace.leaveQuestion;
/** The GM's answer to the open leave question. */
const answer = (result: Rendered, yes: boolean) => act(() => {
  const asked = result.current.workspace.leaveQuestion!;
  if (yes) asked.onConfirm();
  else asked.onCancel();
});
const activeTabId = (result: { current: { workspace: ReturnType<typeof useNotesWorkspace> } }) => {
  const pane = result.current.workspace.state.panes.find(p => p.id === result.current.workspace.state.activePaneId)!;
  return pane.activeTabId!;
};

test("The address names the note the workspace starts on, and opening a note puts it in the address.", () => {
  const { result } = renderWorkspace(noteUrl("A.md"));
  expect(result.current.workspace.activePath).toBe("A.md");

  act(() => result.current.workspace.openNote("B.md"));
  expect(result.current.workspace.activePath).toBe("B.md");
  expect(tabs(result)).toEqual(["B.md"]);
  expect(url(result)).toBe(noteUrl("B.md"));

  act(() => result.current.workspace.openNote("C.md", "new-tab"));
  expect(tabs(result)).toEqual(["B.md", "C.md"]);
  expect(url(result)).toBe(noteUrl("C.md"));
});

test("A bare /notes address gets the active note put back.", () => {
  const { result } = renderWorkspace("/notes");
  act(() => result.current.workspace.openNote("A.md"));
  act(() => result.current.navigate("/notes", { replace: true }));
  expect(url(result)).toBe(noteUrl("A.md"));
});

test("Opening a blank tab pushes bare /notes and Back shows the previous note tab.", () => {
  const { result } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.openBlankTab());
  expect(url(result)).toBe("/notes");
  expect(result.current.workspace.activePath).toBeNull();
  expect(tabs(result)).toEqual(["A.md", null]);

  act(() => result.current.navigate(-1));
  expect(url(result)).toBe(noteUrl("A.md"));
  expect(result.current.workspace.activePath).toBe("A.md");
  expect(tabs(result)).toEqual(["A.md", null]);
});

test("Browser Back can restore the note before the blank tab's address is rendered.", async () => {
  const previousAddress = window.location.href;
  const previousState: unknown = window.history.state;
  window.history.replaceState(null, "", noteUrl("A.md"));
  const { result, unmount } = renderHook(() => useNotesWorkspace(), { wrapper: BrowserRouter });
  try {
    await act(async () => {
      const popped = new Promise<void>(resolve => {
        window.addEventListener("popstate", () => resolve(), { once: true });
      });
      result.current.openBlankTab();
      expect(window.location.search).toBe("");
      window.history.back();
      await popped;
    });

    expect(window.location.search).toBe("?note=A.md");
    expect(result.current.activePath).toBe("A.md");
    expect(result.current.state.panes[0]!.tabs.map(tab => tab.path)).toEqual(["A.md", null]);
  } finally {
    unmount();
    window.history.replaceState(previousState, "", previousAddress);
  }
});

test("A bare Notes address leaves a blank tab active, and closing it never asks to discard a draft.", () => {
  const { result } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.openBlankTab());
  act(() => result.current.navigate("/compendium"));
  act(() => result.current.navigate("/notes"));
  expect(url(result)).toBe("/notes");
  expect(result.current.workspace.activePath).toBeNull();

  act(() => result.current.workspace.closeTab("pane-1", activeTabId(result)));
  expect(question(result)).toBeNull();
  expect(tabs(result)).toEqual(["A.md"]);
  expect(url(result)).toBe(noteUrl("A.md"));
});

test("Switching the active pane or tab moves the address with it.", () => {
  const { result } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.splitWithNote("pane-1", "right", "B.md"));
  expect(url(result)).toBe(noteUrl("B.md"));

  act(() => result.current.workspace.activatePane("pane-1"));
  expect(url(result)).toBe(noteUrl("A.md"));

  act(() => result.current.workspace.openNote("C.md", "new-tab"));
  const [a] = result.current.workspace.state.panes[0]!.tabs;
  act(() => result.current.workspace.activateTab("pane-1", a!.id));
  expect(url(result)).toBe(noteUrl("A.md"));
});

test("Pane activation replaces the current entry while an explicit note open still pushes.", () => {
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.splitWithNote("pane-1", "right", "A.md"));
  const [first, second] = result.current.workspace.state.panes;
  act(() => result.current.workspace.openNote("B.md"));
  dirty.add(activeTabId(result));
  rerender();

  act(() => result.current.workspace.activatePane(first!.id));
  expect(url(result)).toBe(noteUrl("A.md"));
  act(() => result.current.workspace.activatePane(second!.id));
  expect(url(result)).toBe(noteUrl("B.md"));
  act(() => result.current.workspace.activatePane(first!.id));

  act(() => result.current.navigate(-1));
  expect(url(result)).toBe(noteUrl("A.md"));
  act(() => result.current.navigate(1));
  expect(url(result)).toBe(noteUrl("A.md"));
  expect(tabs(result, 0)).toEqual(["A.md"]);
  expect(tabs(result, 1)).toEqual(["B.md"]);

  // Finish on the other pane this time. Back finds A in pane 1 and preserves B's draft.
  act(() => result.current.workspace.activatePane(second!.id));
  act(() => result.current.navigate(-1));
  expect(url(result)).toBe(noteUrl("A.md"));
  expect(result.current.workspace.state.activePaneId).toBe(first!.id);
  expect(tabs(result, 1)).toEqual(["B.md"]);
  expect(question(result)).toBeNull();

  act(() => result.current.navigate(1));
  expect(url(result)).toBe(noteUrl("B.md"));
  expect(result.current.workspace.state.activePaneId).toBe(second!.id);
  expect(tabs(result, 0)).toEqual(["A.md"]);
});

test("Back and Forward show a note that is already open in the active pane without replacing anything.", () => {
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.openNote("B.md", "new-tab"));
  dirty = new Set([activeTabId(result)]);
  rerender();

  act(() => result.current.navigate(-1));
  expect(result.current.workspace.activePath).toBe("A.md");
  expect(tabs(result)).toEqual(["A.md", "B.md"]);
  expect(question(result)).toBeNull();
});

test("Back to a note that is not open replaces the active tab, and asks first when that tab has a draft.", () => {
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.openNote("B.md"));
  expect(tabs(result)).toEqual(["B.md"]);
  act(() => result.current.workspace.closeTab("pane-1", activeTabId(result)));
  act(() => result.current.workspace.openNote("C.md"));
  dirty = new Set([activeTabId(result)]);
  rerender();

  act(() => result.current.navigate(noteUrl("D.md")));
  expect(question(result)?.message).toBe("Discard your unsaved changes to this note?");
  answer(result, false);
  expect(tabs(result)).toEqual(["C.md"]);
  expect(url(result)).toBe(noteUrl("C.md"));

  leave(result, () => result.current.navigate(noteUrl("D.md")), true);
  expect(tabs(result)).toEqual(["D.md"]);
  expect(url(result)).toBe(noteUrl("D.md"));
});

test("A plain open over a draft asks first and stays put when declined; a new tab never asks.", () => {
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  dirty = new Set([activeTabId(result)]);
  rerender();

  leave(result, () => result.current.workspace.openNote("B.md"), false);
  expect(tabs(result)).toEqual(["A.md"]);
  expect(url(result)).toBe(noteUrl("A.md"));

  act(() => result.current.workspace.openNote("B.md", "new-tab"));
  expect(question(result)).toBeNull();
  expect(tabs(result)).toEqual(["A.md", "B.md"]);

  // A note already open in the pane is selected, not replaced, so nothing is asked.
  act(() => result.current.workspace.openNote("A.md"));
  expect(question(result)).toBeNull();
  expect(result.current.workspace.activePath).toBe("A.md");
});

test("Closing a dirty tab asks first and keeps the tab when declined.", () => {
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.openNote("B.md", "new-tab"));
  const [a] = result.current.workspace.state.panes[0]!.tabs;
  dirty = new Set([a!.id]);
  rerender();

  act(() => result.current.workspace.closeTab("pane-1", a!.id));
  expect(question(result)?.message).toBe("Discard your unsaved changes to this note?");
  answer(result, false);
  expect(tabs(result)).toEqual(["A.md", "B.md"]);

  leave(result, () => result.current.workspace.closeTab("pane-1", a!.id), true);
  expect(tabs(result)).toEqual(["B.md"]);
});

test("Closing a clean tab does not ask, and closing the last tab empties the address.", () => {
  const { result } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.closeTab("pane-1", activeTabId(result)));
  expect(question(result)).toBeNull();
  expect(getActiveNotePath(result.current.workspace.state)).toBeNull();
  expect(url(result)).toBe("/notes");
});

test("Closing a pane with drafts asks once for all of them and keeps the pane when declined.", () => {
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.splitWithNote("pane-1", "right", "B.md"));
  const paneId = result.current.workspace.state.activePaneId;
  act(() => result.current.workspace.openNote("C.md", "new-tab"));
  dirty = new Set(result.current.workspace.state.panes[1]!.tabs.map(t => t.id));
  rerender();

  act(() => result.current.workspace.closePane(paneId));
  expect(question(result)?.message).toBe("Discard your unsaved changes to 2 notes?");
  answer(result, false);
  expect(result.current.workspace.state.panes).toHaveLength(2);

  leave(result, () => result.current.workspace.closePane(paneId), true);
  expect(result.current.workspace.state.panes).toHaveLength(1);
  expect(url(result)).toBe(noteUrl("A.md"));
});

test("Moving a dirty tab to another pane does not ask, and keeps its id.", () => {
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.openNote("B.md", "new-tab"));
  act(() => result.current.workspace.splitWithNote("pane-1", "right", "C.md"));
  const [first, second] = result.current.workspace.state.panes;
  const moving = first!.tabs[0]!.id;
  dirty = new Set([moving]);
  rerender();

  act(() => result.current.workspace.moveTabToPane(first!.id, moving, second!.id));
  expect(question(result)).toBeNull();
  expect(tabs(result, 1)).toEqual(["C.md", "A.md"]);
  expect(result.current.workspace.state.panes[1]!.tabs[1]!.id).toBe(moving);
  expect(url(result)).toBe(noteUrl("A.md"));
});

test("Away from /notes the address is left alone and the workspace keeps its tabs.", () => {
  const { result } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.navigate("/compendium"));
  act(() => result.current.workspace.openNote("B.md", "new-tab"));
  expect(url(result)).toBe("/compendium");
  expect(tabs(result)).toEqual(["A.md", "B.md"]);

  act(() => result.current.navigate("/notes"));
  expect(url(result)).toBe(noteUrl("B.md"));
});

test("Going Back to the note address last seen before leaving Notes shows that note again.", () => {
  const { result } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.navigate("/compendium"));
  act(() => result.current.workspace.openNote("B.md", "new-tab"));
  expect(url(result)).toBe("/compendium");

  act(() => result.current.navigate(-1));
  expect(url(result)).toBe(noteUrl("A.md"));
  expect(result.current.workspace.activePath).toBe("A.md");
  expect(tabs(result)).toEqual(["A.md", "B.md"]);
  expect(question(result)).toBeNull();
});

test("An open and a pane activation in one event both apply.", () => {
  const { result } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.splitWithNote("pane-1", "right", "B.md"));
  const [first, second] = result.current.workspace.state.panes;
  expect(result.current.workspace.state.activePaneId).toBe(second!.id);

  act(() => {
    result.current.workspace.openNote("C.md", "new-tab", { paneId: first!.id });
    result.current.workspace.activatePane(first!.id);
  });
  expect(tabs(result, 0)).toEqual(["A.md", "C.md"]);
  expect(result.current.workspace.state.activePaneId).toBe(first!.id);
  expect(result.current.workspace.activePath).toBe("C.md");
  expect(url(result)).toBe(noteUrl("C.md"));
});

test("Leaving drafts says whether they stay recoverable, for exactly the tabs being left.", () => {
  const describe = vi.fn<(tabIds: string[]) => LeaveProtection>().mockReturnValue("recoverable");
  describeLeave = describe;
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.openNote("B.md", "new-tab"));
  const [a, b] = result.current.workspace.state.panes[0]!.tabs;
  dirty = new Set([a!.id, b!.id]);
  rerender();

  act(() => result.current.workspace.closeTab("pane-1", a!.id));
  expect(describe).toHaveBeenLastCalledWith([a!.id]);
  expect(question(result)?.message).toBe(
    "Leave this note with unsaved changes? The draft stays recoverable in this browser until you restore or discard it.",
  );
  answer(result, false);

  // A failed checkpoint means leaving loses the changes, and the question says that instead.
  describe.mockReturnValue("unprotected");
  act(() => result.current.workspace.openNote("C.md"));
  expect(describe).toHaveBeenLastCalledWith([b!.id]);
  expect(question(result)?.message).toBe(
    "Discard your unsaved changes to this note? A recovery copy could not be kept in this browser, so the changes will be lost.",
  );
  answer(result, false);
  expect(tabs(result)).toEqual(["A.md", "B.md"]);

  act(() => result.current.navigate(noteUrl("D.md")));
  expect(describe).toHaveBeenLastCalledWith([b!.id]);
  expect(describe).toHaveBeenCalledTimes(3);
  answer(result, false);
  expect(url(result)).toBe(noteUrl("B.md"));

  describe.mockReturnValue("recoverable");
  act(() => result.current.workspace.splitWithNote("pane-1", "right", "E.md"));
  act(() => result.current.workspace.closePane("pane-1"));
  expect(describe).toHaveBeenLastCalledWith([a!.id, b!.id]);
  expect(question(result)?.message).toBe(
    "Leave 2 notes with unsaved changes? Their drafts stay recoverable in this browser until you restore or discard them.",
  );
  answer(result, false);
  expect(result.current.workspace.state.panes).toHaveLength(2);

  // Clean tabs never ask, so recovery is not consulted for them.
  describe.mockClear();
  act(() => result.current.workspace.closeTab(result.current.workspace.state.panes[1]!.id, activeTabId(result)));
  expect(describe).not.toHaveBeenCalled();
});


/** Runs a leave request and gives the GM's answer to the question it asks. */
function leave(result: Rendered, request: () => void, yes: boolean) {
  act(request);
  expect(question(result)).not.toBeNull();
  answer(result, yes);
}

/** One tab with A, then B in its place (so Back has A), dirty; a second pane with C. */
function draftOnB() {
  const view = renderWorkspace(noteUrl("A.md"));
  act(() => view.result.current.workspace.openNote("B.md"));
  act(() => view.result.current.workspace.splitWithNote("pane-1", "right", "C.md"));
  act(() => view.result.current.workspace.activatePane("pane-1"));
  dirty = new Set([activeTabId(view.result)]);
  view.rerender();
  return view;
}

const leaveEntries: [string, (result: Rendered) => void, (result: Rendered) => void, (result: Rendered) => void][] = [
  [
    "a plain open",
    result => result.current.workspace.openNote("D.md"),
    result => {
      expect(tabs(result)).toEqual(["D.md"]);
      expect(url(result)).toBe(noteUrl("D.md"));
    },
    result => {
      expect(tabs(result)).toEqual(["B.md"]);
      expect(url(result)).toBe(noteUrl("B.md"));
    },
  ],
  [
    "the tab's Back",
    result => result.current.workspace.navigateNoteHistory("pane-1", "back"),
    result => {
      expect(tabs(result)).toEqual(["A.md"]);
      expect(url(result)).toBe(noteUrl("A.md"));
    },
    result => {
      expect(tabs(result)).toEqual(["B.md"]);
      expect(url(result)).toBe(noteUrl("B.md"));
    },
  ],
  [
    "closing the tab",
    result => result.current.workspace.closeTab("pane-1", activeTabId(result)),
    // Its pane had no other tab, so the pane goes with it.
    result => expect(result.current.workspace.state.panes.map(p => p.tabs.map(t => t.path))).toEqual([["C.md"]]),
    result => expect(tabs(result)).toEqual(["B.md"]),
  ],
  [
    "closing the pane",
    result => result.current.workspace.closePane("pane-1"),
    result => {
      expect(result.current.workspace.state.panes).toHaveLength(1);
      expect(url(result)).toBe(noteUrl("C.md"));
    },
    result => {
      expect(result.current.workspace.state.panes).toHaveLength(2);
      expect(url(result)).toBe(noteUrl("B.md"));
    },
  ],
  [
    "a followed address",
    result => result.current.navigate(noteUrl("D.md")),
    result => {
      expect(tabs(result)).toEqual(["D.md"]);
      expect(url(result)).toBe(noteUrl("D.md"));
    },
    result => {
      expect(tabs(result)).toEqual(["B.md"]);
      // Staying writes the note being kept back to the address.
      expect(url(result)).toBe(noteUrl("B.md"));
    },
  ],
];

test.each(leaveEntries)("Leaving a draft by %s asks once; yes leaves it, no keeps it.", (_, request, left, kept) => {
  const no = draftOnB();
  leave(no.result, () => request(no.result), false);
  expect(question(no.result)).toBeNull();
  kept(no.result);
  expect(tabs(no.result, 1)).toEqual(["C.md"]);
  no.unmount();

  const yes = draftOnB();
  leave(yes.result, () => request(yes.result), true);
  expect(question(yes.result)).toBeNull();
  left(yes.result);
});

test.each<[LeaveProtection, number, string]>([
  ["recoverable", 1, "Leave this note with unsaved changes? The draft stays recoverable in this browser until you restore or discard it."],
  ["recoverable", 2, "Leave 2 notes with unsaved changes? Their drafts stay recoverable in this browser until you restore or discard them."],
  ["unprotected", 1, "Discard your unsaved changes to this note? A recovery copy could not be kept in this browser, so the changes will be lost."],
  ["unprotected", 2, "Discard your unsaved changes to 2 notes? Recovery copies could not be kept in this browser, so the changes will be lost."],
  ["unavailable", 1, "Discard your unsaved changes to this note?"],
  ["unavailable", 2, "Discard your unsaved changes to 2 notes?"],
])("A %s leave of %i note(s) asks in today's words.", (protection, count, text) => {
  describeLeave = () => protection;
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.openNote("B.md", "new-tab"));
  dirty = new Set(result.current.workspace.state.panes[0]!.tabs.slice(0, count).map(t => t.id));
  act(() => result.current.workspace.splitWithNote("pane-1", "right", "C.md"));
  rerender();
  act(() => result.current.workspace.closePane("pane-1"));
  expect(question(result)?.message).toBe(text);
});

test("What an open does next runs in the same tick without a draft, after a yes over one, and never after a no.", () => {
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  const opened = vi.fn();
  act(() => {
    result.current.workspace.openNote("B.md", "replace-active", { onOpen: opened });
    expect(opened).toHaveBeenCalledTimes(1);
  });
  dirty = new Set([activeTabId(result)]);
  rerender();

  act(() => result.current.workspace.openNote("C.md", "replace-active", { onOpen: opened }));
  expect(opened).toHaveBeenCalledTimes(1);
  answer(result, false);
  expect(opened).toHaveBeenCalledTimes(1);

  act(() => result.current.workspace.openNote("C.md", "replace-active", { onOpen: opened }));
  answer(result, true);
  expect(opened).toHaveBeenCalledTimes(2);
  expect(result.current.workspace.activePath).toBe("C.md");
});

test("A second leave request replaces the open question; only the newer one acts on a yes.", () => {
  const { result } = draftOnB();
  const first = vi.fn();
  act(() => result.current.workspace.openNote("D.md", "replace-active", { onOpen: first }));
  act(() => result.current.workspace.closeTab("pane-1", activeTabId(result)));
  expect(question(result)?.message).toBe("Discard your unsaved changes to this note?");
  answer(result, true);
  expect(first).not.toHaveBeenCalled();
  expect(result.current.workspace.state.panes.map(p => p.tabs.map(t => t.path))).toEqual([["C.md"]]);
});

test("A followed address that a click's question replaces is written back; a newer address replaces it quietly.", () => {
  const { result } = draftOnB();
  act(() => result.current.navigate(noteUrl("D.md")));
  expect(question(result)).not.toBeNull();
  act(() => result.current.navigate(noteUrl("E.md")));
  expect(url(result)).toBe(noteUrl("E.md"));
  answer(result, true);
  expect(tabs(result)).toEqual(["E.md"]);

  const other = draftOnB();
  act(() => other.result.current.navigate(noteUrl("D.md")));
  act(() => other.result.current.workspace.closeTab("pane-1", activeTabId(other.result)));
  // The held address gave way to the newer question, so the address names the draft's note again.
  expect(url(other.result)).toBe(noteUrl("B.md"));
  expect(question(other.result)).not.toBeNull();
  answer(other.result, false);
  expect(tabs(other.result)).toEqual(["B.md"]);
  expect(question(other.result)).toBeNull();
});

test("A question whose draft is gone closes and does not come back when the tab has a draft again.", () => {
  const view = draftOnB();
  const tabId = activeTabId(view.result);
  act(() => view.result.current.workspace.closeTab("pane-1", tabId));
  expect(question(view.result)).not.toBeNull();

  dirty = new Set();
  view.rerender();
  expect(question(view.result)).toBeNull();
  dirty = new Set([tabId]);
  view.rerender();
  expect(question(view.result)).toBeNull();
  expect(tabs(view.result)).toEqual(["B.md"]);
});

test("Leaving Notes drops an open question without acting on it.", () => {
  const { result } = draftOnB();
  act(() => result.current.workspace.closePane("pane-1"));
  expect(question(result)).not.toBeNull();
  act(() => result.current.navigate("/compendium"));
  expect(question(result)).toBeNull();
  act(() => result.current.navigate(noteUrl("B.md")));
  expect(question(result)).toBeNull();
  expect(result.current.workspace.state.panes).toHaveLength(2);
});
