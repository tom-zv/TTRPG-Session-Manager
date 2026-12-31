import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { mergeUserPreferences, type UserPreferences, type UserPreferencesPatch } from "shared/domain/users/preferences.js";
import { reportSessionRefused } from "src/api/sessionRefused.js";
import { usePlayView } from "src/api/query/usePlayViews.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, renderWithProviders, testUser } from "src/test/render.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { deferred } from "src/pages/Compendium/components/pcSheet/testSupport/renderSheet.js";
import { fighter, neris, NERIS, ReactionBoard, SPENT, reactiveNeris, summaryOf } from "./reactionBoard.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

let sheet: PcSheet;
let stored: UserPreferences;
let sent: UserPreferencesPatch[];
let reads: number;
let onPatch: (patch: UserPreferencesPatch) => Response | Promise<Response>;
let onRead: () => Response;

const save = (patch: UserPreferencesPatch) => {
  stored = mergeUserPreferences(stored, patch);
  return json({ preferences: { ...stored } });
};

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
  sheet = reactiveNeris();
  stored = {};
  sent = [];
  reads = 0;
  onPatch = save;
  onRead = () => json({ preferences: { ...stored } });
  server.use(
    http.get("/api/dnd5e/encounters/:id/reactions", () => json({ ...summaryOf(sheet) })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", () => json(sheet)),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [] })),
    http.get("/api/users/me/preferences", () => { reads += 1; return onRead(); }),
    http.patch("/api/users/me/preferences", async ({ request }) => {
      const patch = await request.json() as UserPreferencesPatch;
      sent.push(patch);
      return onPatch(patch);
    }),
  );
  fakeSocket("/encounter").autoAck("pc-sheet:watch", () => ({ success: true }));
});
afterEach(() => resetFakeSockets());

const group = () => screen.findByRole("group", { name: "Reaction actions" });
const names = async () => within(await group()).queryAllByRole("listitem").filter(item => item.parentElement?.matches("ul"))
  .map(item => within(item).getAllByRole("button")[0].textContent);
const menu = () => screen.getByRole("dialog", { name: "My actions · Neris Voss" });
const pick = (name: string | RegExp) => within(menu()).getByRole("combobox", { name });
const entryView = () => stored.playViews?.[NERIS];

async function open(controls?: number[]) {
  const view = renderWithProviders(<ReactionBoard entities={[neris(), fighter(1)]} opened={0} controls={controls} />,
    { user: testUser(controls ? { id: 2, isGm: false } : {}) });
  await group();
  return { user: userEvent.setup(), ...view };
}
async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /^Customize my actions/ }));
  await waitFor(() => expect(pick("Intercept on my Play tab")).not.toHaveAttribute("aria-disabled"));
}

test("the GM hides and shows actions for their own Play only, entry by entry, and follows the player again", async () => {
  const { user, unmount } = await open();
  expect(await names()).toEqual(["Shield", "Intercept", "Ward", "Ward"]);
  await openMenu(user);
  expect(pick("Riposte on my Play tab")).toHaveDisplayValue("Player · Hidden");
  await user.selectOptions(pick("Intercept on my Play tab"), "Hide");
  expect(pick("Intercept on my Play tab")).toHaveValue("hide");
  await user.selectOptions(pick("Riposte on my Play tab"), "Show");
  // Two reactions of one name are told apart, and only the chosen one goes.
  await user.selectOptions(pick("Ward on my Play tab (Reaction · 2 of 2)"), "Hide");
  await waitFor(() => expect(entryView()).toEqual({ intercept: false, riposte: true, "warding-two": false }));
  expect(await names()).toEqual(["Shield", "Riposte", "Ward"]);
  // Everything stays one press away.
  expect(within(await group()).getByRole("button", { name: "Show all 5 reactions" })).toBeInTheDocument();
  // The player changes theirs: what the GM did not choose follows, what they chose stays.
  sheet = reactiveNeris({}, { playChoices: { actions: { ward: false, intercept: true } } });
  sheet = { ...sheet, revisions: { ...sheet.revisions, build: sheet.revisions.build + 1 } };
  act(() => fakeSocket("/encounter").serverEmit("pc-sheet:changed", { reason: "sheet" }));
  await waitFor(async () => expect(await names()).toEqual(["Shield", "Riposte"]));
  await user.click(within(menu()).getByRole("button", { name: "Follow player for all" }));
  await waitFor(() => expect(entryView()).toBeUndefined());
  expect(await names()).toEqual(["Shield", "Riposte", "Intercept", "Ward"]);
  expect(sent.every(patch => Object.keys(patch).join() === "playViews")).toBe(true);
  unmount();
});

