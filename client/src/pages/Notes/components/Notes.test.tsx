import { act, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NoteDTO, NoteReferenceDTO, NoteReferencesResponseDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import type { User } from "src/api/types.js";
import { installLayoutApis, installMatchMedia, setViewportWidth } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { composeNoteText, noteSelection, noteText, selectNoteText, setNoteText, typeNoteText } from "src/test/noteText.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentHash, currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { createDraftRecoveryController } from "../hooks/useDraftRecovery.js";
import { textareaValue } from "../hooks/useNoteDraft.js";
import {
  createDraftRecoveryStore,
  draftRecoveryStore,
  type DraftRecoveryInput,
  type DraftRecoveryRecord,
  type DraftRecoveryScope,
  type StorageLike,
} from "../services/draftRecovery.js";
import { createNoteTabSessions, startNoteEdit, startRestoredNoteEdit, withDraft } from "../services/noteTabSession.js";
import * as noteMarkdown from "./NoteMarkdown/NoteMarkdown.js";
import { Notes } from "./Notes.js";

// These cases are about drafts that wait for the GM. Autosave has its own in Autosave.test.tsx.
beforeEach(() => localStorage.setItem("ttrpg:notes:autosave", "off"));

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
/** The question asked before tabs with unsaved changes close or show another note. */
const leaveQuestion = () => screen.queryByRole("dialog", { name: /^(Leave unsaved notes?|Discard unsaved changes)\?$/ });
/** Answers the open leave question after checking its words. */
async function answerLeave(button: "Cancel" | "Leave" | "Discard", text: string) {
  await waitFor(() => expect(leaveQuestion()).not.toBeNull());
  const question = leaveQuestion()!;
  expect(question).toHaveTextContent(text);
  fireEvent.click(within(question).getByRole("button", { name: button }));
  expect(leaveQuestion()).toBeNull();
}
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
    files: [],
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
  dataTransfer: Omit<ReturnType<typeof startDrag>, "files">,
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
  await screen.findByRole("region", { name: "Vault notes" });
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

test("The split's resize handle catches presses only while Notes is showing.", async () => {
  await renderDragWorkspace();
  const target = paneRegion(1);
  stubDropRect(target, 200, 400);
  const dataTransfer = startDrag(await vault().findByRole("button", { name: "Atlas Primer" }));
  fireEvent.dragEnter(target, { dataTransfer });
  dragAt("dragOver", target, dataTransfer, 560);
  dragAt("drop", target, dataTransfer, 560);
  expect(await pane(2).findByText("Text of Atlas Primer.md")).toBeVisible();

  // jsdom's zero-size layout puts every press on the handle; the library cancels a press it catches.
  const isCaught = () => {
    const caught = !fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    return caught;
  };
  expect(isCaught()).toBe(true);
  await go("/sound-manager");
  expect(isCaught()).toBe(false);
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
  expect(reader().getByRole("button", { name: "Add action" })).toBeDisabled();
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
  await typeNoteText(user, screen.getByRole("textbox", { name: "Note text" }), " My draft.");

  const explorer = within(screen.getByRole("region", { name: "Vault notes" }));
  await user.keyboard("{Control>}");
  await user.click(explorer.getByRole("button", { name: "Atlas Primer" }));
  await user.keyboard("{/Control}");
  expect(await reader().findByText("The primer.")).toBeVisible();
  expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));
  expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull();
  const overviewTab = screen.getByRole("tab", { name: "Overview" });
  expect(overviewTab).toHaveAttribute("data-dirty", "true");
  expect(leaveQuestion()).toBeNull();

  expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(false);
  await user.click(overviewTab);
  expect(noteText(screen.getByRole("textbox", { name: "Note text" }))).toBe("Original. My draft.");

  const close = screen.getByRole("button", { name: "Close Overview" });
  await user.click(close);
  // Closing keeps a local recovery copy, unlike Discard, and the question says so.
  await answerLeave("Cancel", KEEPS_RECOVERY_COPY);
  expect(overviewTab).toHaveAttribute("aria-selected", "true");
  expect(noteText(screen.getByRole("textbox", { name: "Note text" }))).toBe("Original. My draft.");
  expect(screen.queryByRole("region", { name: "Recoverable drafts" })).toBeNull();

  await user.click(close);
  await answerLeave("Leave", KEEPS_RECOVERY_COPY);
  expect(screen.queryByRole("tab", { name: "Overview" })).toBeNull();
  expect(screen.getByRole("tab", { name: "Atlas Primer" })).toHaveAttribute("aria-selected", "true");
  expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(true);
  const kept = within(screen.getByRole("region", { name: "Recoverable drafts" })).getByRole("listitem", { name: overview });
  expect(within(kept).getByRole("button", { name: "Restore" })).toBeVisible();
});

test("Close others in a tab's right-click menu asks once for the drafts in them, and closes all or none.", async () => {
  const user = userEvent.setup();
  await renderDragWorkspace();
  const edit = screen.getByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  await typeNoteText(user, screen.getByRole("textbox", { name: "Note text" }), " My draft.");
  for (const name of ["Atlas Primer", "Atlas & Coast"]) {
    fireEvent.click(await vault().findByRole("button", { name }), { ctrlKey: true });
    await screen.findByRole("tab", { name, selected: true });
  }
  const closeOthers = async () => {
    fireEvent.contextMenu(screen.getByRole("tab", { name: "Atlas Primer" }), { button: 2, clientX: 10, clientY: 10 });
    await user.click(screen.getByRole("menuitem", { name: "Close others" }));
  };

  await closeOthers();
  await answerLeave("Cancel", KEEPS_RECOVERY_COPY);
  expect(screen.getAllByRole("tab")).toHaveLength(3);

  await closeOthers();
  await answerLeave("Leave", KEEPS_RECOVERY_COPY);
  expect(screen.getAllByRole("tab")).toEqual([screen.getByRole("tab", { name: "Atlas Primer", selected: true })]);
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

test("E26: a mouse side button while the leave question is open neither cancels it nor asks another, and the browser stays put.", async () => {
  await renderDragWorkspace();
  fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }));
  const edit = pane(1).getByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  fireEvent.click(edit);
  setNoteText(pane(1).getByRole("textbox", { name: "Note text" }), "Unsaved draft");
  fireEvent.click(vault().getByRole("button", { name: "Session One" }));
  await waitFor(() => expect(leaveQuestion()).not.toBeNull());
  const question = leaveQuestion()!;

  for (const button of [3, 4]) {
    fireEvent.mouseDown(document.body, { button });
    expect(fireEvent.mouseUp(document.body, { button })).toBe(false);
    expect(leaveQuestion()).toBe(question);
  }
  expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));

  // Leave answers the question that was asked: the tree's note opens, not the tab's Back or Forward.
  await answerLeave("Leave", KEEPS_RECOVERY_COPY);
  expect(currentUrl()).toBe(noteUrl(session));
});

test("Cancelling Back keeps the unsaved draft and leaves the tab history available.", async () => {
  await renderDragWorkspace();
  fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }));
  const edit = pane(1).getByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  fireEvent.click(edit);
  setNoteText(pane(1).getByRole("textbox", { name: "Note text" }), "Unsaved draft");

  const back = pane(1).getByRole("button", { name: "Back" });
  fireEvent.click(back);
  await answerLeave("Cancel", KEEPS_RECOVERY_COPY);
  expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));
  expect(noteText(pane(1).getByRole("textbox", { name: "Note text" }))).toBe("Unsaved draft");
  expect(back).toBeEnabled();
  expect(pane(1).getByRole("button", { name: "Forward" })).toBeDisabled();

  fireEvent.click(back);
  await answerLeave("Leave", KEEPS_RECOVERY_COPY);
  expect(currentUrl()).toBe(noteUrl(overview));
  expect(await pane(1).findByText("Text of Overview.md")).toBeVisible();
  expect(pane(1).getByRole("button", { name: "Forward" })).toBeEnabled();
});

/** Types " Mine." into Overview's editor; every note address answers with text naming its own path. */
async function editOverview() {
  const user = userEvent.setup();
  server.use(
    treeResponse(),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json(noteDto(path, `Text of ${path}`));
    }),
  );
  renderNotes(noteUrl(overview));
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  const text = screen.getByRole("textbox", { name: "Note text" });
  await typeNoteText(user, text, " Mine.");
  return { user, text };
}

test("E20: Cancel on a leave question that replaced an earlier one returns focus to the editor, as a single question does.", async () => {
  const { user, text } = await editOverview();
  expect(text).toHaveFocus();

  // A single question first, as the baseline.
  await go(noteUrl(atlas));
  await waitFor(() => expect(within(leaveQuestion()!).getByRole("button", { name: "Cancel" })).toHaveFocus());
  await user.click(within(leaveQuestion()!).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(text).toHaveFocus());

  // Two addresses before an answer: the second question replaces the first.
  await go(noteUrl(atlas));
  await waitFor(() => expect(within(leaveQuestion()!).getByRole("button", { name: "Cancel" })).toHaveFocus());
  await go(noteUrl(session));
  await waitFor(() => expect(within(leaveQuestion()!).getByRole("button", { name: "Cancel" })).toHaveFocus());
  await user.click(within(leaveQuestion()!).getByRole("button", { name: "Cancel" }));
  expect(leaveQuestion()).toBeNull();
  await waitFor(() => expect(currentUrl()).toBe(noteUrl(overview)));
  await waitFor(() => expect(text).toHaveFocus());
  expect(noteText(text)).toBe("Text of Overview.md Mine.");
});

test("Cancel on a leave question asked by a note address followed from another page returns focus to the editor.", async () => {
  const { user, text } = await editOverview();

  await go("/compendium?section=items");
  // A browser takes focus off the hidden Notes page; jsdom does not.
  act(() => text.blur());
  await go(noteUrl(atlas));
  await waitFor(() => expect(within(leaveQuestion()!).getByRole("button", { name: "Cancel" })).toHaveFocus());
  await user.click(within(leaveQuestion()!).getByRole("button", { name: "Cancel" }));
  expect(leaveQuestion()).toBeNull();
  await waitFor(() => expect(currentUrl()).toBe(noteUrl(overview)));
  await waitFor(() => expect(text).toHaveFocus());
  expect(noteText(text)).toBe("Text of Overview.md Mine.");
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
  expect(screen.queryByRole("button", { name: "Add action" })).not.toBeInTheDocument();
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

    await user.keyboard("{Enter}");
    await user.tab();
    expect(screen.getByRole("button", { name: "Add action" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog", { name: "Note actions" })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Sound effect" })).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Add action" }));
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await user.click(trigger);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  } finally {
    measureHeader.mockRestore();
  }
});

test("Switching tabs closes the top action picker without carrying it to another note.", async () => {
  await renderDragWorkspace();
  fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }), { ctrlKey: true });
  await reader().findByText("Text of Atlas Primer.md");
  fireEvent.click(reader().getByRole("button", { name: "Add action" }));
  expect(screen.getByRole("option", { name: "Sound effect" })).toBeVisible();

  fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
  expect(reader().getByText("Text of Overview.md")).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Atlas Primer" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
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
    const field = pane(1).getByRole("textbox", { name: "Note text" });
    markdown.mockClear();
    await typeNoteText(userEvent.setup(), field, "abcde");

    expect(noteText(field)).toBe(`Text of ${overview}abcde`);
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
  const original = noteDto(overview, "Original text from disk.");
  const updated = { ...original, content: "Newer text on disk.", hash: "newer-hash" };
  const writes: { path: string | null; ifMatch: string | null; body: string }[] = [];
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
  setNoteText(pane(1).getByRole("textbox", { name: "Note text" }), draft);
  fireEvent.click(pane(1).getByRole("button", { name: "Split pane right" }));
  fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }));
  expect(await pane(2).findByText("Another note.")).toBeVisible();
  const field = pane(1).getByRole("textbox", { name: "Note text" });
  act(() => field.focus());
  expect(noteText(field)).toBe(draft);
  expect(currentUrl()).toBe(noteUrl(overview));

  fireEvent.click(pane(1).getByRole("button", { name: "New tab" }));
  fireEvent.click(pane(1).getByRole("tab", { name: "Overview" }));
  act(() => field.focus());
  expect(field).toHaveFocus();
  selectNoteText(field, 2, 8);
  act(() => { queryClient.setQueryData(NOTE_KEYS.note(overview), updated); });

  const source = pane(1).getByRole("tab", { name: "Overview" });
  const tabId = source.id;
  const dataTransfer = startDrag(source);
  const splits = dropTarget === "pane edge";
  const target = splits ? paneRegion(2) : pane(2).getByRole("tablist");
  stubDropRect(paneRegion(2), 600, 400);
  dragAt("dragOver", target, dataTransfer, 960);
  dragAt("drop", target, dataTransfer, 960);

  expect(leaveQuestion()).toBeNull();
  expect(pane(1).queryByRole("tab", { name: "Overview" })).toBeNull();
  const destination = splits ? 3 : 2;
  expect(pane(destination).getByRole("tab", { name: "Overview", selected: true })).toHaveAttribute("id", tabId);
  const moved = pane(destination).getByRole("textbox", { name: "Note text" });
  expect(noteText(moved)).toBe(draft);
  expect(noteSelection(moved)).toEqual([2, 8]);
  expect(moved).not.toHaveFocus();
  fireEvent.click(pane(1).getByRole("button", { name: "Close pane" }));
  expect(screen.getAllByRole("tablist")).toHaveLength(destination - 1);
  const remaining = pane(destination - 1).getByRole("textbox", { name: "Note text" });
  expect(noteText(remaining)).toBe(draft);
  fireEvent.keyDown(remaining, { key: "s", ctrlKey: true });
  expect(await screen.findByText("This note changed on disk. Your changes were not saved.")).toBeVisible();
  expect(leaveQuestion()).toBeNull();
  expect(writes).toEqual([{ path: overview, ifMatch: '"fixture-hash"', body: draft }]);
});

