import { fightId, previewHandler } from "../Shared/damagePreviewFixture.js";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { turnLabel } from "src/test/turnLabel.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { notesRead } from "src/test/msw/prepReads.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { ENCOUNTER_KEYS } from "../../../api/dnd5e/encounters/query/keys.js";
import { LiveEncounter } from "./LiveEncounterView.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const campaign = testCampaign({ id: 1 });
const encounter = {
  id: 7, campaignId: 1, name: "Ford", system: "dnd5e", status: "active",
  description: "", location: "", difficulty: "", createdAt: "2026-11-01",
} as const;
const scout: DnD5eEntityDetails = {
  templateId: 100, name: "Scout", role: "creature", controllerUserIds: [2], controllerRevision: 3,
  createdAt: "2026-01-01", source: "homebrew", imported: false, locallyEdited: false, ac: 15, hp: 10,
  speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
};
const seren = { ...scout, name: "Seren", templateId: 101, controllerUserIds: [] };
const copy = (id: number) => entity({
  instanceId: id, copyNumber: id, displayName: `Scout ${id}`, displayNameSource: "automatic",
  privateLabel: `Lookout ${id}`, inReserve: id === 5,
});
const fight = () => state(9, {
  id: 7, currentTurn: 1, turnGeneration: 10, initiativeOrder: [0, 4, 7, 8],
  entityStates: [
    entity({ instanceId: 0, templateId: 101 }), copy(4), copy(5), copy(7), copy(8),
  ],
  roster: {
    version: 1, nextGroupId: 2, lastCopyNumber: { 100: 8, 101: 1 },
    groups: [{ id: 1, memberIds: [4, 7, 8], name: "Scouts", initiative: 20, initiativeEntered: true, rollerId: 7 }],
    schedule: { actNext: [], remaining: [] },
  },
});
const socket = () => fakeSocket("/encounter");
const request = () => socket().emitsOf("encounter:request").at(-1)?.[0];
function deliver(version: number, event: DnD5eEncounterEvent) {
  act(() => socket().serverEmit("encounter:operation", {
    encounterId: 7, operationId: `op-${version}`, version, createdAt: encounter.createdAt, appliedEvents: [event],
  }));
}
afterEach(() => resetFakeSockets());

function board(snapshot = fight(), isGm = true, width = 1440, userId = isGm ? 1 : 2) {
  installLayoutApis();
  installMatchMedia(width);
  server.use(
    previewHandler(() => snapshot.version),
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [{ ...encounter, id: snapshot.id }] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout, seren] })),
    http.get(`/api/dnd5e/encounters/${snapshot.id}/history`, () => json({
      encounterId: snapshot.id, version: snapshot.version, phase: "running", runId: fightId, entries: [], nextCursor: null,
    })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  const { queryClient, unmount } = renderWithProviders(
    <KeyboardShortcutsProvider>
      <LiveEncounter system="dnd5e" campaignId={1} encounterId={snapshot.id} isGm={isGm}
        playerBoard={isGm ? undefined : { details: encounter }} />
    </KeyboardShortcutsProvider>,
    { route: isGm ? `/encounter-manager/1/${snapshot.id}` : "/encounter-manager/1", campaigns: [campaign],
      user: testUser({ id: userId, isGm }) },
  );
  return { user: userEvent.setup(), queryClient, unmount };
}

const inspector = () => within(screen.getByRole("complementary", { name: "Stat block" }));
const acting = () => screen.getByRole("button", { name: /Acting as:/ });

