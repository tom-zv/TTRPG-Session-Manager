import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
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

function board(snapshot = fight(), isGm = true, width = 1440) {
  installLayoutApis();
  installMatchMedia(width);
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [encounter] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [scout, seren] })),
    http.get("/api/dnd5e/encounters/7/history", () => json({
      encounterId: 7, version: snapshot.version, phase: "running", runId: "fight", entries: [], nextCursor: null,
    })),
  );
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: structuredClone(snapshot) }));
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("encounter:request", () => ({ success: true }));
  const { queryClient } = renderWithProviders(
    <KeyboardShortcutsProvider>
      <LiveEncounter system="dnd5e" campaignId={1} encounterId={7} isGm={isGm}
        playerBoard={isGm ? undefined : { details: encounter }} />
    </KeyboardShortcutsProvider>,
    { route: isGm ? "/encounter-manager/1/7" : "/encounter-manager/1", campaigns: [campaign],
      user: testUser({ id: isGm ? 1 : 2, isGm }) },
  );
  return { user: userEvent.setup(), queryClient };
}

const inspector = () => within(screen.getByRole("complementary", { name: "Stat block" }));
const acting = () => screen.getByRole("button", { name: /Acting as:/ });

test("the GM pins #4, credits #8 against #7 and advances one whole slot with the latest grant", async () => {
  const { user, queryClient } = board();
  await screen.findByText("Next: Seren");
  expect(screen.getByText("Current turn: Scouts")).toBeVisible();
  expect(acting()).toHaveTextContent("Unattributed");
  await user.keyboard("j");
  expect(inspector().getByText("Lookout 7")).toBeVisible();
  await user.keyboard("k");
  expect(inspector().getByText("Lookout 4")).toBeVisible();
  await user.keyboard("p");
  await user.click(screen.getByRole("button", { name: /^Lookout 7 ·/ }));
  const hit = () => screen.getByRole("button", { name: "Deal damage to Lookout 7" });
  const amount = () => within(screen.getByRole("group", { name: "Quick HP actions for Lookout 7" })).getByLabelText("HP amount");
  await user.click(hit());
  expect(request()).toMatchObject({ requestedEvents: [{ type: "damage", values: {
    targetId: 7, amount: 5, source: { kind: "unknown" },
  } }] });
  expect(amount()).toHaveValue("");
  await user.click(acting());
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Lookout 8" }));
  amount().focus();
  await user.keyboard("3");
  expect(amount()).toHaveValue("3");
  await user.click(hit());
  expect(request()).toMatchObject({ requestedEvents: [{ type: "damage", values: {
    targetId: 7, amount: 3, source: { kind: "combatant", instanceId: 8 },
  } }] });
  act(() => queryClient.setQueriesData({ queryKey: ENCOUNTER_KEYS.entityTemplates(7) },
    { 100: { ...scout, controllerRevision: 5 }, 101: seren }));
  await user.keyboard("t");
  expect(request()).toMatchObject({ requestedEvents: [{ type: "advanceTurn", values: {
    token: { runId: "fight", slotId: "group:1", turnGeneration: 10 },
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
  await screen.findByText("Current turn: Scout 1, Scout 2");
  expect(screen.getByText("Next: Hidden combatant")).toBeVisible();
  expect(screen.queryByText(/Seren|Lookout|Scouts|Scout [4578]/)).toBeNull();
  expect(screen.queryByRole("button", { name: "End My Turn" })).toBeNull();
  expect(screen.getByRole("button", { name: /Scout 1/, pressed: true })).toBeVisible();
  await user.click(acting());
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Scout 2" }));
  await user.click(screen.getByRole("button", { name: "Heal Scout 1" }));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "heal", values: {
    targetId: 7, source: { kind: "combatant", instanceId: 8 },
  } }] });
  deliver(1, { type: "nextTurn", values: {} });
  await screen.findByText("Current turn: Hidden combatant");
  expect(screen.getByText("Next: Scout 1, Scout 2")).toBeVisible();
  expect(acting()).toHaveTextContent("Unattributed");
  deliver(2, { type: "setHidden", values: { targetId: 7, hidden: true } });
  await screen.findByText("Next: Scout");
  expect(screen.queryByText(/Scout \d/)).toBeNull();
  deliver(3, { type: "setHidden", values: { targetId: 8, hidden: true } });
  await screen.findByText("Next: Hidden combatant");
  expect(screen.queryByText(/Scout|Lookout/)).toBeNull();
});

test("the desktop player loses and regains the whole grant independently of source and pin", async () => {
  const { user, queryClient } = board(fight(), false);
  const button = () => screen.queryByRole("button", { name: "End My Turn" });
  await waitFor(() => expect(button()).toBeEnabled());
  await user.keyboard("jp");
  expect(inspector().getByText("Scout 2")).toBeVisible();
  await user.click(acting());
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Scout 3" }));
  function control(controllerUserIds: number[], controllerRevision: number) {
    act(() => queryClient.setQueriesData({ queryKey: ENCOUNTER_KEYS.entityTemplates(7) },
      { 100: { ...scout, controllerRevision, controllerUserIds }, 101: seren }));
  }
  control([2, 3], 4);
  await waitFor(() => expect(button()).toBeNull());
  control([2], 5);
  await user.click(await screen.findByRole("button", { name: "End My Turn" }));
  expect(request()).toMatchObject({ requestedEvents: [{ type: "advanceTurn", values: {
    token: { runId: "fight", slotId: "group:1", turnGeneration: 10 },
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
  expect(acting()).toHaveTextContent("Unattributed");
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
  expect(acting()).toHaveTextContent("Unattributed");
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
    token: { runId: "fight", slotId: "group:1", turnGeneration: 10 },
  } }] });
  deliver(2, { type: "nextTurn", values: {} });
  await screen.findByText(/Current turn: Lookout 5/);
  expect(socket().emitsOf("encounter:request")).toHaveLength(1);
});
