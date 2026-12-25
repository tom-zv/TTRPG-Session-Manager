import { screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import type {
  NoteEntrySummaryDTO, NoteOperationRequestDTO, NoteOperationsDTO, NoteTrashDTO, NoteTrashOperationDTO, NoteTrashPreviewDTO, NoteTreeDTO,
} from "shared/DTO/notes/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { noteText, setNoteText } from "src/test/noteText.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentUrl, RouterProbe } from "src/test/routerProbe.js";
import { draftRecoveryStore } from "../services/draftRecovery.js";
import { loadWorkspace } from "../services/savedWorkspace.js";
import { Notes } from "./Notes.js";

const vaultId = "fixture-vault";
const captain = "Crew/Captain.md";
const cook = "Crew/Cook.md";
const log = "Log.md";
const noteUrl = (path: string) => "/notes?" + new URLSearchParams({ note: path }).toString();

/** What the server holds and would answer now. */
let tree: NoteTreeDTO;
let operations: NoteOperationsDTO;
let trash: NoteTrashDTO;
let preview: Partial<NoteTrashPreviewDTO>;
let sent: { url: string; body: unknown }[];

const file = (path: string): NoteEntrySummaryDTO => ({ path, kind: "note", notes: 1, images: 0, others: 0, folders: 0 });
const operation = (change: Partial<NoteTrashOperationDTO> = {}): NoteTrashOperationDTO => ({
  kind: "trash", id: "op-1", entries: [{ id: "entry-1", path: captain }], state: "running", phase: "moving", filesDone: 0, filesTotal: 1,
  startedAt: "2026-12-25T10:00:00.000Z", finishedAt: null, backupId: "b", linksChecked: 0, message: null, problems: [], ...change,
});
/** Ends the operation that runs, with these notes in the vault. */
function finish(paths: string[], change: Partial<NoteTrashOperationDTO> = {}) {
  tree = { ...tree, notes: paths.map(path => ({ path })) };
  const running = operations.operation?.kind === "move" ? null : operations.operation;
  operations = { ...operations, operation: operation({ ...running, state: "verified", phase: null, finishedAt: "2026-12-25T10:00:05.000Z", ...change }) };
}
const sentTo = (url: string) => sent.filter(request => request.url === url).map(request => request.body);

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  localStorage.clear();
  sent = [];
  tree = { configured: true, vaultId, truncated: false, assets: [], folders: ["Crew"], notes: [captain, cook, log].map(path => ({ path })) };
  operations = { vaultId, mover: "obsidian", setupProblems: ["Moving needs Obsidian"], trashProblems: [], operation: null };
  trash = {
    vaultId, unreadable: 0,
    entries: [
      { id: "entry-2", ...file("Old/Act 1"), kind: "folder", notes: 12, images: 3, trashedAt: "2026-12-24T10:00:00.000Z", bytes: 2_000_000, linkedFrom: 0 },
      { id: "entry-1", ...file(captain), trashedAt: "2026-12-20T10:00:00.000Z", bytes: 800, linkedFrom: 2 },
    ],
  };
  preview = {};
  const answer = (url: string, respond: (body: never) => Response) =>
    http.post(`/api/notes/operations${url}`, async ({ request }) => {
      const body = await request.json();
      sent.push({ url, body });
      return respond(body as never);
    });
  server.use(
    http.get("/api/notes/tree", () => json(tree)),
    http.get("/api/notes/operations", () => json(operations)),
    http.get("/api/notes/trash", () => json(trash)),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return tree.notes.some(note => note.path === path)
        ? json({ path, content: `Text of ${path}`, hash: "hash" })
        : json({ message: "Note not found" }, 404);
    }),
    answer("/preview", (body: { kind: "trash"; sources: string[] } | { kind: "restore"; entryId: string }) => {
      const sources = body.kind === "trash" ? body.sources : [captain];
      return json({
        kind: body.kind, id: "op-1", entries: sources.map(file), affected: sources, needsSetup: false, blockers: [], warnings: [],
        links: [{ path: log, line: 4, excerpt: "[[Captain]]" }, { path: log, line: 9, excerpt: "![[Captain]]" }],
        ...preview,
      } satisfies NoteTrashPreviewDTO);
    }),
    answer("/commit", (_: NoteOperationRequestDTO) => {
      const kind = (sentTo("/preview").at(-1) as { kind: "trash" | "restore" }).kind;
      operations = { ...operations, operation: operation({ kind }) };
      return json(operations.operation, 202);
    }),
    answer("/recover", () => {
      finish([captain, cook, log], { state: "restored", problems: [] });
      return json(operations.operation);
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
const dialog = (name: string) => screen.findByRole("dialog", { name }).then(within);
async function openTrash(user: UserEvent) {
  await user.click(vault().getByRole("button", { name: "More" }));
  await user.click(await screen.findByRole("menuitem", { name: "Trash" }));
  return dialog("Trash");
}
const recents = () => loadWorkspace({ accountId: String(testUser().id), vaultId })?.recent;

test("Delete asks first and names the broken links; then the note's tab, history and recents go and the next row gets the focus", async () => {
  const user = await open(noteUrl(captain));
  await screen.findByText(`Text of ${captain}`);
  await user.click(row("Log"));
  await screen.findByText(`Text of ${log}`);
  await waitFor(() => expect(recents()).toEqual([log, captain]));

  row("Captain").focus();
  await user.keyboard("{Delete}");
  const asked = await dialog("Move Captain to trash");
  expect(await asked.findByText("2 links in 1 note will be broken until you restore it.")).toBeVisible();
  expect(sentTo("/preview")).toEqual([{ kind: "trash", vaultId, sources: [captain] }]);
  expect(sentTo("/commit")).toEqual([]);
  // Enter alone must not remove anything.
  expect(asked.getByRole("button", { name: "Cancel" })).toHaveFocus();
  await user.click(asked.getByRole("button", { name: "Move to trash" }));
  const running = await dialog("Move to trash");
  expect(await running.findByText("Moving to the trash…")).toBeVisible();

  finish([cook, log]);
  expect(await running.findByText(/^Moved to trash/)).toBeVisible();
  await waitFor(() => expect(recents()).toEqual([log]));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(row("Cook")).toHaveFocus());
  expect(vault().queryByRole("button", { name: "Captain" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Back/ })).toSatisfy((back: HTMLElement | null) => back === null || back.matches(":disabled, [aria-disabled='true']"));
});

test("The open tab of a removed note closes without a question", async () => {
  const user = await open(noteUrl(captain));
  await screen.findByText(`Text of ${captain}`);
  row("Captain").focus();
  await user.keyboard("{Delete}");
  await user.click(await (await dialog("Move Captain to trash")).findByRole("button", { name: "Move to trash" }));
  await (await dialog("Move to trash")).findByText("Moving to the trash…");
  finish([cook, log]);
  await waitFor(() => expect(currentUrl()).toBe("/notes"));
  expect(screen.queryByRole("tab", { name: "Captain" })).toBeNull();
});

test("Unsaved changes hold the removal, also when they were made after the links were looked at", async () => {
  const user = await open(noteUrl(captain));
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const text = await screen.findByRole("textbox", { name: "Note text" });
  row("Captain").focus();
  await user.keyboard("{Delete}");
  const asked = await dialog("Move Captain to trash");
  const confirm = await asked.findByRole("button", { name: "Move to trash" });
  setNoteText(text, "My draft");
  await user.click(confirm);
  expect(await asked.findByText(/Captain\.md has unsaved changes here/)).toBeVisible();
  expect(sentTo("/commit")).toEqual([]);
});

test("A draft of a note removed elsewhere stays open with its text", async () => {
  const user = await open(noteUrl(captain));
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  setNoteText(await screen.findByRole("textbox", { name: "Note text" }), "My draft");
  finish([cook, log]);
  await user.click(vault().getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(vault().queryByRole("button", { name: "Captain" })).toBeNull());
  expect(noteText(screen.getByRole("textbox", { name: "Note text" }))).toBe("My draft");
  expect(currentUrl()).toBe(noteUrl(captain));
});

test("A recovered draft of a removed note opens with its text", async () => {
  finish([cook, log]);
  draftRecoveryStore.checkpoint({
    accountId: "1", vaultId, draftId: "kept", path: captain, saved: "Old", baseHash: "old", draft: "Never saved", revision: 1, updatedAt: Date.UTC(2026, 11, 2),
  });
  const user = await open();
  await user.click(await screen.findByRole("button", { name: "Restore" }));
  expect(noteText(await screen.findByRole("textbox", { name: "Note text" }))).toBe("Never saved");
});

test("A new note with the name of a removed one stays open", async () => {
  finish([cook, log]);
  let list = () => {};
  const listed = new Promise<void>(resolve => { list = resolve; });
  server.use(http.post("/api/notes/note", () => {
    // The next listing takes its time.
    server.use(http.get("/api/notes/tree", async () => {
      await listed;
      return json({ ...tree, notes: [...tree.notes, { path: captain }] });
    }));
    return json({ path: captain, content: "", hash: "new" }, 201);
  }));
  const user = await open();
  await user.click(vault().getByRole("button", { name: "New note…" }));
  await user.selectOptions(vault().getByRole("combobox", { name: "Folder" }), "Crew");
  await user.type(vault().getByRole("textbox", { name: "Name" }), "Captain{Enter}");
  expect(await screen.findByRole("textbox", { name: "Note text" })).toBeVisible();
  await waitFor(() => expect(currentUrl()).toBe(noteUrl(captain)));
  list();
  await waitFor(() => expect(row("Captain")).toBeInTheDocument());
  expect(currentUrl()).toBe(noteUrl(captain));
});

async function restoreCaptain() {
  tree = { ...tree, notes: [cook, log].map(path => ({ path })) };
  const user = await open();
  const list = await openTrash(user);
  const rows = await list.findAllByRole("listitem");
  const note = rows.at(-1)!;
  expect(note).toHaveTextContent(/Captain.*from Crew.*linked from 2 notes/);
  const restore = within(note).getByRole("button", { name: "Restore" });
  await user.click(restore);
  const asked = await dialog("Restore Captain");
  expect(await asked.findByText("2 links in 1 note will work again.")).toBeVisible();
  expect(sentTo("/preview")).toEqual([{ kind: "restore", vaultId, entryId: "entry-1" }]);
  await user.click(asked.getByRole("button", { name: "Restore" }));
  const running = await dialog("Restore");
  await running.findByText("Restoring…");
  const refresh = Promise.withResolvers<void>();
  server.use(http.get("/api/notes/trash", async () => {
    await refresh.promise;
    return json({ ...trash, entries: trash.entries.slice(0, -1) });
  }));
  finish([captain, cook, log]);
  expect(await running.findByText("Restored.")).toBeVisible();
  return { user, list, note, restore, refresh: refresh.resolve };
}

async function closeFocusedTrash(user: UserEvent) {
  await waitFor(() => expect(screen.getByRole("dialog", { name: "Trash" })).toContainElement(document.activeElement as HTMLElement));
  await user.keyboard("{Escape}");
  expect(await vault().findByRole("button", { name: "Captain" })).toBeInTheDocument();
}

test("The trash lists what was removed and takes focus when the restored entry is already gone", async () => {
  const { user, list, note, refresh } = await restoreCaptain();
  refresh();
  await waitFor(() => expect(note).not.toBeInTheDocument());
  await user.keyboard("{Escape}");
  expect(list.getByRole("listitem")).toHaveTextContent(/Act 1.*from Old.*12 notes, 3 images/);
  await closeFocusedTrash(user);
});

test.each(["one entry left", "an empty trash"])("The trash keeps focus when the focused Restore button disappears with %s", async remaining => {
  if (remaining === "an empty trash") trash = { ...trash, entries: trash.entries.slice(1) };
  const { user, list, note, restore, refresh } = await restoreCaptain();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(restore).toHaveFocus());
  refresh();
  await waitFor(() => expect(note).not.toBeInTheDocument());
  expect(list.queryAllByRole("listitem")).toHaveLength(remaining === "an empty trash" ? 0 : 1);
  await closeFocusedTrash(user);
});

