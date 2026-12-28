import { screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test } from "vitest";
import type { NoteBackupDTO, NoteBackupsDTO, NoteDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { typeNoteText } from "src/test/noteText.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { Notes } from "./Notes.js";

const vaultId = "fixture-vault";
const tree: NoteTreeDTO = { configured: true, vaultId, notes: [{ path: "Harbor.md" }], assets: [], truncated: false };

const backup = (id: string, day: number, change: Partial<NoteBackupDTO> = {}): NoteBackupDTO => ({
  id,
  takenAt: new Date(2026, 11, day, 20, 15).toISOString(),
  contents: {
    reason: "manual", files: 1200, folders: 3, bytes: 45_600_000,
    excluded: { hidden: 1, symlinks: 0, symlinkPaths: [], special: 0 },
  },
  check: { checkedAt: new Date(2026, 11, day, 20, 16).toISOString(), result: "verified", damagedFiles: 0, damagedPaths: [] },
  ...change,
});
const damaged = (id: string, day: number) => backup(id, day, {
  check: { checkedAt: new Date(2026, 11, day).toISOString(), result: "damaged", damagedFiles: 1, damagedPaths: ["Maps/town.png"] },
});

/** What the server would answer now. */
let state: NoteBackupsDTO;
let sent: { url: string; body: unknown }[];

const record = async (request: Request) => void sent.push({ url: new URL(request.url).pathname, body: await request.json() });

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  sent = [];
  state = {
    vaultId, vaultAvailable: true, location: "ready", locationProblem: null,
    running: null, dailyFailure: null, storedBytes: 45_600_000, backups: [],
  };
  server.use(
    http.get("/api/notes/tree", () => json(tree)),
    http.get("/api/notes/backups", () => json(state)),
  );
});

const renderNotes = () => renderWithProviders(<Notes />, { route: "/notes", user: testUser({ isGm: true }) });
async function openFromMenu(user: UserEvent) {
  await user.click(await screen.findByRole("button", { name: "More" }));
  await user.click(await screen.findByRole("menuitem", { name: "Vault backups" }));
}
async function openBackups() {
  const user = userEvent.setup();
  renderNotes();
  await openFromMenu(user);
  return { user, dialog: within(await screen.findByRole("dialog", { name: "Vault backups" })) };
}

test("Back up now shows its progress, holds the other actions with a reason and ends in the list.", async () => {
  state.backups = [backup("old", 20)];
  let finish = () => {};
  server.use(http.post("/api/notes/backups", async ({ request }) => {
    await record(request);
    state.running = { kind: "backup", backupId: null, filesDone: 40, filesTotal: 1200 };
    await new Promise<void>(resolve => { finish = resolve; });
    state.running = null;
    state.backups = [backup("new", 24), ...state.backups];
    return json(state.backups[0]!, 201);
  }));
  const { user, dialog } = await openBackups();
  const make = await dialog.findByRole("button", { name: "Back up now" });
  await user.click(make);

  expect(await dialog.findByText(/40 of 1,200 files.*Other actions wait/, {}, { timeout: 3000 })).toBeVisible();
  const verify = dialog.getByRole("button", { name: "Verify" });
  expect(verify).toHaveAttribute("aria-disabled", "true");
  expect(verify).toHaveAccessibleDescription(/Other actions wait/);
  await user.click(verify);
  expect(make).not.toHaveFocus();

  finish();
  await waitFor(() => expect(dialog.getAllByRole("listitem")).toHaveLength(2));
  expect(dialog.getByRole("status")).toHaveTextContent("Backed up and verified 1,200 files.");
  expect(dialog.queryByRole("progressbar")).toBeNull();
  expect(sent).toEqual([{ url: "/api/notes/backups", body: { vaultId } }]);
});

test("Recover asks first, then names the new folder.", async () => {
  state.backups = [backup("one", 24)];
  server.use(http.post("/api/notes/recovery", async ({ request }) => {
    await record(request);
    return json({ folder: "recovered/Campaign 2026-12-24 20.30.00", files: 1200, folders: 3, bytes: 1 }, 201);
  }));
  const { user, dialog } = await openBackups();
  await user.click(await dialog.findByRole("button", { name: "Recover…" }));
  let question = within(await screen.findByRole("dialog", { name: "Recover this backup?" }));
  expect(question.getByText(/new folder in the backup location. Your vault stays as it is/)).toBeVisible();
  await user.click(question.getByRole("button", { name: "Cancel" }));
  expect(sent).toEqual([]);

  await user.click(dialog.getByRole("button", { name: "Recover…" }));
  question = within(await screen.findByRole("dialog", { name: "Recover this backup?" }));
  await user.click(question.getByRole("button", { name: "Recover" }));
  await waitFor(() => expect(dialog.getByRole("status")).toHaveTextContent("“recovered/Campaign 2026-12-24 20.30.00”"));
  expect(sent).toEqual([{ url: "/api/notes/recovery", body: { vaultId, backupId: "one" } }]);
});

