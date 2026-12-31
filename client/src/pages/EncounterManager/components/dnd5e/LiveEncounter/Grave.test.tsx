import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { HistoryEntry } from "shared/DTO/encounterHistory.js";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { notesRead } from "src/test/msw/prepReads.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { LiveEncounter } from "./LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const encounter = {
  id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01",
} as const;
const profile = (templateId: number, name: string, controllerUserIds: number[] = []): DnD5eEntityDetails => ({
  templateId, name, role: controllerUserIds.length ? "pc" : "creature", controllerUserIds, controllerRevision: 3,
  createdAt: "2026-01-01", source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10,
  speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
});
const [SEREN, OGRE, SECOND, SCOUT, NERIS, TROLL] = [1, 2, 3, 4, 5, 9];
const profiles = [profile(101, "Seren", [2]), profile(102, "Ogre"), profile(103, "Scout"), profile(104, "Neris", [3]), profile(300, "Secret Troll")];

/** Seren acts at 17. Two Ogres of one name wait at 12 and 10, a Scout at 8 and Neris, dead at 0 HP, at 5. */
function fight(): DnD5eEncounterState {
  const member = (instanceId: number, templateId: number, initiative: number, extra = {}) =>
    entity({ instanceId, templateId, initiative, initiativeEntered: true, maxHp: 11, currentHp: 0, ...extra });
  return normalizeDnD5eEncounterState(state(5, {
    id: 7, version: 20, currentTurn: 0, currentRound: 4, initiativeOrder: [SEREN, OGRE, SECOND, SCOUT, NERIS], nextInstanceId: TROLL,
    entityStates: [
      member(SEREN, 101, 17, { displayName: "Seren", currentHp: 11 }),
      member(OGRE, 102, 12, { displayName: "Ogre", copyNumber: 1 }), member(SECOND, 102, 10, { displayName: "Ogre", copyNumber: 2 }),
      member(SCOUT, 103, 8, { displayName: "Scout" }),
      member(NERIS, 104, 5, { displayName: "Neris", deathSaveFailures: 3 }),
    ],
    roster: { version: 1, nextGroupId: 1, lastCopyNumber: {}, groups: [], schedule: { actNext: [], remaining: [`actor:${OGRE}`, `actor:${SECOND}`, `actor:${SCOUT}`, `actor:${NERIS}`] } },
  }));
}

const socket = () => fakeSocket("/encounter");
/** The board as the server has it. */
let live: DnD5eEncounterState;
let reply: (events: DnD5eEncounterEvent[]) => { success: boolean; error?: string; unconfirmed?: true };
let rows: HistoryEntry[];
let newcomer: PromiseWithResolvers<void>;

/** Saves these on the server, and says so to every page unless `quiet`. */
function save(events: DnD5eEncounterEvent[], quiet = false) {
  const version = live.version + 1;
  const applied = events.map(event => event.type === "moveToGrave" && !event.values.burial
    ? { ...event, values: { ...event.values, burial: { version, round: live.currentRound, automatic: false } } } : event);
  live = structuredClone(live);
  for (const event of applied) DnD5eEventProcessor.applyEvent(live, event);
  live.version = version;
  if (!quiet) socket().serverEmit("encounter:operation", { encounterId: 7, operationId: `op-${version}`, version, createdAt: encounter.createdAt, appliedEvents: applied });
}
const others = (...events: DnD5eEncounterEvent[]) => act(() => save(events));
const accept = (events: DnD5eEncounterEvent[]) => { save(events); return { success: true }; };
const refuse = () => ({ success: false, error: "The encounter changed. Review the board and move this combatant again." });
const lost = (saved: boolean) => (events: DnD5eEncounterEvent[]) => {
  if (saved) save(events, true);
  return { success: false, error: "No answer", unconfirmed: true as const };
};