test.each([
  ["the middle", 800, ["Pane 1", "Pane 2"]],
  ["the right edge", 1190, ["Pane 1", "Pane 2", "Pane 3"]],
])("A note dropped on the text of an editing pane, over %s, opens there and leaves the text alone.", async (_where, x, panes) => {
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
  const edit = await pane(2).findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  fireEvent.click(edit);
  const text = pane(2).getByRole("textbox", { name: "Note text" });
  stubDropRect(paneRegion(2), 600, 600);
  const dataTransfer = startDrag(vault().getByRole("button", { name: "Atlas Primer" }));
  dragAt("dragOver", text, dataTransfer, x);
  dragAt("drop", text, dataTransfer, x);
  expect(await screen.findByText("Text of Atlas Primer.md")).toBeVisible();
  expect(screen.getAllByRole("region", { name: /^Pane / }).map(region => region.getAttribute("aria-label"))).toEqual(panes);
  expect(screen.queryByText("Unsaved changes")).toBeNull();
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
    http.get("/api/audio/folders", () => json([{ id: 2, name: "Doors", type: "sfx", parentId: null }])),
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
  setNoteText(pane(1).getByRole("textbox", { name: "Note text" }), draft);
  fireEvent.click(pane(1).getByRole("button", { name: "Split pane right" }));

  setViewportWidth(768);
  const switcher = within(screen.getByRole("group", { name: "Switch note pane" }));
  expect(screen.queryByRole("separator")).toBeNull();
  expect(screen.getAllByRole("tablist")).toHaveLength(1);
  expect(switcher.getByRole("button", { name: "Pane 2" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(switcher.getByRole("button", { name: "Pane 1" }));
  const field = pane(1).getByRole("textbox", { name: "Note text" });
  expect(noteText(field)).toBe(draft);
  fireEvent.keyDown(field, { key: "s", ctrlKey: true });
  expect(pane(1).getByRole("button", { name: "Save and view" })).toBeDisabled();
  fireEvent.click(switcher.getByRole("button", { name: "Pane 2" }));
  expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull();
  expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(false);
  fireEvent.click(switcher.getByRole("button", { name: "Pane 1" }));
  expect(pane(1).getByRole("button", { name: "Save and view" })).toBeDisabled();
  expect(noteText(pane(1).getByRole("textbox", { name: "Note text" }))).toBe(draft);
  finishSave();
  expect(await pane(1).findByText("This note changed on disk. Your changes were not saved.")).toBeVisible();
  expect(pane(1).getByRole("button", { name: "Save and view" })).toBeEnabled();
  setViewportWidth(769);
  expect(screen.getAllByRole("tablist")).toHaveLength(2);
  expect(noteText(pane(1).getByRole("textbox", { name: "Note text" }))).toBe(draft);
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

/** Opens Overview in the editor and types a link to a note that does not exist, then asks to create it. */
async function createFromLink(user: UserEvent, refuse: Array<{ status: number; message: string }> = []) {
  const state = creatableVault();
  state.refuse.push(...refuse);
  renderNotes(noteUrl(overview));
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  const source = screen.getByRole("textbox", { name: "Note text" });
  await typeNoteText(user, source, " Meet [[[[Vex");
  await user.click(screen.getByRole("option", { name: "Create note “Vex”…" }));
  return { state, source, dialog: within(screen.getByRole("dialog", { name: "Create note" })) };
}

test("Creating from a link completes it in the draft and opens the note in a new tab, the draft kept and unsaved.", async () => {
  const user = userEvent.setup();
  const { state, source, dialog } = await createFromLink(user);
  await user.selectOptions(dialog.getByRole("combobox", { name: "Folder" }), "Campaign");
  expect(dialog.getByText("Campaign/Vex.md")).toBeVisible();
  await user.dblClick(dialog.getByRole("button", { name: "Create" }));

  await waitFor(() => expect(currentUrl()).toBe(noteUrl("Campaign/Vex.md")));
  expect(state.created).toEqual(["Campaign/Vex.md"]);
  expect(noteText(source)).toBe("Original. Meet [[Vex]]");
  expect(screen.getAllByRole("tab")).toHaveLength(2);
  await waitFor(() => expect(screen.getAllByRole("textbox", { name: "Note text" }).at(-1)).toHaveFocus());
  await user.click(screen.getByRole("tab", { name: /Overview/ }));
  expect(source).toBeVisible();
  expect(noteSelection(source)[0]).toBe("Original. Meet [[Vex]]".length);
});

test("A note that someone else made first leaves the source as typed and offers to open it in a new tab.", async () => {
  const user = userEvent.setup();
  const { state, source, dialog } = await createFromLink(user);
  state.paths.push("Vex.md");
  await user.click(dialog.getByRole("button", { name: "Create" }));

  // The refreshed list holds the note now, and the reason stays the same.
  expect(await screen.findByRole("button", { name: "Vex", hidden: true })).toBeInTheDocument();
  expect(dialog.getByRole("alert")).toHaveTextContent("Vex.md already exists. Nothing was changed.");
  expect(noteText(source)).toBe("Original. Meet [[Vex");
  expect(currentUrl()).toBe(noteUrl(overview));
  await user.click(dialog.getByRole("button", { name: "Open" }));
  await waitFor(() => expect(currentUrl()).toBe(noteUrl("Vex.md")));
  expect(state.created).toEqual([]);
  expect(screen.getAllByRole("tab")).toHaveLength(2);
});

test("A failed or cancelled create changes nothing, and the dialog keeps the server's message.", async () => {
  const user = userEvent.setup();
  const { state, source, dialog } = await createFromLink(user, [{ status: 500, message: "The disk is full" }]);
  await user.click(dialog.getByRole("button", { name: "Create" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("The disk is full");
  await user.click(dialog.getByRole("button", { name: "Cancel" }));

  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(noteText(source)).toBe("Original. Meet [[Vex");
  await waitFor(() => expect(source).toHaveFocus());
  expect(currentUrl()).toBe(noteUrl(overview));
  expect(state.created).toEqual([]);
  expect(screen.getAllByRole("tab")).toHaveLength(1);
});

test("A link to a missing note is shown as missing and creates it from the reader without changing the source.", async () => {
  const user = userEvent.setup();
  const state = creatableVault();
  state.contents.set(overview, "See [[Vex]] and [[charter.pdf]].");
  renderNotes(noteUrl(overview));

  const missing = await screen.findByRole("link", { name: /^Vex\s*\(missing note\)$/ });
  expect(reader().getByText(/charter\.pdf/)).toBeVisible();
  await user.click(missing);
  await user.click(within(screen.getByRole("dialog", { name: "Create note" })).getByRole("button", { name: "Create" }));

  await waitFor(() => expect(currentUrl()).toBe(noteUrl("Vex.md")));
  expect(state.created).toEqual(["Vex.md"]);
  expect(state.contents.get(overview)).toBe("See [[Vex]] and [[charter.pdf]].");
  await user.click(screen.getByRole("tab", { name: /Overview/ }));
  expect(await screen.findByRole("link", { name: "Vex" })).toHaveAttribute("href", noteUrl("Vex.md"));
});

test("A link is not called missing while the vault list is cut.", async () => {
  server.use(
    http.get("/api/notes/tree", () => json({ ...tree, truncated: true })),
    http.get("/api/notes/note", () => json(noteDto(overview, "See [[Vex]]."))),
  );
  renderNotes(noteUrl(overview));
  expect(await screen.findByText("See Vex.")).toBeVisible();
  expect(screen.queryByRole("link", { name: /Vex/ })).not.toBeInTheDocument();
});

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
  expect(noteText(editor)).toBe("");
  expect(editor).toHaveFocus();
  await waitFor(() => expect(currentUrl()).toBe(noteUrl("Campaign/Finals.md")));
  expect(await vault().findByRole("button", { name: "Finals" })).toHaveAttribute("aria-current", "true");
  expect(screen.queryByRole("form", { name: "New note" })).toBeNull();

  await typeNoteText(user, editor, "Round one");
  expect(noteText(editor)).toBe("Round one");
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
  expect(noteText(await screen.findByRole("textbox", { name: "Note text" }))).toBe("");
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
  const vaultState = creatableVault();
  renderNotes(noteUrl(overview));
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  await typeNoteText(user, screen.getByRole("textbox", { name: "Note text" }), " My draft.");

  await user.click(vault().getByRole("button", { name: "New note…" }));
  await user.type(newNoteForm().getByRole("textbox", { name: "Name" }), "Later");
  await user.click(newNoteForm().getByRole("button", { name: "Create" }));

  await answerLeave("Cancel", KEEPS_RECOVERY_COPY);
  expect(await vault().findByRole("button", { name: "Later" })).toBeVisible();
  expect(vaultState.created).toEqual(["Later.md"]);
  expect(currentUrl()).toBe(noteUrl(overview));
  expect(noteText(screen.getByRole("textbox", { name: "Note text" }))).toBe("Original. My draft.");
  expect(screen.getAllByRole("tab")).toHaveLength(1);
});

test("Leaving a dirty tab after creating opens the new note ready to type, and keeps the draft recoverable.", async () => {
  const user = userEvent.setup();
  const vaultState = creatableVault();
  renderNotes(noteUrl(overview));
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  await typeNoteText(user, screen.getByRole("textbox", { name: "Note text" }), " My draft.");

  await user.click(vault().getByRole("button", { name: "New note…" }));
  await user.type(newNoteForm().getByRole("textbox", { name: "Name" }), "Later");
  await user.click(newNoteForm().getByRole("button", { name: "Create" }));
  await answerLeave("Leave", KEEPS_RECOVERY_COPY);

  expect(vaultState.created).toEqual(["Later.md"]);
  expect(currentUrl()).toBe(noteUrl("Later.md"));
  const editor = await screen.findByRole("textbox", { name: "Note text" });
  expect(noteText(editor)).toBe("");
  await waitFor(() => expect(editor).toHaveFocus());
  expect(within(await screen.findByRole("region", { name: "Recoverable drafts" })).getByRole("listitem", { name: overview })).toBeVisible();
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

test.each([
  { query: "docks", before: "İstanbul 🚢", match: "Docks", after: "🚢 Docks" },
  { query: "i\u0307s", before: "🚢", match: "İs", after: "tanbul" },
  { query: "İs", before: "🚢", match: "i\u0307s", after: "tanbul" },
])("Find marks the first original title and excerpt text for '$query' across lowercase expansion", async ({
  query, before, match, after,
}) => {
  const user = userEvent.setup();
  installLayoutApis();
  const title = before + match + after;
  const excerpt = `…near ${title} today…`;
  searchableVault({
    [query]: () => json({ hits: [hit(`${title}.md`, 1, excerpt)], truncated: false, skipped: 0 }),
  });
  renderNotes();
  await user.click((await loadedVault()).getByRole("button", { name: "Find in notes" }));
  await user.type(findPanel().getByRole("combobox", { name: "Find in notes" }), query);

  const option = await findPanel().findByRole("option");
  const marks = within(option).getAllByRole("mark");
  expect(marks.map(mark => mark.textContent)).toEqual([match, match]);
  expect(marks.map(mark => mark.previousSibling?.textContent)).toEqual([before, `…near ${before}`]);
  expect(marks.map(mark => mark.parentElement?.textContent)).toEqual([title, excerpt]);
});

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
  const { revealed, restore } = watchReveals();
  try {
    searchableVault({
      referee: () => json({ hits: [hit(longPath, refereeLine, "The referee whistles twice.")], truncated: false, skipped: 0 }),
    });
    renderNotes(noteUrl(overview));
    const edit = await screen.findByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).toBeEnabled());
    await user.click(edit);
    await typeNoteText(user, screen.getByRole("textbox", { name: "Note text" }), " My draft.");

    await user.click(findPanel().getByRole("button", { name: "Find in notes" }));
    await user.type(findPanel().getByRole("combobox", { name: "Find in notes" }), "referee");
    await findPanel().findByRole("option", { name: /Finals/ });
    await user.keyboard("{Enter}");

    await answerLeave("Cancel", KEEPS_RECOVERY_COPY);
    expect(currentUrl()).toBe(noteUrl(overview));
    expect(noteText(screen.getByRole("textbox", { name: "Note text" }))).toBe("Original. My draft.");
    expect(pane(1).getAllByRole("tab")).toHaveLength(1);
    expect(revealed).toHaveLength(0);

    // Asked again and left: the hit's passage is revealed in the note that replaced the draft.
    await user.click(findPanel().getByRole("combobox", { name: "Find in notes" }));
    await findPanel().findByRole("option", { name: /Finals/ });
    await user.keyboard("{Enter}");
    await answerLeave("Leave", KEEPS_RECOVERY_COPY);
    expect(currentUrl()).toBe(noteUrl(longPath));
    await waitFor(() => expect(revealed).toHaveLength(1));
    expect(revealed[0]).toHaveTextContent("The referee whistles twice.");
  } finally {
    restore();
  }
});

const mention = (path: string, line: number, target: string, more: Partial<NoteReferenceDTO>): NoteReferenceDTO =>
  ({ path, line, syntax: "wikilink", kind: "note", target, status: "resolved", excerpt: `[[${target}]] in ${path}`, ...more });
const referenceAnswer = (references: NoteReferenceDTO[], more: Partial<NoteReferencesResponseDTO> = {}): NoteReferencesResponseDTO =>
  ({ vaultId: tree.vaultId!, references, unsupported: [], complete: true, omittedNotes: 0, unlistedFolders: 0, skippedNotes: 0, ...more });

test("An ambiguous link clicked in the inactive pane asks which note, and the choice opens in that pane.", async () => {
  const captains = ["Crew/Captain.md", "Fleet/Captain.md"];
  installLayoutApis();
  installMatchMedia(1280);
  server.use(
    http.get("/api/notes/tree", () => json({ ...tree, notes: [overview, atlas, ...captains].map(path => ({ path })) })),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json(noteDto(path, path === overview ? "Ask the [[Captain]]." : `Text of ${path}`));
    }),
  );
  renderNotes(noteUrl(overview));
  fireEvent.click(await screen.findByRole("button", { name: "Split pane right" }));
  await go(noteUrl(atlas));
  await pane(2).findByText(`Text of ${atlas}`);

  // The click both activates the pane, which replaces the address, and asks.
  fireEvent.click(pane(1).getByRole("link", { name: "Captain" }));
  await waitFor(() => expect(currentUrl()).toBe(noteUrl(overview)));
  fireEvent.click(await screen.findByRole("button", { name: "Captain, Fleet" }));

  expect(await pane(1).findByText("Text of Fleet/Captain.md")).toBeVisible();
  expect(pane(2).getByText(`Text of ${atlas}`)).toBeVisible();
});

test("References lists the mentions of the open note, keeping them while they are followed, and the vault's link problems.", async () => {
  const user = userEvent.setup();
  const { revealed, restore } = watchReveals();
  try {
    searchableVault({});
    server.use(http.get("/api/notes/references", () => json(referenceAnswer([
      mention(atlas, 1, "Overview", { resolved: overview }),
      mention(longPath, refereeLine, "Overview", { resolved: overview }),
      mention(overview, 1, "Captain", { status: "ambiguous", candidates: ["Crew/Captain.md", "Fleet/Captain.md"] }),
      mention(overview, 1, "Finals", { fragment: "Round nine", status: "missing-anchor", resolved: longPath }),
    ], {
      complete: false,
      skippedNotes: 2,
      unsupported: [{ path: atlas, line: 3, syntax: "html", excerpt: "<a href=x.md>" }],
    }))));
    renderNotes(noteUrl(overview));
    const button = (await loadedVault()).getByRole("button", { name: "References" });
    await user.click(button);

    const mentions = await findPanel().findByRole("listbox", { name: "Links to this note" });
    expect(mentions).toHaveFocus();
    expect(findPanel().getByText(/may be incomplete: 2 notes could not be read/)).toBeVisible();
    expect(within(mentions).getAllByRole("option")).toHaveLength(2);

    await user.keyboard("{Enter}");
    await waitFor(() => expect(currentUrl()).toBe(noteUrl(atlas)));
    // The second mention is still there, and opening it reveals its line.
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(currentUrl()).toBe(noteUrl(longPath)));
    await waitFor(() => expect(revealed.at(-1)).toHaveTextContent("The referee whistles twice."));
    expect(within(mentions).getAllByRole("option")).toHaveLength(2);

    await user.click(findPanel().getByRole("button", { name: "Problems (2)" }));
    const problems = within(findPanel().getByRole("listbox", { name: "Link problems" })).getAllByRole("option");
    expect(problems.map(row => row.textContent)).toEqual([
      expect.stringMatching(/Ambiguous.*Could mean Crew\/Captain or Fleet\/Captain/),
      expect.stringContaining("Missing heading"),
      expect.stringContaining("HTML link"),
    ]);

    await user.click(findPanel().getByRole("listbox", { name: "Link problems" }));
    await user.keyboard("{Escape}");
    expect(findPanel().queryByRole("listbox")).toBeNull();
    expect(button).toHaveFocus();
  } finally {
    restore();
  }
});

test("References tells a failed check and another vault's answer apart, and checks again after a new note.", async () => {
  const user = userEvent.setup();
  let answer: () => Response = () => apiError(503, "The notes vault directory is not available");
  let checks = 0;
  creatableVault();
  server.use(http.get("/api/notes/references", () => {
    checks++;
    return answer();
  }));
  renderNotes();
  await user.click((await loadedVault()).getByRole("button", { name: "References" }));

  const alert = await findPanel().findByRole("alert");
  expect(alert).toHaveTextContent("The notes vault directory is not available");
  answer = () => json(referenceAnswer([mention(atlas, 1, "Gone", { status: "missing" })], { vaultId: "other-vault" }));
  await user.click(within(alert).getByRole("button", { name: "Retry" }));
  expect(await findPanel().findByText("The vault changed.")).toBeVisible();
  expect(findPanel().queryByRole("option")).toBeNull();

  answer = () => json(referenceAnswer([]));
  await user.click(within(findPanel().getByRole("alert")).getByRole("button", { name: "Refresh" }));
  expect(await findPanel().findByText("No broken or ambiguous links found.")).toBeVisible();

  answer = () => json(referenceAnswer([mention("Later.md", 1, "Gone", { status: "missing" })]));
  const before = checks;
  await user.click(findPanel().getByRole("button", { name: "New note…" }));
  await user.type(newNoteForm().getByRole("textbox", { name: "Name" }), "Later");
  await user.click(newNoteForm().getByRole("button", { name: "Create" }));
  await waitFor(() => expect(currentUrl()).toBe(noteUrl("Later.md")));
  await user.click(findPanel().getByRole("button", { name: "References" }));
  expect(await findPanel().findByRole("button", { name: /Problems \(1\)/ })).toBeVisible();
  expect(checks).toBeGreaterThan(before);
});

describe("Draft recovery", () => {
  beforeEach(installLayoutApis);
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
      /** Holds note reads (opening, reloading or checking a note) until it settles. */
      holdGet: null as Promise<void> | null,
      vaultId,
      /** Another editor (Obsidian, a co-GM) changes the file. */
      edit(path: string, content: string) {
        state.files.set(path, { content, hash: `hash-${version++}` });
      },
    };
    server.use(
      http.get("/api/notes/tree", () => json({
        configured: state.vaultId !== null,
        vaultId: state.vaultId,
        notes: [...state.files.keys()].sort().map(path => ({ path })),
        assets: [],
        truncated: false,
      })),
      http.get("/api/notes/note", async ({ request }) => {
        const path = new URL(request.url).searchParams.get("path")!;
        if (state.holdGet) await state.holdGet;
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
  const noteField = () => screen.getByRole("textbox", { name: "Note text" });
  /** Presses a button of the in-app question that is open. */
  const answer = async (user: ReturnType<typeof userEvent.setup>, question: string, button: string) =>
    user.click(within(await screen.findByRole("dialog", { name: question })).getByRole("button", { name: button }));
  /** What a reload or a closed browser tab does first. */
  const hidePage = () => act(() => { window.dispatchEvent(new Event("pagehide")); });

  async function startEditing(user: ReturnType<typeof userEvent.setup>, paneNumber?: number) {
    const scope = paneNumber === undefined ? screen : pane(paneNumber);
    const edit = await scope.findByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).toBeEnabled());
    await user.click(edit);
    return scope.getByRole("textbox", { name: "Note text" });
  }

  // Advance through the draft debounce while queries and user interactions can still settle.
  const installCheckpointClock = () => vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
  const checkpointUser = () => {
    installCheckpointClock();
    return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  };
  const passCheckpointDelay = () => act(() => vi.advanceTimersByTimeAsync(400));

  test.each([
    ["a BOM and mixed line endings", "\uFEFF# Finals\r\nRound one\nRound two\r\n", "\uFEFF# Finals\r\nRound one\nRound two, revised\r\n"],
    ["an emptied draft", "Round one\r\nRound two\r\n", ""],
  ])("A draft with %s comes back after a reload, saves with Ctrl+S and then leaves no recovery copy.", async (_case, content, expected) => {
    const user = checkpointUser();
    const vaultState = recoveryVault({ [finals]: content });
    const first = renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    if (expected) {
      const end = noteText(text).indexOf("Round two") + "Round two".length;
      await typeNoteText(user, text, ", revised", end);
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
    expect(noteText(restored)).toBe(textareaValue(expected));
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
    await passCheckpointDelay();
    expect(stored()).toEqual([]);
    expect(recoveryRegion()).toBeNull();
  });

  test("Text being composed waits for the timed recovery copy, but is kept when the page is hidden or its tab is closed.", async () => {
    const user = checkpointUser();
    recoveryVault({ [finals]: "Round " });
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    selectNoteText(text, 6);
    const end = await composeNoteText(text, "二");
    await passCheckpointDelay();
    expect(stored()).toEqual([]);
    hidePage();
    expect(stored()).toMatchObject([{ draft: "Round 二", saved: "Round " }]);
    await end();

    selectNoteText(text, 7);
    await composeNoteText(text, "三");
    fireEvent.click(screen.getByRole("button", { name: /^Close Finals/ }));
    expect(leaveQuestion()).not.toBeNull();
    expect(stored()).toMatchObject([{ draft: "Round 二三" }]);
  });

  test("A draft restored after another writer changed the note warns before any write; Save keeps the old base and gets 412.", async () => {
    const user = userEvent.setup();
    const vaultState = recoveryVault({ [finals]: "Round one\nRound two\n" });
    const first = renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    const end = noteText(text).indexOf("Round two") + "Round two".length;
    await typeNoteText(user, text, " (mine)", end);
    hidePage();
    first.unmount();
    vaultState.edit(finals, "Round one\nRound two, as the co-GM wrote it\n");

    renderNotes("/notes");
    await user.click(within(await recoveryEntry(finals)).getByRole("button", { name: "Restore" }));
    expect(await screen.findByText(/changed on disk after this draft was started/)).toBeVisible();
    expect(noteText(noteField())).toBe("Round one\nRound two (mine)\n");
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

    await user.click(screen.getByRole("button", { name: "Reload" }));
    await answer(user, "Reload note?", "Reload");
    await waitFor(() => expect(noteText(noteField())).toBe("Round one\nRound two, as the co-GM wrote it\n"));
    await waitFor(() => expect(stored()).toEqual([]));
    expect(vaultState.saves).toHaveLength(1);
  });

  test("A draft whose note is gone stays listed; Copy, Restore and Discard work, and discarding it keeps an unrelated draft.", async () => {
    const user = userEvent.setup();
    const vaultState = recoveryVault({ [overview]: "Overview." });
    seedDraft(finals, "Finals, never saved.", { updatedAt: Date.UTC(2026, 11, 2) });
    seedDraft(overview, "Overview, kept for later.", { saved: "Overview.", updatedAt: Date.UTC(2026, 11, 1) });
    renderNotes("/notes");

    const gone = await recoveryEntry(finals);
    expect(within(gone).getByText("Not in the vault")).toBeVisible();
    expect(within(await recoveryEntry(overview)).queryByText("Not in the vault")).toBeNull();

    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("Clipboard blocked"));
    await user.click(within(gone).getByRole("button", { name: "Copy" }));
    expect(await within(gone).findByRole("textbox", { name: /Copying failed/ })).toHaveValue("Finals, never saved.");

    await user.click(within(gone).getByRole("button", { name: "Restore" }));
    expect(await screen.findByText(/no longer in the vault/)).toBeVisible();
    expect(noteText(noteField())).toBe("Finals, never saved.");
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();

    // Closing the tab keeps the draft, which the question says; Discard is the destructive choice.
    await user.click(screen.getByRole("button", { name: "Close Finals" }));
    await answerLeave("Leave", KEEPS_RECOVERY_COPY);
    const listedAgain = await recoveryEntry(finals);
    await user.click(within(listedAgain).getByRole("button", { name: "Discard" }));
    const question = await screen.findByRole("dialog", { name: "Discard recovered draft?" });
    expect(question).toHaveTextContent(
      `Discard the recovered draft of ${finals}? Its text will be deleted from this browser and cannot be restored.`,
    );
    expect(stored()).toHaveLength(2);
    await user.click(within(question).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(within(recoveryRegion()!).queryByRole("listitem", { name: finals })).toBeNull());
    expect(stored()).toMatchObject([{ path: overview, draft: "Overview, kept for later." }]);
    expect(within(await recoveryEntry(overview)).getByRole("button", { name: "Restore" })).toBeVisible();
    expect(vaultState.saves).toEqual([]);
  });

  test("Discard asks in the app: Cancel and Escape keep the draft, and a draft that is already gone is not discarded again.", async () => {
    const user = userEvent.setup();
    recoveryVault({ [overview]: "Overview." });
    seedDraft(overview, "Overview, kept for later.", { saved: "Overview." });
    seedDraft(finals, "Finals, never saved.", { updatedAt: Date.UTC(2026, 11, 2) });
    renderNotes("/notes");

    const discard = within(await recoveryEntry(overview)).getByRole("button", { name: "Discard" });
    await user.click(discard);
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(discard).toHaveFocus());

    await user.click(discard);
    await screen.findByRole("dialog", { name: "Discard recovered draft?" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(stored()).toHaveLength(2);

    // The GM confirms in one window after another removed it: nothing is left to discard, and the question closes.
    await user.click(discard);
    await screen.findByRole("dialog", { name: "Discard recovered draft?" });
    act(() => { draftRecoveryStore.remove(scopeOne, `seeded-${overview}`); window.dispatchEvent(new StorageEvent("storage", { key: null })); });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(stored()).toMatchObject([{ path: finals }]);
  });

  async function fillWorkspaceWithDrafts() {
    installLayoutApis();
    installMatchMedia(1280);
    const user = userEvent.setup();
    recoveryVault({ [overview]: "Overview." });
    for (const n of [1, 2, 3, 4]) {
      seedDraft(overview, `Draft ${n}.`, { saved: "Overview.", draftId: `seeded-${n}`, updatedAt: Date.UTC(2026, 11, n) });
    }
    renderNotes("/notes");
    const restoreFirst = async () => {
      const region = within(await screen.findByRole("region", { name: "Recoverable drafts" }));
      await user.click(region.getAllByRole("button", { name: "Restore" })[0]!);
    };
    for (const pane of [1, 2, 3]) {
      await restoreFirst();
      await screen.findByRole("region", { name: `Pane ${pane}` });
    }
    return { user, restoreFirst };
  }

  const editorTexts = () => screen.queryAllByRole("textbox", { name: "Note text" }).map(noteText);

  test("Restoring into a full workspace asks before replacing an open draft of that note; Cancel keeps every pane as it was.", async () => {
    const { user, restoreFirst } = await fillWorkspaceWithDrafts();
    const before = editorTexts();
    await restoreFirst();
    const question = await screen.findByRole("dialog", { name: "Replace open draft?" });
    expect(question).toHaveTextContent(`Replace the draft of ${overview} open in this pane? It stays recoverable in this browser.`);
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(editorTexts()).toEqual(before);
    expect(screen.queryByRole("region", { name: "Pane 4" })).toBeNull();
    expect(within(screen.getByRole("region", { name: "Recoverable drafts" })).getAllByRole("listitem")).toHaveLength(1);

    await restoreFirst();
    await user.click(within(await screen.findByRole("dialog", { name: "Replace open draft?" })).getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("region", { name: "Pane 3" })).toBeVisible();
  });

  test("A save that still looks at the file does not send the recovered draft that replaced its own.", async () => {
    const { user, restoreFirst } = await fillWorkspaceWithDrafts();
    const read = Promise.withResolvers<void>();
    const saves: string[] = [];
    let isRead = false;
    server.use(
      http.get("/api/notes/note", async () => {
        isRead = true;
        await read.promise;
        return json({ path: overview, content: "Overview.", hash: "hash-1" });
      }),
      http.put("/api/notes/note", async ({ request }) => {
        saves.push(await request.text());
        return apiError(502, "Bad gateway");
      }),
    );
    const active = () => pane(3).getByRole("textbox", { name: "Note text" });
    const own = noteText(active());
    act(() => active().focus());
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(saves).toEqual([own]));
    await waitFor(() => expect(pane(3).getByRole("button", { name: "Save and view" })).toBeEnabled());
    act(() => active().focus());
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(isRead).toBe(true));

    await restoreFirst();
    await user.click(within(await screen.findByRole("dialog", { name: "Replace open draft?" })).getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(noteText(active())).not.toBe(own));
    await act(async () => read.resolve());
    await waitFor(() => expect(pane(3).getByRole("button", { name: "Save and view" })).toBeEnabled());
    expect(saves).toEqual([own]);
  });

  test("Replace does nothing when the recovered draft was discarded elsewhere while the question was open.", async () => {
    const { user, restoreFirst } = await fillWorkspaceWithDrafts();
    const before = editorTexts();

    await restoreFirst();
    await screen.findByRole("dialog", { name: "Replace open draft?" });
    act(() => {
      for (const n of [1, 2, 3, 4]) draftRecoveryStore.remove(scopeOne, `seeded-${n}`);
      window.dispatchEvent(new StorageEvent("storage", { key: null }));
    });
    const question = screen.queryByRole("dialog", { name: "Replace open draft?" });
    if (question) await user.click(within(question).getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(editorTexts()).toEqual(before);
  });

  test("Two drafts of one note are listed apart, restore into separate panes, and are discarded and saved independently.", async () => {
    installLayoutApis();
    installMatchMedia(1280);
    const user = userEvent.setup();
    // Resizable panels hit-test pointerdown against jsdom's zero-size rectangles: click directly.
    const edit = async (paneNumber: number) => {
      await screen.findByRole("region", { name: `Pane ${paneNumber}` });
      const button = await pane(paneNumber).findByRole("button", { name: "Edit" });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      return pane(paneNumber).getByRole("textbox", { name: "Note text" });
    };
    const vaultState = recoveryVault({ [overview]: "Shared start." });
    const first = renderNotes(noteUrl(overview));
    await typeNoteText(user, await edit(1), " First GM idea.");
    fireEvent.click(pane(1).getByRole("button", { name: "Split pane right" }));
    await typeNoteText(user, await edit(2), " Second GM idea.");
    hidePage();
    expect(stored().map(record => record.draft).sort()).toEqual(["Shared start. First GM idea.", "Shared start. Second GM idea."]);
    first.unmount();
    // This visit starts without the panes of the first one.
    localStorage.removeItem("ttrpg:notes:workspace:v1:1:fixture-vault");

    renderNotes("/notes");
    const drafts = stored();
    const one = await recoveryEntry(`${overview} (draft 1 of 2)`);
    expect(await recoveryEntry(`${overview} (draft 2 of 2)`)).toBeVisible();

    await user.click(within(one).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(noteText(pane(1).getByRole("textbox", { name: "Note text" }))).toBe(drafts[0]!.draft));
    // The other draft is now the only one listed; it gets a pane of its own, beside the first.
    await user.click(within(await recoveryEntry(overview)).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(noteText(pane(2).getByRole("textbox", { name: "Note text" }))).toBe(drafts[1]!.draft));
    expect(noteText(pane(1).getByRole("textbox", { name: "Note text" }))).toBe(drafts[0]!.draft);
    expect(recoveryRegion()).toBeNull();

    // Discarding one draft in its editor removes only its record, for good.
    fireEvent.click(pane(1).getByRole("button", { name: "Discard" }));
    expect(noteText(pane(1).getByRole("textbox", { name: "Note text" }))).toBe("Shared start.");
    expect(stored().map(record => record.draftId)).toEqual([drafts[1]!.draftId]);

    act(() => pane(2).getByRole("textbox", { name: "Note text" }).focus());
    await user.keyboard("{Control>}s{/Control}");
    expect(await pane(2).findByText("Saved")).toBeVisible();
    expect(vaultState.saves).toEqual([{ path: overview, ifMatch: '"hash-1"', body: drafts[1]!.draft }]);
    expect(stored()).toEqual([]);
  });

  /** Answers image uploads once `release` is called. */
  function heldUpload() {
    const upload = { release: () => undefined as void };
    server.use(http.post("/api/notes/asset", async () => {
      await new Promise<void>(resolve => { upload.release = resolve; });
      return json({ path: "Prep/map.png" }, 201);
    }));
    return upload;
  }

  function pasteImage(field: HTMLElement) {
    const file = new File(["png bytes"], "map.png", { type: "image/png" });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { files: [file], items: [{ kind: "file", type: file.type, getAsFile: () => file }] },
    });
    fireEvent(field, paste);
  }

  function held() {
    let release = () => undefined as void;
    const promise = new Promise<void>(resolve => { release = resolve; });
    return { promise, release };
  }

  test.each(["Save and view", "Ctrl+S"])("An image uploaded while %s is in flight waits to be inserted, and the editor stays open with it.", async trigger => {
    const user = checkpointUser();
    const vaultState = recoveryVault({ [finals]: "Before." });
    const upload = heldUpload();
    const save = held();
    vaultState.hold = save.promise;
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await typeNoteText(user, text, " Typed.", 7);
    await passCheckpointDelay();
    expect(stored()).toMatchObject([{ draft: "Before. Typed." }]);

    pasteImage(text);
    if (trigger === "Ctrl+S") await user.keyboard("{Control>}s{/Control}");
    else await user.click(screen.getByRole("button", { name: "Save and view" }));
    await waitFor(() => expect(vaultState.saves).toHaveLength(1));
    upload.release();
    // The read-only text is not changed under the save; the link is offered instead.
    const insert = await screen.findByRole("button", { name: "Insert at cursor" });
    expect(insert).toBeDisabled();
    expect(noteText(text)).toBe("Before. Typed.");

    save.release();
    await waitFor(() => expect(insert).toBeEnabled());
    expect(vaultState.files.get(finals)?.content).toBe("Before. Typed.");
    expect(noteField()).toBe(text);
    selectNoteText(text, noteText(text).length);
    await user.click(insert);
    expect(noteText(text)).toBe("Before. Typed.![](map.png)");
    expect(await screen.findByText("Unsaved changes")).toBeVisible();
    hidePage();
    expect(stored()).toMatchObject([{ draft: "Before. Typed.![](map.png)", saved: "Before. Typed." }]);
  });

  test("An image uploaded while a confirmed Reload is loading is kept for insertion into the reloaded text.", async () => {
    const user = userEvent.setup();
    const vaultState = recoveryVault({ [finals]: "Before." });
    const upload = heldUpload();
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await typeNoteText(user, text, " Mine.", 7);
    vaultState.edit(finals, "Theirs.");
    await user.keyboard("{Control>}s{/Control}");
    expect(await screen.findByText("This note changed on disk. Your changes were not saved.")).toBeVisible();

    pasteImage(text);
    const read = held();
    vaultState.holdGet = read.promise;
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await answer(user, "Reload note?", "Reload");
    expect(await screen.findByText("Reloading…")).toBeVisible();
    upload.release();
    const insert = await screen.findByRole("button", { name: "Insert at cursor" });
    expect(insert).toBeDisabled();

    vaultState.holdGet = null;
    read.release();
    await waitFor(() => expect(noteText(text)).toBe("Theirs."));
    await waitFor(() => expect(insert).toBeEnabled());
    selectNoteText(text, noteText(text).length);
    await user.click(insert);
    expect(noteText(text)).toBe("Theirs.![](map.png)");
    hidePage();
    expect(stored()).toMatchObject([{ draft: "Theirs.![](map.png)", saved: "Theirs." }]);
  });

  /** Holds every image upload until its note's entry is called with the answer. */
  function heldUploads() {
    const uploads = new Map<string, (response: Response) => void>();
    server.use(http.post("/api/notes/asset", ({ request }) => new Promise<Response>(resolve => {
      uploads.set(new URL(request.url).searchParams.get("note")!, resolve);
    })));
    return uploads;
  }

  test("Images uploading for two notes side by side each reach their own note, also after one moved to the other pane.", async () => {
    installLayoutApis();
    installMatchMedia(1280);
    const user = userEvent.setup();
    recoveryVault({ [overview]: "Overview.", "Atlas Primer.md": "Primer." });
    const uploads = heldUploads();
    renderNotes(noteUrl(overview));
    const edit = async (paneNumber: number) => {
      await screen.findByRole("region", { name: `Pane ${paneNumber}` });
      const button = await pane(paneNumber).findByRole("button", { name: "Edit" });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      return pane(paneNumber).getByRole("textbox", { name: "Note text" });
    };
    const left = await edit(1);
    fireEvent.click(pane(1).getByRole("button", { name: "Split pane right" }));
    fireEvent.click(await vault().findByRole("button", { name: "Atlas Primer" }));
    await pane(2).findByText("Primer.");
    const right = await edit(2);
    pasteImage(left);
    pasteImage(right);
    await waitFor(() => expect(uploads.size).toBe(2));

    // The later paste finishes first, and only its own note takes it.
    uploads.get("Atlas Primer.md")!(json({ path: "primer.png" }, 201));
    await waitFor(() => expect(noteText(right)).toBe("![](primer.png)Primer."));
    expect(noteText(left)).toBe("Overview.");
    expect(pane(1).getByText("Uploading pasted image…")).toBeVisible();
    expect(pane(2).queryByText("Uploading pasted image…")).toBeNull();

    fireEvent.click(pane(1).getByRole("button", { name: "New tab" }));
    const target = pane(2).getByRole("tablist");
    const dataTransfer = startDrag(pane(1).getByRole("tab", { name: "Overview" }));
    stubDropRect(paneRegion(2), 600, 400);
    dragAt("dragOver", target, dataTransfer, 960);
    dragAt("drop", target, dataTransfer, 960);
    const moved = pane(2).getByRole("textbox", { name: "Note text" });
    expect(noteText(moved)).toBe("Overview.");
    expect(pane(2).getByText("Uploading pasted image…")).toBeVisible();

    uploads.get(overview)!(json({ path: "overview.png" }, 201));
    await user.click(await pane(2).findByRole("button", { name: "Insert at cursor" }));
    expect(noteText(moved)).toBe("![](overview.png)Overview.");
    fireEvent.click(pane(2).getByRole("tab", { name: "Atlas Primer" }));
    expect(noteText(pane(2).getByRole("textbox", { name: "Note text" }))).toBe("![](primer.png)Primer.");
    expect(screen.queryByRole("button", { name: "Insert at cursor" })).toBeNull();
  });

  /** Opens vault A's draft of `finals` in the editor, restored from a record or freshly typed. */
  const openVaultADraft = {
    "a restored draft": async (user: ReturnType<typeof userEvent.setup>) => {
      seedDraft(finals, "Vault A's draft.");
      renderNotes("/notes");
      await user.click(within(await recoveryEntry(finals)).getByRole("button", { name: "Restore" }));
      const text = await screen.findByRole("textbox", { name: "Note text" });
      await waitFor(() => expect(screen.queryByText("Checking note on disk…")).toBeNull());
      return text;
    },
    "a fresh edit": async (user: ReturnType<typeof userEvent.setup>) => {
      renderNotes(noteUrl(finals));
      const text = await startEditing(user);
      await user.clear(text);
      await typeNoteText(user, text, "Vault A's draft.");
      return text;
    },
  };

  test.each(["a restored draft", "a fresh edit"] as const)(
    "After a live switch to another vault with the same note, %s is never saved there and stays recoverable for its vault.",
    async kind => {
      const user = userEvent.setup();
      const vaultB: DraftRecoveryScope = { accountId: "1", vaultId: "vault-b" };
      // Both vaults hold Prep/Finals.md with the same bytes, so the same hash would pass If-Match.
      const vaultState = recoveryVault({ [finals]: "Saved text." });
      const text = await openVaultADraft[kind](user);

      vaultState.vaultId = "vault-b";
      await user.click(screen.getByRole("button", { name: "Refresh" }));
      expect(await screen.findByText(/The notes vault changed since this draft was opened/)).toBeVisible();
      // Vault A's latest text was stored for vault A before the switch, never for vault B.
      expect(stored()).toMatchObject([{ path: finals, draft: "Vault A's draft." }]);
      expect(stored(vaultB)).toEqual([]);

      expect(screen.getByRole("button", { name: "Save and view" })).toBeDisabled();
      await user.click(text);
      await user.keyboard("{Control>}s{/Control}");
      await act(() => new Promise(resolve => setTimeout(resolve, 50)));
      expect(vaultState.saves).toEqual([]);
      expect(vaultState.files.get(finals)?.content).toBe("Saved text.");

      const writeText = vi.spyOn(navigator.clipboard, "writeText");
      await user.click(screen.getByRole("button", { name: "Copy my text" }));
      expect(writeText).toHaveBeenCalledWith("Vault A's draft.");

      // Reload takes vault B's file; what is typed then is vault B's own draft.
      await user.click(screen.getByRole("button", { name: "Reload" }));
      await answer(user, "Reload note?", "Reload");
      await waitFor(() => expect(noteText(text)).toBe("Saved text."));
      expect(screen.queryByText(/The notes vault changed/)).toBeNull();
      await typeNoteText(user, text, " For B.");
      hidePage();
      expect(stored(vaultB)).toMatchObject([{ draft: "Saved text. For B." }]);
      expect(stored()).toMatchObject([{ draft: "Vault A's draft." }]);
      await user.keyboard("{Control>}s{/Control}");
      await waitFor(() => expect(vaultState.saves).toEqual([{ path: finals, ifMatch: '"hash-1"', body: "Saved text. For B." }]));
      expect(stored()).toMatchObject([{ draft: "Vault A's draft." }]);
    },
  );

  test("Typing after switching vaults does not describe the earlier recovery copy as current.", async () => {
    const user = checkpointUser();
    const state = recoveryVault({ [finals]: "Saved text." });
    const text = await openVaultADraft["a fresh edit"](user);
    await passCheckpointDelay();
    expect(screen.getByText("Recovery copy kept in this browser")).toBeVisible();
    state.vaultId = "vault-b";
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByText(/The notes vault changed/);
    await typeNoteText(user, text, " More.");
    expect(screen.getByText(/No recovery copy of these changes/)).toBeVisible();
    expect(screen.queryByText("Recovery copy kept in this browser")).toBeNull();
  });

  test("Across V1 → tree error → V2, a vault-bound draft never saves during the error or into V2, and Discard in V2 keeps V1's record.", async () => {
    const user = checkpointUser();
    const vaultState = recoveryVault({ [finals]: "Saved text." });
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await user.clear(text);
    await typeNoteText(user, text, "Vault A unsaved.");
    await passCheckpointDelay();
    expect(stored()).toMatchObject([{ path: finals, draft: "Vault A unsaved." }]);

    // Simulate V1 -> tree error: saving must pause with 0 PUTs while currentVaultId is unavailable.
    let treeOffline = true;
    server.use(http.get("/api/notes/tree", () => (treeOffline
      ? apiError(503, "Vault offline")
      : json({
        configured: vaultState.vaultId !== null,
        vaultId: vaultState.vaultId,
        notes: [...vaultState.files.keys()].sort().map(path => ({ path })),
        assets: [],
        truncated: false,
      }))));
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText(/The connected notes vault could not be verified right now/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Save and view" })).toBeDisabled();
    await typeNoteText(user, text, " Offline.", 16);
    fireEvent.click(screen.getByRole("button", { name: "Save and view" }));
    await user.click(text);
    await user.keyboard("{Control>}s{/Control}");
    await passCheckpointDelay();
    expect(vaultState.saves).toEqual([]);
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    await user.click(screen.getByRole("button", { name: "Copy my text" }));
    expect(writeText).toHaveBeenCalledWith("Vault A unsaved. Offline.");

    // Recover into V2: saving stays blocked, V2's file stays untouched, and Discard in V2 keeps V1's stored record.
    treeOffline = false;
    vaultState.vaultId = "vault-b";
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText(/The notes vault changed since this draft was opened/)).toBeVisible();
    await user.click(text);
    await user.keyboard("{Control>}s{/Control}");
    expect(vaultState.saves).toEqual([]);
    expect(vaultState.files.get(finals)?.content).toBe("Saved text.");

    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(stored()).toMatchObject([{ path: finals, draft: "Vault A unsaved. Offline." }]);

    expect(stored({ accountId: "1", vaultId: "vault-b" })).toEqual([]);
    // Returning to V1 re-enables saving for V1's session.
    vaultState.vaultId = "fixture-vault";
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.queryByText(/The notes vault changed/)).toBeNull());
    await typeNoteText(user, text, " Back in V1.");
    await user.click(screen.getByRole("button", { name: "Save and view" }));
    await waitFor(() => expect(vaultState.saves).toEqual([
      { path: finals, ifMatch: '"hash-1"', body: "Saved text. Back in V1." },
    ]));
  });

  test("Save waits for a restored draft's check on disk, then the changed-file warning comes before any write.", async () => {
    const user = userEvent.setup();
    const vaultState = recoveryVault({ [finals]: "Saved text." });
    seedDraft(finals, "Restored draft.");
    vaultState.edit(finals, "Changed by the co-GM.");
    renderNotes("/notes");
    const entry = await recoveryEntry(finals);
    const read = held();
    vaultState.holdGet = read.promise;
    await user.click(within(entry).getByRole("button", { name: "Restore" }));
    const text = await screen.findByRole("textbox", { name: "Note text" });
    expect(await screen.findByText("Checking note on disk…")).toBeVisible();
    expect(screen.getByRole("button", { name: "Save and view" })).toBeDisabled();
    await user.click(text);
    await user.keyboard("{Control>}s{/Control}");
    fireEvent.click(screen.getByRole("button", { name: "Save and view" }));
    await act(() => new Promise(resolve => setTimeout(resolve, 50)));
    expect(vaultState.saves).toEqual([]);

    vaultState.holdGet = null;
    read.release();
    expect(await screen.findByText(/changed on disk after this draft was started/)).toBeVisible();
    expect(vaultState.saves).toEqual([]);
    expect(screen.getByRole("button", { name: "Save and view" })).toBeEnabled();
    expect(noteText(text)).toBe("Restored draft.");
  });

  test("A save still in flight when signing out unmounts Notes leaves the stored copy, and signing back in works.", async () => {
    const user = checkpointUser();
    const vaultState = recoveryVault({ [finals]: "Before." });
    // As the router does: Notes exists only for a signed-in account, keyed by it.
    function SignedInNotes() {
      const { currentUser } = useAuth();
      return currentUser ? <Notes key={currentUser.id} /> : null;
    }
    renderWithProviders(
      <><SignedInNotes /><RouterProbe /><AccountControls to={testUser()} /></>,
      { route: noteUrl(finals), user: testUser() },
    );
    const text = await startEditing(user);
    await typeNoteText(user, text, " pending", 7);
    await passCheckpointDelay();
    expect(stored()).toMatchObject([{ draft: "Before. pending" }]);
    const save = held();
    vaultState.hold = save.promise;
    await user.keyboard("{Control>}s{/Control}");
    await waitFor(() => expect(vaultState.saves).toHaveLength(1));

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull());
    save.release();
    await waitFor(() => expect(vaultState.files.get(finals)?.content).toBe("Before. pending"));
    await passCheckpointDelay();
    hidePage();
    expect(stored()).toMatchObject([{ draft: "Before. pending" }]);

    await user.click(screen.getByRole("button", { name: "Switch account" }));
    await user.click(within(await recoveryEntry(finals)).getByRole("button", { name: "Restore" }));
    expect(noteText(await screen.findByRole("textbox", { name: "Note text" }))).toBe("Before. pending");
  });

  test("Saving right after a checkpoint, before the next one, leaves no older copy behind.", async () => {
    const user = checkpointUser();
    const vaultState = recoveryVault({ [finals]: "Before." });
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await typeNoteText(user, text, " earlier", 7);
    await passCheckpointDelay();
    expect(stored()).toMatchObject([{ draft: "Before. earlier" }]);
    setNoteText(text, "Before. last");
    fireEvent.click(screen.getByRole("button", { name: "Save and view" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull());
    expect(vaultState.files.get(finals)?.content).toBe("Before. last");
    expect(stored()).toEqual([]);
    hidePage();
    expect(stored()).toEqual([]);
    expect(recoveryRegion()).toBeNull();
  });

  test("Undoing back to the saved text and closing the tab at once leaves no obsolete copy.", async () => {
    const user = checkpointUser();
    recoveryVault({ [finals]: "Before." });
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await typeNoteText(user, text, " obsolete", 7);
    await passCheckpointDelay();
    expect(stored()).toMatchObject([{ draft: "Before. obsolete" }]);
    setNoteText(text, "Before.");
    fireEvent.click(screen.getByRole("button", { name: "Close Finals" }));
    expect(leaveQuestion()).toBeNull();
    expect(stored()).toEqual([]);
    hidePage();
    expect(stored()).toEqual([]);
  });

  test("Back to note says the draft and its recovery copy go, removes the copy, and reports a removal that fails.", async () => {
    const user = checkpointUser();
    recoveryVault({ [finals]: "Before." });
    renderNotes(noteUrl(finals));
    let text = await startEditing(user);
    await typeNoteText(user, text, " explicitly discarded", 7);
    await passCheckpointDelay();
    expect(stored()).toMatchObject([{ draft: "Before. explicitly discarded" }]);
    await user.click(screen.getByRole("button", { name: "Back to note" }));
    expect(await screen.findByRole("dialog", { name: "Discard changes?" })).toHaveTextContent(
      "Discard your unsaved changes to this note? They will be lost, and any recovery copy kept in this browser will be deleted.",
    );
    await answer(user, "Discard changes?", "Discard");
    expect(await screen.findByText("Before.")).toBeVisible();
    expect(stored()).toEqual([]);
    hidePage();
    expect(stored()).toEqual([]);

    text = await startEditing(user);
    await typeNoteText(user, text, " kept by a failure", 7);
    await passCheckpointDelay();
    expect(stored()).toMatchObject([{ draft: "Before. kept by a failure" }]);
    const denied = denyRemoval();
    await user.click(screen.getByRole("button", { name: "Back to note" }));
    await answer(user, "Discard changes?", "Discard");
    const alert = within(recoveryRegion()!).getByRole("alert");
    expect(alert).toHaveTextContent(`The recovery copy of ${finals} could not be discarded: browser storage is not available.`);
    expect(await recoveryEntry(finals)).toBeVisible();
    denied.mockRestore();
    await user.click(within(alert).getByRole("button", { name: "Retry cleanup" }));
    expect(stored()).toEqual([]);
    await waitFor(() => expect(recoveryRegion()).toBeNull());
  });

  test("A draft with a timestamp outside the date range is listed with a fallback, and the workspace stays usable.", async () => {
    const user = userEvent.setup();
    const vaultState = recoveryVault({ [finals]: "Before.", [overview]: "Overview." });
    seedDraft(overview, "Damaged time.", { updatedAt: 1e20 });
    seedDraft(finals, "Healthy draft.", { draftId: "healthy" });
    renderNotes(noteUrl(finals));
    const damaged = await recoveryEntry(overview);
    expect(within(damaged).getByText("Edited at an unknown time")).toBeVisible();
    expect(damaged.querySelector("time")).toBeNull();
    const healthy = await recoveryEntry(finals);
    expect(within(healthy).getByText(/^Edited /).tagName).toBe("TIME");

    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    await user.click(within(damaged).getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("Damaged time.");
    await user.click(within(healthy).getByRole("button", { name: "Restore" }));
    const text = await screen.findByRole("textbox", { name: "Note text" });
    expect(noteText(text)).toBe("Healthy draft.");
    await waitFor(() => expect(screen.queryByText("Checking note on disk…")).toBeNull());
    await user.click(screen.getByRole("button", { name: "Save and view" }));
    await waitFor(() => expect(vaultState.files.get(finals)?.content).toBe("Healthy draft."));
    expect(await recoveryEntry(overview)).toBeVisible();
  });

  /** Recovery records can no longer be removed, as in a browser that blocks storage writes. */
  function denyRemoval() {
    const removeItem = Storage.prototype.removeItem;
    return vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, key: string) {
      if (key.startsWith("ttrpg:notes:draft:")) throw new DOMException("Storage is blocked", "SecurityError");
      removeItem.call(this, key);
    });
  }

  test("When the copy cannot be removed after Save and view, the save and the failed cleanup are reported apart, and Retry cleanup works.", async () => {
    const user = checkpointUser();
    const vaultState = recoveryVault({ [finals]: "Before." });
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await typeNoteText(user, text, " Saved.", 7);
    await passCheckpointDelay();
    expect(stored()).toMatchObject([{ draft: "Before. Saved." }]);
    const denied = denyRemoval();
    await user.click(screen.getByRole("button", { name: "Save and view" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull());
    expect(vaultState.files.get(finals)?.content).toBe("Before. Saved.");

    const alert = within(recoveryRegion()!).getByRole("alert");
    expect(alert).toHaveTextContent(
      `${finals} was saved to the vault. Its recovery copy could not be removed from this browser: browser storage is not available.`,
    );
    expect(await recoveryEntry(finals)).toBeVisible();
    hidePage();
    expect(within(recoveryRegion()!).getByRole("alert")).toBe(alert);

    await user.click(within(alert).getByRole("button", { name: "Retry cleanup" }));
    expect(within(recoveryRegion()!).getByRole("alert")).toBeVisible();
    denied.mockRestore();
    await user.click(within(alert).getByRole("button", { name: "Retry cleanup" }));
    expect(stored()).toEqual([]);
    await waitFor(() => expect(recoveryRegion()).toBeNull());
  });

  test("When editor Discard cannot remove the copy, the failure stays reported after the editor closes, and list Discard retries it.", async () => {
    const user = checkpointUser();
    recoveryVault({ [finals]: "Before." });
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await typeNoteText(user, text, " Unwanted.", 7);
    await passCheckpointDelay();
    expect(stored()).toMatchObject([{ draft: "Before. Unwanted." }]);
    const denied = denyRemoval();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(noteText(text)).toBe("Before.");
    const message = `The recovery copy of ${finals} could not be discarded: browser storage is not available. It is still kept in this browser.`;
    expect(within(recoveryRegion()!).getByRole("alert")).toHaveTextContent(message);

    await user.click(screen.getByRole("button", { name: "Back to note" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull());
    hidePage();
    expect(within(recoveryRegion()!).getByRole("alert")).toHaveTextContent(message);
    const entry = await recoveryEntry(finals);
    denied.mockRestore();
    await user.click(within(entry).getByRole("button", { name: "Discard" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Discard recovered draft?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(stored()).toEqual([]));
    await waitFor(() => expect(recoveryRegion()).toBeNull());
  });

  function fillDraftStorage() {
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith("ttrpg:notes:draft:")) throw new DOMException("Storage is full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
  }

  test("If storage fills up while the vault is offline, the editor warns the GM to copy the text.", async () => {
    const user = checkpointUser();
    recoveryVault({ [finals]: "Before." });
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await typeNoteText(user, text, " One.", 7);
    await passCheckpointDelay();
    server.use(http.get("/api/notes/tree", () => apiError(503, "Vault offline")));
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByText(/The connected notes vault could not be verified/);
    fillDraftStorage();
    await typeNoteText(user, text, " Two.", 12);
    await passCheckpointDelay();
    expect(await screen.findByText(/No recovery copy.*browser storage is full/)).toHaveTextContent(/Copy my text/);
    expect(stored()).toMatchObject([{ draft: "Before. One." }]);
  });

  test("When browser storage is full the editor and the workspace say so, the draft stays, and Save still works.", async () => {
    const user = checkpointUser();
    const vaultState = recoveryVault({ [finals]: "Before." });
    fillDraftStorage();
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await typeNoteText(user, text, " Mine.", 7);

    await passCheckpointDelay();
    expect(await screen.findByText(/No recovery copy of these changes could be kept: browser storage is full/)).toBeVisible();
    expect(within(recoveryRegion()!).getByText(/could not be kept for recovery: browser storage is full/)).toBeVisible();
    expect(noteText(text)).toBe("Before. Mine.");
    await user.click(screen.getByRole("button", { name: "Close Finals" }));
    expect(screen.getByRole("dialog", { name: "Discard unsaved changes?" })).toBeVisible();
    await answerLeave(
      "Cancel",
      "Discard your unsaved changes to this note? A recovery copy could not be kept in this browser, so the changes will be lost.",
    );
    expect(noteText(text)).toBe("Before. Mine.");

    await user.click(text);
    await user.keyboard("{Control>}s{/Control}");
    expect(await screen.findByText("Saved")).toBeVisible();
    expect(vaultState.files.get(finals)?.content).toBe("Before. Mine.");
    await waitFor(() => expect(recoveryRegion()).toBeNull());
  });

  const LOSES_CHANGES = "Discard your unsaved changes to this note? A recovery copy could not be kept in this browser, so the changes will be lost.";

  test("E19: once another window discards the draft's copy, the open leave question keeps it again, so Leave keeps what it says.", async () => {
    const user = userEvent.setup();
    recoveryVault({ [finals]: "Before." });
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await typeNoteText(user, text, " Mine.", 7);
    await user.click(screen.getByRole("button", { name: "Close Finals" }));
    const question = await screen.findByRole("dialog", { name: "Leave unsaved note?" });
    expect(question).toHaveTextContent(KEEPS_RECOVERY_COPY);
    await waitFor(() => expect(within(question).getByRole("button", { name: "Cancel" })).toHaveFocus());

    // An unrelated storage change neither closes nor changes the question.
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "unrelated" })); });
    expect(screen.getByRole("dialog", { name: "Leave unsaved note?" })).toBe(question);

    // The second window's Discard in its recovery panel removes the stored copy; this window, still
    // editing the draft, stores it again, so the question stays true and stays open where it was.
    const [{ draftId }] = stored();
    act(() => { draftRecoveryStore.remove(scopeOne, draftId); window.dispatchEvent(new StorageEvent("storage", { key: null })); });
    expect(stored()).toMatchObject([{ path: finals, draft: "Before. Mine." }]);
    expect(screen.getByRole("dialog", { name: "Leave unsaved note?" })).toBe(question);
    expect(question).toHaveTextContent(KEEPS_RECOVERY_COPY);
    expect(within(question).getByRole("button", { name: "Cancel" })).toHaveFocus();

    await answer(user, "Leave unsaved note?", "Leave");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await recoveryEntry(finals)).toBeVisible();
  });

  test("E19: once a copy can be kept again, the open leave question says the draft stays recoverable, and Leave keeps it.", async () => {
    const user = userEvent.setup();
    recoveryVault({ [finals]: "Before." });
    const setItem = Storage.prototype.setItem;
    let full = true;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (full && key.startsWith("ttrpg:notes:draft:")) throw new DOMException("Storage is full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await typeNoteText(user, text, " Mine.", 7);
    await user.click(screen.getByRole("button", { name: "Close Finals" }));
    expect(await screen.findByRole("dialog", { name: "Discard unsaved changes?" })).toHaveTextContent(LOSES_CHANGES);

    // Another window frees space in the store.
    full = false;
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: null })); });
    expect(await screen.findByRole("dialog", { name: "Leave unsaved note?" })).toHaveTextContent(KEEPS_RECOVERY_COPY);

    await answer(user, "Leave unsaved note?", "Leave");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await recoveryEntry(finals)).toBeVisible();
    expect(stored()).toMatchObject([{ path: finals, draft: "Before. Mine." }]);
  });

  test("X25: once another window discards the draft's copy and it cannot be stored again, the open leave question says the changes will be lost, and Discard drops them.", async () => {
    const user = checkpointUser();
    recoveryVault({ [finals]: "Before." });
    renderNotes(noteUrl(finals));
    const text = await startEditing(user);
    await typeNoteText(user, text, " Mine.", 7);
    await passCheckpointDelay();
    expect(stored()).toMatchObject([{ path: finals, draft: "Before. Mine." }]);
    await user.click(screen.getByRole("button", { name: "Close Finals" }));
    const question = await screen.findByRole("dialog", { name: "Leave unsaved note?" });
    expect(question).toHaveTextContent(KEEPS_RECOVERY_COPY);

    // This browser's storage is full now, and the second window's Discard removes the stored copy.
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith("ttrpg:notes:draft:")) throw new DOMException("Storage is full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    const [{ draftId }] = stored();
    act(() => { draftRecoveryStore.remove(scopeOne, draftId); window.dispatchEvent(new StorageEvent("storage", { key: null })); });
    expect(stored()).toEqual([]);
    const losing = await screen.findByRole("dialog", { name: "Discard unsaved changes?" });
    expect(losing).toHaveTextContent(LOSES_CHANGES);
    expect(within(losing).queryByRole("button", { name: "Leave" })).toBeNull();
    expect(noteText(text)).toBe("Before. Mine.");
    expect(screen.getByRole("tab", { name: /Finals/, hidden: true })).toBeInTheDocument();

    await answer(user, "Discard unsaved changes?", "Discard");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull();
    expect(screen.queryByRole("tab", { name: /Finals/, hidden: true })).toBeNull();
    expect(stored()).toEqual([]);
    expect(recoveryRegion()).toBeNull();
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
    const user = checkpointUser();
    recoveryVault({ [finals]: "Finals.", [overview]: "Overview." });
    seedDraft(finals, "Account one's draft.");
    seedDraft(overview, "Account two's draft.", { accountId: "2" });
    renderWithProviders(<><Notes /><RouterProbe /><AccountControls to={gmTwo} /></>, { route: noteUrl(overview), user: testUser() });

    expect(await recoveryEntry(finals)).toBeVisible();
    expect(within(recoveryRegion()!).queryByRole("listitem", { name: overview })).toBeNull();
    const text = await startEditing(user);
    await typeNoteText(user, text, " Typed by account one.");
    // An account change drops a pending checkpoint, so wait for the one that holds all the text.
    await passCheckpointDelay();
    expect(stored().map(record => record.draft)).toContain("Overview. Typed by account one.");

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

  test.each(["finishes", "fails"])("An image upload that %s after another account signed in leaves that account's edit of the note alone.", async outcome => {
    const user = userEvent.setup();
    recoveryVault({ [overview]: "Overview." });
    const uploads = heldUploads();
    renderWithProviders(<><Notes /><RouterProbe /><AccountControls to={gmTwo} /></>, { route: noteUrl(overview), user: testUser() });
    pasteImage(await startEditing(user));
    await waitFor(() => expect(uploads.has(overview)).toBe(true));
    const finishFirst = uploads.get(overview)!;
    uploads.clear();

    await user.click(screen.getByRole("button", { name: "Switch account" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull());
    const text = await startEditing(user);
    expect(screen.queryByText("Uploading pasted image…")).toBeNull();
    pasteImage(text);
    await waitFor(() => expect(uploads.has(overview)).toBe(true));

    // Answered in this order, so whatever the old upload does has happened once the new one is in.
    finishFirst(outcome === "fails" ? apiError(500, "Disk full") : json({ path: "old.png" }, 201));
    uploads.get(overview)!(json({ path: "map.png" }, 201));
    await waitFor(() => expect(noteText(text)).toBe("![](map.png)Overview."));
    expect(screen.queryByRole("button", { name: "Insert at cursor" })).toBeNull();
    expect(screen.queryByText(/could not be pasted/)).toBeNull();
  });

  test.each([
    ["another vault", () => recoveryVault({ [finals]: "Finals." }, "another-vault"), () => screen.findByRole("region", { name: "Vault notes" })],
    ["an unconfigured vault", () => recoveryVault({}, null), () => screen.findByText("NOTES_VAULT_DIR")],
    ["a tree that failed to load", () => server.use(http.get("/api/notes/tree", () => apiError(503, "Vault offline"))), () => screen.findByText(/Drafts kept in this browser/)],
  ])("With %s, stored drafts stay untouched and are not offered.", async (_case, serve, ready) => {
    installCheckpointClock();
    seedDraft(finals, "Draft for the fixture vault.");
    const before = JSON.stringify(stored());
    serve();
    renderNotes("/notes");
    await ready();
    await passCheckpointDelay();
    expect(recoveryRegion()).toBeNull();
    expect(JSON.stringify(stored())).toBe(before);
  });

  test("While a tree refresh fails, typing and hiding the page update the open draft without offering stored drafts.", async () => {
    const user = checkpointUser();
    recoveryVault({ [finals]: "Before.", [overview]: "Overview." });
    seedDraft(overview, "An older draft.");
    renderNotes(noteUrl(finals));
    expect(await recoveryEntry(overview)).toBeVisible();
    const text = await startEditing(user);
    await typeNoteText(user, text, " One.", 7);
    await passCheckpointDelay();
    expect(stored().find(record => record.path === finals)?.draft).toBe("Before. One.");

    server.use(http.get("/api/notes/tree", () => apiError(503, "Vault offline")));
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(recoveryRegion()).toBeNull());
    await typeNoteText(user, text, " Two.", 12);
    await passCheckpointDelay();
    expect(stored().find(record => record.path === finals)?.draft).toBe("Before. One. Two.");
    await typeNoteText(user, text, " Three.", 17);
    hidePage();
    expect(stored().find(record => record.path === finals)?.draft).toBe("Before. One. Two. Three.");
    expect(stored().find(record => record.path === overview)?.draft).toBe("An older draft.");
    expect(recoveryRegion()).toBeNull();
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
      expect(edit().checkpoint).toMatchObject({ stored: savedRevision + 1, failure: null });

      // Account two happens to hold a record under the same id; a save account one started must not touch it.
      seedDraft(finals, "Account two's draft.", { ...scopeTwo, draftId: edit().draftId, revision: savedRevision + 1 });
      const lateSave = controller.beginSave(edit().draftId);
      controller.setScope(scopeTwo);
      lateSave(savedRevision + 1);
      expect(stored()).toMatchObject([{ revision: savedRevision + 1 }]);
      expect(stored(scopeTwo)).toMatchObject([{ draft: "Account two's draft." }]);
    });

    test("A save started before a scope round trip or teardown removes nothing; a reactivated controller still works.", () => {
      vi.useFakeTimers();
      const { controller, type, edit } = harness();
      controller.setScope(scopeOne);
      type("Saved. Stored.");
      vi.advanceTimersByTime(300);
      const revision = edit().revision;

      const beforeRoundTrip = controller.beginSave(edit().draftId);
      controller.setScope(null);
      controller.setScope(scopeOne);
      beforeRoundTrip(revision);
      expect(stored()).toMatchObject([{ revision }]);

      const beforeTeardown = controller.beginSave(edit().draftId);
      controller.dispose();
      beforeTeardown(revision);
      expect(stored()).toMatchObject([{ revision }]);

      controller.activate();
      const afterRemount = controller.beginSave(edit().draftId);
      afterRemount(revision);
      expect(stored()).toEqual([]);
    });

    /** Another browser window: its own tabs and controller over the same storage, editing a restored draft. */
    function restoredWindow(record: DraftRecoveryRecord) {
      const sessions = createNoteTabSessions();
      const tab = sessions.create("tab-1");
      const open = new Map([["tab-1", tab]]);
      sessions.commitSessions(open);
      const controller = createDraftRecoveryController(draftRecoveryStore, 300);
      controller.setSessions(open);
      controller.setScope(scopeOne);
      tab.updateEdit(startRestoredNoteEdit(record));
      const edit = () => tab.getSnapshot().edit!;
      const type = (draft: string) => tab.updateEdit(current => current && withDraft(current, { ...current.draft, draft }));
      /** A save of the current text, as the editor completes one. */
      const save = () => {
        const finish = controller.beginSave(edit().draftId);
        const sent = edit();
        tab.updateEdit(current => current && withDraft(current, { ...current.draft, saved: sent.draft.draft, baseHash: "hash-2" }));
        finish(sent.revision);
      };
      return { controller, edit, type, save, close: () => controller.setSessions(new Map()) };
    }

    test("Two windows editing one restored draft keep both texts, verify what they leave, and only remove their own copy.", () => {
      vi.useFakeTimers();
      seedDraft(finals, "Restored.", { saved: "Saved.", draftId: "shared", revision: 4 });
      const record = stored()[0]!;
      const one = restoredWindow(record);
      const two = restoredWindow(record);

      one.type("Window one.");
      two.type("Window two.");
      vi.advanceTimersByTime(300);
      expect(stored().map(entry => entry.draft).sort()).toEqual(["Window one.", "Window two."]);
      expect(one.edit()).toMatchObject({ draftId: "shared", revision: 5 });
      expect(two.edit().draftId).not.toBe("shared");
      expect(two.edit().revision).toBe(1);
      expect(one.controller.describeLeave(["tab-1"])).toBe("recoverable");
      expect(two.controller.describeLeave(["tab-1"])).toBe("recoverable");

      // A third writer replaces window one's copy at the same revision: the leave check notices and keeps both.
      seedDraft(finals, "Someone else.", { saved: "Saved.", draftId: "shared", revision: 5 });
      expect(one.controller.describeLeave(["tab-1"])).toBe("recoverable");
      expect(stored().map(entry => entry.draft).sort()).toEqual(["Someone else.", "Window one.", "Window two."]);
      const oneId = one.edit().draftId;
      expect(oneId).not.toBe("shared");

      // Window one's Save and editor Discard leave the other copies alone.
      one.save();
      expect(stored().map(entry => entry.draft).sort()).toEqual(["Someone else.", "Window two."]);
      expect(one.controller.discardEdit("shared")).toBeNull();
      expect(stored().map(entry => entry.draft).sort()).toEqual(["Someone else.", "Window two."]);

      // Window two closes its tab (the copy stays), then another window's Discard of it is its own choice.
      expect(two.controller.describeLeave(["tab-1"])).toBe("recoverable");
      two.close();
      expect(two.controller.getSnapshot().records.map(entry => entry.draft).sort()).toEqual(["Someone else.", "Window two."]);
      expect(one.controller.discardEdit(two.edit().draftId)).toBeNull();
      expect(stored().map(entry => entry.draft).sort()).toEqual(["Someone else.", "Window two."]);
    });

    test("When stored copies cannot be read back, leaving is not called recoverable.", () => {
      vi.useFakeTimers();
      const { controller, type } = harness();
      controller.setScope(scopeOne);
      type("Saved. Stored.");
      vi.advanceTimersByTime(300);
      expect(controller.describeLeave(["tab-1"])).toBe("recoverable");
      const getItem = Storage.prototype.getItem;
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key: string) {
        if (key.startsWith("ttrpg:notes:draft:")) throw new DOMException("Storage is blocked", "SecurityError");
        return getItem.call(this, key);
      });
      expect(controller.describeLeave(["tab-1"])).toBe("unprotected");
    });

    test("A save completion removes an older copy of its own and keeps a newer one.", () => {
      vi.useFakeTimers();
      const { controller, type, edit } = harness();
      controller.setScope(scopeOne);
      type("Saved. One.");
      vi.advanceTimersByTime(300);
      expect(stored()).toMatchObject([{ revision: 1 }]);
      type("Saved. Two.");
      // Saved ahead of the next checkpoint: revision 1 is older than the saved revision 2.
      controller.beginSave(edit().draftId)(edit().revision);
      expect(stored()).toEqual([]);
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
      expect(edit().checkpoint).toMatchObject({ stored: null, failure: { revision: edit().revision, kind: "quota" } });
      expect(controller.getSnapshot().problem).toEqual({ kind: "quota", action: "checkpoint" });
      expect(controller.describeLeave(["tab-1"])).toBe("unprotected");
    });
  });
});

