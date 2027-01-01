import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { EncounterErrorCode } from "shared/sockets/encounters/errors.js";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { boundNeris } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { RouterProbe } from "src/test/routerProbe.js";
import { PlayerEncounter } from "../../PlayerEncounter.js";
import { useLiveEncounterController } from "./useLiveEncounterController.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

// A board that was shown stays shown, read-only, when the connection drops. Only an encounter that
// never loaded gets the failure screen.
const gm = testUser({ id: 1, username: "table-gm", isGm: true });
const player = testUser({ id: 2, isGm: false });
const campaign = testCampaign();
const encounter: CurrentEncounterDTO = {
  id: 7, system: "dnd5e", campaignId: campaign.id, name: "Ford", description: "", location: "",
  difficulty: "", status: "active", createdAt: "2026-11-01T00:00:00.000Z",
};
const pc = { ...boundNeris.entity, controllerRevision: 0, controllerUserIds: [player.id] };
const goblin = { ...pc, templateId: 202, role: "creature", name: "Goblin", controllerUserIds: [] };
const socket = () => fakeSocket("/encounter");
const board = () => state(3, {
  id: encounter.id, version: 41, currentTurn: 0, initiativeOrder: [3, 4], nextInstanceId: 5,
  entityStates: [
    entity({ instanceId: 3, templateId: pc.templateId, maxHp: 40, currentHp: 33 }),
    entity({ instanceId: 4, templateId: goblin.templateId, maxHp: 7, currentHp: 6 }),
  ],
});

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(390, { pointer: "coarse" });
  server.use(
    http.get("/api/users/me/preferences", () => json({ preferences: {} })),
    http.get(`/api/dnd5e/encounters/${encounter.id}/history`, () => json({
      encounterId: encounter.id, version: 41, phase: "running", runId: null, entries: [], nextCursor: null,
    })),
    http.get("/api/campaigns/1/current-encounter", () => json({ encounter })),
    http.get("/api/campaigns/1/encounter-history", () => json({ encounters: [] })),
    http.post("/api/dnd5e/entities/batch", () => json({ entities: [pc, goblin] })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [{
      ...encounter, entityCount: 2, system: "dnd5e", status: "active",
    }] })),
    http.get("/api/dnd5e/entities/summary", () => json({ entities: [pc, goblin].map(row => ({
      templateId: row.templateId, name: row.name, role: row.role, hp: row.hp, size: row.size,
      featuredNpc: false, source: row.source, imported: false, locallyEdited: false,
    })) })),
    http.get("/api/dnd5e/entities/mine", () => json({ entities: [pc] })),
    http.get("/api/dnd5e/spells", () => json({ spells: [] })),
    http.get(`/api/dnd5e/entities/${pc.templateId}/pc-sheet`, () => json(boundNeris)),
    http.all("*", () => apiError(404, "Unexpected request")),
  );
  socket().autoAck("encounter:leave", () => ({ success: true }));
  socket().autoAck("pc-sheet:watch", () => ({ success: true }));
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board() }));
});
afterEach(() => resetFakeSockets());

const failTries = (tries: number) => act(() => {
  for (let i = 0; i < tries; i += 1) socket().serverEmitManager("reconnect_error");
});

const renderController = () => renderHookWithProviders(() => useLiveEncounterController({
  system: "dnd5e", campaignId: campaign.id, encounterId: encounter.id, isGm: true,
}), { user: gm, campaigns: [campaign], route: "/encounter-manager/1/7" });

test("a dropped connection keeps the loaded board, read-only, and a send then does not swap the screen", async () => {
  const { result } = renderController();
  await waitFor(() => expect(result.current.encounter).not.toBeNull());
  await waitFor(() => expect(result.current.isWritable).toBe(true));
  expect(result.current.isWritable).toBe(true);

  act(() => socket().serverDisconnect());
  expect(result.current).toMatchObject({ connectionLost: true, hasDataError: false, isWritable: false });
  expect(result.current.encounter).not.toBeNull();
  expect(result.current.reconnect).toBeUndefined();

  // Step 04: the send settles as not applied; the failure only sets the connection message.
  await act(async () => {
    expect(await result.current.actions!.hp.applyBatch([4], { type: "damage", amount: 1, actionSource: { kind: "unknown" } } as never)).toBe(false);
  });
  expect(result.current.lifecycleError).toBe("Not connected to the encounter");
  expect(result.current).toMatchObject({ connectionLost: true, hasDataError: false });
  expect(result.current.reconnect).toBeTypeOf("function");
  expect(socket().emitsOf("encounter:request")).toHaveLength(0);
});