beforeEach(() => {
  live = fight();
  reply = accept;
  rows = [];
  newcomer = Promise.withResolvers();
  installLayoutApis();
  installMatchMedia(1440);
  server.use(
    notesRead,
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      const { entityIds } = await request.json() as { entityIds: number[] };
      if (entityIds.includes(300)) await newcomer.promise;
      return json({ entities: profiles.filter(row => entityIds.includes(row.templateId)) });
    }),
    http.get("/api/dnd5e/encounters/7/history", ({ request }) => {
      const before = Number(new URL(request.url).searchParams.get("beforeVersion") ?? Infinity);
      const page = rows.filter(row => row.version < before).slice(0, 2);
      const more = rows.some(row => row.version < (page.at(-1)?.version ?? 0));
      return json({ encounterId: 7, version: live.version, phase: "running", runId: "fight", entries: page,
        nextCursor: more ? { runId: "fight", beforeVersion: page.at(-1)!.version } : null });
    }),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(live) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", request => reply((request as { requestedEvents: DnD5eEncounterEvent[] }).requestedEvents));
});
afterEach(() => resetFakeSockets());

async function open() {
  renderWithProviders(
    <KeyboardShortcutsProvider><LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm /></KeyboardShortcutsProvider>,
    { route: "/encounter-manager/1/7", campaigns: [testCampaign({ id: 1 })], user: testUser({ id: 1, isGm: true }) },
  );
  await screen.findByRole("button", { name: "Deal damage to Seren" }, { timeout: 4000 });
  return userEvent.setup();
}
const requests = () => socket().emitsOf("encounter:request").map(([request]) => {
  const { baseVersion, requestedEvents } = request as { baseVersion: number; requestedEvents: DnD5eEncounterEvent[] };
  return { baseVersion, ...requestedEvents[0] };
});
const slot = (id: number) => within(document.querySelector<HTMLElement>(`[data-entity-instance-id="${id}"]`)!).getByRole("button", { name: /to the grave$/ });
const asked = () => screen.queryByRole("dialog", { name: /to the Grave\?$/ });
const review = () => within(screen.getByRole("dialog", { name: /^Move .* to the Grave\?$/ }));
const confirm = () => review().getByRole("button", { name: "Move to Grave" });
const lines = () => review().getAllByRole("listitem").map(line => line.textContent);
const tool = () => within(screen.getByRole("region", { name: "Grave" }));
const openTool = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: /in the grave$/ }));
const field = () => tool().getByRole("textbox", { name: "Return at" });
const submit = () => tool().getByRole("button", { name: "Return to initiative" });
async function form(user: ReturnType<typeof userEvent.setup>, name: string, hp?: string) {
  await openTool(user);
  await user.click(tool().getByRole("button", { name: `Restore ${name}` }));
  if (hp !== undefined) {
    await user.clear(field());
    await user.type(field(), hp);
  }
}
const heal = (targetId: number, amount = 4): DnD5eEncounterEvent => ({ type: "heal", values: { targetId, amount, source: { kind: "unknown" } } });
const next: DnD5eEncounterEvent = { type: "nextTurn", values: {} };
const elsewhere: DnD5eEncounterEvent = { type: "setSpend", values: { targetId: SEREN, kind: "reaction", used: true } };
const bury = (targetId: number): DnD5eEncounterEvent => ({ type: "moveToGrave", values: { targetId } });

test("a waiting combatant at 0 HP moves with one press, sent for the board it was judged on", async () => {
  const user = await open();
  slot(OGRE).focus();
  await user.keyboard("{Enter}");
  expect(asked()).toBeNull();
  expect(requests()).toEqual([{ baseVersion: 20, ...bury(OGRE) }]);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Ford" })).toHaveFocus());
});