const harbor = "Harbor.md";
const harborText = [
  "Arrive at [[Harbor#South#Secrets|the south]] or [[Harbor#^dock]].", // 1
  "",                                                                 // 2
  "## North",                                                         // 3
  "",                                                                 // 4
  "### Secrets",                                                      // 5
  "",                                                                 // 6
  "Cold water.",                                                      // 7
  "",                                                                 // 8
  "## South",                                                         // 9
  "",                                                                 // 10
  "### Secrets",                                                      // 11
  "",                                                                 // 12
  "The old dock. ^dock",                                              // 13
  "",                                                                 // 14
  "[[#North]] and [[#Nowhere]] and [[Overview]].",                    // 15
].join("\n");
const overviewText = "Read [[Harbor#South#Secrets|the clue]] or [[Harbor#^gone|a lost block]].";

/** Renders Notes over the harbor vault and records what each passage jump scrolled to, and whether the outline was beside it. */
async function renderHarbor(route = noteUrl(overview)) {
  installLayoutApis();
  installMatchMedia(1280);
  const jumps: string[] = [];
  const outlinesAtJump: boolean[] = [];
  const spy = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element, options) {
    if (typeof options === "object" && options.block === "start") {
      outlinesAtJump.push(screen.queryAllByRole("navigation", { name: "On this page" }).length > 0);
      jumps.push(`${this.getAttribute("data-source-line")} ${this.textContent}`);
    }
  });
  server.use(
    http.get("/api/notes/tree", () => json({ ...tree, notes: [...tree.notes, { path: harbor }] })),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json(noteDto(path, path === harbor ? harborText : path === overview ? overviewText : `Text of ${path}`));
    }),
  );
  const view = renderWithProviders(
    <>
      <Notes />
      <RouterProbe />
    </>,
    { route, user: testUser() },
  );
  await screen.findByRole("tab", { selected: true });
  return { ...view, jumps, outlinesAtJump, restore: () => spy.mockRestore() };
}

