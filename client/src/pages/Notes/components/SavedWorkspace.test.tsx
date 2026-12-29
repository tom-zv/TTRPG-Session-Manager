import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NoteMoveOperationDTO, NoteOperationDTO, NoteOperationsDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia, setViewportWidth } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { setNoteText } from "src/test/noteText.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentHash, currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { draftRecoveryStore } from "../services/draftRecovery.js";
import { loadWorkspace, saveWorkspace, type SavedTab, type WorkspaceRecord } from "../services/savedWorkspace.js";
import { TOP_POSITION } from "../services/workspaceState.js";
import { Notes } from "./Notes.js";

const session = "Session.md";
const npc = "Npc.md";
const map = "Map.md";
const log = "Log.md";
const other = "Other.md";
const gmOne = testUser();
const gmTwo = testUser({ id: 2, username: "second-gm" });
const own = { accountId: "1", vaultId: "vault-a" };
const second = { accountId: "2", vaultId: "vault-a" };
const vaultB = { accountId: "1", vaultId: "vault-b" };

const noteUrl = (path: string) => "/notes?" + new URLSearchParams({ note: path }).toString();
const tab = (path: string | null, changes: Partial<SavedTab> = {}): SavedTab =>
  ({ path, position: TOP_POSITION, back: [], forward: [], ...changes });
/** Session read from Log, Npc beside a hidden Log, and Map. The middle pane is active. */
const threePanes = (): WorkspaceRecord => ({
  version: 1,
  panes: [
    { width: 50, activeTab: 0, tabs: [tab(session, { back: [{ path: log, position: TOP_POSITION }] })] },
    { width: 28, activeTab: 0, tabs: [tab(npc, { position: { scrollTop: 140, passage: null } }), tab(log)] },
    { width: 22, activeTab: 0, tabs: [tab(map)] },
  ],
  activePane: 1,
  recent: [npc, session],
});
const onePane = (path: string): WorkspaceRecord =>
  ({ version: 1, panes: [{ width: null, activeTab: 0, tabs: [tab(path)] }], activePane: 0, recent: [path] });

let vault: { id: string; notes: string[]; operation: NoteOperationsDTO["operation"]; tree: Promise<void> | null; answer: Promise<void> | null; saves: number; failing: boolean; truncated: boolean };

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  vault = { id: "vault-a", notes: [log, map, npc, other, session], operation: null, tree: null, answer: null, saves: 0, failing: false, truncated: false };
  server.use(
    http.get("/api/notes/tree", async () => {
      await vault.tree;
      return json({
        configured: true, vaultId: vault.id, notes: vault.notes.map(path => ({ path })), assets: [], truncated: vault.truncated,
      } satisfies NoteTreeDTO);
    }),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      if (vault.failing) return apiError(503, "Disk asleep");
      return vault.notes.includes(path) ? json({ path, content: `Text of ${path}`, hash: "hash-1" }) : apiError(404, "Note not found");
    }),
    http.put("/api/notes/note", () => {
      vault.saves += 1;
      return apiError(500, "Not in this test");
    }),
    http.get("/api/notes/operations", async () => {
      await vault.answer;
      return json({ vaultId: vault.id, mover: "obsidian", setupProblems: [], operation: vault.operation, trashProblems: [] } satisfies NoteOperationsDTO);
    }),
    // Avoid a startup rescan that can disable Refresh between the enabled check and the click.
    http.post("/api/notes/changes", () => json({
      vaultId: vault.id, cursor: "c", changed: [], added: [], removed: [], rescan: false,
    })),
  );
});

afterEach(() => { vi.restoreAllMocks(); });

const open = (route = "/notes") => renderWithProviders(<><Notes /><RouterProbe /></>, { route, user: gmOne });
const pane = (number: number) => within(screen.getByRole("region", { name: `Pane ${number}` }));
const panes = () => screen.queryAllByRole("region", { name: /^Pane \d$/ })
  .map(region => within(region).getAllByRole("tab").map(each => each.textContent));
const activeTabs = () => screen.getAllByRole("tab", { selected: true }).map(each => each.textContent);
const isOpen = () => screen.findByRole("region", { name: "Vault notes" });
const inTree = (name: string) => within(screen.getByRole("region", { name: "Vault notes" })).getByRole("button", { name });
const leavePage = () => act(() => { window.dispatchEvent(new Event("pagehide")); });
const kept = (scope = own) => loadWorkspace(scope);
const keptPaths = (scope = own) => kept(scope)?.panes.map(each => each.tabs.map(({ path }) => path));
const settle = () => act(() => new Promise(resolve => { setTimeout(resolve, 30); }));

