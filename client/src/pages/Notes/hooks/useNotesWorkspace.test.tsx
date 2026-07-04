import { act, renderHook } from "@testing-library/react";
import { BrowserRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { renderHookWithProviders } from "src/test/render.js";
import { getActiveNotePath } from "../services/workspaceState.js";
import type { LeaveProtection } from "./useDraftRecovery.js";
import { useNotesWorkspace } from "./useNotesWorkspace.js";

const noteUrl = (path: string) => "/notes?" + new URLSearchParams({ note: path }).toString();

let dirty = new Set<string>();
let describeLeave: ((tabIds: string[]) => LeaveProtection) | undefined;
const confirmSpy = vi.spyOn(window, "confirm");

beforeEach(() => {
  dirty = new Set();
  describeLeave = undefined;
  confirmSpy.mockReset().mockReturnValue(true);
});

afterEach(() => confirmSpy.mockReset());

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
  expect(confirmSpy).not.toHaveBeenCalled();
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
  confirmSpy.mockReturnValue(false);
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
  expect(confirmSpy).not.toHaveBeenCalled();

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
  expect(confirmSpy).not.toHaveBeenCalled();
});

test("Back to a note that is not open replaces the active tab, and asks first when that tab has a draft.", () => {
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.openNote("B.md"));
  expect(tabs(result)).toEqual(["B.md"]);
  act(() => result.current.workspace.closeTab("pane-1", activeTabId(result)));
  act(() => result.current.workspace.openNote("C.md"));
  dirty = new Set([activeTabId(result)]);
  rerender();

  confirmSpy.mockReturnValue(false);
  act(() => result.current.navigate(noteUrl("D.md")));
  expect(confirmSpy).toHaveBeenCalledWith("Discard your unsaved changes to this note?");
  expect(tabs(result)).toEqual(["C.md"]);
  expect(url(result)).toBe(noteUrl("C.md"));

  confirmSpy.mockReturnValue(true);
  act(() => result.current.navigate(noteUrl("D.md")));
  expect(tabs(result)).toEqual(["D.md"]);
  expect(url(result)).toBe(noteUrl("D.md"));
});

test("A plain open over a draft asks first and stays put when declined; a new tab never asks.", () => {
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  dirty = new Set([activeTabId(result)]);
  rerender();

  confirmSpy.mockReturnValue(false);
  act(() => result.current.workspace.openNote("B.md"));
  expect(confirmSpy).toHaveBeenCalledTimes(1);
  expect(tabs(result)).toEqual(["A.md"]);
  expect(url(result)).toBe(noteUrl("A.md"));

  act(() => result.current.workspace.openNote("B.md", "new-tab"));
  expect(confirmSpy).toHaveBeenCalledTimes(1);
  expect(tabs(result)).toEqual(["A.md", "B.md"]);

  confirmSpy.mockReturnValue(true);
  act(() => result.current.workspace.openNote("A.md"));
  expect(confirmSpy).toHaveBeenCalledTimes(1);
  expect(result.current.workspace.activePath).toBe("A.md");
});

test("Closing a dirty tab asks first and keeps the tab when declined.", () => {
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.openNote("B.md", "new-tab"));
  const [a] = result.current.workspace.state.panes[0]!.tabs;
  dirty = new Set([a!.id]);
  rerender();

  confirmSpy.mockReturnValue(false);
  act(() => result.current.workspace.closeTab("pane-1", a!.id));
  expect(confirmSpy).toHaveBeenCalledWith("Discard your unsaved changes to this note?");
  expect(tabs(result)).toEqual(["A.md", "B.md"]);

  confirmSpy.mockReturnValue(true);
  act(() => result.current.workspace.closeTab("pane-1", a!.id));
  expect(tabs(result)).toEqual(["B.md"]);
});