const link = (name: string, number = 1) => pane(number).findByRole("link", { name });
/** The visible reader of a pane, scrolled as the GM would. */
const scrollReader = (number: number, top: number) => {
  const body = paneRegion(number).querySelector<HTMLElement>('[role="tabpanel"]:not([hidden]) [data-editing]')!;
  body.scrollTop = top;
  fireEvent.scroll(body);
  return body;
};
const readerTop = (number: number) =>
  paneRegion(number).querySelector<HTMLElement>('[role="tabpanel"]:not([hidden]) [data-editing]')!.scrollTop;

test("A link to a heading or block opens the note there, and the tab's Back returns to the passage left.", async () => {
  const { jumps, restore } = await renderHarbor();
  try {
    await link("the clue");
    scrollReader(1, 40);
    fireEvent.click(await link("the clue"));
    await waitFor(() => expect(jumps).toEqual(["11 Secrets"]));
    expect(currentUrl()).toBe(noteUrl(harbor));
    expect(currentHash()).toBe("#South#Secrets");

    // A jump within the note is a step of its own, to the block with the ID.
    scrollReader(1, 120);
    fireEvent.click(await link("Harbor"));
    await waitFor(() => expect(jumps).toEqual(["11 Secrets", "13 The old dock."]));
    expect(currentHash()).toBe("#^dock");

    fireEvent.click(pane(1).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(readerTop(1)).toBe(120));
    expect(currentHash()).toBe("#South#Secrets");
    fireEvent.click(pane(1).getByRole("button", { name: "Back" }));
    await link("the clue");
    await waitFor(() => expect(readerTop(1)).toBe(40));
    expect(currentUrl()).toBe(noteUrl(overview));
    expect(currentHash()).toBe("");
    expect(jumps).toHaveLength(2);
  } finally {
    restore();
  }
});