test("After a reload the panes, tabs, reading place and each tab's Back are there again.", async () => {
  const first = open(noteUrl(session));
  await isOpen();
  await screen.findByText(`Text of ${session}`);
  fireEvent.click(inTree("Npc"));
  await screen.findByText(`Text of ${npc}`);
  fireEvent.click(pane(1).getByRole("button", { name: "Split pane right" }));
  fireEvent.click(inTree("Map"));
  await pane(2).findByText(`Text of ${map}`);
  const body = pane(1).getByText(`Text of ${npc}`).closest("[data-editing]")!;
  fireEvent.wheel(body);
  body.scrollTop = 120;
  fireEvent.scroll(body);
  leavePage();
  first.unmount();

  open(noteUrl(map));
  await waitFor(() => expect(panes()).toEqual([["Npc"], ["Map"]]));
  expect(currentUrl()).toBe(noteUrl(map));
  const text = await pane(1).findByText(`Text of ${npc}`);
  await waitFor(() => expect(text.closest("[data-editing]")!.scrollTop).toBe(120));
  fireEvent.click(pane(1).getByRole("button", { name: /^Back/ }));
  expect(await pane(1).findByText(`Text of ${session}`)).toBeVisible();
  expect(pane(2).getByRole("tab", { name: "Map" })).toBeVisible();
});

/** A move of Npc into People, as the server tells it. */
const movedNpc = (state: NoteMoveOperationDTO["state"]): NoteMoveOperationDTO => ({
  id: "op-1", kind: "move", state, phase: state === "running" ? "moving" : null, filesDone: 0, filesTotal: 1,
  source: npc, destination: "People/Npc.md", moves: [{ from: npc, to: "People/Npc.md" }],
  startedAt: "2026-12-25T10:00:00.000Z", finishedAt: null, backupId: "b", linksChecked: 0, message: null, problems: [],
});

describe("The address", () => {
  beforeEach(() => { saveWorkspace(own, threePanes()); });

  test("Without a note gets the kept active one, in place of the bare address.", async () => {
    open("/notes");
    await waitFor(() => expect(panes()).toEqual([["Session"], ["Npc", "Log"], ["Map"]]));
    await waitFor(() => expect(currentUrl()).toBe(noteUrl(npc)));
    expect(panes()).toHaveLength(3);
  });

  test("Is replaced and not added to, so one step Back leaves Notes.", async () => {
    renderWithProviders(<><Notes /><RouterProbe /></>, { route: "/compendium", user: gmOne });
    await go("/notes");
    await waitFor(() => expect(currentUrl()).toBe(noteUrl(npc)));
    await go(-1);
    expect(currentUrl()).toBe("/compendium");
  });

  test("Of another note opens it at its passage in a new tab of the active pane, and nothing is replaced.", async () => {
    open(noteUrl(map) + "#Harbour");
    await waitFor(() => expect(panes()).toEqual([["Session"], ["Npc", "Log", "Map"], ["Map"]]));
    expect(activeTabs()).toEqual(["Session", "Map", "Map"]);
    expect(currentUrl()).toBe(noteUrl(map));
    expect(currentHash()).toBe("#Harbour");
  });

  test("Goes on leading Back and Forward through what is opened next.", async () => {
    open("/notes");
    await waitFor(() => expect(panes()).toHaveLength(3));
    await pane(2).findByText(`Text of ${npc}`);
    fireEvent.click(inTree("Other"));
    await waitFor(() => expect(currentUrl()).toBe(noteUrl(other)));
    await go(-1);
    expect(currentUrl()).toBe(noteUrl(npc));
    expect(activeTabs()).toEqual(["Session", "Npc", "Map"]);
    expect(await pane(2).findByText(`Text of ${npc}`)).toBeVisible();
    expect(pane(2).getByText(`Text of ${npc}`).closest("[data-editing]")!.scrollTop).toBe(140);
    await go(1);
    expect(activeTabs()).toEqual(["Session", "Other", "Map"]);
  });

  test("Opened as a link keeps the stored layout as it is until the GM changes something.", async () => {
    const before = JSON.stringify(kept());
    open(noteUrl(map));
    await waitFor(() => expect(panes()).toHaveLength(3));
    await pane(2).findByText(`Text of ${map}`);
    const body = pane(2).getByText(`Text of ${map}`).closest("[data-editing]")!;
    // A note that scrolls by itself is no change either.
    fireEvent.scroll(body);
    leavePage();
    expect(JSON.stringify(kept())).toBe(before);

    fireEvent.click(pane(3).getByRole("button", { name: "Close pane" }));
    leavePage();
    expect(keptPaths()).toEqual([[session], [npc, log, map]]);
  });
});

