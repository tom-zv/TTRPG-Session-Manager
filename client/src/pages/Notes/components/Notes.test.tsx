import { act, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { NoteDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import type { User } from "src/api/types.js";
import { installLayoutApis, installMatchMedia, setViewportWidth } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { createDraftRecoveryController } from "../hooks/useDraftRecovery.js";
import { textareaValue } from "../hooks/useNoteDraft.js";
import {
  createDraftRecoveryStore,
  draftRecoveryStore,
  type DraftRecoveryInput,
  type DraftRecoveryScope,
  type StorageLike,
} from "../services/draftRecovery.js";
import { createNoteTabSessions, startNoteEdit, withDraft } from "../services/noteTabSession.js";
import * as noteMarkdown from "./NoteMarkdown/NoteMarkdown.js";
import { Notes } from "./Notes.js";

const atlas = "Campaign/Atlas & Coast.md";
const session = "Campaign/Archive/Session One.md";
const overview = "Overview.md";
const tree: NoteTreeDTO = {
  configured: true,
  vaultId: "fixture-vault",
  notes: ["Atlas Primer.md", session, atlas, overview, "Vault Atlas/Sidebar.md"].map(path => ({ path })),
  assets: [],
  truncated: false,
};

const KEEPS_RECOVERY_COPY = "Leave this note with unsaved changes? The draft stays recoverable in this browser until you restore or discard it.";
const noteUrl = (path: string) => "/notes?" + new URLSearchParams({ note: path }).toString();
const noteDto = (path: string, content: string): NoteDTO => ({ path, content, hash: "fixture-hash" });
const treeResponse = () => http.get("/api/notes/tree", () => json(tree));
const reader = () => within(screen.getByRole("region", { name: "Selected note" }));
const paneRegion = (number: number) => screen.getByRole("region", { name: `Pane ${number}` });
const pane = (number: number) => within(paneRegion(number));
const vault = () => within(screen.getByRole("region", { name: "Vault notes" }));

const renderNotes = (route = "/notes", isGm = true) =>
  renderWithProviders(
    <>
      <Notes />
      <RouterProbe />
    </>,
    { route, user: testUser({ isGm }) },
  );

function startDrag(source: HTMLElement) {
  const values = new Map<string, string>();
  const dataTransfer = {
    get types() { return [...values.keys()]; },
    setData: (type: string, value: string) => values.set(type, value),
    getData: (type: string) => values.get(type) ?? "",
  };
  expect(source).toHaveAttribute("draggable", "true");
  fireEvent.dragStart(source, { dataTransfer });
  return dataTransfer;
}

function dragAt(
  type: "dragOver" | "drop",
  target: HTMLElement,
  dataTransfer: ReturnType<typeof startDrag>,
  clientX: number,
) {
  // jsdom falls back to Event for drag events, so coordinates need to be set explicitly.
  const event = createEvent[type](target, { dataTransfer });
  Object.defineProperty(event, "clientX", { value: clientX });
  return fireEvent(target, event);
}

function stubDropRect(target: Element, left: number, width: number) {
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(left, 0, width, 100));
}

async function renderDragWorkspace(width = 1280) {
  installLayoutApis();
  installMatchMedia(width);
  server.use(
    treeResponse(),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json(noteDto(path, `Text of ${path}`));
    }),
  );
  const view = renderNotes(noteUrl(overview));
  await screen.findByText("Text of Overview.md");
  return view;
}

test("An Explorer drop on the right edge previews a split and opens the note in the new pane.", async () => {
  await renderDragWorkspace();
  const primer = await vault().findByRole("button", { name: "Atlas Primer" });
  const target = paneRegion(1);
  stubDropRect(target, 200, 400);
  const dataTransfer = startDrag(primer);
  fireEvent.dragEnter(target, { dataTransfer });
  dragAt("dragOver", target, dataTransfer, 560);
  expect(target.querySelector('[data-drop-zone="split-right"]')).toBeInTheDocument();

  // Moving from the pane itself onto its reader keeps the preview up.
  const note = pane(1).getByRole("region", { name: "Selected note" });
  fireEvent.dragEnter(note, { dataTransfer });
  fireEvent.dragLeave(target, { dataTransfer });
  expect(target.querySelector('[data-drop-zone="split-right"]')).toBeInTheDocument();
  dragAt("drop", note, dataTransfer, 560);

  expect(screen.getAllByRole("tablist")).toHaveLength(2);
  expect(pane(1).getByRole("tab", { name: "Overview", selected: true })).toBeVisible();
  expect(await pane(2).findByText("Text of Atlas Primer.md")).toBeVisible();
  expect(paneRegion(1).querySelector("[data-drop-zone]")).toBeNull();
  expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));
  await go(-1);
  expect(currentUrl()).toBe(noteUrl(overview));
  expect(pane(2).getByRole("tab", { name: "Atlas Primer", selected: true })).toBeVisible();
});

test.each(["narrow screen", "pane limit"])("At the %s, an Explorer edge drop uses the pane center.", async limit => {
  await renderDragWorkspace(limit === "narrow screen" ? 768 : 1280);
  const primer = await vault().findByRole("button", { name: "Atlas Primer" });
  if (limit === "pane limit") {
    fireEvent.click(pane(1).getByRole("button", { name: "Split pane right" }));
    fireEvent.click(pane(1).getByRole("button", { name: "Split pane right" }));
  }
  const target = paneRegion(1);
  stubDropRect(target, 200, 400);
  const dataTransfer = startDrag(primer);
  dragAt("dragOver", target, dataTransfer, 560);
  expect(target.querySelector('[data-drop-zone="center"]')).toBeInTheDocument();
  dragAt("drop", target, dataTransfer, 560);
  expect(await pane(1).findByText("Text of Atlas Primer.md")).toBeVisible();
  expect(screen.getAllByRole("tablist")).toHaveLength(limit === "pane limit" ? 3 : 1);

  fireEvent.click(pane(1).getByRole("tab", { name: "Overview" }));
  dragAt("drop", paneRegion(1), startDrag(primer), 400);
  expect(pane(1).getAllByRole("tab")).toHaveLength(2);
  expect(pane(1).getByRole("tab", { name: "Atlas Primer", selected: true })).toBeVisible();
});

test("An Explorer tab-bar drop inserts at the marked gap and reordering keeps the active tab.", async () => {
  await renderDragWorkspace();
  const primer = await vault().findByRole("button", { name: "Atlas Primer" });
  const list = pane(1).getByRole("tablist");
  const overviewTab = pane(1).getByRole("tab", { name: "Overview" });
  stubDropRect(list.children[0]!, 200, 100);

  const noteDrag = startDrag(primer);
  dragAt("dragOver", list, noteDrag, 225);
  expect(list.children[0]).toHaveAttribute("data-drop-before");
  expect(paneRegion(1).querySelector("[data-drop-zone]")).toBeNull();
  dragAt("drop", list, noteDrag, 225);
  const primerTab = pane(1).getByRole("tab", { name: "Atlas Primer", selected: true });
  expect(pane(1).getAllByRole("tab")).toEqual([primerTab, overviewTab]);

  stubDropRect(list.children[0]!, 200, 100);
  stubDropRect(list.children[1]!, 300, 100);
  const tabDrag = startDrag(overviewTab);
  dragAt("dragOver", list, tabDrag, 225);
  expect(list.children[0]).toHaveAttribute("data-drop-before");
  dragAt("drop", list, tabDrag, 225);
  expect(pane(1).getAllByRole("tab")).toEqual([overviewTab, primerTab]);
  expect(primerTab).toHaveAttribute("aria-selected", "true");
  expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));

  fireEvent.click(pane(1).getByRole("button", { name: "New tab" }));
  const blank = pane(1).getByRole("tab", { name: "New tab", selected: true });
  stubDropRect(list.children[0]!, 200, 100);
  stubDropRect(list.children[1]!, 300, 100);
  stubDropRect(list.children[2]!, 400, 100);
  dragAt("drop", list, startDrag(overviewTab), 400);
  expect(pane(1).getAllByRole("tab")).toEqual([primerTab, overviewTab, blank]);
  expect(blank).toHaveAttribute("aria-selected", "true");
});

test("A blank tab moves between panes and keeps its identity.", async () => {
  await renderDragWorkspace();
  fireEvent.click(await pane(1).findByRole("button", { name: "Split pane right" }));
  fireEvent.click(pane(1).getByRole("button", { name: "New tab" }));
  const blank = pane(1).getByRole("tab", { name: "New tab" });
  const id = blank.id;
  const destination = pane(2).getByRole("tablist");
  stubDropRect(destination.children[0]!, 600, 100);
  dragAt("drop", destination, startDrag(blank), 620);
  expect(pane(1).queryByRole("tab", { name: "New tab" })).toBeNull();
  expect(pane(2).getAllByRole("tab")[0]).toHaveAttribute("id", id);
  expect(pane(2).getByRole("tab", { name: "New tab", selected: true })).toBeVisible();
  expect(currentUrl()).toBe("/notes");
});

test("Dragging text or an audio item leaves the Notes drop targets inactive.", async () => {
  await renderDragWorkspace();
  const target = paneRegion(1);
  const list = pane(1).getByRole("tablist");
  const dataTransfer = {
    types: ["text/plain", "application/json"],
    setData: vi.fn(),
    getData: (type: string) => type === "application/json"
      ? '{"contentType":"file","items":[{"id":41}],"count":1}'
      : "Overview.md",
  };
  expect(dragAt("dragOver", target, dataTransfer, 560)).toBe(true);
  expect(dragAt("dragOver", list, dataTransfer, 225)).toBe(true);
  expect(target.querySelector("[data-drop-zone], [data-drop-before], [data-drop-after]")).toBeNull();
  expect(dragAt("drop", target, dataTransfer, 560)).toBe(true);
  expect(screen.getAllByRole("tablist")).toHaveLength(1);
  expect(pane(1).getAllByRole("tab")).toHaveLength(1);
});