test("the GM pins #4, credits #8 against #7 and advances one whole slot with the latest grant", async () => {
  const { user, queryClient } = board();
  await screen.findByText("Next: Seren");
  expect(screen.getByText("Current turn: Scouts")).toBeVisible();
  expect(acting()).toHaveTextContent("Scouts (group)");
  await user.keyboard("j");
  expect(inspector().getByText("Lookout 7")).toBeVisible();
  await user.keyboard("k");
  expect(inspector().getByText("Lookout 4")).toBeVisible();
  await user.keyboard("p");
  await user.click(screen.getByRole("button", { name: "Tiles" }));
  await user.click(screen.getByRole("button", { name: /^Copy 7 · Lookout 7/ }));
  expect(inspector().getByText("Lookout 7")).toBeVisible();
  const reference = inspector().getByRole("button", { name: "Pinned · Lookout 4" });
  reference.focus();
  await user.keyboard("{Enter}");
  expect(reference).toHaveAttribute("aria-pressed", "true");
  await user.keyboard("j");
  expect(inspector().getByText("Lookout 7")).toBeVisible();
  expect(reference).toHaveFocus();
  const hit = () => screen.getByRole("button", { name: /^Damage copy 7 · Lookout 7/ });
  await user.click(hit());
  await user.keyboard("5");
  await waitFor(() => expect(screen.getByRole("button", { name: /^Apply damage/ })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: /^Apply damage/ }));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "reviewDamage", values: {
    recipients: [{ recipient: { instanceId: 7 } }], expression: "5", actionSource: { kind: "group", groupId: 1 },
  } }] });
  await user.click(acting());
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Lookout 8" }));
  await user.click(hit());
  await user.keyboard("3");
  await waitFor(() => expect(screen.getByRole("button", { name: /^Apply damage/ })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: /^Apply damage/ }));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "reviewDamage", values: {
    recipients: [{ recipient: { instanceId: 7 } }], expression: "3", actionSource: { kind: "combatant", instanceId: 8 },
  } }] });
  act(() => queryClient.setQueriesData({ queryKey: ENCOUNTER_KEYS.entityTemplates(7) },
    { 100: { ...scout, controllerRevision: 5 }, 101: seren }));
  await user.keyboard("t");
  expect(request()).toMatchObject({ requestedEvents: [{ type: "advanceTurn", values: {
    token: { runId: fightId, slotId: "group:1", turnGeneration: 10 },
    controllers: Array(3).fill({ controllerRevision: 5, controllerUserIds: [2] }),
  } }] });
  deliver(1, { type: "nextTurn", values: {} });
  await screen.findByText("Current turn: Seren");
  expect(acting()).toHaveTextContent("Seren (Turn)");
  expect(inspector().getByText("Lookout 4")).toBeVisible();
  expect(screen.getByText("Next: Scouts")).toBeVisible();
});

test.each([1440, 390])("a player at %ipx follows the visible members and an anonymous successor", async width => {
  const snapshot = fight();
  snapshot.entityStates[0].hidden = true;
  snapshot.entityStates[1].hidden = true;
  const { user } = board(snapshot, false, width);
  await screen.findByText(turnLabel("Your turn", "Scout ×2"));
  await user.click(screen.getByText(turnLabel("Your turn", "Scout ×2")));
  const members = within(await screen.findByRole("dialog", { name: "Current turn" }));
  expect(members.getAllByRole("button").map(button => button.textContent)).toEqual(["Scout 1", "Scout 2"]);
  await user.click(members.getByRole("button", { name: "Scout 2" }));
  expect(screen.getByRole("button", { name: "Follow turn" })).toBeVisible();
  expect(screen.getByText(turnLabel("Up next", "Hidden combatant"))).toBeVisible();
  expect(screen.queryByText(/Seren|Lookout|Scouts|Scout [4578]/)).toBeNull();
  expect(screen.queryByRole("button", { name: "End shared turn" })).toBeNull();
  expect(screen.getByRole("button", { name: /Scout 1/, pressed: true })).toBeVisible();
  // Both visible members act together, so a heal starts without a source and nobody is guessed.
  expect(screen.queryByRole("button", { name: /Acting as:/ })).toBeNull();
  const scout1 = screen.getByRole("button", { name: /Scout 1/, pressed: true });
  await user.click(scout1);
  await user.click(await screen.findByRole("button", { name: "Heal" }));
  await user.keyboard("5");
  expect(screen.getByRole("button", { name: "Add source" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Apply" }));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "heal", values: {
    targetId: 7, amount: 5, source: { kind: "unknown" },
  } }] });
  deliver(1, { type: "nextTurn", values: {} });
  await screen.findByText(turnLabel("Current turn", "Hidden combatant"));
  expect(screen.getByText(turnLabel("You're next", "Scout ×2"))).toBeVisible();
  deliver(2, { type: "setHidden", values: { targetId: 7, hidden: true } });
  await screen.findByText(turnLabel("You're next", "Scout"));
  expect(screen.queryByText(/Scout \d/)).toBeNull();
  deliver(3, { type: "setHidden", values: { targetId: 8, hidden: true } });
  await screen.findByText(turnLabel("Up next", "Hidden combatant"));
  expect(screen.queryByText(/Scout|Lookout/)).toBeNull();
});

test.each([
  ["a copy with a name of its own", { displayName: "Crate", displayNameSource: "explicit" }, "Scout 1 + 2"],
  // Told apart, it would show that this one is no Scout.
  ["another creature passing for a copy", { displayName: "Scout 3", displayNameSource: "explicit", templateId: 101 }, "Scout ×3"],
] as const)("a player reads a shared turn by the names on its rows: %s", async (_, last, label) => {
  const snapshot = fight();
  Object.assign(snapshot.entityStates[4], last);
  const { user } = board(snapshot, false);
  await user.click(await screen.findByText(turnLabel("Your turn", label)));
  const members = within(await screen.findByRole("dialog", { name: "Current turn" }));
  expect(members.getAllByRole("button").map(button => button.textContent)).toEqual(["Scout 1", "Scout 2", last.displayName]);
});