test("Notes that are gone lose their tab and recents, and one that was moved last is followed.", async () => {
  saveWorkspace(own, threePanes());
  vault.notes = ["People/Npc.md", session];
  vault.operation = movedNpc("verified");
  open(noteUrl(npc));
  await waitFor(() => expect(panes()).toEqual([["Session"], ["Npc"]]));
  expect(await pane(2).findByText("Text of People/Npc.md")).toBeVisible();
  await waitFor(() => expect(currentUrl()).toBe(noteUrl("People/Npc.md")));
});

test("Waits for the last operation, which says where a note went that the list does not have.", async () => {
  saveWorkspace(own, threePanes());
  vault.notes = ["People/Npc.md", map, session];
  vault.operation = movedNpc("verified");
  const answer = Promise.withResolvers<void>();
  vault.answer = answer.promise;
  const { queryClient } = open();
  await waitFor(() => expect(queryClient.getQueryData(NOTE_KEYS.tree())).toBeDefined());
  await settle();
  expect(screen.getByText("Loading notes…")).toBeVisible();
  answer.resolve();
  await waitFor(() => expect(panes()).toEqual([["Session"], ["Npc"], ["Map"]]));
  expect(await pane(2).findByText("Text of People/Npc.md")).toBeVisible();
});

test.each<[string, () => void]>([
  ["a move is still running", () => { vault.operation = movedNpc("running"); }],
  ["the last operation needs recovery", () => { vault.operation = movedNpc("needs-recovery"); }],
  ["the last operation cannot be read", () => { server.use(http.get("/api/notes/operations", () => apiError(500, "No answer"))); }],
  ["the list is cut short", () => { vault.truncated = true; }],
])("While %s no note counts as gone.", async (_, arrange) => {
  saveWorkspace(own, threePanes());
  vault.notes = [session, map];
  arrange();
  open();
  await waitFor(() => expect(panes()).toEqual([["Session"], ["Npc", "Log"], ["Map"]]));
});

test("A slow list writes nothing meanwhile, and what the GM opened before it stays.", async () => {
  saveWorkspace(own, threePanes());
  const before = JSON.stringify(kept());
  const list = Promise.withResolvers<void>();
  vault.tree = list.promise;
  open(noteUrl(session));
  expect(await screen.findByText("Loading notes…")).toBeVisible();
  await go(noteUrl(log));
  leavePage();
  expect(JSON.stringify(kept())).toBe(before);

  list.resolve();
  await isOpen();
  expect(panes()).toEqual([["Log"]]);
  expect(await screen.findByText(`Text of ${log}`)).toBeVisible();
  leavePage();
  expect(keptPaths()).toEqual([[log]]);
  expect(kept()!.recent).toEqual([log, session, npc]);
});