test("a move that changes more names it by combatant, starts on Cancel and sends nothing until it is confirmed", async () => {
  live.effects = changeEffects(live.effects!, rosterState(live), { type: "apply", source: SECOND, targets: [{ instanceId: SEREN }, { instanceId: OGRE }],
    preset: { name: "Bless", concentration: true } })!;
  others(heal(SECOND));
  const user = await open();
  await user.click(within(document.querySelector<HTMLElement>(`[data-entity-instance-id="${SECOND}"]`)!).getByRole("button", { name: /^More actions/ }));
  await user.click(screen.getByRole("button", { name: "Move to Grave" }));
  expect(screen.getByRole("dialog", { name: "Move Ogre copy 2 to the Grave?" })).toBeVisible();
  expect(lines()).toEqual(["Ogre copy 2 still has 4 HP.", "Bless from Ogre copy 2 ends for Seren, Ogre copy 1."]);
  await waitFor(() => expect(review().getByRole("button", { name: "Cancel" })).toHaveFocus());
  await user.keyboard("{Enter}");
  expect(asked()).toBeNull();
  expect(requests()).toEqual([]);
  await user.click(within(document.querySelector<HTMLElement>(`[data-entity-instance-id="${SECOND}"]`)!).getByRole("button", { name: /^More actions/ }));
  await user.click(screen.getByRole("button", { name: "Move to Grave" }));
  await user.click(confirm());
  expect(requests()).toEqual([{ baseVersion: 21, ...bury(SECOND) }]);
  await waitFor(() => expect(asked()).toBeNull());
});

test.each<[string, number, DnD5eEncounterEvent, RegExp]>([
  ["the turn advanced to it", OGRE, next, /^The turn of Ogre copy 1 ends now\. Ogre copy 2 acts next\.$/],
  ["its HP became positive", OGRE, heal(OGRE), /^Ogre copy 1 still has 4 HP\.$/],
  ["its death saves began again", NERIS, { type: "setDeathSaves", values: { targetId: NERIS, successes: 1, failures: 2 } }, /death saves are not finished: 1 success and 2 failures/],
])("M21-1 · a one-press move refused because %s opens the review on the new board and is not sent again", async (_, id, event, line) => {
  const user = await open();
  reply = () => { save([event]); return refuse(); };
  await user.click(slot(id));
  expect(await screen.findByRole("dialog", { name: /to the Grave\?$/ })).toBeVisible();
  expect(lines()).toEqual([expect.stringMatching(line)]);
  expect(review().getByText("The board changed before the move.")).toBeVisible();
  expect(requests()).toHaveLength(1);
  reply = accept;
  await user.click(confirm());
  expect(requests().at(-1)).toEqual({ baseVersion: 21, ...bury(id) });
});

test("M21-1 · a refusal while the newer board still loads is judged once that board is shown", async () => {
  const user = await open();
  reply = () => { save([next, { type: "addEntity", values: { templateId: 300, name: "Secret Troll", hp: 20 } }]); return refuse(); };
  await user.click(slot(OGRE));
  expect(await screen.findByText(/Ogre copy 1 was not moved\. Reading the board again/)).toBeVisible();
  // The read that follows a refusal comes back with the newcomer still unknown.
  await waitFor(() => expect(socket().emitsOf("encounter:join").length).toBeGreaterThan(1));
  expect(screen.queryByText(/Press Move to Grave again/)).toBeNull();
  expect(asked()).toBeNull();
  await act(async () => newcomer.resolve());
  expect(await screen.findByRole("dialog", { name: "Move Ogre copy 1 to the Grave?" })).toBeVisible();
  expect(lines()).toEqual(["The turn of Ogre copy 1 ends now. Ogre copy 2 acts next."]);
  expect(requests()).toHaveLength(1);
});

test("M21-1 · a refused move that still needs no review says so once and leaves the press to the GM", async () => {
  const user = await open();
  reply = () => { save([elsewhere]); return refuse(); };
  await user.click(slot(OGRE));
  expect(await screen.findByText(/The board changed before the move\. Ogre copy 1 was not moved\. Press Move to Grave again/)).toBeVisible();
  expect(screen.queryByText(/Review the board and move this combatant again/)).toBeNull();
  expect(asked()).toBeNull();
  // A later change of its own says nothing about that answer.
  others(heal(OGRE));
  expect(asked()).toBeNull();
  expect(requests()).toHaveLength(1);
});