test("after five failed tries the board offers a Reconnect that stays until the connection is back", async () => {
  const { result } = renderController();
  await waitFor(() => expect(result.current.encounter).not.toBeNull());
  await waitFor(() => expect(result.current.isWritable).toBe(true));
  const joins = socket().emitsOf("encounter:join").length;
  act(() => socket().serverDisconnect());
  failTries(4);
  expect(result.current.reconnect).toBeUndefined();
  failTries(1);
  expect(result.current.reconnect).toBeTypeOf("function");

  // A press while the socket is trying, perhaps mid-handshake, must not open a second connection.
  const connect = vi.spyOn(socket(), "connect");
  act(() => result.current.reconnect!());
  expect(connect).not.toHaveBeenCalled();
  expect(result.current.reconnect).toBeTypeOf("function");

  socket().active = false;
  act(() => result.current.reconnect!());
  await waitFor(() => expect(result.current.isWritable).toBe(true));
  expect(socket().emitsOf("encounter:join")).toHaveLength(joins + 1);
  expect(result.current).toMatchObject({ connectionLost: false, hasDataError: false });
  expect(result.current.reconnect).toBeUndefined();
});

test("losing the transport mid-handshake counts toward the same five tries as ordinary failures", async () => {
  const { result } = renderController();
  await waitFor(() => expect(result.current.isWritable).toBe(true));
  act(() => {
    socket().serverDisconnect();
    // A failed transport open reports both errors. It is still only one try.
    socket().serverEmit("connect_error", new Error("transport error"));
    socket().serverEmitManager("reconnect_error");
    for (let i = 0; i < 3; i++) socket().serverDisconnect();
  });
  expect(result.current.reconnect).toBeUndefined();
  act(() => socket().serverDisconnect());
  expect(result.current.reconnect).toBeTypeOf("function");
});

test("a board whose handshake keeps being refused offers Reconnect after five", async () => {
  const { result } = renderController();
  await waitFor(() => expect(result.current.isWritable).toBe(true));
  const refuse = (times: number) => act(() => {
    for (let i = 0; i < times; i += 1) socket().serverRefuse(new Error("Auth error"));
  });
  act(() => socket().serverDisconnect());
  refuse(4);
  expect(result.current.reconnect).toBeUndefined();
  refuse(1);
  act(() => result.current.reconnect!());
  await waitFor(() => expect(result.current.isWritable).toBe(true));
  expect(result.current.reconnect).toBeUndefined();
});

test("a failed join after reconnect offers Reconnect over a live socket, which joins again", async () => {
  const { result } = renderController();
  await waitFor(() => expect(result.current.encounter).not.toBeNull());
  await waitFor(() => expect(result.current.isWritable).toBe(true));
  socket().autoAck("encounter:join", () => ({ success: false, error: "Join failed" }));
  act(() => { socket().serverDisconnect(); socket().serverConnect(); });
  await waitFor(() => expect(result.current.lifecycleError).toBe("Join failed"));
  expect(result.current).toMatchObject({ connectionLost: true, hasDataError: false });
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board() }));
  act(() => result.current.reconnect!());
  await waitFor(() => expect(result.current.isWritable).toBe(true));
  expect(result.current.lifecycleError).toBeNull();
});

test("a board opened without a connection joins when the connection comes", async () => {
  socket().connected = false;
  socket().autoAck("encounter:join", () => ({ success: false, error: "Encounter socket acknowledgement timed out" }));
  const { result } = renderController();
  await waitFor(() => expect(result.current.hasDataError).toBe(true));
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board() }));
  act(() => socket().serverConnect());
  await waitFor(() => expect(result.current.isWritable).toBe(true));
  expect(result.current.hasDataError).toBe(false);
});

test("an encounter that never loaded still gets the failure screen", async () => {
  socket().autoAck("encounter:join", () => ({ success: false, error: "Join failed" }));
  const { result } = renderController();
  await waitFor(() => expect(result.current.hasDataError).toBe(true));
  expect(result.current.connectionLost).toBe(false);
});