test("A player sees that notes are GM only and no notes request is made.", async () => {
  const requests: string[] = [];
  server.use(
    http.get("/api/notes/tree", ({ request }) => {
      requests.push(request.url);
      return json(tree);
    }),
    http.get("/api/notes/note", ({ request }) => {
      requests.push(request.url);
      return json(noteDto(overview, "GM notes"));
    }),
  );
  renderNotes(noteUrl(overview), false);

  expect(await screen.findByText("Notes are for the GM.")).toBeVisible();
  expect(screen.queryByRole("searchbox", { name: "Filter notes" })).not.toBeInTheDocument();
  expect(requests).toEqual([]);
});

test("When no vault is configured the page explains how to set one up.", async () => {
  server.use(http.get("/api/notes/tree", () => json({ ...tree, configured: false, vaultId: null, notes: [] })));
  renderNotes();

  expect(await screen.findByText("NOTES_VAULT_DIR")).toBeVisible();
  expect(screen.getByText("server/.env")).toBeVisible();
});

test("The tree lists the vault's notes grouped by folder.", async () => {
  const user = userEvent.setup();
  server.use(treeResponse());
  renderNotes();

  const finder = within(await screen.findByRole("region", { name: "Vault notes" }));
  const campaign = finder.getByText("Campaign", { selector: "summary" });
  const campaignFolder = campaign.closest("details")!;
  expect(campaignFolder).not.toHaveAttribute("open");
  await user.click(campaign);
  expect(campaignFolder).toHaveAttribute("open");
  expect(within(campaignFolder).getByRole("button", { name: "Atlas & Coast" })).toBeVisible();
  const archive = within(campaignFolder).getByText("Archive", { selector: "summary" });
  await user.click(archive);
  expect(within(archive.closest("details")!).getByRole("button", { name: "Session One" })).toBeVisible();
  expect(within(campaignFolder).queryByRole("button", { name: "Overview" })).not.toBeInTheDocument();
  expect(finder.getByRole("button", { name: "Overview" })).toBeVisible();
});

test("Typing in the filter narrows the list to notes whose name matches, ignoring case.", async () => {
  const user = userEvent.setup();
  server.use(treeResponse());
  renderNotes();

  await user.type(await screen.findByRole("searchbox", { name: "Filter notes" }), "aTLAs");

  const finder = within(screen.getByRole("region", { name: "Vault notes" }));
  expect(finder.getByRole("button", { name: "Atlas & Coast, Campaign" })).toBeVisible();
  expect(finder.getByRole("button", { name: "Atlas Primer" })).toBeVisible();
  expect(finder.getAllByRole("listitem")).toHaveLength(2);
});

test("Selecting a note shows its text and puts the note in the address.", async () => {
  const user = userEvent.setup();
  server.use(
    treeResponse(),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path");
      return path === atlas || path === overview
        ? json(noteDto(path, path === atlas ? "Atlas and Coast" : "Overview"))
        : apiError(404, "Note not found");
    }),
  );
  renderNotes();

  await user.click(await screen.findByRole("button", { name: "Overview" }));
  expect(await reader().findByText("Overview", { selector: "p" })).toBeVisible();
  expect(currentUrl()).toBe(noteUrl(overview));

  await user.click(screen.getByText("Campaign", { selector: "summary" }));
  const atlasButton = screen.getByRole("button", { name: "Atlas & Coast" });
  await user.click(atlasButton);
  expect(await reader().findByText("Atlas and Coast")).toBeVisible();
  expect(atlasButton).toHaveAttribute("aria-current", "true");
  expect(currentUrl()).toBe(noteUrl(atlas));

  await go(-1);
  expect(await reader().findByText("Overview", { selector: "p" })).toBeVisible();
  expect(currentUrl()).toBe(noteUrl(overview));
});

test("Opening the page with a note in the address shows that note.", async () => {
  server.use(
    treeResponse(),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path");
      return path === session ? json(noteDto(path, "Session One")) : apiError(404, "Note not found");
    }),
  );
  renderNotes(noteUrl(session));

  expect(await screen.findByText("Session One", { selector: "p" })).toBeVisible();
});

test("Selecting a note again fetches the file again, so changed content shows.", async () => {
  const user = userEvent.setup();
  let content = "Before editing";
  server.use(treeResponse(), http.get("/api/notes/note", () => json(noteDto(overview, content))));
  renderNotes();

  const button = await screen.findByRole("button", { name: "Overview" });
  await user.click(button);
  expect(await reader().findByText("Before editing")).toBeVisible();

  content = "After editing";
  await user.click(button);
  expect(await reader().findByText("After editing")).toBeVisible();
});

test("A note that cannot be loaded shows the server's message.", async () => {
  server.use(treeResponse(), http.get("/api/notes/note", () => apiError(404, "Note not found")));
  renderNotes(noteUrl(overview));

  expect(await screen.findByRole("alert")).toHaveTextContent("Note not found");
});

test("After going to another page and back, the page shows the same note.", async () => {
  const user = userEvent.setup();
  let content = "Before switching pages";
  let vault = tree;
  server.use(
    http.get("/api/notes/tree", () => json(vault)),
    http.get("/api/notes/note", () => json(noteDto(overview, content))),
  );
  renderNotes();
  await user.click(await screen.findByRole("button", { name: "Overview" }));
  expect(await reader().findByText("Before switching pages")).toBeVisible();

  await go("/compendium?section=items");
  expect(currentUrl()).toBe("/compendium?section=items");
  content = "After switching pages";
  vault = { ...tree, notes: [...tree.notes, { path: "New note.md" }] };
  await go("/notes");

  expect(await reader().findByText("After switching pages")).toBeVisible();
  expect(await screen.findByRole("button", { name: "New note" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Overview" })).toHaveAttribute("aria-current", "true");
  expect(currentUrl()).toBe(noteUrl(overview));
});

test("Ctrl-click opens another tab, and switching tabs preserves the dirty draft until its close is accepted.", async () => {
  const user = userEvent.setup();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    server.use(
      treeResponse(),
      http.get("/api/notes/note", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        return json(noteDto(path, path === overview ? "Original." : "The primer."));
      }),
    );
    renderNotes(noteUrl(overview));

    const edit = await screen.findByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).toBeEnabled());
    await user.click(edit);
    await user.type(screen.getByRole("textbox", { name: "Note text" }), " My draft.");

    const explorer = within(screen.getByRole("region", { name: "Vault notes" }));
    await user.keyboard("{Control>}");
    await user.click(explorer.getByRole("button", { name: "Atlas Primer" }));
    await user.keyboard("{/Control}");
    expect(await reader().findByText("The primer.")).toBeVisible();
    expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));
    expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull();
    const overviewTab = screen.getByRole("tab", { name: "Overview" });
    expect(overviewTab).toHaveAttribute("data-dirty", "true");
    expect(confirm).not.toHaveBeenCalled();

    expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(false);
    await user.click(overviewTab);
    expect(screen.getByRole("textbox", { name: "Note text" })).toHaveValue("Original. My draft.");

    const close = screen.getByRole("button", { name: "Close Overview" });
    await user.click(close);
    // Closing keeps a local recovery copy, unlike Discard, and the question says so.
    expect(confirm).toHaveBeenCalledWith(KEEPS_RECOVERY_COPY);
    expect(overviewTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("textbox", { name: "Note text" })).toHaveValue("Original. My draft.");
    expect(screen.queryByRole("region", { name: "Recoverable drafts" })).toBeNull();

    confirm.mockReturnValue(true);
    await user.click(close);
    expect(screen.queryByRole("tab", { name: "Overview" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Atlas Primer" })).toHaveAttribute("aria-selected", "true");
    expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(true);
    const kept = within(screen.getByRole("region", { name: "Recoverable drafts" })).getByRole("listitem", { name: overview });
    expect(within(kept).getByRole("button", { name: "Restore" })).toBeVisible();
  } finally {
    confirm.mockRestore();
  }
});

test("Back and Forward follow the selected tab, and opening another note clears only its Forward history.", async () => {
  await renderDragWorkspace();
  const back = pane(1).getByRole("button", { name: "Back" });
  const forward = pane(1).getByRole("button", { name: "Forward" });
  expect(back).toBeDisabled();
  expect(forward).toBeDisabled();

  fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }));
  fireEvent.click(pane(1).getByRole("button", { name: "New tab" }));
  fireEvent.click(vault().getByRole("button", { name: "Overview" }));
  expect(back).toBeDisabled();

  fireEvent.click(pane(1).getByRole("tab", { name: "Atlas Primer" }));
  fireEvent.click(back);
  // The destination is also open in the second tab. Back still acts on the first.
  const [first, second] = pane(1).getAllByRole("tab", { name: "Overview" });
  expect(first).toHaveAttribute("aria-selected", "true");
  expect(second).toHaveAttribute("aria-selected", "false");
  expect(currentUrl()).toBe(noteUrl(overview));
  expect(back).toBeDisabled();
  expect(forward).toBeEnabled();

  fireEvent.click(second!);
  expect(forward).toBeDisabled();
  fireEvent.click(first!);
  fireEvent.click(forward);
  expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));
  fireEvent.click(back);
  fireEvent.click(vault().getByRole("button", { name: "Session One" }));
  expect(currentUrl()).toBe(noteUrl(session));
  expect(forward).toBeDisabled();
});