test("a move review stays open when the board changes, and takes no confirmation until the current board was reviewed", async () => {
  others(heal(OGRE));
  const user = await open();
  await user.click(within(document.querySelector<HTMLElement>(`[data-entity-instance-id="${OGRE}"]`)!).getByRole("button", { name: /^More actions/ }));
  await user.click(screen.getByRole("button", { name: "Move to Grave" }));
  expect(lines()).toHaveLength(1);
  others(next);
  expect(lines()).toHaveLength(1);
  expect(confirm()).toBeDisabled();
  await user.click(review().getByRole("button", { name: "Review current board" }));
  expect(lines()).toEqual(["Ogre copy 1 still has 4 HP.", "The turn of Ogre copy 1 ends now. Ogre copy 2 acts next."]);
  expect(requests()).toEqual([]);
  await user.click(confirm());
  expect(requests()).toEqual([{ baseVersion: 22, ...bury(OGRE) }]);
});

test("a move without an answer reads the board and tells what it shows, and is never sent again", async () => {
  const user = await open();
  reply = lost(true);
  await user.click(slot(OGRE));
  expect(await screen.findByText("Ogre copy 1 is in the Grave.")).toBeVisible();
  reply = lost(false);
  await user.click(slot(SCOUT));
  expect(await screen.findByText(/The board was read again\. Scout is not in the Grave\./)).toBeVisible();
  expect(requests()).toHaveLength(2);
});

test("while the read after a lost move fails, no other move starts and only the read is repeated", async () => {
  const user = await open();
  reply = lost(true);
  socket().autoAck("encounter:join", () => ({ success: false, error: "Slow" }));
  await user.click(slot(OGRE));
  const again = await screen.findByRole("button", { name: "Read the board again" });
  expect(screen.getByText(/Ogre copy 1 may be in the Grave already/)).toBeVisible();
  await user.click(slot(SCOUT));
  expect(requests()).toHaveLength(1);
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(live) }));
  await user.click(again);
  expect(await screen.findByText("Ogre copy 1 is in the Grave.")).toBeVisible();
  expect(requests()).toHaveLength(1);
});