test("a player's phone keeps the board and shows one line with Reconnect", async () => {
  const user = userEvent.setup();
  renderWithProviders(
    <KeyboardShortcutsProvider><PlayerEncounter /><RouterProbe /></KeyboardShortcutsProvider>,
    { user: player, campaigns: [campaign], route: "/encounter-manager/1" },
  );
  await screen.findByRole("button", { name: /^My Sheet/i });
  act(() => socket().serverDisconnect());
  expect(await screen.findByText(/Reconnecting… Changes paused\./)).toBeInTheDocument();
  expect(screen.getAllByText(/Goblin/).length).toBeGreaterThan(0);
  expect(screen.queryByText("Failed to load encounter data.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();

  failTries(5);
  socket().active = false;
  await user.click(await screen.findByRole("button", { name: "Reconnect" }));
  await waitFor(() => expect(screen.queryByText(/Reconnecting/)).toBeNull());
  expect(screen.getAllByText(/Goblin/).length).toBeGreaterThan(0);
});

test.each([
  { success: false, code: EncounterErrorCode.ENCOUNTER_NOT_FOUND, error: "Board unavailable" },
  { success: false, error: "An older server refused admission" },
])("a refused rejoin ($error) hides the player's board and sheet and checks the selection until readmitted", async refusal => {
  const user = userEvent.setup();
  let selectionReads = 0;
  server.use(http.get("/api/campaigns/1/current-encounter", () => { selectionReads += 1; return json({ encounter }); }));
  renderWithProviders(
    <KeyboardShortcutsProvider><PlayerEncounter /><RouterProbe /></KeyboardShortcutsProvider>,
    { user: player, campaigns: [campaign], route: "/encounter-manager/1" },
  );
  await user.click(await screen.findByRole("button", { name: /^My Sheet/i }));
  const reads = selectionReads;
  socket().autoAck("encounter:join", () => refusal);
  act(() => { socket().serverDisconnect(); socket().serverConnect(); });

  // Neither the board nor the private sheet stays drawn once the server will not admit this player.
  expect(await screen.findByText("This encounter is no longer available to you. Checking your access…")).toBeVisible();
  await waitFor(() => expect(selectionReads).toBeGreaterThan(reads));
  expect(screen.queryByText(/Goblin/)).toBeNull();
  expect(screen.queryByRole("button", { name: /^My Sheet/i })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();

  // A missing reply cannot undo the refusal.
  socket().autoAck("encounter:join", () => undefined);
  await user.click(await screen.findByRole("button", { name: "Reconnect" }));
  expect(screen.queryByText(/Goblin/)).toBeNull();
  expect(screen.queryByRole("button", { name: /^My Sheet/i })).toBeNull();

  // Only a new admission brings the board back.
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board() }));
  await user.click(await screen.findByRole("button", { name: "Reconnect" }));
  await waitFor(() => expect(screen.getAllByText(/Goblin/).length).toBeGreaterThan(0));
  expect(screen.queryByText(/no longer available to you/)).toBeNull();
});

const renderPlayerController = () => renderHookWithProviders(() => useLiveEncounterController({
  system: "dnd5e", campaignId: campaign.id, encounterId: encounter.id, isGm: false,
  playerBoard: { details: encounter },
}), { user: player, campaigns: [campaign], route: "/encounter-manager/1" });

test.each(["temporary failure", "timeout"])("a %s on rejoin keeps the admitted player board read-only", async failure => {
  const { result } = renderPlayerController();
  await waitFor(() => expect(result.current.isWritable).toBe(true));
  act(() => socket().serverDisconnect());
  if (failure === "timeout") {
    vi.spyOn(socket(), "timeout").mockReturnValueOnce({
      emit: (_event, _request, answer) => {
        if (typeof answer === "function") answer(new Error("operation has timed out"));
        return socket();
      },
    });
  } else {
    socket().autoAck("encounter:join", () => ({
      success: false, code: EncounterErrorCode.REQUEST_FAILED, error: "Membership service not found",
    }));
  }
  act(() => socket().serverConnect());
  const message = failure === "timeout" ? "Encounter socket acknowledgement timed out" : "Membership service not found";
  await waitFor(() => expect(result.current.lifecycleError).toBe(message));
  expect(result.current).toMatchObject({ connectionLost: true, isWritable: false, hasDataError: false, unavailable: false });
  expect(result.current.encounter).not.toBeNull();
});

test("a late refusal from a superseded join leaves the newer admission alone", async () => {
  const { result } = renderPlayerController();
  await waitFor(() => expect(result.current.isWritable).toBe(true));
  socket().holdAcks("encounter:join");
  act(() => { socket().serverDisconnect(); socket().serverConnect(); });
  expect(result.current.isWritable).toBe(false);
  socket().autoAck("encounter:join", () => ({ success: true, encounterState: board() }));
  act(() => { socket().serverDisconnect(); socket().serverConnect(); });
  await waitFor(() => expect(result.current.isWritable).toBe(true));
  await act(async () => socket().ack("encounter:join", {
    success: false, code: EncounterErrorCode.ENCOUNTER_NOT_FOUND, error: "Encounter not found",
  }));
  expect(result.current).toMatchObject({ isWritable: true, unavailable: false, lifecycleError: null });
});
