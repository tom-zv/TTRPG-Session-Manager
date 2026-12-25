import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import type { NoteMoveOperationDTO, NoteMovePreviewDTO, NoteOperationsDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { noteText, setNoteText } from "src/test/noteText.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentUrl, RouterProbe } from "src/test/routerProbe.js";
import { draftRecoveryStore } from "../services/draftRecovery.js";
import { loadWorkspace } from "../services/savedWorkspace.js";
import { Notes } from "./Notes.js";

const vaultId = "fixture-vault";
const captain = "Crew/Captain.md";
const skipper = "Crew/Skipper.md";
const noteUrl = (path: string) => "/notes?" + new URLSearchParams({ note: path }).toString();

/** What the server holds and would answer now. */
let tree: NoteTreeDTO;
let operations: NoteOperationsDTO;
let preview: Partial<NoteMovePreviewDTO>;
let sent: { url: string; body: Record<string, string> }[];
/** Ends the operation that runs. */
let finish: (change?: Partial<NoteMoveOperationDTO>, paths?: string[]) => void;

const operation = (change: Partial<NoteMoveOperationDTO> = {}): NoteMoveOperationDTO => ({
  kind: "move", id: "op-1", source: captain, destination: skipper, state: "running", phase: "moving", filesDone: 0, filesTotal: 1,
  moves: [{ from: captain, to: skipper }], startedAt: "2026-12-25T10:00:00.000Z", finishedAt: null, backupId: "b",
  linksChecked: 0, message: null, problems: [], ...change,
});
const sentTo = (url: string) => sent.filter(request => request.url === `/api/notes${url}`).map(request => request.body);

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  localStorage.clear();
  sent = [];
  tree = {
    configured: true, vaultId, truncated: false, assets: ["Maps/town.png"], folders: ["Crew", "Crew/Empty", "Maps"],
    notes: [captain, "Crew/Cook.md", "Log.md"].map(path => ({ path })),
  };
  operations = { vaultId, mover: "obsidian", setupProblems: [], trashProblems: [], operation: null };
  preview = {};
  finish = (change = {}, paths = [skipper, "Crew/Cook.md", "Log.md"]) => {
    tree = { ...tree, notes: paths.map(path => ({ path })) };
    operations = { ...operations, operation: operation({ state: "verified", phase: null, finishedAt: "2026-12-25T10:00:05.000Z", filesDone: 1, linksChecked: 12, ...change }) };
  };
  const answer = (url: string, respond: (body: Record<string, string>) => Response) =>
    http.post(`/api/notes${url}`, async ({ request }) => {
      const body = await request.json() as Record<string, string>;
      sent.push({ url: `/api/notes${url}`, body });
      return respond(body);
    });
  server.use(
    http.get("/api/notes/tree", () => json(tree)),
    http.get("/api/notes/operations", () => json(operations)),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return tree.notes.some(note => note.path === path) ? json({ path, content: `Text of ${path}`, hash: "hash" }) : apiError(404, "Note not found");
    }),
    answer("/operations/preview", ({ source, destination }) => json({
      kind: "move", id: "op-1", source: source!, destination: destination!, moves: [{ from: source!, to: destination! }],
      updates: [{ path: "Log.md", line: 4, excerpt: "[[Captain]]" }], affected: [source!, "Log.md"],
      warnings: [], blockers: [], needsSetup: false, ...preview,
    } satisfies NoteMovePreviewDTO)),
    answer("/operations/commit", () => {
      operations = { ...operations, operation: operation() };
      return json(operation(), 202);
    }),
    answer("/operations/recover", ({ action }) => {
      if (action === "restore") finish({ state: "restored", linksChecked: 0 }, [captain, "Crew/Cook.md", "Log.md"]);
      return json(operations.operation);
    }),
    answer("/operations/connection", () => json({ problem: "Obsidian does not answer" })),
    answer("/folder", ({ path }) => {
      tree = { ...tree, folders: [...tree.folders!, path!].sort() };
      return json({ path: path! }, 201);
    }),
    answer("/note/duplicate", () => {
      tree = { ...tree, notes: [...tree.notes, { path: "Crew/Captain copy.md" }] };
      return json({ path: "Crew/Captain copy.md" }, 201);
    }),
  );
});

async function open(route = "/notes"): Promise<UserEvent> {
  const user = userEvent.setup();
  renderWithProviders(<><Notes /><RouterProbe /></>, { route, user: testUser({ isGm: true }) });
  await screen.findByRole("region", { name: "Vault notes" });
  return user;
}
const vault = () => within(screen.getByRole("region", { name: "Vault notes" }));
const row = (name: string) => vault().getByRole("button", { name });
const folderRow = (name: string) => vault().getByText(name, { selector: "summary" });
const dialog = () => within(screen.getByRole("dialog"));
/** The commands offered for a row, from the menu its right click opens. */
async function rowMenu(user: UserEvent, target: HTMLElement) {
  await user.pointer({ target, keys: "[MouseRight]" });
  return within(await screen.findByRole("menu"));
}