test("a held Enter and a double-click neither open and confirm, nor send twice", async () => {
  others(heal(OGRE), bury(SCOUT));
  const user = await open();
  const press = slot(NERIS);
  await user.dblClick(press);
  expect(requests()).toEqual([{ baseVersion: 21, ...bury(NERIS) }]);
  // The row that moved up under the pointer.
  fireEvent.click(slot(SECOND), { detail: 2 });
  expect(requests()).toHaveLength(1);
  await user.click(within(document.querySelector<HTMLElement>(`[data-entity-instance-id="${OGRE}"]`)!).getByRole("button", { name: /^More actions/ }));
  await user.click(screen.getByRole("button", { name: "Move to Grave" }));
  expect(fireEvent.keyDown(confirm(), { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(review().getByRole("button", { name: "Cancel" }), { key: "Enter", repeat: true })).toBe(false);
  fireEvent.click(confirm(), { detail: 2 });
  expect(requests()).toHaveLength(1);
  await user.dblClick(confirm());
  expect(requests()).toHaveLength(2);
  await openTool(user);
  await user.dblClick(tool().getByRole("button", { name: "Restore Scout" }));
  expect(field()).toHaveFocus();
  expect(fireEvent.keyDown(field(), { key: "Enter", repeat: true })).toBe(false);
  expect(requests()).toHaveLength(2);
});

test("the Grave shows a stabilized PC despite both death save counts being zero", async () => {
  others({ type: "setDeathSaves", values: { targetId: NERIS, successes: 1, failures: 2 } },
    { type: "stabilize", values: { targetId: NERIS } }, bury(NERIS));
  const user = await open();
  await openTool(user);
  expect(tool().getByRole("button", { name: /Inspect Neris.*Stable/ })).toBeVisible();
});

test("the Grave lists the newest burial first by member, and one without facts last with neither a time nor a link", async () => {
  others(bury(SECOND));
  others({ type: "moveToGrave", values: { targetId: NERIS, burial: { version: 22, round: 4, automatic: true } } });
  delete live.entityStates.find(row => row.instanceId === SECOND)!.burial;
  others(bury(OGRE));
  const user = await open();
  await openTool(user);
  expect(tool().getAllByRole("button", { name: /^Inspect/ }).map(row => row.getAttribute("aria-label"))).toEqual([
    "Inspect Ogre copy 1 · Round 4 · Manual", "Inspect Neris · Round 4 · Automatic · Death saves 0 ✓ 3 ✗", "Inspect Ogre copy 2"]);
  await user.click(tool().getByRole("button", { name: "Restore Ogre copy 2" }));
  expect(tool().queryByRole("button", { name: /View original action/ })).toBeNull();
  await user.click(submit());
  expect(requests()).toEqual([{ baseVersion: 23, type: "restoreFromGrave", values: { targetId: SECOND, hp: 1, expectedVersion: 23 } }]);
  expect(await tool().findByText("Ogre copy 2 returned to initiative at 1 HP.")).toBeVisible();
  // Nobody stood below it, so the one above is next.
  expect(tool().getByRole("button", { name: "Restore Neris" })).toHaveFocus();
});

test("a Restore starts at 1, says what the HP does, and never goes above the maximum", async () => {
  others(heal(SCOUT, 5), bury(SCOUT));
  const user = await open();
  await form(user, "Scout");
  expect(field()).toHaveValue("1");
  expect(field()).toHaveFocus();
  expect(tool().getByText("Returns at initiative 8. Acts this round.")).toBeVisible();
  expect(tool().getByText("HP will drop from 5 to 1.")).toBeVisible();
  await user.click(tool().getByRole("button", { name: "Half" }));
  expect(field()).toHaveValue("6");
  expect(tool().getByText("Returns with 6 HP.")).toBeVisible();
  await user.click(tool().getByRole("button", { name: "0" }));
  expect(tool().getByText("Returns Down at 0 HP.")).toBeVisible();
  for (const [typed, hint] of [["12", "Maximum 11 HP. Change maximum HP separately."], ["1.5", "Enter a whole number from 0 to 11."], ["-1", "Enter a whole number from 0 to 11."]]) {
    await user.clear(field());
    await user.type(field(), `${typed}{Enter}`);
    expect(tool().getByText(hint)).toBeVisible();
    expect(submit()).toBeDisabled();
  }
  expect(requests()).toEqual([]);
  await user.click(tool().getByRole("button", { name: "Full" }));
  await user.keyboard("{Enter}");
  expect(requests()).toMatchObject([{ values: { targetId: SCOUT, hp: 11, expectedVersion: 21 } }]);
  expect(await tool().findByText("Scout returned to initiative at 11 HP.")).toBeVisible();
  await waitFor(() => expect(tool().getByRole("button", { name: "Close Grave" })).toHaveFocus());
});

test.each<[string, DnD5eEncounterEvent[], string | RegExp]>([
  ["a player's hit elsewhere", [{ type: "damage", values: { targetId: SEREN, amount: 3, source: { kind: "unknown" } } }], "Returns at initiative 8. Acts this round."],
  ["a move in the GM's other tab", [bury(OGRE)], "Returns at initiative 8. Acts this round."],
  ["turns past its score", [next, next, next], "Returns at initiative 8. Acts next round."],
  ["a lower maximum", [{ type: "setHp", values: { targetId: SCOUT, hp: 5 } }], "Maximum 5 HP. Change maximum HP separately."],
])("an open Restore keeps the typed HP through %s, and waits for a look at the current board", async (_, events, shown) => {
  others(bury(SCOUT));
  const user = await open();
  await form(user, "Scout", "7");
  others(...events);
  expect(field()).toHaveValue("7");
  expect(submit()).toBeDisabled();
  await user.type(field(), "{Enter}");
  fireEvent.submit(field().closest("form")!);
  expect(requests()).toEqual([]);
  await user.click(tool().getByRole("button", { name: "Use current board" }));
  expect(field()).toHaveValue("7");
  expect(tool().getByText(shown)).toBeVisible();
  await user.clear(field());
  await user.type(field(), "4{Enter}");
  expect(requests()).toMatchObject([{ values: { targetId: SCOUT, hp: 4, expectedVersion: live.version - 1 } }]);
});

test("a Restore without an answer keeps the HP, reads the board, and is never sent again by itself", async () => {
  others(bury(SCOUT), bury(OGRE));
  const user = await open();
  await form(user, "Scout", "7");
  reply = lost(false);
  await user.click(submit());
  expect(await tool().findByText(/No answer came, and Scout is still in the Grave/)).toBeVisible();
  expect(field()).toHaveValue("7");
  expect(submit()).toBeDisabled();
  expect(requests()).toHaveLength(1);
  await user.click(tool().getByRole("button", { name: "Use current board" }));
  reply = lost(true);
  await user.click(submit());
  expect(await tool().findByText("Scout is in initiative again, at 7 HP.")).toBeVisible();
  expect(requests()).toHaveLength(2);
});

test("closing a Restore without an answer does not forget it: until the board is read, it opens as it was", async () => {
  others(bury(SCOUT), bury(OGRE));
  const user = await open();
  await form(user, "Scout", "7");
  reply = lost(true);
  socket().autoAck("encounter:join", () => ({ success: false, error: "Slow" }));
  await user.click(submit());
  expect(await tool().findByRole("button", { name: "Read the board again" })).toBeVisible();
  await user.click(tool().getByRole("button", { name: "Restore Scout" }));
  await user.click(tool().getByRole("button", { name: "Restore Scout" }));
  expect(field()).toHaveValue("7");
  expect(submit()).toBeDisabled();
  await user.click(tool().getByRole("button", { name: "Restore Ogre copy 1" }));
  expect(field()).toHaveValue("1");
  await user.click(tool().getByRole("button", { name: "Restore Scout" }));
  expect(submit()).toBeDisabled();
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(live) }));
  await user.click(tool().getByRole("button", { name: "Read the board again" }));
  await waitFor(() => expect(tool().queryByRole("button", { name: "Restore Scout" })).toBeNull());
  expect(requests()).toHaveLength(1);
});