test("Mouse Back and Forward use tab history only while Notes is active.", async () => {
  await renderDragWorkspace();
  fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }));
  const target = paneRegion(1);
  expect(fireEvent.mouseUp(target, { button: 3 })).toBe(false);
  expect(currentUrl()).toBe(noteUrl(overview));
  expect(fireEvent.mouseUp(target, { button: 3 })).toBe(false);
  expect(currentUrl()).toBe(noteUrl(overview));
  expect(fireEvent.mouseUp(target, { button: 1 })).toBe(true);
  expect(fireEvent.mouseUp(target, { button: 4 })).toBe(false);
  expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));

  await go("/sound-manager");
  expect(fireEvent.mouseUp(document.body, { button: 3 })).toBe(true);
  expect(currentUrl()).toBe("/sound-manager");
});

test("Cancelling Back keeps the unsaved draft and leaves the tab history available.", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    await renderDragWorkspace();
    fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }));
    const edit = pane(1).getByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    fireEvent.change(pane(1).getByRole("textbox", { name: "Note text" }), { target: { value: "Unsaved draft" } });

    const back = pane(1).getByRole("button", { name: "Back" });
    fireEvent.click(back);
    expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));
    expect(pane(1).getByRole("textbox", { name: "Note text" })).toHaveValue("Unsaved draft");
    expect(back).toBeEnabled();
    expect(pane(1).getByRole("button", { name: "Forward" })).toBeDisabled();

    confirm.mockReturnValue(true);
    fireEvent.click(back);
    expect(currentUrl()).toBe(noteUrl(overview));
    expect(await pane(1).findByText("Text of Overview.md")).toBeVisible();
    expect(pane(1).getByRole("button", { name: "Forward" })).toBeEnabled();
  } finally {
    confirm.mockRestore();
  }
});

test("The Columns preference applies to already-open tabs and survives reopening Notes.", async () => {
  const view = await renderDragWorkspace();
  const name = "Toggle two-column reading";
  const columns = () => pane(1).getByRole("button", { name });
  const selectTab = (name: string) => fireEvent.click(pane(1).getByRole("tab", { name }));
  expect(columns()).toHaveAttribute("aria-pressed", "false");
  expect(pane(1).getByText("Text of Overview.md").closest("[data-columns]")).toHaveAttribute("data-columns", "1");

  fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }), { ctrlKey: true });
  await pane(1).findByText("Text of Atlas Primer.md");
  selectTab("Overview");
  fireEvent.click(columns());
  expect(columns()).toHaveAttribute("aria-pressed", "true");

  selectTab("Atlas Primer");
  expect(columns()).toHaveAttribute("aria-pressed", "true");
  expect(pane(1).getByText("Text of Atlas Primer.md").closest("[data-columns]")).toHaveAttribute("data-columns", "2");

  view.unmount();
  renderNotes(noteUrl(overview));
  expect(await screen.findByRole("button", { name })).toHaveAttribute("aria-pressed", "true");
});

test("Editing hides the column toggle without losing the reader's selected layout.", async () => {
  const user = userEvent.setup();
  await renderDragWorkspace();
  const name = "Toggle two-column reading";
  await user.click(screen.getByRole("button", { name }));

  await user.click(screen.getByRole("button", { name: "Edit" }));
  expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Note text" }).closest("[data-columns]")).toBeNull();

  await user.click(screen.getByRole("button", { name: "Back to note" }));
  expect(screen.getByRole("button", { name })).toHaveAttribute("aria-pressed", "true");
});

test("A narrow reader moves its controls into Note actions and returns focus when it closes.", async () => {
  const user = userEvent.setup();
  const measureHeader = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.tagName === "HEADER" ? new DOMRect(0, 0, 360, 52) : new DOMRect();
  });
  try {
    await renderDragWorkspace();
    const trigger = screen.getByRole("button", { name: "Note actions" });
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    await user.click(trigger);

    const menu = screen.getByRole("dialog", { name: "Note actions" });
    expect(within(menu).getByRole("button", { name: "Edit" })).toHaveFocus();
    const columns = within(menu).getByRole("button", { name: "Toggle two-column reading", pressed: false });
    await user.click(columns);
    expect(menu).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    expect(within(screen.getByRole("dialog", { name: "Note actions" }))
      .getByRole("button", { name: "Toggle two-column reading", pressed: true })).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Note actions" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  } finally {
    measureHeader.mockRestore();
  }
});

test("A narrow tab strip lets the user switch to and close a tab from its options.", async () => {
  const user = userEvent.setup();
  const measureBar = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.querySelector(':scope > [role="tablist"]') ? new DOMRect(0, 0, 240, 36) : new DOMRect();
  });
  try {
    await renderDragWorkspace();
    fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }), { ctrlKey: true });
    await pane(1).findByText("Text of Atlas Primer.md");

    const options = pane(1).getByRole("button", { name: "Tabs and pane options" });
    await user.click(options);
    const dialog = () => screen.getByRole("dialog", { name: "Tabs and pane options" });
    expect(within(dialog()).getByRole("button", { name: "Atlas Primer", current: true })).toHaveFocus();
    await user.click(within(dialog()).getByRole("button", { name: "Overview" }));
    expect(pane(1).getByRole("tab", { name: "Overview", selected: true })).toHaveFocus();
    expect(screen.queryByRole("dialog", { name: "Tabs and pane options" })).toBeNull();

    await user.click(options);
    await user.click(within(dialog()).getByRole("button", { name: "Close active tab" }));
    expect(pane(1).queryByRole("tab", { name: "Overview" })).toBeNull();
    expect(pane(1).getByRole("tab", { name: "Atlas Primer", selected: true })).toBeVisible();
    expect(options).toHaveFocus();
  } finally {
    measureBar.mockRestore();
  }
});

test("Arrow keys switch tabs without adding history, only the selected tab's close button is a Tab stop, and Delete closes a tab.", async () => {
  const user = userEvent.setup();
  server.use(
    treeResponse(),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json(noteDto(path, `Text of ${path}`));
    }),
  );
  renderNotes(noteUrl(overview));
  await screen.findByText("Text of Overview.md");

  await user.keyboard("{Control>}");
  await user.click(vault().getByRole("button", { name: "Atlas Primer" }));
  await user.keyboard("{/Control}");
  await reader().findByText("Text of Atlas Primer.md");
  expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));
  expect(screen.getByRole("button", { name: "Close Atlas Primer" })).toHaveAttribute("tabindex", "0");
  expect(screen.getByRole("button", { name: "Close Overview" })).toHaveAttribute("tabindex", "-1");

  screen.getByRole("tab", { name: "Atlas Primer" }).focus();
  await user.keyboard("{ArrowLeft}");
  expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: "Overview" })).toHaveFocus();
  expect(currentUrl()).toBe(noteUrl(overview));

  // The keyboard switch replaced the Atlas Primer entry, so Back leaves the first Overview entry.
  await go(-1);
  expect(currentUrl()).toBe(noteUrl(overview));
  expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");

  screen.getByRole("tab", { name: "Atlas Primer" }).focus();
  await user.keyboard("{Delete}");
  expect(screen.queryByRole("tab", { name: "Atlas Primer" })).toBeNull();
  expect(screen.getAllByRole("tab")).toHaveLength(1);
});

test("New tab shows the welcome screen and picking a note in the explorer fills that tab.", async () => {
  const user = userEvent.setup();
  server.use(
    treeResponse(),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json(noteDto(path, "From the vault."));
    }),
  );
  renderNotes(noteUrl(overview));

  await user.click(await screen.findByRole("button", { name: "New tab" }));
  expect(reader().getByRole("heading", { name: "Select a note" })).toBeVisible();
  expect(currentUrl()).toBe("/notes");
  expect(screen.getByRole("tab", { name: "New tab" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getAllByRole("tab")).toHaveLength(2);
  const welcomeBody = reader().getByRole("heading", { name: "Select a note" }).closest<HTMLElement>("[data-editing]")!;
  welcomeBody.scrollTop = 120;
  fireEvent.scroll(welcomeBody);

  const explorer = within(screen.getByRole("region", { name: "Vault notes" }));
  await user.click(explorer.getByRole("button", { name: "Atlas Primer" }));
  const text = await reader().findByText("From the vault.");
  expect(text).toBeVisible();
  expect(text.closest<HTMLElement>("[data-editing]")!.scrollTop).toBe(0);
  expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));
  expect(screen.getByRole("tab", { name: "Atlas Primer" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("tab", { name: "New tab" })).toBeNull();
  expect(screen.getAllByRole("tab")).toHaveLength(2);
});

test("Each split pane shows its own active note, and activating or closing a pane keeps the address in sync.", async () => {
  installLayoutApis();
  installMatchMedia(1280);
  server.use(
    treeResponse(),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json(noteDto(path, `Text of ${path}`));
    }),
  );
  renderNotes(noteUrl(overview));

  // Resizable panels hit-test pointerdown against jsdom's zero-size rectangles. Click directly.
  fireEvent.click(await screen.findByRole("button", { name: "Split pane right" }));
  expect(screen.getAllByRole("tablist")).toHaveLength(2);
  expect(screen.getByRole("separator")).toBeVisible();
  fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }));
  expect(await pane(2).findByText("Text of Atlas Primer.md")).toBeVisible();
  expect(pane(1).getByText("Text of Overview.md")).toBeVisible();
  expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));

  fireEvent.click(pane(1).getByRole("heading", { name: "Overview" }));
  expect(currentUrl()).toBe(noteUrl(overview));
  act(() => pane(2).getByRole("tabpanel").focus());
  expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));
  fireEvent.click(pane(2).getByRole("button", { name: "Close pane" }));
  expect(screen.getAllByRole("tablist")).toHaveLength(1);
  expect(screen.queryByRole("separator")).toBeNull();
  expect(currentUrl()).toBe(noteUrl(overview));
});