test("a player's own sheet shows no such menu and ignores choices stored for the account", async () => {
  stored = { playViews: { [NERIS]: { intercept: false } } };
  await open([0]);
  expect(await names()).toEqual(["Shield", "Intercept", "Ward", "Ward"]);
  expect(screen.queryByRole("button", { name: /Customize my actions/ })).toBeNull();
  expect(reads).toBe(0);
});

test("the roster's preview puts what the GM shows first and still counts what they hid", async () => {
  stored = { playViews: { [NERIS]: { riposte: true, intercept: false } } };
  const { user } = await open();
  const mark = within(document.querySelector<HTMLElement>("[data-roster-member='0']")!).getByRole("button", { name: /^Reaction ready/ });
  await waitFor(() => expect(mark).toHaveAttribute("aria-haspopup", "dialog"));
  mark.focus();
  await user.keyboard("{ArrowDown}");
  const preview = within(screen.getByRole("dialog", { name: /^Reactions of/ }));
  expect(preview.getAllByRole("listitem").map(item => item.querySelector("b")?.textContent)).toEqual(["Shield", "Riposte", "Ward"]);
  expect(preview.getByRole("button")).toHaveTextContent("All 5 reactions in Play");
});

test("choices made while one is being saved wait, keep only the last of an entry, and go out once", async () => {
  const { user } = await open();
  await openMenu(user);
  const held = deferred<Response>();
  onPatch = () => held.promise as Promise<Response>;
  await user.selectOptions(pick("Intercept on my Play tab"), "Hide");
  await waitFor(() => expect(sent).toHaveLength(1));
  await user.selectOptions(pick("Riposte on my Play tab"), "Show");
  await user.selectOptions(pick("Riposte on my Play tab"), "Hide");
  await user.click(within(menu()).getByRole("button", { name: "Follow player for all" }));
  await user.selectOptions(pick("Shield on my Play tab"), "Hide");
  expect(await names()).toEqual(["Intercept", "Ward", "Ward"]);
  onPatch = save;
  held.resolve(save(sent[0]) as Response);
  const shield = Object.keys((sent[0].playViews![NERIS])!)[0];
  expect(shield).toBe("intercept");
  await waitFor(() => expect(sent).toHaveLength(3));
  expect(sent[1].playViews).toEqual({ [NERIS]: null });
  await waitFor(() => expect(Object.values(entryView() ?? {})).toEqual([false]));
  expect(Object.keys(entryView()!)[0]).toMatch(/^spell:.*:shield$/);
});

test("after a lost answer the menu says it does not know, reads again and sends nothing by itself", async () => {
  const { user } = await open();
  await openMenu(user);
  const lost = deferred<Response>();
  onPatch = () => lost.promise as Promise<Response>;
  await user.selectOptions(pick("Intercept on my Play tab"), "Hide");
  await user.selectOptions(pick("Riposte on my Play tab"), "Show");
  // It was saved, but the answer never came, and neither does the read that follows.
  save(sent[0]);
  onRead = () => HttpResponse.json({ message: "down" }, { status: 503 });
  lost.resolve(HttpResponse.error() as unknown as Response);
  const alert = await within(menu()).findByRole("alert");
  await waitFor(() => expect(alert).toHaveTextContent(/may or may not be saved.*could not be read again/));
  await user.selectOptions(pick("Shield on my Play tab"), "Hide");
  expect(sent).toHaveLength(1);
  onPatch = save;
  onRead = () => json({ preferences: { ...stored } });
  await user.click(within(alert).getByRole("button", { name: "Read again" }));
  await waitFor(() => expect(within(menu()).getByRole("alert")).toHaveTextContent("These are your saved choices now."));
  expect(pick("Intercept on my Play tab")).toHaveValue("hide");
  expect(pick("Riposte on my Play tab")).toHaveValue("player");
  expect(sent).toHaveLength(1);
  await user.selectOptions(pick("Riposte on my Play tab"), "Show");
  await waitFor(() => expect(entryView()).toEqual({ intercept: false, riposte: true }));
  expect(within(menu()).queryByRole("alert")).toBeNull();
});