function drag(source: HTMLElement, target: HTMLElement) {
  const values = new Map<string, string>();
  const dataTransfer = {
    get types() { return [...values.keys()]; },
    setData: (type: string, value: string) => values.set(type, value),
    getData: (type: string) => values.get(type) ?? "",
  };
  fireEvent.dragStart(source, { dataTransfer });
  const isTaken = !fireEvent.dragOver(target, { dataTransfer });
  return { isTaken, drop: () => fireEvent.drop(target, { dataTransfer }) };
}

test("F2 renames with the keyboard alone: the links are shown first, then tab, address, recents and focus follow the note", async () => {
  const user = await open(noteUrl(captain));
  await screen.findByText(`Text of ${captain}`);
  row("Captain").focus();
  await user.keyboard("{F2}");
  const name = await dialog().findByRole("textbox", { name: /New name/ });
  await waitFor(() => expect(name).toHaveFocus());
  await user.keyboard("{Control>}a{/Control}Skipper{Enter}");
  expect(await dialog().findByText("1 link in 1 note will be updated.")).toBeVisible();
  expect(sentTo("/operations/commit")).toEqual([]);
  await user.keyboard("{Enter}");
  expect(await dialog().findByText("Moving…")).toBeVisible();
  expect(sentTo("/operations/preview")).toEqual([{ kind: "move", vaultId, source: captain, destination: skipper }]);
  expect(sentTo("/operations/commit")).toEqual([{ vaultId, operationId: "op-1" }]);

  finish();
  expect(await dialog().findByText("Renamed. 12 links checked.")).toBeVisible();
  await waitFor(() => expect(currentUrl()).toBe(noteUrl(skipper)));
  await user.keyboard("{Escape}");
  expect(screen.getByRole("tab", { name: "Skipper" })).toBeVisible();
  expect(await screen.findByText(`Text of ${skipper}`)).toBeVisible();
  await waitFor(() => expect(row("Skipper")).toHaveFocus());
  // The recents are kept with the layout, once the GM changes that.
  await user.click(screen.getByRole("button", { name: "New tab" }));
  await waitFor(() => expect(loadWorkspace({ accountId: String(testUser().id), vaultId })?.recent).toEqual([skipper]));
});

test("A drop on a folder asks at once, and a blocker keeps the move from starting", async () => {
  preview = { blockers: [{ message: "1 link would lead to another file", links: [{ path: "Log.md", line: 2, excerpt: "[[Cook]]" }] }] };
  const user = await open();
  // Not onto the folder it is in.
  expect(drag(row("Captain"), folderRow("Crew")).isTaken).toBe(false);
  expect(drag(folderRow("Crew"), folderRow("Empty")).isTaken).toBe(false);
  const { isTaken, drop } = drag(row("Captain"), folderRow("Maps"));
  expect(isTaken).toBe(true);
  drop();
  expect(await dialog().findByText(/1 link would lead to another file/)).toBeVisible();
  expect(sentTo("/operations/preview")).toEqual([expect.objectContaining({ source: captain, destination: "Maps/Captain.md" })]);
  await user.click(dialog().getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(sentTo("/operations/preview")).toHaveLength(2));
  expect(dialog().queryByRole("button", { name: "Move" })).toBeNull();
  expect(sentTo("/operations/commit")).toEqual([]);
});

test("Cancel gives the focus back to the row", async () => {
  const user = await open();
  row("Captain").focus();
  await user.keyboard("{F2}");
  await waitFor(() => expect(dialog().getByRole("textbox", { name: /New name/ })).toHaveFocus());
  await user.keyboard("{Escape}");
  await waitFor(() => expect(row("Captain")).toHaveFocus());
});

test("A drop beside the folders moves a folder to the vault root", async () => {
  await open();
  drag(folderRow("Empty"), row("Log")).drop();
  await waitFor(() => expect(sentTo("/operations/preview")).toEqual([expect.objectContaining({ source: "Crew/Empty", destination: "Empty" })]));
});