test("the desktop player loses and regains the whole grant independently of source and pin", async () => {
  const { user, queryClient } = board(fight(), false);
  const button = () => screen.queryByRole("button", { name: "End shared turn" });
  await waitFor(() => expect(button()).toBeEnabled());
  await user.keyboard("jp");
  expect(inspector().getByText("Scout 2")).toBeVisible();
  expect(inspector().queryByRole("navigation", { name: "Inspector references" })).toBeNull();
  expect(inspector().getByRole("button", { name: /^Unpin entity:/ })).toBeVisible();
  function control(controllerUserIds: number[], controllerRevision: number) {
    act(() => queryClient.setQueriesData({ queryKey: ENCOUNTER_KEYS.entityTemplates(7) },
      { 100: { ...scout, controllerRevision, controllerUserIds }, 101: seren }));
  }
  control([2, 3], 4);
  await waitFor(() => expect(button()).toBeNull());
  control([2], 5);
  await user.click(await screen.findByRole("button", { name: "End shared turn" }));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "advanceTurn", values: {
    token: { runId: fightId, slotId: "group:1", turnGeneration: 10 },
    controllers: Array(3).fill({ controllerRevision: 5, controllerUserIds: [2] }),
  } }] });
});

test("parking clears a pin and source through rejoin, while the grave retains inspection", async () => {
  const snapshot = fight();
  const { user } = board(snapshot);
  await screen.findByText("Current turn: Scouts");
  await user.keyboard("p");
  await user.click(acting());
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Lookout 4" }));
  deliver(1, { type: "rosterChange", values: { type: "park", memberIds: [4] } });
  await waitFor(() => expect(inspector().getByText("Lookout 7")).toBeVisible());
  expect(inspector().getByRole("button", { name: /Pin entity:/ })).toBeVisible();
  expect(acting()).toHaveTextContent("Scouts (group)");
  await user.click(acting());
  expect(within(screen.getByRole("dialog")).queryByText(/Lookout [45]/)).toBeNull();
  await user.keyboard("{Escape}");
  // Rejoin after the GM undid the park, with the same members and a fresh generation.
  snapshot.version = 2;
  snapshot.turnGeneration = 12;
  act(() => socket().serverDisconnect());
  act(() => socket().serverConnect());
  await waitFor(() => expect(inspector().getByText("Lookout 4")).toBeVisible());
  expect(inspector().getByRole("button", { name: /Pin entity:/ })).toBeVisible();
  expect(acting()).toHaveTextContent("Scouts (group)");
  await user.keyboard("jp");
  expect(inspector().getByText("Lookout 7")).toBeVisible();
  deliver(3, { type: "moveToGrave", values: { targetId: 7 } });
  await waitFor(() => expect(screen.getByText(/Lookout 7 moved to the grave/)).toBeInTheDocument());
  expect(inspector().getByText("Lookout 7")).toBeVisible();
  expect(inspector().getByRole("button", { name: /Unpin entity:/ })).toBeVisible();
  await user.click(acting());
  expect(within(screen.getByRole("dialog")).queryByText("Lookout 7")).toBeNull();
});

test("an Act next insert takes the last slot before round rollover", async () => {
  const snapshot = fight();
  snapshot.entityStates.push(entity({ instanceId: 9, templateId: 101, displayName: "Reinforcement" }));
  snapshot.initiativeOrder.unshift(9);
  snapshot.currentTurn++;
  snapshot.roster!.schedule.actNext = ["actor:9"];
  board(snapshot);
  await screen.findByText("Next: Reinforcement");
  deliver(1, { type: "nextTurn", values: {} });
  await screen.findByText("Current turn: Reinforcement");
  expect(screen.getByText("Round 1")).toBeVisible();
  expect(screen.getByText("Next: Reinforcement")).toBeVisible();
  deliver(2, { type: "nextTurn", values: {} });
  await screen.findByText("Round 2");
  expect(screen.getByText("Next: Seren")).toBeVisible();
});