test.each([
  ["at the same fraction of the paragraph after the pane narrows", 40, 340],
  ["at the saved scroll distance when no block was measurable", 0, 170],
] as const)("The tab's Back lands %s.", async (_case, height, expected) => {
  const { jumps, restore } = await renderHarbor(noteUrl(harbor));
  try {
    const north = await link("North");
    const body = scrollReader(1, 0);
    const paragraph = pane(1).getByText("Cold water.");
    let width = 800;
    body.getBoundingClientRect = () => new DOMRect(0, 100, width, 400);
    paragraph.getBoundingClientRect = () => {
      const scale = 800 / width;
      return new DOMRect(0, 100 + 160 * scale - body.scrollTop, width, height * scale);
    };
    // Ten pixels into a forty-pixel paragraph. Reflow doubles both its height and the text above it.
    scrollReader(1, 170);
    fireEvent.click(north);
    await waitFor(() => expect(jumps).toEqual(["3 North"]));
    width = 400;
    scrollReader(1, 30);
    fireEvent.click(pane(1).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(readerTop(1)).toBe(expected));
  } finally {
    restore();
  }
});

test("Browser Back returns to the passage left by a jump in the same note, and the same link jumps again.", async () => {
  const { jumps, restore } = await renderHarbor(noteUrl(harbor));
  try {
    await link("North");
    scrollReader(1, 200);
    fireEvent.click(await link("North"));
    await waitFor(() => expect(jumps).toEqual(["3 North"]));
    expect(currentHash()).toBe("#North");

    scrollReader(1, 90);
    fireEvent.click(await link("North"));
    await waitFor(() => expect(jumps).toEqual(["3 North", "3 North"]));

    await go(-1);
    await waitFor(() => expect(readerTop(1)).toBe(90));
    await go(-1);
    await waitFor(() => expect(readerTop(1)).toBe(200));
    expect(currentHash()).toBe("");
    expect(pane(1).getByRole("button", { name: "Back" })).toBeDisabled();
    await go(1);
    await waitFor(() => expect(currentHash()).toBe("#North"));
    expect(pane(1).getByRole("button", { name: "Back" })).toBeEnabled();
    expect(jumps).toHaveLength(2);
  } finally {
    restore();
  }
});