test("An unsaved draft of an affected note holds the move, also one begun after the links were checked", async () => {
  const user = await open(noteUrl("Log.md"));
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const text = await screen.findByRole("textbox", { name: "Note text" });
  const menu = await rowMenu(user, row("Captain"));
  await user.click(menu.getByRole("menuitem", { name: "Move to…" }));
  await user.selectOptions(await dialog().findByRole("combobox", { name: /Move to/ }), "Maps");
  await user.click(dialog().getByRole("button", { name: "Check links" }));
  const start = await dialog().findByRole("button", { name: "Move" });
  setNoteText(text, "My draft");
  await user.click(start);
  expect(await dialog().findByText(/Log\.md has unsaved changes here/)).toBeVisible();
  expect(sentTo("/operations/commit")).toEqual([]);
});

test("With autosave a draft that waits for its countdown is saved before the move is asked for", async () => {
  const order: string[] = [];
  server.use(http.put("/api/notes/note", async ({ request }) => {
    order.push(await request.text(), `previews: ${sentTo("/operations/preview").length}`);
    return json({ path: captain, content: "My draft", hash: "hash-2" });
  }));
  const user = await open(noteUrl(captain));
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  setNoteText(await screen.findByRole("textbox", { name: "Note text" }), "My draft");
  drag(row("Captain"), folderRow("Maps")).drop();
  await waitFor(() => expect(sentTo("/operations/preview")).toHaveLength(1));
  expect(order).toEqual(["My draft", "previews: 0"]);
  expect(await dialog().findByRole("button", { name: "Move" })).toBeEnabled();
  expect(dialog().queryByText(/unsaved changes here/)).toBeNull();
});

test("An edit without changes ends when its note was rewritten, so its tab is not marked as unsaved", async () => {
  const user = await open(noteUrl(captain));
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  await screen.findByRole("textbox", { name: "Note text" });
  row("Captain").focus();
  await user.keyboard("{F2}");
  const name = await dialog().findByRole("textbox", { name: /New name/ });
  await user.clear(name);
  await user.type(name, "Skipper{Enter}");
  await user.click(await dialog().findByRole("button", { name: "Rename" }));
  await dialog().findByText("Moving…");
  finish();
  await dialog().findByText(/12 links checked/);
  await user.keyboard("{Escape}");
  expect(await screen.findByText(`Text of ${skipper}`)).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull();
});

test("A recovered draft of a note that was moved opens at its old path, with its text", async () => {
  finish();
  draftRecoveryStore.checkpoint({
    accountId: "1", vaultId, draftId: "kept", path: captain, saved: "Old", baseHash: "old", draft: "Never saved", revision: 1, updatedAt: Date.UTC(2026, 11, 2),
  });
  const user = await open();
  await user.click(await screen.findByRole("button", { name: "Restore" }));
  const text = await screen.findByRole("textbox", { name: "Note text" });
  expect(noteText(text)).toBe("Never saved");
  expect(currentUrl()).toBe(noteUrl(captain));
});

test("A page loaded in the middle of a move shows it, and follows the note when it is done", async () => {
  operations.operation = operation({ filesDone: 3, filesTotal: 8 });
  const user = await open(noteUrl(captain));
  await user.click(await screen.findByRole("button", { name: "Show" }));
  expect(dialog().getByText("Moving: 3 of 8 files")).toBeVisible();
  await user.keyboard("{Escape}");
  finish();
  expect(await screen.findByText(/12 links checked/)).toBeVisible();
  await waitFor(() => expect(currentUrl()).toBe(noteUrl(skipper)));
  await user.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText(/12 links checked/)).toBeNull();
});

test("A move that went wrong leads to its three answers, and Put back brings the paths back", async () => {
  finish({ state: "needs-recovery", message: "Obsidian did not answer in time", problems: [{ message: "Log.md was changed in more than its links", links: [] }] });
  const user = await open(noteUrl(skipper));
  await user.click(await screen.findByRole("button", { name: "Decide" }));
  expect(dialog().getByText(/more than its links/)).toBeVisible();
  for (const name of ["Check again", "Keep as it is"]) expect(dialog().getByRole("button", { name })).toBeEnabled();
  await user.click(dialog().getByRole("button", { name: "Put back" }));
  expect(await dialog().findByText("Everything is back as it was.")).toBeVisible();
  expect(sentTo("/operations/recover")).toEqual([{ vaultId, operationId: "op-1", action: "restore" }]);
  await waitFor(() => expect(currentUrl()).toBe(noteUrl(captain)));
});

test("A Put back that got further but is still not complete is seen in the tree", async () => {
  const trouble = { state: "needs-recovery" as const, problems: [{ message: "Log.md was changed since", links: [] }] };
  finish(trouble);
  const user = await open();
  await user.click(await screen.findByRole("button", { name: "Decide" }));
  // The next look finds the same state with as many problems, and one more file at its old place.
  server.use(http.post("/api/notes/operations/recover", () => {
    finish(trouble, [captain, "Crew/Cook.md", "Log.md"]);
    return json(operations.operation);
  }));
  await user.click(dialog().getByRole("button", { name: "Put back" }));
  await user.click(dialog().getByRole("button", { name: "Decide later" }));
  expect(await vault().findByRole("button", { name: "Captain" })).toBeInTheDocument();
});