test.each(["dock", "shortcut"])("the %s rejects a turn rendered before an insertion and waits for a fresh advance", async input => {
  const snapshot = fight();
  const { user, queryClient } = board(snapshot);
  const next = () => screen.getByRole("button", { name: /Next Turn/ });
  await screen.findByText("Next: Seren");
  await waitFor(() => expect(next()).toBeEnabled());
  const joins = socket().emitsOf("encounter:join").length;
  act(() => {
    // The socket updates the cache synchronously, before React renders the new successor.
    deliver(1, { type: "rosterChange", values: { type: "deploy", memberIds: [5], hidden: false, timing: "actNext" } });
    const cached = queryClient.getQueryData<{ encounterState: typeof snapshot }>(ENCOUNTER_KEYS.state(7))!;
    expect(cached.encounterState.version).toBe(1);
    Object.assign(snapshot, structuredClone(cached.encounterState));
    expect(screen.getByText("Next: Seren")).toBeVisible();
    if (input === "dock") fireEvent.click(next());
    else fireEvent.keyDown(document.body, { key: "t", code: "KeyT" });
  });
  expect(request()).toBeUndefined();
  await waitFor(() => expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1));
  await screen.findByText(/Next: Lookout 5/);
  await waitFor(() => expect(next()).toBeEnabled());
  expect(request()).toBeUndefined();
  if (input === "dock") await user.click(next());
  else await user.keyboard("t");
  expect(request()).toMatchObject({ baseVersion: 1, requestedEvents: [{ type: "advanceTurn", values: {
    token: { runId: fightId, slotId: "group:1", turnGeneration: 10 },
  } }] });
  deliver(2, { type: "nextTurn", values: {} });
  await screen.findByText(/Current turn: Lookout 5/);
  expect(socket().emitsOf("encounter:request")).toHaveLength(1);
});

test.each([403, 500])("a player can end their turn after a failed activity refresh (%i) only while they still have access", async status => {
  const { user } = board(fight(), false);
  const end = () => screen.queryByRole("button", { name: "End shared turn" });
  await waitFor(() => expect(end()).toBeEnabled());
  let reads = 0;
  server.use(http.get("/api/dnd5e/encounters/7/history", () => {
    reads++;
    return apiError(status, "Unavailable");
  }));
  deliver(1, { type: "damage", values: { targetId: 0, amount: 1 } });
  await waitFor(() => expect(reads).toBe(1));
  if (status === 403) {
    await screen.findByRole("button", { name: "Retry loading turn" });
    return;
  }
  await user.click(end()!);
  expect(request()).toMatchObject({ baseVersion: 1, requestedEvents: [{ type: "advanceTurn", values: {
    token: { runId: fightId, slotId: "group:1", turnGeneration: 10 },
  } }] });
}, 10_000);

test("a failed first read is not repeated on its own, and Retry loading turn brings the turn button", async () => {
  const { user } = board(fight(), false);
  let reads = 0;
  server.use(http.get("/api/dnd5e/encounters/7/history", () => {
    reads++;
    return apiError(500, "Unavailable");
  }, { once: true }));
  await user.click(await screen.findByRole("button", { name: "Retry loading turn" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "End shared turn" })).toBeEnabled());
  expect(reads).toBe(1);
});

const hitRow = (summary: string, version: number, name: string) => ({
  operationId: summary, version, round: 1, createdAt: encounter.createdAt, actorUserId: 1, source: "gm", summary,
  affected: [{ instanceId: 0, name }], isEffective: true, results: [], reversal: null, correction: null,
});

test.each([1440, 390])("a join left behind by a dropped connection and a lost end of turn both leave End shared turn usable at %ipx", async width => {
  const snapshot = fight();
  const { user } = board(snapshot, false, width);
  const end = () => screen.queryByRole("button", { name: "End shared turn" });
  await waitFor(() => expect(end()).toBeEnabled());
  const templates = Promise.withResolvers<void>();
  let reads = 0;
  server.use(http.post("/api/dnd5e/entities/batch", async () => {
    reads++;
    await templates.promise;
    return json({ entities: [scout, seren, { ...seren, templateId: 102 }] });
  }));
  // A combatant added meanwhile keeps the first join waiting for its template.
  snapshot.entityStates.push(entity({ instanceId: 9, templateId: 102, inReserve: true }));
  act(() => { socket().serverDisconnect(); socket().serverConnect(); });
  await waitFor(() => expect(reads).toBe(1));
  act(() => socket().serverDisconnect());
  await act(async () => templates.resolve());
  await user.keyboard("t");
  expect(socket().emitsOf("encounter:request")).toHaveLength(0);
  act(() => socket().serverConnect());
  await waitFor(() => expect(end()).toBeEnabled());

  // After a lost answer the board rejoins. End shared turn retries the same advance.
  socket().autoAck("encounter:request", () => undefined);
  await user.click(end()!);
  await screen.findByText(/^The server did not answer/);
  await waitFor(() => expect(end()).toBeEnabled());
  await user.click(end()!);
  const [first, second] = socket().emitsOf("encounter:request") as { requestId: string; requestedEvents: unknown[] }[][];
  expect(second[0]).toMatchObject({ requestId: first[0].requestId, requestedEvents: first[0].requestedEvents });
});