test("Closing a clean tab does not ask, and closing the last tab empties the address.", () => {
  const { result } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.closeTab("pane-1", activeTabId(result)));
  expect(confirmSpy).not.toHaveBeenCalled();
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

  confirmSpy.mockReturnValue(false);
  act(() => result.current.workspace.closePane(paneId));
  expect(confirmSpy).toHaveBeenCalledTimes(1);
  expect(confirmSpy).toHaveBeenCalledWith("Discard your unsaved changes to 2 notes?");
  expect(result.current.workspace.state.panes).toHaveLength(2);

  confirmSpy.mockReturnValue(true);
  act(() => result.current.workspace.closePane(paneId));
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
  expect(confirmSpy).not.toHaveBeenCalled();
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
  expect(confirmSpy).not.toHaveBeenCalled();
});

test("An open and a pane activation in one event both apply.", () => {
  const { result } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.splitWithNote("pane-1", "right", "B.md"));
  const [first, second] = result.current.workspace.state.panes;
  expect(result.current.workspace.state.activePaneId).toBe(second!.id);

  act(() => {
    result.current.workspace.openNote("C.md", "new-tab", first!.id);
    result.current.workspace.activatePane(first!.id);
  });
  expect(tabs(result, 0)).toEqual(["A.md", "C.md"]);
  expect(result.current.workspace.state.activePaneId).toBe(first!.id);
  expect(result.current.workspace.activePath).toBe("C.md");
  expect(url(result)).toBe(noteUrl("C.md"));
});

test("Leaving drafts says whether they stay recoverable, for exactly the tabs being left.", () => {
  const leave = vi.fn<(tabIds: string[]) => LeaveProtection>().mockReturnValue("recoverable");
  describeLeave = leave;
  const { result, rerender } = renderWorkspace(noteUrl("A.md"));
  act(() => result.current.workspace.openNote("B.md", "new-tab"));
  const [a, b] = result.current.workspace.state.panes[0]!.tabs;
  dirty = new Set([a!.id, b!.id]);
  rerender();

  confirmSpy.mockReturnValue(false);
  act(() => result.current.workspace.closeTab("pane-1", a!.id));
  expect(leave).toHaveBeenLastCalledWith([a!.id]);
  expect(confirmSpy).toHaveBeenLastCalledWith(
    "Leave this note with unsaved changes? The draft stays recoverable in this browser until you restore or discard it.",
  );

  // A failed checkpoint means leaving loses the changes, and the question says that instead.
  leave.mockReturnValue("unprotected");
  act(() => result.current.workspace.openNote("C.md"));
  expect(leave).toHaveBeenLastCalledWith([b!.id]);
  expect(confirmSpy).toHaveBeenLastCalledWith(
    "Discard your unsaved changes to this note? A recovery copy could not be kept in this browser, so the changes will be lost.",
  );
  expect(tabs(result)).toEqual(["A.md", "B.md"]);

  act(() => result.current.navigate(noteUrl("D.md")));
  expect(leave).toHaveBeenLastCalledWith([b!.id]);
  expect(confirmSpy).toHaveBeenCalledTimes(3);
  expect(url(result)).toBe(noteUrl("B.md"));

  leave.mockReturnValue("recoverable");
  act(() => result.current.workspace.splitWithNote("pane-1", "right", "E.md"));
  act(() => result.current.workspace.closePane("pane-1"));
  expect(leave).toHaveBeenLastCalledWith([a!.id, b!.id]);
  expect(confirmSpy).toHaveBeenLastCalledWith(
    "Leave 2 notes with unsaved changes? Their drafts stay recoverable in this browser until you restore or discard them.",
  );
  expect(result.current.workspace.state.panes).toHaveLength(2);

  // Clean tabs never ask, so recovery is not consulted for them.
  leave.mockClear();
  act(() => result.current.workspace.closeTab(result.current.workspace.state.panes[1]!.id, activeTabId(result)));
  expect(leave).not.toHaveBeenCalled();
});