test("Refreshing the trash leaves focus on a different entry the GM moved to", async () => {
  const { user, list, note, restore, refresh } = await restoreCaptain();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(restore).toHaveFocus());
  const other = within(list.getAllByRole("listitem")[0]!).getByRole("button", { name: "Restore" });
  other.focus();
  refresh();
  await waitFor(() => expect(note).not.toBeInTheDocument());
  expect(other).toHaveFocus();
  await closeFocusedTrash(user);
});

test("After a removal whose dialog was closed while it ran, the next request asks its own question", async () => {
  const user = await open();
  row("Captain").focus();
  await user.keyboard("{Delete}");
  const asked = await dialog("Move Captain to trash");
  await asked.findByText(/will be broken/);
  await user.click(asked.getByRole("button", { name: "Move to trash" }));
  await (await dialog("Move to trash")).findByText("Moving to the trash…");
  await user.keyboard("{Escape}");
  finish([cook, log]);
  expect(await screen.findByText(/Moved to trash/)).toBeVisible();

  const list = await openTrash(user);
  await user.click((await list.findAllByRole("button", { name: "Restore" }))[1]!);
  expect(await (await dialog("Restore Captain")).findByText("2 links in 1 note will work again.")).toBeVisible();
});

test("A blocked restore says why and starts nothing", async () => {
  preview = { blockers: [{ message: `${captain} already exists`, links: [] }] };
  const user = await open();
  const list = await openTrash(user);
  await user.click((await list.findAllByRole("button", { name: "Restore" }))[1]!);
  const asked = await dialog("Restore Captain");
  expect(await asked.findByText(/already exists/)).toBeVisible();
  await user.click(asked.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(sentTo("/preview")).toHaveLength(2));
  expect(sentTo("/commit")).toEqual([]);
});