test.each([true, false])("a reconnect over a Reset and Start shows no activity of the old fight while the new page loads (GM %s)", async isGm => {
  const snapshot = fight();
  const { user } = board(snapshot, isGm);
  const held = Promise.withResolvers<void>();
  let reads = 0;
  const page = { encounterId: 7, version: 0, phase: "running", nextCursor: null };
  let fresh = false;
  server.use(http.get("/api/dnd5e/encounters/7/history", async () => {
    reads++;
    if (!fresh) return json({ ...page, runId: fightId, entries: [hitRow("Old hit", 0, "Seren")] });
    await held.promise;
    return json({ ...page, version: 6, runId: "second", entries: [] });
  }));
  await user.click(await screen.findByRole("button", { name: /^Activity/ }));
  await screen.findByText(/Old hit/);
  const before = reads;
  fresh = true;
  Object.assign(snapshot, { version: 6, currentRound: 1, turnGeneration: 1 });
  act(() => { socket().serverDisconnect(); socket().serverConnect(); });
  await waitFor(() => expect(reads).toBeGreaterThan(before));
  await screen.findByText("Loading activity…");
  expect(document.body).not.toHaveTextContent(/Old hit/);
  held.resolve();
  // A player's Activity belongs to the fight it was opened in.
  if (!isGm) await user.click(await screen.findByRole("button", { name: "Activity" }));
  expect(await screen.findByText(/^No activity yet/)).toBeVisible();
});

test("a live Reset and Start drop the old fight's activity for the GM before the new page loads", async () => {
  const { user } = board();
  const held = Promise.withResolvers<void>();
  let fresh = false;
  server.use(http.get("/api/dnd5e/encounters/7/history", async () => {
    if (fresh) await held.promise;
    return json({ encounterId: 7, version: 0, phase: "running", nextCursor: null, runId: fightId, entries: [hitRow("Old hit", 0, "Seren")] });
  }));
  await user.click(await screen.findByRole("button", { name: /^Activity/ }));
  await screen.findByText(/Old hit/);
  fresh = true;
  deliver(1, { type: "resetEncounter", values: {} });
  deliver(2, { type: "startCombat", values: {} });
  await screen.findByText("Loading activity…");
  expect(document.body).not.toHaveTextContent(/Old hit/);
  held.resolve();
});

test("hiding a combatant takes the rows naming it from a player while the next page loads", async () => {
  const { user } = board(fight(), false);
  const held = Promise.withResolvers<void>();
  let hidden = false;
  server.use(http.get("/api/dnd5e/encounters/7/history", async () => {
    if (hidden) await held.promise;
    return json({ encounterId: 7, version: hidden ? 1 : 0, phase: "running", runId: fightId, nextCursor: null,
      entries: hidden ? [] : [hitRow("Struck", 0, "Seren")] });
  }));
  await user.click(await screen.findByRole("button", { name: /^Activity/ }));
  await screen.findByText(/Struck/);
  hidden = true;
  deliver(1, { type: "setHidden", values: { targetId: 0, hidden: true } });
  await screen.findByText(turnLabel("Up next", "Hidden combatant"));
  expect(document.body).not.toHaveTextContent(/Seren/);
  held.resolve();
});

test("the GM starts at 63 percent and can move the divider with the keyboard", async () => {
  // Give both panels a measurable width, with DOM order resolving their positions in jsdom.
  using width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get");
  width.mockReturnValue(674);
  const { user } = board();
  await screen.findByText("Next: Seren");
  const divider = screen.getByRole("separator");
  expect(divider).toHaveAttribute("aria-valuenow", "63");
  divider.focus();
  await user.keyboard("{ArrowRight}");
  expect(Number(divider.getAttribute("aria-valuenow"))).toBeGreaterThan(63);
});

test("returning from a short card restores the long card's last scroll before layout clamped it", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  const reader = inspector().getByRole("region", { name: "Combatant reader" });
  // jsdom has no layout. Only the long card can report a nonzero position.
  let offset = 0;
  Object.defineProperty(reader, "scrollTop", {
    configurable: true,
    get: () => reader.textContent?.includes("Lookout 4") ? offset : 0,
    set: (value: number) => { offset = value; },
  });
  reader.scrollTop = 400;
  fireEvent.scroll(reader);
  await user.keyboard("j");
  expect(within(reader).getByText("Lookout 7")).toBeVisible();
  expect(reader.scrollTop).toBe(0);
  fireEvent.scroll(reader);
  await user.keyboard("k");
  expect(reader.scrollTop).toBe(400);
});