const session = async () => {
  const { result } = renderHookWithProviders(() => ({ auth: useAuth(), play: usePlayView(NERIS) }), { user: testUser() });
  await waitFor(() => expect(result.current.play?.open).toBe(true));
  return result;
};

test("a session checked again keeps the choices under way and ends on what is saved", async () => {
  const result = await session();
  const held = deferred<void>();
  onPatch = async patch => { await held.promise; return save(patch); };
  const before = result.current.auth.currentUser;
  act(() => { result.current.play!.choose("intercept", false); result.current.play!.choose("riposte", true); });
  await waitFor(() => expect(sent).toHaveLength(1));
  act(() => reportSessionRefused());
  await waitFor(() => expect(result.current.auth.currentUser).not.toBe(before));
  expect(result.current.play).toMatchObject({ saving: true, view: { intercept: false, riposte: true } });
  held.resolve();
  await waitFor(() => expect(result.current.play).toMatchObject({ saving: false, view: { intercept: false, riposte: true } }));
  expect(entryView()).toEqual({ intercept: false, riposte: true });
  expect(sent).toHaveLength(2);
});

test("signing out sends none of the waiting choices, and signing in again starts without them", async () => {
  const result = await session();
  const held = deferred<void>();
  onPatch = async () => { await held.promise; return json({ preferences: {} }); };
  act(() => { result.current.play!.choose("intercept", false); result.current.play!.choose("riposte", true); });
  await waitFor(() => expect(sent).toHaveLength(1));
  server.use(
    http.post("/api/auth/logout", () => json({})),
    http.post("/api/auth/login", () => json({ user: testUser(), session: { token: "next-token", createdAt: "", expiresAt: "2999-01-01T00:00:00.000Z" } })),
  );
  await act(() => result.current.auth.logout());
  expect(result.current.play).toBeUndefined();
  await act(() => result.current.auth.login({ username: "gm", password: "x" }));
  await waitFor(() => expect(result.current.play?.open).toBe(true));
  held.resolve();
  await act(() => new Promise<void>(resolve => { setTimeout(resolve, 50); }));
  expect(result.current.play).toMatchObject({ saving: false, view: {} });
  expect(sent).toHaveLength(1);
});

test("a choice waits until the saved ones are read, and ends the look at every reaction", async () => {
  const held = deferred<Response>();
  server.use(http.get("/api/users/me/preferences", () => held.promise as Promise<Response>, { once: true }));
  const { user } = await open();
  await user.click(screen.getByRole("button", { name: "Customize my actions" }));
  await user.selectOptions(pick("Intercept on my Play tab"), "Hide");
  expect(pick("Intercept on my Play tab")).toHaveValue("player");
  expect(sent).toEqual([]);
  held.resolve(json({ preferences: {} }) as Response);
  await waitFor(() => expect(pick("Intercept on my Play tab")).not.toHaveAttribute("aria-disabled"));
  await user.keyboard("{Escape}");
  await user.click(within(await group()).getByRole("button", { name: "Show all 5 reactions" }));
  expect(await names()).toHaveLength(5);
  await openMenu(user);
  await user.selectOptions(pick("Intercept on my Play tab"), "Hide");
  await waitFor(async () => expect(await names()).toEqual(["Shield", "Ward", "Ward"]));
});

test("a refused choice says so and shows what is saved", async () => {
  const { user } = await open();
  await openMenu(user);
  onPatch = () => HttpResponse.json({ message: "At most 200 Play choices are kept" }, { status: 400 });
  await user.selectOptions(pick("Intercept on my Play tab"), "Hide");
  await waitFor(() => expect(within(menu()).getByRole("alert")).toHaveTextContent(/was not saved: At most 200.*saved choices now/));
  expect(pick("Intercept on my Play tab")).toHaveValue("player");
});