test("Without Obsidian the reason and Check connection stand where a move would start, and folders and copies still work", async () => {
  operations.setupProblems = ["Moving and renaming needs Obsidian"];
  const user = await open();
  let menu = await rowMenu(user, row("Captain"));
  await user.click(menu.getByRole("menuitem", { name: "Rename" }));
  expect(await dialog().findByText(/Moving and renaming needs Obsidian/)).toBeVisible();
  expect(dialog().getByRole("button", { name: "Check links" })).toBeDisabled();
  await user.click(dialog().getByRole("button", { name: "Check connection" }));
  expect(await dialog().findByText("Obsidian does not answer.")).toBeVisible();
  await user.keyboard("{Escape}");

  menu = await rowMenu(user, row("Captain"));
  await user.click(menu.getByRole("menuitem", { name: "Duplicate" }));
  await waitFor(() => expect(row("Captain copy")).toHaveFocus());
  menu = await rowMenu(user, folderRow("Empty"));
  await user.click(menu.getByRole("menuitem", { name: "New folder" }));
  await user.type(vault().getByRole("textbox", { name: "Name" }), "Deck{Enter}");
  await waitFor(() => expect(folderRow("Deck")).toHaveFocus());
  expect(sentTo("/folder")).toEqual([{ path: "Crew/Empty/Deck", vaultId }]);
});

test("When the app moves files itself nothing asks for a connection, neither at the setup nor at a refused plan", async () => {
  operations.mover = "app";
  operations.setupProblems = ["NOTES_BACKUP_DIR is not set"];
  const user = await open();
  let menu = await rowMenu(user, row("Captain"));
  await user.click(menu.getByRole("menuitem", { name: "Rename" }));
  expect(await dialog().findByText(/NOTES_BACKUP_DIR is not set/)).toBeVisible();
  expect(dialog().queryByRole("button", { name: "Check connection" })).toBeNull();
  await user.keyboard("{Escape}");

  operations.setupProblems = [];
  preview = { needsSetup: true, blockers: [{ message: "The backup folder is gone", links: [] }] };
  menu = await rowMenu(user, row("Captain"));
  await user.click(menu.getByRole("menuitem", { name: "Rename" }));
  await user.type(await dialog().findByRole("textbox", { name: /New name/ }), "Skipper{Enter}");
  expect(await dialog().findByText(/The backup folder is gone/)).toBeVisible();
  expect(dialog().queryByRole("button", { name: "Check connection" })).toBeNull();
  expect(sentTo("/operations/connection")).toEqual([]);
});

test("A refused copy says why", async () => {
  server.use(http.post("/api/notes/note/duplicate", () => apiError(409, "The vault is being reorganised")));
  const user = await open();
  const menu = await rowMenu(user, row("Captain"));
  await user.click(menu.getByRole("menuitem", { name: "Duplicate" }));
  expect(await vault().findByRole("alert")).toHaveTextContent("The vault is being reorganised");
});

test("Images are listed on request, also at the next visit, and cannot be duplicated", async () => {
  const user = await open();
  expect(vault().queryByRole("button", { name: /town\.png/ })).toBeNull();
  await user.click(vault().getByRole("button", { name: "Show images" }));
  await user.click(vault().getByRole("button", { name: /town\.png, image/ }));
  const items = within(await screen.findByRole("menu")).getAllByRole("menuitem");
  expect(items.map(item => item.textContent)).toEqual(["Rename", "Move to…", "Move to trash"]);
  expect(localStorage.getItem("ttrpg:notes:showImages")).toBe("1");
});

test("A note that cannot be made while the vault is reorganised is not called an existing one", async () => {
  server.use(
    http.get("/api/notes/note", () => json({ path: "Log.md", content: "See [[Nobody]]", hash: "hash" })),
    http.post("/api/notes/note", () => json({ message: "The vault is being reorganised", code: "vault-busy" }, 409)),
  );
  const user = await open(noteUrl("Log.md"));
  await user.click(await screen.findByRole("link", { name: /Nobody/ }));
  await user.click(await dialog().findByRole("button", { name: "Create" }));
  expect(await dialog().findByRole("alert")).toHaveTextContent("The vault is being reorganised");
  expect(dialog().getByRole("button", { name: "Create" })).toBeEnabled();
  expect(dialog().getByRole("combobox")).toHaveTextContent("Crew/Empty");
});