test("A backup found damaged names its files, can be verified again and is no longer offered for recovery.", async () => {
  state.backups = [backup("one", 24)];
  server.use(http.post("/api/notes/recovery", () => {
    state.backups = [damaged("one", 24)];
    return apiError(422, "This backup is damaged. Nothing was recovered. Damaged or missing: Maps/town.png");
  }));
  const { user, dialog } = await openBackups();
  await user.click(await dialog.findByRole("button", { name: "Recover…" }));
  await user.click(within(await screen.findByRole("dialog", { name: "Recover this backup?" })).getByRole("button", { name: "Recover" }));

  expect(await dialog.findByRole("alert")).toHaveTextContent("Nothing was recovered");
  const row = within(await dialog.findByRole("listitem"));
  await waitFor(() => expect(row.getByText("Damaged")).toBeVisible());
  expect(row.getByText(/Maps\/town\.png/)).toBeVisible();
  expect(row.getByRole("button", { name: "Verify" })).toBeEnabled();
  expect(row.queryByRole("button", { name: "Recover…" })).toBeNull();
  // The pressed button is gone; the focus stays in the dialog.
  await waitFor(() => expect(screen.getByRole("dialog", { name: "Vault backups" })).toContainElement(document.activeElement as HTMLElement));
});

test("Verify warns when damage could not be saved, including after reopening the list", async () => {
  state.backups = [backup("one", 24)];
  server.use(http.post("/api/notes/backups/verify", () => {
    const result = damaged("one", 24);
    result.check!.unsaved = true;
    state.backups = [result];
    return json(result);
  }));
  const { user, dialog } = await openBackups();
  await user.click(await dialog.findByRole("button", { name: "Verify" }));
  await waitFor(() => expect(dialog.getByRole("status")).toHaveTextContent(/damaged.*check result could not be saved/i));
  await user.click(dialog.getByRole("button", { name: "Close" }));
  await openFromMenu(user);
  const row = within(await screen.findByRole("listitem", { name: /Backup of/ }));
  expect(row.getByText("Damaged")).toBeVisible();
  expect(row.getByText(/check result could not be saved/i)).toBeVisible();
  expect(row.queryByRole("button", { name: "Recover…" })).toBeNull();
});

test("Work started elsewhere is shown and followed to its result.", async () => {
  state.running = { kind: "daily", backupId: null, filesDone: 3, filesTotal: 9 };
  const { dialog } = await openBackups();
  expect(await dialog.findByText(/Making the daily backup: 3 of 9 files/)).toBeVisible();
  state.running = null;
  state.backups = [backup("daily", 24)];
  expect(await dialog.findByRole("listitem", {}, { timeout: 3000 })).toBeVisible();
});

test("Without a usable location the dialog says what to do and offers no backup.", async () => {
  state.location = "unset";
  const { user, dialog } = await openBackups();
  expect(await dialog.findByText("NOTES_BACKUP_DIR")).toBeVisible();
  expect(dialog.queryByRole("button", { name: "Back up now" })).toBeNull();

  state = { ...state, location: "unusable", locationProblem: "The backup folder cannot be found" };
  await user.click(dialog.getByRole("button", { name: "Close" }));
  await openFromMenu(user);
  const reopened = within(await screen.findByRole("dialog", { name: "Vault backups" }));
  expect(await reopened.findByText("The backup folder cannot be found.")).toBeVisible();
  state.location = "ready";
  await user.click(reopened.getByRole("button", { name: "Retry" }));
  expect(await reopened.findByRole("button", { name: "Back up now" })).toBeVisible();
});

test("When the vault cannot be loaded its backups can still be recovered.", async () => {
  server.use(http.get("/api/notes/tree", () => apiError(503, "The notes vault directory is not available")));
  state = { ...state, vaultAvailable: false, backups: [backup("one", 24)] };
  renderNotes();
  await userEvent.click(await screen.findByRole("button", { name: "Vault backups" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Vault backups" }));
  expect(await dialog.findByText(/folder is missing, so it cannot be backed up/)).toBeVisible();
  expect(dialog.getByRole("button", { name: "Recover…" })).toBeVisible();
  expect(dialog.queryByRole("button", { name: "Back up now" })).toBeNull();
});

test("A save whose daily backup fails shows a warning outside the dialog until a backup succeeds.", async () => {
  const note: NoteDTO = { path: "Harbor.md", content: "Old text", hash: "a" };
  server.use(
    http.get("/api/notes/note", () => json(note)),
    http.put("/api/notes/note", () => {
      state.dailyFailure = { failedAt: new Date(2026, 11, 24, 21).toISOString(), message: "The backup disk is full" };
      return json({ ...note, content: "New text", hash: "b" });
    }),
    http.post("/api/notes/backups", () => {
      state = { ...state, dailyFailure: null, backups: [backup("one", 24)] };
      return json(state.backups[0]!, 201);
    }),
  );
  const user = userEvent.setup();
  renderNotes();
  await user.click(await screen.findByRole("button", { name: "Harbor" }));
  await user.click(await screen.findByRole("button", { name: /^Edit/ }));
  await typeNoteText(user, await screen.findByRole("textbox", { name: "Note text" }), " more");
  expect(screen.queryByText(/daily backup failed/)).toBeNull();
  await user.click(screen.getByRole("button", { name: /^Save/ }));

  expect(await screen.findByText(/The daily backup failed.*The backup disk is full\./)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Open vault backups" }));
  await user.click(await screen.findByRole("button", { name: "Back up now" }));
  await waitFor(() => expect(screen.queryByText(/daily backup failed/)).toBeNull());
});