test("Back after clicking, focusing and switching panes on a narrow screen keeps both notes open.", async () => {
  installLayoutApis();
  installMatchMedia(1280);
  server.use(
    treeResponse(),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json(noteDto(path, `Text of ${path}`));
    }),
  );
  renderNotes(noteUrl(overview));
  fireEvent.click(await screen.findByRole("button", { name: "Split pane right" }));
  fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }));
  expect(await pane(2).findByText("Text of Atlas Primer.md")).toBeVisible();
  fireEvent.click(pane(1).getByRole("heading", { name: "Overview" }));
  expect(currentUrl()).toBe(noteUrl(overview));
  act(() => pane(2).getByRole("tabpanel").focus());
  expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));
  fireEvent.click(pane(1).getByRole("heading", { name: "Overview" }));

  await go(-1);
  expect(currentUrl()).toBe(noteUrl(overview));
  expect(pane(1).getByText("Text of Overview.md")).toBeVisible();
  expect(pane(2).getByText("Text of Atlas Primer.md")).toBeVisible();
  await go(1);
  expect(currentUrl()).toBe(noteUrl(overview));

  setViewportWidth(768);
  const switcher = within(screen.getByRole("group", { name: "Switch note pane" }));
  fireEvent.click(switcher.getByRole("button", { name: "Pane 2" }));
  expect(await pane(2).findByText("Text of Atlas Primer.md")).toBeVisible();
  expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));
  await go(-1);
  expect(currentUrl()).toBe(noteUrl(overview));
  expect(switcher.getByRole("button", { name: "Pane 1" })).toHaveAttribute("aria-pressed", "true");
  expect(await pane(1).findByText("Text of Overview.md")).toBeVisible();
  fireEvent.click(switcher.getByRole("button", { name: "Pane 2" }));
  expect(await pane(2).findByText("Text of Atlas Primer.md")).toBeVisible();
});

test("Typing in one pane updates its draft without rendering the other notes on every keystroke.", async () => {
  installLayoutApis();
  installMatchMedia(1280);
  const markdown = vi.spyOn(noteMarkdown, "NoteMarkdown");
  try {
    const primer = "Atlas Primer.md";
    const sidebar = "Vault Atlas/Sidebar.md";
    server.use(
      treeResponse(),
      http.get("/api/notes/note", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        return json(noteDto(path, `Text of ${path}`));
      }),
    );
    renderNotes(noteUrl(overview));
    fireEvent.click(await screen.findByRole("button", { name: "Split pane right" }));
    fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }));
    expect(await pane(2).findByText(`Text of ${primer}`)).toBeVisible();
    fireEvent.click(pane(2).getByRole("button", { name: "Split pane right" }));
    fireEvent.change(vault().getByRole("searchbox", { name: "Filter notes" }), { target: { value: "Sidebar" } });
    fireEvent.click(await vault().findByRole("button", { name: "Sidebar, Vault Atlas" }));
    expect(await pane(3).findByText(`Text of ${sidebar}`)).toBeVisible();

    fireEvent.click(pane(1).getByRole("button", { name: "Edit" }));
    const field = pane(1).getByRole<HTMLTextAreaElement>("textbox", { name: "Note text" });
    act(() => {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
    markdown.mockClear();
    await userEvent.setup().type(field, "abcde", { skipClick: true });

    expect(field).toHaveValue(`Text of ${overview}abcde`);
    for (const path of [primer, sidebar]) {
      expect(markdown.mock.calls.filter(([props]) => props.path === path).length).toBeLessThanOrEqual(1);
    }
  } finally {
    markdown.mockRestore();
  }
});

test.each(["tab bar", "pane edge"])("Moving a dirty tab to another pane's %s keeps its draft and original save hash.", async dropTarget => {
  installLayoutApis();
  installMatchMedia(1280);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const original = noteDto(overview, "Original text from disk.");
  const updated = { ...original, content: "Newer text on disk.", hash: "newer-hash" };
  const writes: { path: string | null; ifMatch: string | null; body: string }[] = [];
  try {
    server.use(
      treeResponse(),
      http.get("/api/notes/note", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        return json(path === overview ? original : noteDto(path, "Another note."));
      }),
      http.put("/api/notes/note", async ({ request }) => {
        writes.push({
          path: new URL(request.url).searchParams.get("path"),
          ifMatch: request.headers.get("If-Match"),
          body: await request.text(),
        });
        return apiError(412, "Note changed");
      }),
    );
    const { queryClient } = renderNotes(noteUrl(overview));
    const edit = await screen.findByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    const draft = "Original text from disk. My unsaved changes.";
    fireEvent.change(pane(1).getByRole("textbox", { name: "Note text" }), { target: { value: draft } });
    fireEvent.click(pane(1).getByRole("button", { name: "Split pane right" }));
    fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }));
    expect(await pane(2).findByText("Another note.")).toBeVisible();
    const field = pane(1).getByRole<HTMLTextAreaElement>("textbox", { name: "Note text" });
    act(() => field.focus());
    expect(field).toHaveValue(draft);
    expect(currentUrl()).toBe(noteUrl(overview));

    fireEvent.click(pane(1).getByRole("button", { name: "New tab" }));
    fireEvent.click(pane(1).getByRole("tab", { name: "Overview" }));
    act(() => field.focus());
    expect(field).toHaveFocus();
    field.setSelectionRange(2, 8);
    field.scrollTop = 42;
    fireEvent.scroll(field);
    act(() => { queryClient.setQueryData(NOTE_KEYS.note(overview), updated); });

    const source = pane(1).getByRole("tab", { name: "Overview" });
    const tabId = source.id;
    const dataTransfer = startDrag(source);
    const splits = dropTarget === "pane edge";
    const target = splits ? paneRegion(2) : pane(2).getByRole("tablist");
    stubDropRect(paneRegion(2), 600, 400);
    dragAt("dragOver", target, dataTransfer, 960);
    dragAt("drop", target, dataTransfer, 960);

    expect(confirm).not.toHaveBeenCalled();
    expect(pane(1).queryByRole("tab", { name: "Overview" })).toBeNull();
    const destination = splits ? 3 : 2;
    expect(pane(destination).getByRole("tab", { name: "Overview", selected: true })).toHaveAttribute("id", tabId);
    const moved = pane(destination).getByRole<HTMLTextAreaElement>("textbox", { name: "Note text" });
    expect(moved).toHaveValue(draft);
    expect([moved.selectionStart, moved.selectionEnd, moved.scrollTop]).toEqual([2, 8, 42]);
    expect(moved).not.toHaveFocus();
    fireEvent.click(pane(1).getByRole("button", { name: "Close pane" }));
    expect(screen.getAllByRole("tablist")).toHaveLength(destination - 1);
    const remaining = pane(destination - 1).getByRole("textbox", { name: "Note text" });
    expect(remaining).toHaveValue(draft);
    fireEvent.keyDown(remaining, { key: "s", ctrlKey: true });
    expect(await screen.findByText("This note changed on disk. Your changes were not saved.")).toBeVisible();
    expect(writes).toEqual([{ path: overview, ifMatch: '"fixture-hash"', body: draft }]);
  } finally {
    confirm.mockRestore();
  }
});

