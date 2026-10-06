import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { installMatchMedia } from "src/test/fakes/matchMedia.js";
import { createEditorBuffer } from "./SheetEditContext.js";
import { createSheetDraftState, type SheetDraftState } from "./sheetDraft.js";
import { placeIssues, type PlacedIssue } from "./issues.js";
import { useRecordEditor } from "./useRecordEditor.js";

type Draft = { name: string };
type Modes = Record<string, never>;
type Issue = { path: string; message: string };

// A path "a.b" is fixed by the editor "editor:a.b" and focuses the field "field:a.b", unless it names none.
const placement = {
  issueTargetId: (path: string) => (path === "none" ? null : `editor:${path}`),
  issueFocusId: (path: string) => (path.endsWith(".plain") ? null : `field:${path}`),
  describePath: (path: string) => path,
};

const state: SheetDraftState<Draft, Modes> = createSheetDraftState<Draft, Modes>({ draft: { name: "Mara" }, modes: {} });

/** The hook as an editor mounts it, with the sheet's reducers and a viewer that needs nothing. */
const mount = () => {
  const buffer = createEditorBuffer();
  return renderHook(() => useRecordEditor<Draft, Modes, SheetDraftState<Draft, Modes>, Issue>({
    state,
    onChange: () => undefined,
    saveProgress: { pending: false, error: null },
    buffer,
    ref: null,
    viewer: { userId: 1, isGm: true, campaignId: null },
    isNew: false,
    reduce: current => current,
    validate: () => ({ ok: true }),
    placeIssues: (issues, draft) => placeIssues(issues, draft, placement) as PlacedIssue[],
    focusIssue: () => undefined,
    savingMessage: "Saving.",
    discardName: draft => draft.name,
    onCancel: () => undefined,
  }));
};

/** A live control the sheet drew for `ids`, as its field registers it. */
const registerControl = (editor: ReturnType<typeof mount>["result"], ...ids: string[]) => {
  const control = document.createElement("button");
  document.body.append(control);
  act(() => {
    editor.current.edit.registerLive(ids, control);
  });
  return control;
};

beforeEach(() => {
  installMatchMedia(1280, { pointer: "coarse" });
});
afterEach(() => {
  document.body.replaceChildren();
});

describe("a server rejection in the targets presentation", () => {
  test("the control named by the issue's focus id takes focus, and no editor opens", () => {
    const { result } = mount();
    const control = registerControl(result, "field:a.b");
    act(() => {
      result.current.rejectSave([{ path: "a.b", message: "Bad." }]);
    });
    expect(control).toHaveFocus();
    expect(result.current.edit.activeId).toBeNull();
  });

  test("an issue without a focus id focuses the control of its target id", () => {
    const { result } = mount();
    const control = registerControl(result, "editor:a.plain");
    act(() => {
      result.current.rejectSave([{ path: "a.plain", message: "Bad." }]);
    });
    expect(control).toHaveFocus();
    expect(result.current.edit.activeId).toBeNull();
  });
});