test("burial keeps a reference while removal and parking retire only the affected copies", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  await user.keyboard("pjpjp");
  const pinNames = () => inspector().getAllByRole("button", { name: /^Pinned ·/ }).map(button => button.textContent);
  expect(pinNames()).toEqual(["Pinned · Lookout 4", "Pinned · Lookout 7", "Pinned · Lookout 8"]);
  deliver(1, { type: "moveToGrave", values: { targetId: 8 } });
  await screen.findByText(/Lookout 8 moved to the grave/);
  expect(inspector().getByRole("button", { name: "Pinned · Lookout 8", pressed: true })).toBeVisible();
  deliver(2, { type: "removeEntity", values: { instanceId: 7 } });
  await waitFor(() => expect(pinNames()).toEqual(["Pinned · Lookout 4", "Pinned · Lookout 8"]));
  deliver(3, { type: "rosterChange", values: { type: "park", memberIds: [4] } });
  await waitFor(() => expect(pinNames()).toEqual(["Pinned · Lookout 8"]));
  expect(inspector().getByText("Lookout 8")).toBeVisible();
});

test("1589 · advance ends a peek and selection, preserving the chosen copy, reading position and action source", async () => {
  const { user } = board();
  await screen.findByText("Next: Seren");
  const reader = inspector().getByRole("region", { name: "Combatant reader" });
  await user.keyboard("p");
  reader.scrollTop = 137;
  fireEvent.scroll(reader);
  await user.keyboard("jp");
  expect(reader.scrollTop).toBe(0);
  const first = inspector().getByRole("button", { name: "Pinned · Lookout 4" });
  fireEvent.keyDown(window, { key: "[" });
  expect(first).toHaveAttribute("aria-pressed", "true");
  expect(reader.scrollTop).toBe(137);
  await user.keyboard("k");
  expect(inspector().getByText("Seren")).toBeVisible();
  await user.click(screen.getByLabelText("Select group Scouts"));
  await user.keyboard("h5");
  deliver(1, { type: "nextTurn", values: {} });
  await screen.findByText("Current turn: Seren");
  expect(first).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByLabelText("Target amount")).toHaveValue("5");
  expect(screen.getByText(/Turn moved from Scouts to Seren/)).toHaveTextContent(/Keeping Scouts/);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("group", { name: "Board selection" })).toBeNull();
  await user.click(inspector().getByLabelText("Unpin Lookout 7"));
  await user.click(inspector().getByLabelText("Unpin Lookout 4"));
  expect(inspector().queryByRole("navigation")).toBeNull();
  expect(inspector().getByText("Seren")).toBeVisible();
});

test("pins reopen only for the same GM and encounter, while Focus requires a fresh choice", async () => {
  const first = board();
  await screen.findByText("Next: Seren");
  await first.user.keyboard("pjp");
  await first.user.click(screen.getByRole("button", { name: "Focus" }));
  expect(screen.getByRole("button", { name: "Exit focus", pressed: true })).toBeVisible();
  first.unmount();
  for (const [id, userId] of [[8, 1], [7, 3], [7, 1]]) {
    resetFakeSockets();
    const visit = board({ ...fight(), id }, true, 1440, userId);
    await screen.findByText("Next: Seren");
    expect(screen.getByRole("button", { name: "Focus", pressed: false })).toBeVisible();
    expect(inspector().queryAllByRole("button", { name: /^Pinned ·/ })).toHaveLength(id === 7 && userId === 1 ? 2 : 0);
    visit.unmount();
  }
});

