import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { BrowserRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderHookWithProviders } from "src/test/render.js";
import { getActiveNotePath, getActiveTab, NOTE_LINK_STATE, type PositionOf } from "../services/workspaceState.js";
import type { LeaveProtection } from "./useDraftRecovery.js";
import { useNotesWorkspace } from "./useNotesWorkspace.js";

const noteUrl = (path: string) => "/notes?" + new URLSearchParams({ note: path }).toString();

let dirty = new Set<string>();
let describeLeave: ((tabIds: string[]) => LeaveProtection) | undefined;

beforeEach(() => {
  dirty = new Set();
  describeLeave = undefined;
});

function renderWorkspace(route = "/notes", positionOf?: PositionOf) {
  return renderHookWithProviders(
    () => {
      const workspace = useNotesWorkspace(dirty, describeLeave, positionOf);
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

test.each(["reader", "editor"])("A repeated %s link into another tab keeps its prior passage one Back away.", source => {
  const positions = new Map<string, { scrollTop: number; passage: null }>();
  const { result } = renderWorkspace(noteUrl("Harbor.md") + "#Secrets", id => positions.get(id));
  const harbor = activeTabId(result);
  const pane = result.current.workspace.state.activePaneId;
  positions.set(harbor, { scrollTop: 140, passage: null });
  const docks = () => source === "reader"
    ? void result.current.navigate(noteUrl("Harbor.md") + "#Docks", { state: NOTE_LINK_STATE })
    : result.current.workspace.openNote("Harbor.md", "new-tab", { fragment: "Docks" });
  act(() => result.current.workspace.openNote("Log.md", "new-tab"));
  act(docks);
  expect(activeTabId(result)).toBe(harbor);
  expect(result.current.location.hash).toBe("#Docks");
  positions.set(harbor, { scrollTop: 320, passage: null });
  act(() => result.current.workspace.navigateNoteHistory(pane, "back"));
  expect(result.current.location.hash).toBe("#Secrets");
  expect(getActiveTab(result.current.workspace.state)?.arrival?.position?.scrollTop).toBe(140);
  act(() => result.current.workspace.navigateNoteHistory(pane, "forward"));
  expect(result.current.location.hash).toBe("#Docks");
  expect(getActiveTab(result.current.workspace.state)?.arrival?.position?.scrollTop).toBe(320);

  act(() => result.current.workspace.openNote("Log.md"));
  act(docks);
  act(() => result.current.workspace.navigateNoteHistory(pane, "back"));
  expect(result.current.location.hash).toBe("#Secrets");
});

test("A fresh passage tab starts there, and browser Back and Forward follow its next block link.", () => {
  const { result } = renderWorkspace(noteUrl("Log.md"));
  act(() => result.current.workspace.openNote("Harbor.md", "new-tab", { fragment: "Secrets" }));
  const pane = result.current.workspace.state.activePaneId;
  act(() => result.current.workspace.navigateNoteHistory(pane, "back"));
  expect(result.current.location.hash).toBe("#Secrets");
  act(() => result.current.workspace.openNote("Harbor.md", "replace-active", { fragment: "^dock" }));
  act(() => result.current.navigate(-1));
  expect(result.current.workspace.address.fragment).toBe("Secrets");
  act(() => result.current.navigate(1));
  expect(result.current.workspace.address.fragment).toBe("^dock");
  act(() => result.current.workspace.navigateNoteHistory(pane, "back"));
  expect(result.current.location.hash).toBe("#Secrets");
  act(() => result.current.workspace.openNote("Harbor.md"));
  expect(result.current.location.hash).toBe("");
  act(() => result.current.workspace.navigateNoteHistory(pane, "forward"));
  expect(result.current.workspace.address.fragment).toBe("^dock");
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

test("X25: when a storage change leaves the draft without a copy, the open question turns into a danger Discard that still leaves.", () => {
  let protection: LeaveProtection = "recoverable";
  describeLeave = () => protection;
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  dirty = new Set([activeTabId(result)]);
  rerender();
  act(() => result.current.workspace.openNote("B.md"));
  expect(question(result)).toMatchObject({ title: "Leave unsaved note?", confirmLabel: "Leave", danger: false });

  protection = "unprotected";
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key: null })); });
  expect(question(result)).toMatchObject({
    title: "Discard unsaved changes?",
    message: "Discard your unsaved changes to this note? A recovery copy could not be kept in this browser, so the changes will be lost.",
    confirmLabel: "Discard",
    danger: true,
  });

  answer(result, true);
  expect(question(result)).toBeNull();
  expect(tabs(result)).toEqual(["B.md"]);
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

// E24: a declined leave of a browser history step or a followed address leaves the browser history
// as it was. These run on the real (jsdom) history, as the app's BrowserRouter does.
/** Each render's address while a leave question was showing, from `renderInBrowserHistory`. */
let renderedQuestions: string[] = [];
function renderInBrowserHistory() {
  window.history.replaceState(null, "", noteUrl("A.md"));
  renderedQuestions = [];
  return renderHook(
    () => {
      const rendered = { workspace: useNotesWorkspace(dirty, describeLeave), location: useLocation(), navigate: useNavigate() };
      if (rendered.workspace.leaveQuestion) renderedQuestions.push(rendered.location.search);
      return rendered;
    },
    { wrapper: BrowserRouter },
  );
}

/** Index of the current entry in the browser history, as React Router stores it. */
const historyIndex = () => (window.history.state as { idx?: number } | null)?.idx;

/** Runs `move` and waits for the browser history step it makes. */
const traverse = (move: () => void) => act(async () => {
  const popped = new Promise<void>(resolve => window.addEventListener("popstate", () => resolve(), { once: true }));
  move();
  await popped;
});

describe("E24: a declined leave", () => {
  let previousAddress = "";
  let previousState: unknown = null;
  beforeEach(() => {
    previousAddress = window.location.href;
    previousState = window.history.state;
  });
  afterEach(() => {
    cleanup();
    window.history.replaceState(previousState, "", previousAddress);
  });

  /** History [A, B, C] with C current; the tab returned by `draftOn` gets a draft. */
  function onC() {
    const rendered = renderInBrowserHistory();
    const { result } = rendered;
    act(() => result.current.workspace.openNote("B.md"));
    act(() => result.current.workspace.openNote("C.md"));
    expect(historyIndex()).toBe(2);
    return { ...rendered, length: window.history.length };
  }
  const markDraft = (rendered: ReturnType<typeof onC>) => {
    dirty = new Set([activeTabId(rendered.result)]);
    rendered.rerender();
  };
  test("on a browser Back returns to a passage address with its hash.", async () => {
    const rendered = onC();
    const { result } = rendered;
    const followed = noteUrl("C.md") + "#North";
    act(() => result.current.navigate(followed, { state: { noteLink: true } }));
    markDraft(rendered);

    await traverse(() => window.history.back());
    // Within the note: the draft is not left, so nothing is asked.
    expect(question(result)).toBeNull();
    await traverse(() => window.history.forward());
    await traverse(() => window.history.go(-2));
    expect(url(result)).toBe(noteUrl("B.md"));
    expect(question(result)).not.toBeNull();

    act(() => result.current.workspace.leaveQuestion!.onCancel());
    await waitFor(() => expect(historyIndex()).toBe(3));
    expect(url(result)).toBe(noteUrl("C.md"));
    expect(window.location.hash).toBe("#North");
    expect(question(result)).toBeNull();
  });

  /** Cancel, then wait until the browser has stepped back to C. */
  const cancelBackTo = async (result: ReturnType<typeof onC>["result"], path: string, index: number) => {
    act(() => result.current.workspace.leaveQuestion!.onCancel());
    await waitFor(() => expect(historyIndex()).toBe(index));
    expect(url(result)).toBe(noteUrl(path));
    expect(question(result)).toBeNull();
  };

  test("on a browser Back returns to the entry it came from, so the next Back asks again about the same note.", async () => {
    const rendered = onC();
    const { result } = rendered;
    markDraft(rendered);

    await traverse(() => window.history.back());
    expect(url(result)).toBe(noteUrl("B.md"));
    expect(question(result)).not.toBeNull();

    await cancelBackTo(result, "C.md", 2);
    expect(tabs(result)).toEqual(["C.md"]);
    expect(window.history.length).toBe(rendered.length);

    await traverse(() => window.history.back());
    expect(url(result)).toBe(noteUrl("B.md"));
    expect(question(result)).not.toBeNull();
    answer(result, true);
    expect(tabs(result)).toEqual(["B.md"]);
    expect(historyIndex()).toBe(1);
  });

  test("on a browser Forward returns to the entry it came from.", async () => {
    const rendered = onC();
    const { result } = rendered;
    await traverse(() => window.history.back());
    expect(tabs(result)).toEqual(["B.md"]);
    markDraft(rendered);

    await traverse(() => window.history.forward());
    expect(url(result)).toBe(noteUrl("C.md"));
    expect(question(result)).not.toBeNull();

    await cancelBackTo(result, "B.md", 1);
    expect(tabs(result)).toEqual(["B.md"]);
    await traverse(() => window.history.forward());
    expect(question(result)).not.toBeNull();
    expect(window.history.length).toBe(rendered.length);
  });

  test("on a followed address leaves no second entry of the note behind it.", async () => {
    const rendered = onC();
    const { result } = rendered;
    markDraft(rendered);

    act(() => result.current.navigate(noteUrl("D.md")));
    expect(historyIndex()).toBe(3);
    expect(question(result)).not.toBeNull();

    await cancelBackTo(result, "C.md", 2);
    expect(tabs(result)).toEqual(["C.md"]);
    await traverse(() => window.history.back());
    expect(url(result)).toBe(noteUrl("B.md"));
    expect(question(result)).not.toBeNull();
  });

  test("on a browser Back shows no question while its own step back lands.", async () => {
    const rendered = onC();
    const { result } = rendered;
    markDraft(rendered);

    await traverse(() => window.history.back());
    expect(question(result)).not.toBeNull();
    renderedQuestions = [];
    await cancelBackTo(result, "C.md", 2);
    expect(renderedQuestions).toEqual([]);
  });

  test("followed by a second Back before the step back has rendered asks again about the same note.", async () => {
    const rendered = onC();
    const { result } = rendered;
    markDraft(rendered);

    await traverse(() => window.history.back());
    expect(question(result)).not.toBeNull();
    answer(result, false);
    // The step back to C lands, and a second Back lands too, before React renders either location.
    await act(async () => {
      await new Promise<void>(resolve => {
        const onPop = () => {
          if (historyIndex() === 2) return window.history.back();
          window.removeEventListener("popstate", onPop);
          resolve();
        };
        window.addEventListener("popstate", onPop);
      });
    });
    expect(historyIndex()).toBe(1);
    expect(url(result)).toBe(noteUrl("B.md"));
    expect(tabs(result)).toEqual(["C.md"]);
    expect(question(result)).not.toBeNull();

    await cancelBackTo(result, "C.md", 2);
    expect(tabs(result)).toEqual(["C.md"]);
    expect(window.history.length).toBe(rendered.length);
    await traverse(() => window.history.back());
    answer(result, true);
    expect(tabs(result)).toEqual(["B.md"]);
    expect(historyIndex()).toBe(1);
  });

  test("after two Backs returns to the entry the first one left, and the replaced question is not written back.", async () => {
    const rendered = onC();
    const { result } = rendered;
    markDraft(rendered);

    await traverse(() => window.history.back());
    await traverse(() => window.history.back());
    expect(url(result)).toBe(noteUrl("A.md"));
    expect(historyIndex()).toBe(0);

    await cancelBackTo(result, "C.md", 2);
    expect(tabs(result)).toEqual(["C.md"]);
    expect(window.history.length).toBe(rendered.length);
  });

  test("that arrived by replace writes the note back over that entry, as before.", async () => {
    const rendered = onC();
    const { result } = rendered;
    markDraft(rendered);

    act(() => result.current.navigate(noteUrl("D.md"), { replace: true }));
    expect(question(result)).not.toBeNull();
    answer(result, false);
    expect(url(result)).toBe(noteUrl("C.md"));
    expect(historyIndex()).toBe(2);
    expect(window.history.length).toBe(rendered.length);
  });

  test("whose entry a newer address has overwritten writes the note back over the current entry.", async () => {
    const rendered = onC();
    const { result } = rendered;
    markDraft(rendered);

    await traverse(() => window.history.back());
    await traverse(() => window.history.back());
    // A link followed while the question is open drops B's and C's entries from the history.
    act(() => result.current.navigate(noteUrl("D.md")));
    expect(historyIndex()).toBe(1);
    answer(result, false);
    expect(url(result)).toBe(noteUrl("C.md"));
    expect(historyIndex()).toBe(1);
    expect(question(result)).toBeNull();
    expect(tabs(result)).toEqual(["C.md"]);
  });

  test("whose entry another address replaced writes the note back over the current entry.", async () => {
    const rendered = onC();
    const { result } = rendered;
    markDraft(rendered);

    act(() => result.current.navigate(noteUrl("D.md"), { replace: true }));
    await traverse(() => window.history.back());
    expect(url(result)).toBe(noteUrl("B.md"));
    answer(result, false);
    expect(url(result)).toBe(noteUrl("C.md"));
    expect(historyIndex()).toBe(1);
    expect(question(result)).toBeNull();
    expect(tabs(result)).toEqual(["C.md"]);
  });

  test("of a note address reached from another page keeps the GM in Notes on the draft's note, as before.", async () => {
    const rendered = onC();
    const { result } = rendered;
    markDraft(rendered);

    act(() => result.current.navigate("/compendium"));
    act(() => result.current.navigate(noteUrl("D.md")));
    expect(question(result)).not.toBeNull();
    answer(result, false);
    expect(url(result)).toBe(noteUrl("C.md"));
    expect(historyIndex()).toBe(4);
    expect(tabs(result)).toEqual(["C.md"]);
  });

  test("replaced by another question steps back at once, and Leave then opens that request's note.", async () => {
    const rendered = onC();
    const { result } = rendered;
    markDraft(rendered);

    await traverse(() => window.history.back());
    await traverse(() => result.current.workspace.openNote("E.md"));
    expect(url(result)).toBe(noteUrl("C.md"));
    expect(historyIndex()).toBe(2);
    expect(question(result)).not.toBeNull();

    answer(result, true);
    expect(tabs(result)).toEqual(["E.md"]);
    expect(url(result)).toBe(noteUrl("E.md"));
    expect(historyIndex()).toBe(3);
  });
});