test("Without a backup folder the reason stands in both places and nothing is asked of the server", async () => {
  operations.trashProblems = ["No backup folder is set"];
  const user = await open();
  const list = await openTrash(user);
  expect(await list.findByText(/No backup folder is set/)).toBeVisible();
  await user.keyboard("{Escape}");
  await user.pointer({ target: row("Captain"), keys: "[MouseRight]" });
  await user.click(await screen.findByRole("menuitem", { name: "Move to trash" }));
  const asked = await dialog("Move Captain to trash");
  expect(asked.getByText(/No backup folder is set/)).toBeVisible();
  expect(asked.getByRole("button", { name: /Check again|Move to trash/ })).toBeDisabled();
  expect(sent).toEqual([]);
});

test("A removal that stopped half way leads to its answers, and Put back brings the note back", async () => {
  finish([cook, log], { state: "needs-recovery", message: "The change was interrupted", problems: [{ message: `${cook} is still in the vault`, links: [] }] });
  const user = await open();
  await user.click(await screen.findByRole("button", { name: "Decide" }));
  const status = await dialog("Move to trash");
  expect(status.getByText(/Cook\.md is still in the vault/)).toBeVisible();
  await user.click(status.getByRole("button", { name: "Put back" }));
  expect(await status.findByText("Everything is back as it was.")).toBeVisible();
  expect(sentTo("/recover")).toEqual([{ vaultId, operationId: "op-1", action: "restore" }]);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(row("Captain")).toHaveFocus());
});