test("one tool switches over two drafts and consumes dismissal without saving notes or clearing work", async () => {
  server.use(notesRead);
  const snapshot = fight();
  for (let id = 9; id < 20; id++) snapshot.entityStates.push({ ...copy(id), inReserve: true });
  snapshot.nextInstanceId = 20;
  const { user } = board(snapshot);
  await screen.findByText("Next: Seren");
  await user.click(screen.getByLabelText("Select group Scouts"));
  await user.keyboard("h5");
  await user.click(screen.getByRole("button", { name: "Set aside" }));
  await user.click(screen.getByRole("button", { name: "Damage" }));
  await user.keyboard("6");
  const tools = within(screen.getByRole("region", { name: "Encounter console" }));
  const notes = tools.getByRole("button", { name: "Notes" });
  expect(tools.getByText("Draft · damage")).toBeVisible();
  expect(tools.getByText("Held · heal")).toBeVisible();
  await user.click(notes);
  await user.type(await tools.findByLabelText("Private GM notes"), "Watch the bridge");
  const reserves = tools.getByRole("button", { name: "Reserves 12" });
  await user.click(reserves);
  expect(tools.queryByLabelText("Private GM notes")).toBeNull();
  expect(tools.getByRole("region", { name: "Reserves" })).toBeVisible();
  await user.click(tools.getByLabelText("Dismiss encounter tool"));
  expect(reserves).toHaveFocus();
  expect(screen.getByLabelText("Target amount")).toHaveValue("6");
  await user.click(notes);
  expect(await tools.findByLabelText("Private GM notes")).toHaveValue("Watch the bridge");
  await user.keyboard("{Escape}");
  expect(notes).toHaveFocus();
  expect(screen.getByLabelText("Target amount")).toHaveValue("6");
  await user.click(notes);
  await user.click(notes);
  expect(tools.queryByRole("region")).toBeNull();
  expect(request()).toBeUndefined();
});

test("damage, heal and clear keys still work while the inspector shows the selected PC's own sheet", async () => {
  const snapshot = fight();
  Object.assign(snapshot.entityStates.find(member => member.instanceId === 0)!, { role: "pc" });
  const { user } = board(snapshot);
  server.use(
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout, { ...seren, role: "pc" }] })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", () => apiError(404, "Not found")),
  );
  await user.click(await screen.findByRole("button", { name: "Seren" }));
  const sheet = await screen.findByRole("dialog", { name: "Seren" });
  await user.keyboard("{Control>}");
  await user.click(screen.getByRole("button", { name: "Seren" }));
  await user.keyboard("{/Control}");
  await user.keyboard("d");
  expect(await screen.findByRole("button", { name: "Cancel" })).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument());
  expect(sheet).toBeInTheDocument();
  expect(screen.getByText(/1 selected/)).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByText(/1 selected/)).not.toBeInTheDocument());
});

test.each([390, 1366])("at %i Following toggles and tracks the visible span of a shared turn", async width => {
  const snapshot = fight();
  snapshot.entityStates[1].hidden = true;
  const { user } = board(snapshot, false, width);
  const toggle = await screen.findByRole("button", { name: "Following", pressed: true });
  const rows = document.querySelector<HTMLElement>("[data-player-rows]")!;
  const row = (id: number) => rows.querySelector<HTMLElement>(`[data-entity-instance-id="${id}"]`)!;
  expect(row(4)).toBeNull();
  let height = 100;
  vi.spyOn(rows, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 300, height));
  for (const [id, top] of [[7, 50], [8, 100]]) {
    vi.spyOn(row(id), "getBoundingClientRect").mockImplementation(() => new DOMRect(0, top - rows.scrollTop, 300, 50));
  }
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-pressed", "false");
  await screen.findByText(turnLabel("Your turn", "Scout ×2"));
  expect(rows.scrollTop).toBe(0);
  expect(row(0)).not.toHaveClass("active");
  expect(row(7)).toHaveClass("active");
  expect(row(8)).toHaveClass("active");
  await user.click(screen.getByRole("button", { name: "Follow turn", pressed: false }));
  expect(toggle).toHaveAttribute("aria-pressed", "true");
  expect(rows.scrollTop).toBe(50);
  await user.click(toggle);
  rows.scrollTop = 0;
  height = 75;
  await user.click(toggle);
  expect(rows.scrollTop).toBe(25);
  height = 100;
  rows.scrollTop = 0;
  deliver(1, { type: "nextTurn", values: {} });
  deliver(2, { type: "nextTurn", values: {} });
  await waitFor(() => expect(rows.scrollTop).toBe(50));
});

test("the roster and reader divider is named", async () => {
  board();
  await screen.findByText("Next: Seren");
  expect(screen.getByRole("separator", { name: "Resize roster and combatant reader" })).toBeInTheDocument();
});

test.each([[390, false], [1366, true]])("at %i with My Sheet open, Find me and Following are offered: %s", async (width, offered) => {
  const snapshot = fight();
  Object.assign(snapshot.entityStates.find(member => member.instanceId === 0)!, { role: "pc" });
  const { user } = board(snapshot, false, width);
  server.use(
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout, { ...seren, role: "pc", controllerUserIds: [2] }] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [{ ...seren, role: "pc", controllerUserIds: [2] }] })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", () => apiError(404, "Not found")),
  );
  await screen.findByRole("button", { name: "Following", pressed: true });
  await screen.findByRole("button", { name: /^My Sheet/ });
  await user.click(screen.getAllByRole("button", { name: /^My Sheet/ })[0]);
  await screen.findByRole("button", { name: /^My Sheet/, pressed: true });
  expect(screen.queryByRole("button", { name: "Following" }) !== null).toBe(offered);
  expect(screen.queryByRole("button", { name: "Find me" }) !== null).toBe(offered);
});