test("Moving a tab keeps an unsaved action marker and its closed outline.", async () => {
  installLayoutApis();
  installMatchMedia(1280);
  server.use(
    treeResponse(),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json(noteDto(path, path === overview
        ? "## Inn\n\n%%ttrpg Creak :: sfx:41%%\n\n## Road\n"
        : "Another note."));
    }),
    http.get("/api/audio/files", () => json([{ id: 41, name: "Door Creak", audioType: "sfx", folderId: 2 }])),
    http.get("/api/audio/collections/playlist", () => json([])),
    http.put("/api/notes/note", () => apiError(412, "Note changed")),
  );
  renderNotes(noteUrl(overview));
  fireEvent.click(await screen.findByRole("button", { name: "Split pane right" }));
  fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }));
  expect(await pane(2).findByText("Another note.")).toBeVisible();
  fireEvent.click(pane(1).getByRole("button", { name: "Hide note outline" }));
  fireEvent.click(pane(1).getByRole("button", { name: "Edit action Creak" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByRole("textbox", { name: "Label" }), { target: { value: "New creak" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  const failure = await pane(1).findByRole("alert");
  expect(failure).toHaveTextContent("%%ttrpg New creak :: sfx:41%%");
  fireEvent.click(pane(1).getByRole("button", { name: "New tab" }));
  fireEvent.click(pane(1).getByRole("tab", { name: "Overview" }));

  const dataTransfer = startDrag(pane(1).getByRole("tab", { name: "Overview" }));
  stubDropRect(paneRegion(2), 600, 400);
  dragAt("drop", paneRegion(2), dataTransfer, 800);

  expect(failure).not.toBeInTheDocument();
  expect(pane(2).getByRole("alert")).toHaveTextContent("%%ttrpg New creak :: sfx:41%%");
  expect(pane(2).getByRole("button", { name: "Show note outline" })).toBeVisible();
});

test("At 768 pixels panes switch without losing an editor draft or the result of a save in progress.", async () => {
  installLayoutApis();
  installMatchMedia(1280);
  let finishSave!: () => void;
  const pending = new Promise<void>(resolve => { finishSave = resolve; });
  server.use(
    treeResponse(),
    http.get("/api/notes/note", () => json(noteDto(overview, "Before editing."))),
    http.put("/api/notes/note", async () => {
      await pending;
      return apiError(412, "Note changed");
    }),
  );
  renderNotes(noteUrl(overview));
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  fireEvent.click(edit);
  const draft = "A draft on a narrow screen.";
  fireEvent.change(pane(1).getByRole("textbox", { name: "Note text" }), { target: { value: draft } });
  fireEvent.click(pane(1).getByRole("button", { name: "Split pane right" }));

  setViewportWidth(768);
  const switcher = within(screen.getByRole("group", { name: "Switch note pane" }));
  expect(screen.queryByRole("separator")).toBeNull();
  expect(screen.getAllByRole("tablist")).toHaveLength(1);
  expect(switcher.getByRole("button", { name: "Pane 2" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(switcher.getByRole("button", { name: "Pane 1" }));
  const field = pane(1).getByRole("textbox", { name: "Note text" });
  expect(field).toHaveValue(draft);
  fireEvent.keyDown(field, { key: "s", ctrlKey: true });
  expect(pane(1).getByRole("button", { name: "Save and view" })).toBeDisabled();
  fireEvent.click(switcher.getByRole("button", { name: "Pane 2" }));
  expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull();
  expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(false);
  fireEvent.click(switcher.getByRole("button", { name: "Pane 1" }));
  expect(pane(1).getByRole("button", { name: "Save and view" })).toBeDisabled();
  expect(pane(1).getByRole("textbox", { name: "Note text" })).toHaveValue(draft);
  finishSave();
  expect(await pane(1).findByText("This note changed on disk. Your changes were not saved.")).toBeVisible();
  expect(pane(1).getByRole("button", { name: "Save and view" })).toBeEnabled();
  setViewportWidth(769);
  expect(screen.getAllByRole("tablist")).toHaveLength(2);
  expect(pane(1).getByRole("textbox", { name: "Note text" })).toHaveValue(draft);
});

/** A vault the create tests can add to: POST /note answers from `refuse` first, then creates. */
function creatableVault(initial: string[] = [overview, atlas]) {
  const state = {
    paths: [...initial],
    contents: new Map<string, string>([[overview, "Original."], [atlas, "The atlas."]]),
    created: [] as string[],
    refuse: [] as Array<{ status: number; message: string }>,
  };
  server.use(
    http.get("/api/notes/tree", () => json({ ...tree, notes: state.paths.map(path => ({ path })) })),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json(noteDto(path, state.contents.get(path) ?? ""));
    }),
    http.post("/api/notes/note", async ({ request }) => {
      const { path } = await request.json() as { path: string };
      const refusal = state.refuse.shift();
      if (refusal) return apiError(refusal.status, refusal.message);
      if (state.paths.includes(path)) return apiError(409, "Note already exists");
      state.paths.push(path);
      state.contents.set(path, "");
      state.created.push(path);
      return json(noteDto(path, ""), 201);
    }),
  );
  return state;
}

const newNoteForm = () => within(screen.getByRole("form", { name: "New note" }));
const loadedVault = async () => within(await screen.findByRole("region", { name: "Vault notes" }));

test("New note from a blank tab creates the file in the chosen folder, lists it and opens it ready to type.", async () => {
  const user = userEvent.setup();
  const vaultState = creatableVault();
  renderNotes();
  await (await loadedVault()).findByRole("button", { name: "Overview" });

  await user.click(vault().getByRole("button", { name: "New note…" }));
  const form = newNoteForm();
  expect(form.getByRole("combobox", { name: "Folder" })).toHaveValue("");
  await user.selectOptions(form.getByRole("combobox", { name: "Folder" }), "Campaign");
  await user.type(form.getByRole("textbox", { name: "Name" }), "Finals");
  await user.click(form.getByRole("button", { name: "Create" }));

  const editor = await screen.findByRole("textbox", { name: "Note text" });
  expect(vaultState.created).toEqual(["Campaign/Finals.md"]);
  expect(editor).toHaveValue("");
  expect(editor).toHaveFocus();
  expect(currentUrl()).toBe(noteUrl("Campaign/Finals.md"));
  expect(await vault().findByRole("button", { name: "Finals" })).toHaveAttribute("aria-current", "true");
  expect(screen.queryByRole("form", { name: "New note" })).toBeNull();

  await user.type(editor, "Round one");
  expect(editor).toHaveValue("Round one");
});

test("A refused name stays in the field to correct, the corrected note opens in the same tab, and Back returns.", async () => {
  const user = userEvent.setup();
  const vaultState = creatableVault();
  renderNotes(noteUrl(atlas));
  expect(await screen.findByText("The atlas.")).toBeVisible();

  await user.click(vault().getByRole("button", { name: "New note…" }));
  // The open note's folder is the default.
  expect(newNoteForm().getByRole("combobox", { name: "Folder" })).toHaveValue("Campaign");
  await user.selectOptions(newNoteForm().getByRole("combobox", { name: "Folder" }), "");
  const name = newNoteForm().getByRole("textbox", { name: "Name" });
  await user.type(name, "Overview.md");
  await user.click(newNoteForm().getByRole("button", { name: "Create" }));

  expect(await newNoteForm().findByRole("alert")).toHaveTextContent("Note already exists");
  expect(name).toHaveValue("Overview.md");
  expect(currentUrl()).toBe(noteUrl(atlas));
  expect(vaultState.contents.get(overview)).toBe("Original.");

  await user.clear(name);
  await user.type(name, "Overview 2");
  await user.click(newNoteForm().getByRole("button", { name: "Create" }));
  expect(await screen.findByRole("textbox", { name: "Note text" })).toHaveValue("");
  expect(vaultState.created).toEqual(["Overview 2.md"]);
  // React Router applies the address in a transition, which can land a tick after the editor renders.
  await waitFor(() => expect(currentUrl()).toBe(noteUrl("Overview 2.md")));
  expect(pane(1).getAllByRole("tab")).toHaveLength(1);

  await user.click(pane(1).getByRole("button", { name: "Back" }));
  expect(currentUrl()).toBe(noteUrl(atlas));
  expect(await reader().findByText("The atlas.")).toBeVisible();
  await user.click(pane(1).getByRole("button", { name: "Forward" }));
  expect(currentUrl()).toBe(noteUrl("Overview 2.md"));
});

test("Declining to replace a dirty tab after creating keeps the draft and still lists the new note.", async () => {
  const user = userEvent.setup();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    const vaultState = creatableVault();
    renderNotes(noteUrl(overview));
    const edit = await screen.findByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).toBeEnabled());
    await user.click(edit);
    await user.type(screen.getByRole("textbox", { name: "Note text" }), " My draft.");

    await user.click(vault().getByRole("button", { name: "New note…" }));
    await user.type(newNoteForm().getByRole("textbox", { name: "Name" }), "Later");
    await user.click(newNoteForm().getByRole("button", { name: "Create" }));

    expect(await vault().findByRole("button", { name: "Later" })).toBeVisible();
    expect(confirm).toHaveBeenCalledWith(KEEPS_RECOVERY_COPY);
    expect(vaultState.created).toEqual(["Later.md"]);
    expect(currentUrl()).toBe(noteUrl(overview));
    expect(screen.getByRole("textbox", { name: "Note text" })).toHaveValue("Original. My draft.");
  } finally {
    confirm.mockRestore();
  }
});

const longPath = "Prep/Finals.md";
const longNote = [
  "---",
  "title: Finals",
  "---",
  "Intro before any heading.",
  "",
  "# Round one",
  "",
  ...Array.from({ length: 20 }, (_, index) => [`Filler paragraph ${index + 1}.`, ""]).flat(),
  "## Round two",
  "",
  "The referee whistles twice.",
].map((line, index) => line + (index % 3 === 0 ? "\r\n" : "\n")).join("");
const refereeLine = 50;
const roundTwoLine = 48;

/** Serves the long note and answers each search from `answers` (by trimmed query). */
function searchableVault(answers: Record<string, () => Response | Promise<Response>>) {
  const searches: string[] = [];
  server.use(
    http.get("/api/notes/tree", () => json({ ...tree, notes: [...tree.notes, { path: longPath }] })),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json(noteDto(path, path === longPath ? longNote : path === overview ? "Original." : `Text of ${path}`));
    }),
    http.get("/api/notes/search", ({ request }) => {
      const query = new URL(request.url).searchParams.get("q")!;
      searches.push(query);
      return answers[query]?.() ?? json({ hits: [], truncated: false, skipped: 0 });
    }),
  );
  return searches;
}

const hit = (path: string, line: number, excerpt: string) => ({ path, line, excerpt });
const findPanel = () => within(screen.getByRole("region", { name: "Vault notes" }));

/** Records which element each reader reveal scrolled to. */
function watchReveals() {
  const revealed: Element[] = [];
  installLayoutApis();
  const spy = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element, options) {
    if (typeof options === "object" && options.block === "center") revealed.push(this);
  });
  return { revealed, restore: () => spy.mockRestore() };
}