test("A note that cannot be read at first goes to its kept place once it can.", async () => {
  saveWorkspace(own, threePanes());
  vault.failing = true;
  open();
  await waitFor(() => expect(panes()).toHaveLength(3));
  expect((await screen.findAllByText(/Disk asleep/)).length).toBeGreaterThan(0);
  vault.failing = false;
  await waitFor(() => expect(screen.getByRole("button", { name: /^Refresh/ })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  const text = await pane(2).findByText(`Text of ${npc}`);
  expect(text.closest("[data-editing]")!.scrollTop).toBe(140);
});

test("A key pressed while the vault loads does not cost the kept layout.", async () => {
  saveWorkspace(own, threePanes());
  const list = Promise.withResolvers<void>();
  vault.tree = list.promise;
  renderWithProviders(<KeyboardShortcutsProvider><Notes /></KeyboardShortcutsProvider>, { route: "/notes", user: gmOne });
  await screen.findByText("Loading notes…");
  fireEvent.keyDown(document.body, { key: "t" });
  list.resolve();
  await waitFor(() => expect(panes()).toEqual([["Session"], ["Npc", "Log"], ["Map"]]));
});

test("The panes come back with their kept widths.", async () => {
  // Panels are only laid out in a group that has a size, which jsdom gives nothing.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1000);
  saveWorkspace(own, threePanes());
  open();
  await waitFor(() => expect(panes()).toHaveLength(3));
  const shares = screen.getAllByRole("region", { name: /^Pane \d$/ })
    .map(region => Math.round(Number(region.closest<HTMLElement>("[data-panel]")!.style.flexGrow) * 100));
  expect(shares).toEqual([50, 28, 22]);
});

test("A key pressed over a vault that could not be loaded does not cost the kept layout.", async () => {
  saveWorkspace(own, threePanes());
  server.use(http.get("/api/notes/tree", () => apiError(503, "Vault offline"), { once: true }));
  renderWithProviders(<KeyboardShortcutsProvider><Notes /></KeyboardShortcutsProvider>, { route: "/notes", user: gmOne });
  const retry = await screen.findByRole("button", { name: "Retry" });
  fireEvent.keyDown(document.body, { key: "t" });
  fireEvent.click(retry);
  await waitFor(() => expect(panes()).toEqual([["Session"], ["Npc", "Log"], ["Map"]]));
});

describe("A change to the files", () => {
  let operations = 0;
  const change = (kind: "move" | "trash", source: string, destination: string): NoteOperationDTO => {
    const move = { ...movedNpc("verified"), id: `op-${operations += 1}`, source, destination, moves: [{ from: source, to: destination }] };
    return kind === "move" ? move : { ...move, kind, entries: [{ id: "entry", path: source }] };
  };
  const apply = (operation: NoteOperationDTO) => {
    vault.operation = operation;
    vault.notes = operation.kind === "move"
      ? vault.notes.map(path => (path === operation.source ? operation.destination : path))
      : vault.notes.filter(path => path !== operation.entries[0]!.path);
  };
  /** The server's side of a change asked for in this window. A lost answer: it is done before the page hears of it. */
  const serveChanges = ({ answerIsLost = false } = {}) => {
    let asked: NoteOperationDTO;
    server.use(
      http.post("/api/notes/operations/preview", async ({ request }) => {
        const body = await request.json() as { kind: "move" | "trash"; source: string; destination: string; sources: string[] };
        asked = change(body.kind, body.source ?? body.sources[0]!, body.destination);
        const summary = { kind: "note", notes: 1, images: 0, others: 0, folders: 0 };
        const path = body.source ?? body.sources[0]!;
        return json({
          ...body, id: asked.id, affected: [path], warnings: [], blockers: [], needsSetup: false,
          ...(asked.kind === "move" ? { moves: asked.moves, updates: [] } : { entries: [{ path, ...summary }], links: [] }),
        });
      }),
      http.post("/api/notes/operations/commit", () => {
        if (answerIsLost) {
          apply(asked);
          return json({ error: "Bad gateway" }, 502);
        }
        vault.operation = { ...asked, state: "running", phase: "moving" };
        setTimeout(() => apply(asked), 20);
        return json(vault.operation, 202);
      }),
    );
  };
  const rename = async (user: UserEvent, from: string, to: string) => {
    act(() => inTree(from).focus());
    await user.keyboard("{F2}");
    const dialog = within(await screen.findByRole("dialog"));
    const name = await dialog.findByRole("textbox", { name: /New name/ });
    await user.clear(name);
    await user.type(name, `${to}{Enter}`);
    await dialog.findByText("No links have to be updated.");
    await user.keyboard("{Enter}");
    await within(await screen.findByRole("dialog")).findByText(/^Renamed/, undefined, { timeout: 3000 });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(inTree(to)).toBeVisible());
  };

  test("Made here is kept: after two renames and nothing else, a reload brings every pane back.", async () => {
    saveWorkspace(own, threePanes());
    serveChanges();
    const user = userEvent.setup();
    const first = open();
    await waitFor(() => expect(panes()).toHaveLength(3));
    await rename(user, "Npc", "Captain");
    await rename(user, "Map", "Chart");
    leavePage();
    expect(keptPaths()).toEqual([[session], ["Captain.md", log], ["Chart.md"]]);
    expect(kept()!.recent).toEqual(["Captain.md", session]);
    first.unmount();
    open();
    await waitFor(() => expect(panes()).toEqual([["Session"], ["Captain", "Log"], ["Chart"]]));
  }, 15_000);

  test("Made here is kept when it is the vault's first and its answer was lost.", async () => {
    saveWorkspace(own, threePanes());
    serveChanges({ answerIsLost: true });
    const user = userEvent.setup();
    open();
    await waitFor(() => expect(panes()).toHaveLength(3));
    await rename(user, "Npc", "Captain");
    await waitFor(() => expect(panes()).toEqual([["Session"], ["Captain", "Log"], ["Map"]]));
    leavePage();
    expect(keptPaths()).toEqual([[session], ["Captain.md", log], [map]]);
  });

  test("A note put in the trash here leaves the stored layout too.", async () => {
    saveWorkspace(own, threePanes());
    serveChanges();
    const user = userEvent.setup();
    open();
    await waitFor(() => expect(panes()).toHaveLength(3));
    act(() => inTree("Map").focus());
    await user.keyboard("{Delete}");
    await user.click(await within(await screen.findByRole("dialog")).findByRole("button", { name: "Move to trash" }));
    await within(await screen.findByRole("dialog")).findByText(/^Moved to trash/, undefined, { timeout: 3000 });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(panes()).toEqual([["Session"], ["Npc", "Log"]]));
    leavePage();
    expect(keptPaths()).toEqual([[session], [npc, log]]);
  });

  test("A note put in the trash here leaves the stored recents, also when no tab shows it.", async () => {
    saveWorkspace(own, { ...onePane(session), recent: [other, session] });
    serveChanges();
    const user = userEvent.setup();
    open();
    await waitFor(() => expect(panes()).toEqual([["Session"]]));
    act(() => inTree("Other").focus());
    await user.keyboard("{Delete}");
    await user.click(await within(await screen.findByRole("dialog")).findByRole("button", { name: "Move to trash" }));
    await within(await screen.findByRole("dialog")).findByText(/^Moved to trash/, undefined, { timeout: 3000 });
    await waitFor(() => expect(kept()!.recent).toEqual([session]), { timeout: 2000 });
  });

  test("Made in another window is followed on the screen, and that window's layout stays stored.", async () => {
    saveWorkspace(own, threePanes());
    open();
    await waitFor(() => expect(panes()).toHaveLength(3));
    // This window was used and kept its layout before the other one did.
    fireEvent.click(inTree("Other"));
    leavePage();
    expect(keptPaths()).toEqual([[session], [other, log], [map]]);
    saveWorkspace(own, onePane(session));

    apply(change("move", map, "Chart.md"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(panes()).toEqual([["Session"], ["Other", "Log"], ["Chart"]]));
    leavePage();
    expect(keptPaths()).toEqual([[session]]);
  });
});

test("A kept draft waits in its list: nothing is edited or saved by restoring.", async () => {
  saveWorkspace(own, threePanes());
  draftRecoveryStore.checkpoint({
    ...own, draftId: "d", path: npc, saved: `Text of ${npc}`, baseHash: "hash-1", draft: "Unsaved.", revision: 1, updatedAt: 1,
  });
  open(noteUrl(npc));
  await waitFor(() => expect(panes()).toHaveLength(3));
  expect(within(screen.getByRole("region", { name: "Recoverable drafts" })).getByRole("listitem", { name: npc })).toBeVisible();
  await pane(2).findByText(`Text of ${npc}`);
  expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull();
  leavePage();
  await settle();
  expect(vault.saves).toBe(0);
  const drafts = draftRecoveryStore.list(own);
  expect(drafts.ok && drafts.value.map(({ draft }) => draft)).toEqual(["Unsaved."]);
});

test("A narrow window shows one pane and keeps them all, with their widths.", async () => {
  saveWorkspace(own, threePanes());
  installMatchMedia(700);
  open();
  await waitFor(() => expect(panes()).toEqual([["Npc", "Log"]]));
  fireEvent.click(screen.getByRole("button", { name: "Pane 3" }));
  await screen.findByText(`Text of ${map}`);
  leavePage();
  expect(keptPaths()).toEqual([[session], [npc, log], [map]]);
  expect(kept()!.panes.map(({ width }) => width)).toEqual([50, 28, 22]);
  expect(kept()!.panes[1]!.tabs[0]!.position.scrollTop).toBe(140);
  setViewportWidth(1280);
  expect(panes()).toHaveLength(3);
});

test("Storage that refuses everything leaves Notes working, without a word in the console.", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  // The session token still has to be there to read a note.
  const { getItem, setItem } = Storage.prototype;
  const refused = (key: string) => { if (key.startsWith("ttrpg:notes:")) throw new DOMException("no", "SecurityError"); };
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
    refused(key);
    return getItem.call(this, key);
  });
  const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    refused(key);
    setItem.call(this, key, value);
  });
  open();
  await isOpen();
  fireEvent.click(inTree("Map"));
  expect(await screen.findByText(`Text of ${map}`)).toBeVisible();
  leavePage();
  expect(writes.mock.calls.map(([key]) => key)).toContain("ttrpg:notes:workspace:v1:1:vault-a");
  expect(errors).not.toHaveBeenCalled();
});