test("beside an open desktop sheet the turn labels still find a single row and a shared turn's members", async () => {
  const snapshot = fight();
  Object.assign(snapshot.entityStates.find(member => member.instanceId === 0)!, { role: "pc" });
  const { user } = board(snapshot, false, 1366);
  server.use(
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout, { ...seren, role: "pc", controllerUserIds: [2] }] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [{ ...seren, role: "pc", controllerUserIds: [2] }] })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", () => apiError(404, "Not found")),
  );
  await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
  const rows = document.querySelector<HTMLElement>("[data-player-rows]")!;
  vi.spyOn(rows, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 300, 50));
  [...rows.querySelectorAll<HTMLElement>("[data-entity-instance-id]")].forEach((row, index) => {
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, (index + 2) * 50 - rows.scrollTop, 300, 50));
  });
  const top = (id: number) => rows.querySelector<HTMLElement>(`[data-entity-instance-id="${id}"]`)!.getBoundingClientRect().top;

  const single = screen.getByRole("button", { name: /· Find in roster$/ });
  rows.scrollTop = 0;
  await user.click(single);
  const found = rows.scrollTop;
  expect(found).toBeGreaterThan(0);

  const shared = screen.getByRole("button", { name: /· Show members$/ });
  await user.click(shared);
  rows.scrollTop = 0;
  const member = within(screen.getByRole("dialog", { name: /turn|Up next/i })).getAllByRole("button").at(-1)!;
  expect(member).toBeEnabled();
  await user.click(member);
  expect(top(8)).toBe(0);
  expect(screen.getByRole("button", { name: /^My Sheet/, pressed: true })).toBeVisible();
  expect(screen.getByRole("button", { name: "Follow turn", pressed: false })).toBeInTheDocument();
});

test("a phone's turn labels leave My Sheet for the board and find a single row or a shared turn's member", async () => {
  const snapshot = fight();
  Object.assign(snapshot.entityStates.find(member => member.instanceId === 0)!, { role: "pc" });
  const { user } = board(snapshot, false, 390);
  server.use(
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout, { ...seren, role: "pc", controllerUserIds: [2] }] })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [{ ...seren, role: "pc", controllerUserIds: [2] }] })),
    http.get("/api/dnd5e/entities/:id/pc-sheet", () => apiError(404, "Not found")),
  );
  const sheet = () => screen.queryByRole("region", { name: /^My Sheet/ });
  await user.click(await screen.findByRole("button", { name: /^My Sheet/ }));
  await user.click(await screen.findByRole("button", { name: /· Find in roster$/ }));
  await waitFor(() => expect(sheet()).toBeNull());
  expect(screen.getByRole("button", { name: "Follow turn", pressed: false })).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: /^My Sheet/ }));
  await user.click(await screen.findByRole("button", { name: /· Show members$/ }));
  // Opening the list alone keeps the sheet.
  expect(sheet()).not.toBeNull();
  const member = within(screen.getByRole("dialog", { name: /turn|Up next/i })).getAllByRole("button").at(-1)!;
  await user.click(member);
  await waitFor(() => expect(sheet()).toBeNull());
});

test("U on a group asks for the acting copy and leaves the selection and parked heal intact", async () => {
  server.use(http.get("/api/dnd5e/effects/suggestions/:id", () => json([])));
  const { user } = board();
  const group = await screen.findByLabelText("Select group Scouts");
  await user.click(group);
  await user.keyboard("h5");
  await user.click(screen.getByRole("button", { name: "Set aside" }));
  await user.keyboard("u");
  const panel = within(await screen.findByRole("region", { name: "Use a spell or ability" }));
  expect(panel.getByText("Who is acting?")).toBeVisible();
  await user.click(panel.getByRole("button", { name: /Lookout 7/ }));
  const choices = within(screen.getByRole("region", { name: "Use a spell or ability" }));
  expect(choices.getByText(/Nothing here can be used/)).toBeVisible();
  await user.click(choices.getByRole("button", { name: "Close action" }));
  expect(screen.getByRole("group", { name: "Board selection" })).toHaveTextContent("3 selected");
  await user.click(screen.getByRole("button", { name: /Resume.*heal/i }));
  expect(screen.getByLabelText("Target amount")).toHaveValue("5");
  expect(request()).toBeUndefined();
});