test("a late answer leaves the keyboard where the GM went, and a refused press gives it back to the amount", async () => {
  others(bury(SCOUT), bury(OGRE));
  const user = await open();
  await form(user, "Scout", "7");
  socket().holdAcks("encounter:request");
  await user.click(submit());
  const elsewhere = screen.getByRole("button", { name: /^Activity/ });
  act(() => elsewhere.focus());
  act(() => {
    save([{ type: "restoreFromGrave", values: { targetId: SCOUT, hp: 7 } }]);
    socket().ack("encounter:request", { success: true });
  });
  await waitFor(() => expect(tool().queryByRole("button", { name: "Restore Scout" })).toBeNull());
  expect(elsewhere).toHaveFocus();

  socket().autoAck("encounter:request", refuse);
  await user.click(tool().getByRole("button", { name: "Restore Ogre copy 1" }));
  await user.click(submit());
  expect(await tool().findByText(/Nothing was restored/)).toBeVisible();
  await waitFor(() => expect(field()).toHaveFocus());
  await user.keyboard("{Escape}");
  expect(tool().getByRole("button", { name: "Restore Ogre copy 1" })).toHaveFocus();
});

test("the second press of a double-click on Restore does nothing where another control came under the pointer", async () => {
  others(bury(SCOUT));
  const user = await open();
  await openTool(user);
  await user.click(tool().getByRole("button", { name: "Restore Scout" }));
  fireEvent.click(submit(), { detail: 2 });
  fireEvent.click(tool().getByRole("button", { name: "Full" }), { detail: 2 });
  expect(field()).toHaveValue("1");
  expect(field()).toHaveFocus();
  expect(requests()).toEqual([]);
  await user.click(submit());
  expect(requests()).toHaveLength(1);
});