test("Find sends nothing for one character, and Enter then a click reveal two passages in the same note.", async () => {
  const user = userEvent.setup();
  const { revealed, restore } = watchReveals();
  try {
    const searches = searchableVault({
      referee: () => json({ hits: [hit(longPath, refereeLine, "The referee whistles twice.")], truncated: false, skipped: 0 }),
      "round two": () => json({
        hits: [hit(longPath, roundTwoLine, "## Round two"), hit(overview, 1, "Original.")],
        truncated: false,
        skipped: 0,
      }),
    });
    renderNotes();
    await user.click((await loadedVault()).getByRole("button", { name: "Find in notes" }));
    const field = findPanel().getByRole("combobox", { name: "Find in notes" });
    expect(field).toHaveFocus();

    await user.type(field, " r ");
    expect(await findPanel().findByText("Type at least 2 characters.")).toBeVisible();
    await user.clear(field);
    await user.type(field, "referee");
    const option = await findPanel().findByRole("option", { name: /Finals.*referee whistles/ });
    expect(option).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(revealed).toHaveLength(1));
    expect(revealed[0]).toHaveTextContent("The referee whistles twice.");
    expect(revealed[0]).toHaveAttribute("data-source-line", String(refereeLine));
    expect(currentUrl()).toBe(noteUrl(longPath));
    expect(field).toHaveFocus();

    await user.clear(field);
    await user.type(field, "round two");
    await findPanel().findByRole("option", { name: /Overview/ });
    await user.keyboard("{ArrowDown}{ArrowUp}");
    await user.click(findPanel().getByRole("option", { name: /Finals/ }));

    await waitFor(() => expect(revealed).toHaveLength(2));
    expect(revealed[1]).toHaveRole("heading");
    expect(revealed[1]).toHaveTextContent("Round two");
    expect(searches).toEqual(["referee", "round two"]);
    expect(pane(1).getAllByRole("tab")).toHaveLength(1);
  } finally {
    restore();
  }
});

test("A slow answer to an older query never replaces the newer query's results.", async () => {
  const user = userEvent.setup();
  let answerOld: () => void = () => {};
  const oldAnswered = new Promise<void>(resolve => { answerOld = resolve; });
  const searches = searchableVault({
    rou: async () => {
      await oldAnswered;
      return json({ hits: [hit(overview, 1, "Old result")], truncated: false, skipped: 0 });
    },
    round: () => json({ hits: [hit(longPath, roundTwoLine, "## Round two")], truncated: false, skipped: 0 }),
  });
  renderNotes();
  await user.click((await loadedVault()).getByRole("button", { name: "Find in notes" }));
  const field = findPanel().getByRole("combobox", { name: "Find in notes" });
  await user.type(field, "rou");
  await waitFor(() => expect(searches).toEqual(["rou"]));
  expect(findPanel().getByRole("status")).toHaveTextContent("Searching…");

  await user.type(field, "nd");
  expect(await findPanel().findByRole("option", { name: /Finals/ })).toBeVisible();
  answerOld();
  await act(() => oldAnswered);
  await new Promise(resolve => setTimeout(resolve, 0));

  expect(findPanel().getAllByRole("option")).toHaveLength(1);
  expect(findPanel().queryByText(/Old result/)).toBeNull();
});

test("Find tells no matches, incomplete results and a failed search apart, and Retry searches again.", async () => {
  const user = userEvent.setup();
  let fail = true;
  searchableVault({
    nothing: () => json({ hits: [], truncated: false, skipped: 0 }),
    partial: () => json({ hits: [hit(overview, 1, "partial")], truncated: true, skipped: 2 }),
    broken: () => (fail ? apiError(500, "The vault is unavailable") : json({ hits: [hit(overview, 1, "broken")], truncated: false, skipped: 0 })),
  });
  renderNotes();
  await user.click((await loadedVault()).getByRole("button", { name: "Find in notes" }));
  const field = findPanel().getByRole("combobox", { name: "Find in notes" });

  await user.type(field, "nothing");
  expect(await findPanel().findByText(/No saved notes contain/)).toBeVisible();
  expect(findPanel().queryByText(/incomplete/)).toBeNull();

  await user.clear(field);
  await user.type(field, "partial");
  expect(await findPanel().findByText(/Results may be incomplete: 2 notes could not be read/)).toBeVisible();
  expect(findPanel().getByRole("option", { name: /Overview/ })).toBeVisible();

  await user.clear(field);
  await user.type(field, "broken");
  const alert = await findPanel().findByRole("alert");
  expect(alert).toHaveTextContent("The vault is unavailable");
  fail = false;
  await user.click(within(alert).getByRole("button", { name: "Retry" }));
  expect(await findPanel().findByRole("option", { name: /Overview/ })).toBeVisible();
  expect(findPanel().queryByRole("alert")).toBeNull();
});

test("Escape leaves Find and returns focus to its button.", async () => {
  const user = userEvent.setup();
  searchableVault({});
  renderNotes();
  const toggle = (await loadedVault()).getByRole("button", { name: "Find in notes" });
  await user.click(toggle);
  await user.type(findPanel().getByRole("combobox", { name: "Find in notes" }), "ro{Escape}");
  expect(findPanel().queryByRole("combobox", { name: "Find in notes" })).toBeNull();
  expect(toggle).toHaveFocus();
  expect(toggle).toHaveAttribute("aria-pressed", "false");
});

test("Declining to replace a dirty tab for a search hit stays in that tab with its text untouched.", async () => {
  const user = userEvent.setup();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const { revealed, restore } = watchReveals();
  try {
    searchableVault({
      referee: () => json({ hits: [hit(longPath, refereeLine, "The referee whistles twice.")], truncated: false, skipped: 0 }),
    });
    renderNotes(noteUrl(overview));
    const edit = await screen.findByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).toBeEnabled());
    await user.click(edit);
    await user.type(screen.getByRole("textbox", { name: "Note text" }), " My draft.");

    await user.click(findPanel().getByRole("button", { name: "Find in notes" }));
    await user.type(findPanel().getByRole("combobox", { name: "Find in notes" }), "referee");
    await findPanel().findByRole("option", { name: /Finals/ });
    await user.keyboard("{Enter}");

    expect(confirm).toHaveBeenCalledWith(KEEPS_RECOVERY_COPY);
    expect(currentUrl()).toBe(noteUrl(overview));
    expect(screen.getByRole("textbox", { name: "Note text" })).toHaveValue("Original. My draft.");
    expect(pane(1).getAllByRole("tab")).toHaveLength(1);
    expect(revealed).toHaveLength(0);
  } finally {
    restore();
    confirm.mockRestore();
  }
});