test("A missing heading or block opens the note at the top with a notice until it is dismissed or the tab moves on.", async () => {
  const { restore } = await renderHarbor();
  try {
    fireEvent.click(await link("a lost block"));
    const notice = await pane(1).findByText("No block “^gone” in this note.");
    expect(readerTop(1)).toBe(0);
    fireEvent.click(within(notice.closest<HTMLElement>('[role="status"]')!).getByRole("button", { name: "Dismiss" }));
    expect(pane(1).queryByText(/in this note/)).toBeNull();

    scrollReader(1, 70);
    fireEvent.click(await link("Nowhere"));
    expect(await pane(1).findByText("No heading “Nowhere” in this note.")).toBeVisible();
    expect(readerTop(1)).toBe(0);
    fireEvent.click(await link("North"));
    await waitFor(() => expect(pane(1).queryByText(/in this note/)).toBeNull());
  } finally {
    restore();
  }
});

test("A note opened for the first time shows its outline before the jump, since the outline narrows the text.", async () => {
  const { jumps, outlinesAtJump, restore } = await renderHarbor();
  try {
    fireEvent.click(await link("the clue"));
    await waitFor(() => expect(jumps).toEqual(["11 Secrets"]));
    expect(outlinesAtJump).toEqual([true]);
  } finally {
    restore();
  }
});