test("a review and a Restore form stay open while the board is held, send nothing, and are judged on the new board", async () => {
  others(heal(OGRE), bury(SCOUT));
  const user = await open();
  await form(user, "Scout", "7");
  others({ type: "addEntity", values: { templateId: 300, name: "Secret Troll", hp: 20 } });
  await waitFor(() => expect(submit()).toBeDisabled());
  expect(tool().queryByRole("button", { name: "Use current board" })).toBeNull();
  await user.type(field(), "{Enter}");
  expect(requests()).toEqual([]);
  await act(async () => newcomer.resolve());
  await user.click(await tool().findByRole("button", { name: "Use current board" }));
  expect(field()).toHaveValue("7");
  await waitFor(() => expect(submit()).toBeEnabled());
  await user.keyboard("{Escape}{Escape}");

  newcomer = Promise.withResolvers();
  profiles.push(profile(301, "Secret Wisp"));
  server.use(http.post("/api/dnd5e/entities/batch", async ({ request }) => {
    const { entityIds } = await request.json() as { entityIds: number[] };
    await newcomer.promise;
    return json({ entities: profiles.filter(row => entityIds.includes(row.templateId)) });
  }));
  await user.click(within(document.querySelector<HTMLElement>(`[data-entity-instance-id="${OGRE}"]`)!).getByRole("button", { name: /^More actions/ }));
  await user.click(screen.getByRole("button", { name: "Move to Grave" }));
  others({ type: "addEntity", values: { templateId: 301, name: "Secret Wisp", hp: 20 } });
  expect(await review().findByText("The board is updating. Nothing is sent meanwhile.")).toBeVisible();
  expect(confirm()).toBeDisabled();
  await act(async () => newcomer.resolve());
  await user.click(await review().findByRole("button", { name: "Review current board" }));
  await user.click(confirm());
  expect(requests()).toEqual([{ baseVersion: 23, ...bury(OGRE) }]);
});

test("the original action is found on an older page of Activity, and the way back keeps the typed HP", async () => {
  const row = (version: number, summary: string): HistoryEntry => ({ operationId: `op-${version}`, version, round: 4, createdAt: "", actorUserId: 1, source: "gm",
    summary, affected: [], results: [], isEffective: true, correction: null, reversal: null });
  others({ type: "moveToGrave", values: { targetId: SCOUT, burial: { version: 21, round: 4, automatic: true } } });
  others(elsewhere, bury(OGRE));
  others(next);
  others(next);
  rows = [row(24, "Turn advanced"), row(23, "Turn advanced"), row(22, "Reaction"), row(21, "Damage 9"), row(20, "Damage 2")];
  const user = await open();
  await form(user, "Scout", "7");
  await user.click(tool().getByRole("button", { name: /View original action/ }));
  const activity = within(screen.getByRole("region", { name: "Activity" }));
  await waitFor(() => expect(activity.getByText("Damage 9").closest("[tabindex]")).toHaveFocus());
  await user.click(activity.getByRole("button", { name: "Back to Grave" }));
  expect(field()).toHaveValue("7");
  await waitFor(() => expect(tool().getByRole("button", { name: /View original action/ })).toHaveFocus());
  expect(requests()).toEqual([]);
});