describe("Draft recovery", () => {
  const finals = "Prep/Finals.md";
  const scopeOne: DraftRecoveryScope = { accountId: "1", vaultId: "fixture-vault" };
  const scopeTwo: DraftRecoveryScope = { accountId: "2", vaultId: "fixture-vault" };
  const gmTwo = testUser({ id: 2, username: "second-gm" });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** A vault that versions its files: each save or outside edit gets a new hash, and a stale If-Match gets 412. */
  function recoveryVault(files: Record<string, string>, vaultId: string | null = "fixture-vault") {
    let version = 2;
    const state = {
      files: new Map(Object.entries(files).map(([path, content]) => [path, { content, hash: "hash-1" }])),
      saves: [] as { path: string; ifMatch: string | null; body: string }[],
      hold: null as Promise<void> | null,
      /** Another editor (Obsidian, a co-GM) changes the file. */
      edit(path: string, content: string) {
        state.files.set(path, { content, hash: `hash-${version++}` });
      },
    };
    server.use(
      http.get("/api/notes/tree", () => json({
        configured: vaultId !== null,
        vaultId,
        notes: [...state.files.keys()].sort().map(path => ({ path })),
        assets: [],
        truncated: false,
      })),
      http.get("/api/notes/note", ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        const file = state.files.get(path);
        return file ? json({ path, ...file }) : apiError(404, "Note not found");
      }),
      http.put("/api/notes/note", async ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        const body = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await request.arrayBuffer());
        const ifMatch = request.headers.get("If-Match");
        state.saves.push({ path, ifMatch, body });
        if (state.hold) await state.hold;
        const file = state.files.get(path);
        if (!file) return apiError(404, "Note not found");
        if (ifMatch !== `"${file.hash}"`) return apiError(412, "The note changed on disk");
        const saved = { content: body, hash: `hash-${version++}` };
        state.files.set(path, saved);
        return json({ path, ...saved });
      }),
    );
    return state;
  }

  const stored = (scope = scopeOne) => {
    const result = draftRecoveryStore.list(scope);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  };

  function seedDraft(path: string, draft: string, overrides: Partial<DraftRecoveryInput> = {}) {
    const result = draftRecoveryStore.checkpoint({
      ...scopeOne,
      draftId: `seeded-${path}`,
      path,
      saved: "Saved text.",
      baseHash: "hash-1",
      draft,
      revision: 4,
      updatedAt: Date.UTC(2026, 11, 1, 18, 30),
      ...overrides,
    });
    expect(result.ok).toBe(true);
  }

  const recoveryRegion = () => screen.queryByRole("region", { name: "Recoverable drafts" });
  const recoveryEntry = async (name: string) =>
    within(await screen.findByRole("region", { name: "Recoverable drafts" })).findByRole("listitem", { name });
  const noteText = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note text" });
  /** What a reload or a closed browser tab does first. */
  const hidePage = () => act(() => { window.dispatchEvent(new Event("pagehide")); });

  async function startEditing(user: ReturnType<typeof userEvent.setup>, paneNumber?: number) {
    const scope = paneNumber === undefined ? screen : pane(paneNumber);
    const edit = await scope.findByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).toBeEnabled());
    await user.click(edit);
    return scope.getByRole<HTMLTextAreaElement>("textbox", { name: "Note text" });
  }

  test.each([
    ["a BOM and mixed line endings", "\uFEFF# Finals\r\nRound one\nRound two\r\n", "\uFEFF# Finals\r\nRound one\nRound two, revised\r\n"],
    ["an emptied draft", "Round one\r\nRound two\r\n", ""],
  ])("A draft with %s comes back after a reload, saves with Ctrl+S and then leaves no recovery copy.", async (_case, content, expected) => {
    const user = userEvent.setup();
    const vaultState = recoveryVault({ [finals]: content });
    const first = renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    if (expected) {
      const end = text.value.indexOf("Round two") + "Round two".length;
      await user.type(text, ", revised", { initialSelectionStart: end, initialSelectionEnd: end });
    } else {
      await user.clear(text);
    }
    hidePage();
    expect(stored()).toMatchObject([{ path: finals, draft: expected, saved: content, baseHash: "hash-1" }]);
    first.unmount();

    renderNotes("/notes");
    const entry = await recoveryEntry(finals);
    expect(within(entry).getByText(/^Edited /)).toBeVisible();
    expect(within(entry).queryByText("Not in the vault")).toBeNull();
    await user.click(within(entry).getByRole("button", { name: "Restore" }));

    const restored = await screen.findByRole("textbox", { name: "Note text" });
    expect(restored).toHaveValue(textareaValue(expected));
    await waitFor(() => expect(restored).toHaveFocus());
    expect(recoveryRegion()).toBeNull();
    expect(screen.getByRole("tab", { name: "Finals" })).toHaveAttribute("data-dirty", "true");
    expect(currentUrl()).toBe(noteUrl(finals));
    expect(vaultState.saves).toEqual([]);

    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(vaultState.saves).toHaveLength(1));
    expect(vaultState.saves[0]).toEqual({ path: finals, ifMatch: '"hash-1"', body: expected });
    expect(await screen.findByText("Saved")).toBeVisible();
    expect(stored()).toEqual([]);
    // Nothing is written back afterwards, so the saved draft cannot come back on the next reload.
    await act(() => new Promise(resolve => setTimeout(resolve, 400)));
    expect(stored()).toEqual([]);
    expect(recoveryRegion()).toBeNull();
  });

  test("A draft restored after another writer changed the note warns before any write; Save keeps the old base and gets 412.", async () => {
    const user = userEvent.setup();
    const vaultState = recoveryVault({ [finals]: "Round one\nRound two\n" });
    const first = renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    const end = text.value.indexOf("Round two") + "Round two".length;
    await user.type(text, " (mine)", { initialSelectionStart: end, initialSelectionEnd: end });
    hidePage();
    first.unmount();
    vaultState.edit(finals, "Round one\nRound two, as the co-GM wrote it\n");

    renderNotes("/notes");
    await user.click(within(await recoveryEntry(finals)).getByRole("button", { name: "Restore" }));
    expect(await screen.findByText(/changed on disk after this draft was started/)).toBeVisible();
    expect(noteText()).toHaveValue("Round one\nRound two (mine)\n");
    expect(vaultState.saves).toEqual([]);

    await user.keyboard("{Control>}s{/Control}");
    expect(await screen.findByText("This note changed on disk. Your changes were not saved.")).toBeVisible();
    expect(vaultState.saves).toEqual([{ path: finals, ifMatch: '"hash-1"', body: "Round one\nRound two (mine)\n" }]);
    expect(vaultState.files.get(finals)?.content).toBe("Round one\nRound two, as the co-GM wrote it\n");

    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    await user.click(screen.getByRole("button", { name: "Copy my text" }));
    expect(writeText).toHaveBeenCalledWith("Round one\nRound two (mine)\n");
    expect(await screen.findByText("Copied.")).toBeVisible();
    // Unresolved, the draft stays recoverable.
    expect(stored()).toMatchObject([{ draft: "Round one\nRound two (mine)\n", baseHash: "hash-1" }]);

    vi.spyOn(window, "confirm").mockReturnValue(true);
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(noteText()).toHaveValue("Round one\nRound two, as the co-GM wrote it\n"));
    await waitFor(() => expect(stored()).toEqual([]));
    expect(vaultState.saves).toHaveLength(1);
  });

  test("A draft whose note is gone stays listed; Copy, Restore and Discard work, and discarding it keeps an unrelated draft.", async () => {
    const user = userEvent.setup();
    const vaultState = recoveryVault({ [overview]: "Overview." });
    seedDraft(finals, "Finals, never saved.", { updatedAt: Date.UTC(2026, 11, 2) });
    seedDraft(overview, "Overview, kept for later.", { saved: "Overview.", updatedAt: Date.UTC(2026, 11, 1) });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderNotes("/notes");

    const gone = await recoveryEntry(finals);
    expect(within(gone).getByText("Not in the vault")).toBeVisible();
    expect(within(await recoveryEntry(overview)).queryByText("Not in the vault")).toBeNull();

    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Clipboard blocked"));
    await user.click(within(gone).getByRole("button", { name: "Copy" }));
    expect(await within(gone).findByRole("textbox", { name: /Copying failed/ })).toHaveValue("Finals, never saved.");

    await user.click(within(gone).getByRole("button", { name: "Restore" }));
    expect(await screen.findByText(/no longer in the vault/)).toBeVisible();
    expect(noteText()).toHaveValue("Finals, never saved.");
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();

    // Closing the tab keeps the draft, which the question says; Discard is the destructive choice.
    await user.click(screen.getByRole("button", { name: "Close Finals" }));
    expect(confirm).toHaveBeenLastCalledWith(KEEPS_RECOVERY_COPY);
    const listedAgain = await recoveryEntry(finals);
    await user.click(within(listedAgain).getByRole("button", { name: "Discard" }));
    expect(confirm).toHaveBeenLastCalledWith(
      `Discard the recovered draft of ${finals}? Its text will be deleted from this browser and cannot be restored.`,
    );
    await waitFor(() => expect(within(recoveryRegion()!).queryByRole("listitem", { name: finals })).toBeNull());
    expect(stored()).toMatchObject([{ path: overview, draft: "Overview, kept for later." }]);
    expect(within(await recoveryEntry(overview)).getByRole("button", { name: "Restore" })).toBeVisible();
    expect(vaultState.saves).toEqual([]);
  });

  test("Two drafts of one note are listed apart, restore into separate panes, and are discarded and saved independently.", async () => {
    installLayoutApis();
    installMatchMedia(1280);
    const user = userEvent.setup();
    // Resizable panels hit-test pointerdown against jsdom's zero-size rectangles: click and type directly.
    const typeAtEnd = async (field: HTMLTextAreaElement, typed: string) => {
      act(() => {
        field.focus();
        field.setSelectionRange(field.value.length, field.value.length);
      });
      await user.type(field, typed, { skipClick: true });
    };
    const edit = async (paneNumber: number) => {
      await screen.findByRole("region", { name: `Pane ${paneNumber}` });
      const button = await pane(paneNumber).findByRole("button", { name: "Edit" });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      return pane(paneNumber).getByRole<HTMLTextAreaElement>("textbox", { name: "Note text" });
    };
    const vaultState = recoveryVault({ [overview]: "Shared start." });
    const first = renderNotes(noteUrl(overview));
    await typeAtEnd(await edit(1), " First GM idea.");
    fireEvent.click(pane(1).getByRole("button", { name: "Split pane right" }));
    await typeAtEnd(await edit(2), " Second GM idea.");
    hidePage();
    expect(stored().map(record => record.draft).sort()).toEqual(["Shared start. First GM idea.", "Shared start. Second GM idea."]);
    first.unmount();

    renderNotes("/notes");
    const drafts = stored();
    const one = await recoveryEntry(`${overview} (draft 1 of 2)`);
    expect(await recoveryEntry(`${overview} (draft 2 of 2)`)).toBeVisible();

    await user.click(within(one).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(pane(1).getByRole("textbox", { name: "Note text" })).toHaveValue(drafts[0]!.draft));
    // The other draft is now the only one listed; it gets a pane of its own, beside the first.
    await user.click(within(await recoveryEntry(overview)).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(pane(2).getByRole("textbox", { name: "Note text" })).toHaveValue(drafts[1]!.draft));
    expect(pane(1).getByRole("textbox", { name: "Note text" })).toHaveValue(drafts[0]!.draft);
    expect(recoveryRegion()).toBeNull();

    // Discarding one draft in its editor removes only its record, for good.
    fireEvent.click(pane(1).getByRole("button", { name: "Discard" }));
    expect(pane(1).getByRole("textbox", { name: "Note text" })).toHaveValue("Shared start.");
    expect(stored().map(record => record.draftId)).toEqual([drafts[1]!.draftId]);

    act(() => pane(2).getByRole("textbox", { name: "Note text" }).focus());
    await user.keyboard("{Control>}s{/Control}");
    expect(await pane(2).findByText("Saved")).toBeVisible();
    expect(vaultState.saves).toEqual([{ path: overview, ifMatch: '"hash-1"', body: drafts[1]!.draft }]);
    expect(stored()).toEqual([]);
  });

  test("Edits that land while a save is in flight keep their recovery copy when that save completes.", async () => {
    const user = userEvent.setup();
    const vaultState = recoveryVault({ [finals]: "Before." });
    let releaseUpload = () => undefined as void;
    server.use(http.post("/api/notes/asset", async () => {
      await new Promise<void>(resolve => { releaseUpload = resolve; });
      return json({ path: "Prep/map.png" }, 201);
    }));
    let releaseSave = () => undefined as void;
    vaultState.hold = new Promise<void>(resolve => { releaseSave = resolve; });
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await user.type(text, " Typed.", { initialSelectionStart: 7, initialSelectionEnd: 7 });
    await waitFor(() => expect(stored()).toMatchObject([{ draft: "Before. Typed." }]));

    const file = new File(["png bytes"], "map.png", { type: "image/png" });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { files: [file], items: [{ kind: "file", type: file.type, getAsFile: () => file }] },
    });
    fireEvent(text, paste);
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(vaultState.saves).toHaveLength(1));
    releaseUpload();
    await waitFor(() => expect(text).toHaveValue("Before. Typed.![](map.png)"));
    await waitFor(() => expect(stored()).toMatchObject([{ draft: "Before. Typed.![](map.png)", saved: "Before." }]));

    releaseSave();
    expect(await screen.findByText("Unsaved changes")).toBeVisible();
    // The completed save cleared nothing; the next checkpoint moves the copy onto the new saved text.
    await waitFor(() => expect(stored()).toMatchObject([{ draft: "Before. Typed.![](map.png)", saved: "Before. Typed." }]));
    expect(vaultState.saves).toMatchObject([{ body: "Before. Typed." }]);
  });

  test("When browser storage is full the editor and the workspace say so, the draft stays, and Save still works.", async () => {
    const user = userEvent.setup();
    const vaultState = recoveryVault({ [finals]: "Before." });
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith("ttrpg:notes:draft:")) throw new DOMException("Storage is full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await user.type(text, " Mine.", { initialSelectionStart: 7, initialSelectionEnd: 7 });

    expect(await screen.findByText(/No recovery copy of these changes could be kept: browser storage is full/)).toBeVisible();
    expect(within(recoveryRegion()!).getByText(/could not be kept for recovery: browser storage is full/)).toBeVisible();
    expect(text).toHaveValue("Before. Mine.");
    await user.click(screen.getByRole("button", { name: "Close Finals" }));
    expect(confirm).toHaveBeenLastCalledWith(
      "Discard your unsaved changes to this note? A recovery copy could not be kept in this browser, so the changes will be lost.",
    );
    expect(text).toHaveValue("Before. Mine.");

    await user.click(text);
    await user.keyboard("{Control>}s{/Control}");
    expect(await screen.findByText("Saved")).toBeVisible();
    expect(vaultState.files.get(finals)?.content).toBe("Before. Mine.");
    await waitFor(() => expect(recoveryRegion()).toBeNull());
  });

  // Signs another account in while the page stays mounted, as the login form does.
  const AccountControls = ({ to }: { to: User }) => {
    const { login, logout } = useAuth();
    const session = { token: `token-${to.id}`, createdAt: to.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" };
    return (
      <>
        <button
          type="button"
          onClick={() => {
            server.use(
              http.post("/api/auth/login", () => json({ user: to, session })),
              http.get("/api/auth/user-session", () => json({ user: to, session })),
            );
            void login({ username: to.username, password: "secret" });
          }}
        >
          Switch account
        </button>
        <button
          type="button"
          onClick={() => {
            server.use(http.post("/api/auth/logout", () => json({ ok: true })));
            void logout();
          }}
        >
          Sign out
        </button>
      </>
    );
  };

  test("Each account sees only its own drafts; switching or signing out hides them, drops open drafts and leaves storage alone.", async () => {
    const user = userEvent.setup();
    recoveryVault({ [finals]: "Finals.", [overview]: "Overview." });
    seedDraft(finals, "Account one's draft.");
    seedDraft(overview, "Account two's draft.", { accountId: "2" });
    renderWithProviders(<><Notes /><RouterProbe /><AccountControls to={gmTwo} /></>, { route: noteUrl(overview), user: testUser() });

    expect(await recoveryEntry(finals)).toBeVisible();
    expect(within(recoveryRegion()!).queryByRole("listitem", { name: overview })).toBeNull();
    const text = await startEditing(user);
    await user.type(text, " Typed by account one.");
    await waitFor(() => expect(stored()).toHaveLength(2));

    await user.click(screen.getByRole("button", { name: "Switch account" }));
    expect(await recoveryEntry(overview)).toBeVisible();
    expect(within(recoveryRegion()!).queryByRole("listitem", { name: finals })).toBeNull();
    // Account two does not inherit account one's open editor.
    expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull();
    expect(await screen.findByText("Overview.")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(recoveryRegion()).toBeNull());
    expect(stored().map(record => record.draft).sort()).toEqual(["Account one's draft.", "Overview. Typed by account one."]);
    expect(stored(scopeTwo).map(record => record.draft)).toEqual(["Account two's draft."]);
  });

  test.each([
    ["another vault", () => recoveryVault({ [finals]: "Finals." }, "another-vault")],
    ["an unconfigured vault", () => recoveryVault({}, null)],
    ["a tree that failed to load", () => server.use(http.get("/api/notes/tree", () => apiError(503, "Vault offline")))],
  ])("With %s, stored drafts stay untouched and are not offered.", async (_case, serve) => {
    seedDraft(finals, "Draft for the fixture vault.");
    const before = JSON.stringify(stored());
    serve();
    renderNotes("/notes");
    await waitFor(() => expect(screen.queryByText("Loading notes…")).toBeNull());
    await act(() => new Promise(resolve => setTimeout(resolve, 400)));
    expect(recoveryRegion()).toBeNull();
    expect(JSON.stringify(stored())).toBe(before);
  });

  test("While a tree refresh fails, an open draft's stored copy stays as it was and no drafts are offered.", async () => {
    const user = userEvent.setup();
    recoveryVault({ [finals]: "Before.", [overview]: "Overview." });
    seedDraft(overview, "An older draft.");
    renderNotes(noteUrl(finals));
    expect(await recoveryEntry(overview)).toBeVisible();
    const text = await startEditing(user);
    await user.type(text, " One.", { initialSelectionStart: 7, initialSelectionEnd: 7 });
    await waitFor(() => expect(stored().find(record => record.path === finals)?.draft).toBe("Before. One."));
    const before = JSON.stringify(stored());

    server.use(http.get("/api/notes/tree", () => apiError(503, "Vault offline")));
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(recoveryRegion()).toBeNull());
    await user.type(text, " Two.", { initialSelectionStart: 12, initialSelectionEnd: 12 });
    hidePage();
    await act(() => new Promise(resolve => setTimeout(resolve, 400)));
    expect(text).toHaveValue("Before. One. Two.");
    expect(JSON.stringify(stored())).toBe(before);
  });

  describe("checkpoint timing", () => {
    /** One tab editing `finals`, wired to a controller the way the Notes page wires them. */
    function harness(store = draftRecoveryStore) {
      const sessions = createNoteTabSessions();
      const tab = sessions.create("tab-1");
      const open = new Map([["tab-1", tab]]);
      sessions.commitSessions(open);
      const controller = createDraftRecoveryController(store, 300);
      controller.setSessions(open);
      tab.updateEdit(startNoteEdit({ path: finals, content: "Saved.", hash: "hash-1" }));
      const type = (draft: string) => tab.updateEdit(current => current && withDraft(current, { ...current.draft, draft }));
      const edit = () => tab.getSnapshot().edit!;
      return { controller, type, edit };
    }

    test("A pending checkpoint never runs after an account switch or sign-out, for either account.", () => {
      vi.useFakeTimers();
      for (const next of [scopeTwo, null]) {
        localStorage.clear();
        const { controller, type } = harness();
        controller.setScope(scopeOne);
        type("Saved. Typed.");
        vi.advanceTimersByTime(299);
        controller.setScope(next);
        vi.advanceTimersByTime(1000);
        controller.flush();
        expect(stored(scopeOne)).toEqual([]);
        expect(stored(scopeTwo)).toEqual([]);
        expect(controller.getSnapshot().records).toEqual([]);
      }
    });

    test("A save completion for revision R leaves a stored R+1, and one that outlives an account switch removes nothing.", () => {
      vi.useFakeTimers();
      const { controller, type, edit } = harness();
      controller.setScope(scopeOne);
      type("Saved. R.");
      vi.advanceTimersByTime(300);
      const savedRevision = edit().revision;
      expect(stored()).toMatchObject([{ revision: savedRevision }]);

      const finishSave = controller.beginSave(edit().draftId);
      type("Saved. R+1.");
      vi.advanceTimersByTime(300);
      finishSave(savedRevision);
      expect(stored()).toMatchObject([{ draft: "Saved. R+1.", revision: savedRevision + 1 }]);
      expect(edit().checkpoint).toEqual({ stored: savedRevision + 1, failure: null });

      // Account two happens to hold a record under the same id; a save account one started must not touch it.
      seedDraft(finals, "Account two's draft.", { ...scopeTwo, draftId: edit().draftId, revision: savedRevision + 1 });
      const lateSave = controller.beginSave(edit().draftId);
      controller.setScope(scopeTwo);
      lateSave(savedRevision + 1);
      expect(stored()).toMatchObject([{ revision: savedRevision + 1 }]);
      expect(stored(scopeTwo)).toMatchObject([{ draft: "Account two's draft." }]);
    });

    test("A quota failure is reported on the session and the workspace without touching the draft.", () => {
      vi.useFakeTimers();
      const full: StorageLike = {
        length: 0,
        key: () => null,
        getItem: () => null,
        setItem: () => { throw new DOMException("Storage is full", "QuotaExceededError"); },
        removeItem: () => undefined,
      };
      const { controller, type, edit } = harness(createDraftRecoveryStore(() => full));
      controller.setScope(scopeOne);
      type("Saved. Mine.");
      vi.advanceTimersByTime(300);
      expect(edit().draft.draft).toBe("Saved. Mine.");
      expect(edit().checkpoint).toEqual({ stored: null, failure: { revision: edit().revision, kind: "quota" } });
      expect(controller.getSnapshot().problem).toEqual({ kind: "quota", action: "checkpoint" });
      expect(controller.describeLeave(["tab-1"])).toBe("unprotected");
    });
  });
});