test("A passage address opens cold, and a jump in one pane leaves the same note in the other where it was.", async () => {
  const { jumps, restore } = await renderHarbor(`${noteUrl(harbor)}#South%23Secrets`);
  try {
    await waitFor(() => expect(jumps).toEqual(["11 Secrets"]));
    fireEvent.click(pane(1).getByRole("button", { name: "Split pane right" }));
    await link("North", 2);
    scrollReader(1, 30);
    scrollReader(2, 60);
    fireEvent.click(await link("North", 2));
    await waitFor(() => expect(jumps).toEqual(["11 Secrets", "3 North"]));
    expect(readerTop(1)).toBe(30);
    expect(pane(1).getByRole("button", { name: "Back" })).toBeDisabled();
    fireEvent.click(pane(2).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(readerTop(2)).toBe(60));
    expect(readerTop(1)).toBe(30);
  } finally {
    restore();
  }
});

test("A passage link to a note with a draft asks first, keeps address and place on Cancel, and leaves an edited tab's text alone.", async () => {
  const { jumps, restore } = await renderHarbor(noteUrl(harbor));
  try {
    fireEvent.click(await link("North"));
    await waitFor(() => expect(jumps).toEqual(["3 North"]));
    const edit = pane(1).getByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    setNoteText(pane(1).getByRole("textbox", { name: "Note text" }), "Unsaved draft");

    await go(`${noteUrl(overview)}#Elsewhere`);
    await answerLeave("Cancel", KEEPS_RECOVERY_COPY);
    await waitFor(() => expect(currentHash()).toBe("#North"));
    expect(currentUrl()).toBe(noteUrl(harbor));

    // The note being edited: neither the caret moves nor is a passage reported missing.
    await go(`${noteUrl(harbor)}#Nowhere`);
    expect(leaveQuestion()).toBeNull();
    expect(noteText(pane(1).getByRole("textbox", { name: "Note text" }))).toBe("Unsaved draft");
    expect(pane(1).queryByText(/in this note/)).toBeNull();

    // Back within the note leaves no draft behind, so nothing is asked.
    fireEvent.click(pane(1).getByRole("button", { name: "Back" }));
    expect(leaveQuestion()).toBeNull();
    expect(noteText(pane(1).getByRole("textbox", { name: "Note text" }))).toBe("Unsaved draft");
  } finally {
    restore();
  }
});