test("The recents of before go to the first account and vault, and are gone from the browser-wide place.", async () => {
  localStorage.setItem("ttrpg:notes:recent", JSON.stringify([map, log]));
  open();
  await isOpen();
  expect(localStorage.getItem("ttrpg:notes:recent")).toBeNull();
  expect(kept()!.recent).toEqual([map, log]);
});

describe("Another account or vault", () => {
  function Accounts() {
    const { login } = useAuth();
    return <button type="button" onClick={() => {
      const signedIn = () => json({
        user: gmTwo, session: { token: "two", createdAt: gmTwo.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" },
      });
      server.use(http.post("/api/auth/login", signedIn), http.get("/api/auth/user-session", signedIn));
      void login({ username: "", password: "" });
    }}>Switch account</button>;
  }

  test.each([["starts afresh", null, [["Npc"]]], ["shows its own", onePane(log), [["Log", "Npc"]]]])(
    "A second account %s, and nothing is written for the wrong one.",
    async (_, record, shown) => {
      saveWorkspace(own, threePanes());
      if (record) saveWorkspace(second, record);
      const before = JSON.stringify(kept(second));
      renderWithProviders(<><Notes /><Accounts /><RouterProbe /></>, { route: noteUrl(npc), user: gmOne });
      await waitFor(() => expect(panes()).toHaveLength(3));
      // A change that still waits for its turn is dropped.
      fireEvent.click(pane(3).getByRole("button", { name: "Close pane" }));
      const mine = JSON.stringify(kept());
      const ids = () => screen.getAllByRole("tab").map(({ id }) => id);
      const firstIds = ids();
      fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
      await waitFor(() => expect(panes()).toEqual(shown));
      // What belongs to a tab goes by its id, so none comes back.
      expect(ids().filter(id => firstIds.includes(id))).toEqual([]);
      leavePage();
      expect(JSON.stringify(kept(second))).toBe(before);
      expect(JSON.stringify(kept())).toBe(mine);

      fireEvent.click(inTree("Map"));
      leavePage();
      expect(kept(second)!.recent).toEqual(record ? [map, npc, log] : [map, npc]);
      expect(JSON.stringify(kept())).toBe(mine);
    },
  );

  const switchVault = async (notes: string[], id = "vault-b") => {
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
    vault.id = id;
    vault.notes = notes;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(inTree(notes[0]!.replace(".md", ""))).toBeVisible());
  };

  test("Another vault behind the server brings its own layout, and none of the first one's names.", async () => {
    saveWorkspace(own, threePanes());
    saveWorkspace(vaultB, onePane("Dungeon.md"));
    open();
    await waitFor(() => expect(panes()).toHaveLength(3));
    await switchVault(["Dungeon.md", "Town.md"]);
    expect(panes()).toEqual([["Dungeon"]]);
    await waitFor(() => expect(currentUrl()).toBe(noteUrl("Dungeon.md")));
    leavePage();
    expect(keptPaths()).toEqual([[session], [npc, log], [map]]);
    fireEvent.click(inTree("Town"));
    leavePage();
    expect(kept(vaultB)!.recent).toEqual(["Town.md", "Dungeon.md"]);
    expect(keptPaths()).toEqual([[session], [npc, log], [map]]);
  });

  test("A draft keeps the page with its vault, where nothing is recorded, until its editor is closed.", async () => {
    localStorage.setItem("ttrpg:notes:autosave", "off");
    open(noteUrl(npc));
    await waitFor(() => expect(screen.getByRole("button", { name: "Edit" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const text = await screen.findByRole("textbox", { name: "Note text" });
    await act(async () => setNoteText(text, "Mine."));
    await switchVault(["Dungeon.md"]);
    expect(await screen.findByText(/The notes vault changed since this draft was opened/)).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Note text" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    leavePage();
    expect(kept(vaultB)).toBeNull();
    expect(kept()).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /Npc/ }));
    fireEvent.click(screen.getByRole("button", { name: "Back to note" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("tab", { name: /Npc/ })).toBeNull());
    await waitFor(() => expect(currentUrl()).toBe("/notes"));
    expect(kept(vaultB)).toBeNull();
  });
});