test("the menu reads again when it opens, and a sheet or board change under it leaves the keyboard where it is", async () => {
  const { user, rerender } = await open();
  await openMenu(user);
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: "Customize my actions" })).toHaveFocus();
  // Another tab chose meanwhile.
  stored = { playViews: { [NERIS]: { intercept: false } } };
  await user.click(screen.getByRole("button", { name: "Customize my actions" }));
  await waitFor(() => expect(pick("Intercept on my Play tab")).toHaveValue("hide"));
  const select = pick("Riposte on my Play tab");
  select.focus();
  sheet = reactiveNeris({}, { playChoices: { actions: { ward: false } } });
  sheet = { ...sheet, revisions: { ...sheet.revisions, build: sheet.revisions.build + 1 } };
  act(() => fakeSocket("/encounter").serverEmit("pc-sheet:changed", { reason: "sheet" }));
  await waitFor(() => expect(select).toHaveDisplayValue("Player · Shown"));
  rerender(<ReactionBoard entities={[fighter(1), neris({ currentHp: 2 })]} encounter={SPENT} opened={0} />);
  expect(select).toHaveFocus();
  fireEvent.keyDown(select, { key: "Tab" });
  expect(sent).toEqual([]);
});

test("a character's own feature links to its editor in the Compendium for the GM, and waits while the connection is lost", async () => {
  const { user } = await open();
  await user.click(within(await group()).getByRole("button", { name: "Intercept" }));
  await user.click(await screen.findByRole("button", { name: "Open in Features" }));
  const link = await screen.findByRole("link", { name: /Edit in Compendium/ });
  expect(link).toHaveAttribute("href", `/compendium?entity=${NERIS}&tab=features&feature=intercept`);
  expect(link.parentElement).toHaveTextContent("Neris Voss's sheet apply to everyone who uses this character");
  act(() => fakeSocket("/encounter").serverDisconnect());
  await waitFor(() => expect(screen.getByRole("link", { name: /Edit in Compendium/ })).toHaveAttribute("aria-disabled", "true"));
  expect(screen.getByRole("link", { name: /Edit in Compendium/ })).not.toHaveAttribute("href");
});

test("a GM back from the editor finds the feature they left open, once", async () => {
  const { user, rerender } = await open();
  await user.click(within(await group()).getByRole("button", { name: "Intercept" }));
  await user.click(await screen.findByRole("button", { name: "Open in Features" }));
  await user.click(await screen.findByRole("link", { name: /Edit in Compendium/ }));
  const board = <ReactionBoard entities={[fighter(1), neris()]} opened={0} />;
  const elsewhere = <ReactionBoard entities={[fighter(1)]} opened={0} />;
  rerender(elsewhere);
  expect(screen.queryByRole("link", { name: /Edit in Compendium/ })).toBeNull();
  rerender(board);
  expect(await screen.findByRole("heading", { name: "Intercept" })).toHaveFocus();
  // Looking at another combatant and back later starts from the list again.
  rerender(elsewhere);
  rerender(board);
  expect(await screen.findByRole("tab", { name: "Features", selected: true })).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Intercept" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Edit in Compendium/ })).toBeNull();
});

test("opening the editor in another tab leaves no place to come back to", async () => {
  const { user, rerender } = await open();
  await user.click(within(await group()).getByRole("button", { name: "Intercept" }));
  await user.click(await screen.findByRole("button", { name: "Open in Features" }));
  fireEvent.click(await screen.findByRole("link", { name: /Edit in Compendium/ }), { ctrlKey: true });
  rerender(<ReactionBoard entities={[fighter(1)]} opened={0} />);
  rerender(<ReactionBoard entities={[fighter(1), neris()]} opened={0} />);
  expect(await screen.findByRole("button", { name: "Intercept" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Edit in Compendium/ })).toBeNull();
});

test("a player's sheet offers no way to the editor", async () => {
  const { user } = await open([0]);
  await user.click(screen.getByRole("tab", { name: "Features" }));
  await user.click(await screen.findByRole("button", { name: "Intercept" }));
  await user.click(await screen.findByRole("button", { name: "Open full feature" }));
  expect(await screen.findByRole("heading", { name: "Intercept" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Edit in Compendium/ })).toBeNull();
});