test("Back finds the passage again after the pane's width moved the note's blocks.", async () => {
  const { restore } = await renderHarbor(noteUrl(harbor));
  let lineHeight = 20;
  const rects = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const body = this.closest<HTMLElement>("[data-editing]");
    if (this === body) return new DOMRect(0, 0, 600, 100);
    const line = Number(this.getAttribute("data-source-line"));
    return line && body ? new DOMRect(0, (line - 1) * lineHeight - body.scrollTop, 600, lineHeight) : new DOMRect();
  });
  try {
    await link("North");
    // "Cold water.", line 7, a quarter of it above the view.
    scrollReader(1, 6 * lineHeight + 5);
    fireEvent.click(await link("North"));
    lineHeight = 40;
    fireEvent.click(pane(1).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(readerTop(1)).toBe(6 * 40 + 10));
  } finally {
    rects.mockRestore();
    restore();
  }
});

test("Browser Back from another page leaves the reader where it was, not at the passage it was sent to.", async () => {
  const { jumps, restore } = await renderHarbor(`${noteUrl(harbor)}#North`);
  try {
    await waitFor(() => expect(jumps).toEqual(["3 North"]));
    scrollReader(1, 150);
    await go("/compendium");
    await go(-1);
    await waitFor(() => expect(readerTop(1)).toBe(150));
    expect(jumps).toHaveLength(1);
    expect(pane(1).getByRole("button", { name: "Back" })).toBeDisabled();
  } finally {
    restore();
  }
});

/** Two panes on Harbor, pane 1 read at 30 and pane 2 at 60, with pane 2 active. */
async function splitHarbor() {
  const view = await renderHarbor(noteUrl(harbor));
  await link("North");
  fireEvent.click(pane(1).getByRole("button", { name: "Split pane right" }));
  await link("North", 2);
  scrollReader(1, 30);
  scrollReader(2, 60);
  return view;
}
const activeTabs = (number: number) => pane(number).getByRole("tab", { selected: true });

test("Browser Back after a jump in one pane returns that pane, not the other one showing the same note.", async () => {
  const { restore } = await splitHarbor();
  try {
    fireEvent.click(await link("North", 2));
    fireEvent.click(paneRegion(1));
    await go(-1);
    await waitFor(() => expect(readerTop(2)).toBe(60));
    expect(readerTop(1)).toBe(30);
    expect(currentHash()).toBe("");
    expect(pane(2).getByRole("button", { name: "Back" })).toBeDisabled();
    expect(pane(1).getByRole("button", { name: "Back" })).toBeDisabled();
  } finally {
    restore();
  }
});

test("Browser Back into a pane showing another note returns that pane to the passage it was reading.", async () => {
  const { restore } = await splitHarbor();
  try {
    fireEvent.click(paneRegion(1));
    fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }));
    await pane(1).findByText("Text of Atlas Primer.md");
    // A link clicked in the pane that is not active.
    fireEvent.click(await link("North", 2));
    fireEvent.click(paneRegion(1));
    expect(currentUrl()).toBe(noteUrl("Atlas Primer.md"));
    await go(-1);
    await waitFor(() => expect(readerTop(2)).toBe(60));
    expect(currentUrl()).toBe(noteUrl(harbor));
    expect(currentHash()).toBe("");
    expect(pane(2).getByRole("button", { name: "Back" })).toBeDisabled();
    expect(activeTabs(1)).toHaveTextContent("Atlas Primer");
  } finally {
    restore();
  }
});

test("A draft left by browser Back keeps where its note was read for Forward, and a followed address is one step.", async () => {
  const { restore } = await renderHarbor(noteUrl(harbor));
  try {
    await link("North");
    fireEvent.click(vault().getByRole("button", { name: "Overview" }));
    await link("the clue");
    const draft = async () => {
      const edit = pane(1).getByRole("button", { name: "Edit" });
      await waitFor(() => expect(edit).toBeEnabled());
      fireEvent.click(edit);
      setNoteText(pane(1).getByRole("textbox", { name: "Note text" }), "Unsaved draft");
    };
    scrollReader(1, 260);
    await draft();
    await go(-1);
    await answerLeave("Leave", KEEPS_RECOVERY_COPY);
    await link("North");
    await go(1);
    await link("the clue");
    await waitFor(() => expect(readerTop(1)).toBe(260));

    await draft();
    await go(`${noteUrl(atlas)}#Elsewhere`);
    await answerLeave("Leave", KEEPS_RECOVERY_COPY);
    await pane(1).findByText("Text of Campaign/Atlas & Coast.md");
    fireEvent.click(pane(1).getByRole("button", { name: "Back" }));
    await link("the clue");
    expect(currentUrl()).toBe(noteUrl(overview));
    expect(currentHash()).toBe("");
  } finally {
    restore();
  }
});

test("Browser Back from another tab after the same link twice leaves both steps in the tab's history.", async () => {
  const { jumps, restore } = await renderHarbor(noteUrl(harbor));
  try {
    scrollReader(1, 200);
    fireEvent.click(await link("North"));
    await waitFor(() => expect(jumps).toHaveLength(1));
    scrollReader(1, 90);
    fireEvent.click(await link("North"));
    await waitFor(() => expect(jumps).toHaveLength(2));
    scrollReader(1, 40);
    fireEvent.click(vault().getByRole("button", { name: "Atlas Primer" }), { ctrlKey: true });
    await pane(1).findByText("Text of Atlas Primer.md");
    await go(-1);
    await waitFor(() => expect(readerTop(1)).toBe(40));

    const back = pane(1).getByRole("button", { name: "Back" });
    fireEvent.click(back);
    await waitFor(() => expect(readerTop(1)).toBe(90));
    fireEvent.click(back);
    await waitFor(() => expect(readerTop(1)).toBe(200));
    expect(back).toBeDisabled();
  } finally {
    restore();
  }
});
