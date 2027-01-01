import type { ApplicationIntent } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DnD5eEncounterState, DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation, EncounterRequest } from "shared/sockets/encounters/types.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { Home } from "src/pages/Home/components/Home.js";
import { EncounterManager } from "../components/EncounterManager.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { ENTITY_KEYS } from "../api/dnd5e/entities/query/keys.js";
import { useDnD5eEntity, useDnD5eEntitySummaries } from "../api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { useDnD5eEncounterSummaries } from "../api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { ENCOUNTER_KEYS } from "../api/dnd5e/encounters/query/keys.js";
import { useLiveEncounter } from "./useLiveEncounter.js";
import { useLiveEncounterController } from "../components/dnd5e/LiveEncounter/useLiveEncounterController.js";
import { useHistory } from "../api/dnd5e/encounters/query/useHistory.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const gm = testUser({ id: 1, username: "table-gm", isGm: true });
const CAMPAIGN_ID = 11;

const template = (templateId: number, name: string, role: DnD5eEntityDetails["role"], hp: number): DnD5eEntityDetails => ({
  templateId, name, role, controllerUserIds: [], createdAt: "2026-01-01T00:00:00.000Z", source: "homebrew", imported: false,
  locallyEdited: false, ac: 14, hp, speeds: { walk: 30 }, size: "medium", alignment: "neutral",
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
});
const toSummary = (entity: DnD5eEntityDetails): DnD5eEntitySummary => ({
  templateId: entity.templateId, name: entity.name, role: entity.role, hp: entity.hp, size: entity.size,
  featuredNpc: false, source: entity.source, imported: false, locallyEdited: false,
});

const BRAM = 100;
const CORA = 102;
const GOBLIN = 103;

const board: DnD5eEncounterSummary = {
  id: 301, campaignId: CAMPAIGN_ID, name: "Ambush at the ford", system: "dnd5e", description: "", status: "active",
  location: "", difficulty: "medium", createdAt: "2026-11-01T00:00:00.000Z", entityCount: 2,
};

/** What the server stores: Bram's character has 30 max HP until a release writes what the board carried. */
let stored: Record<number, DnD5eEntityDetails>;
let templateReads: number;
let encounterReads: number;
let joined: DnD5eEncounterState;

/** Bram (PC, bound copy) and a goblin on the board, fighting. */
const fight = (phase: DnD5eEncounterState["phase"] = "running"): DnD5eEncounterState => state(2, {
  id: board.id,
  version: 3,
  phase,
  entityStates: [
    entity({ instanceId: 0, templateId: BRAM, maxHp: 40, currentHp: 25, pcCarryRevision: 1 }),
    entity({ instanceId: 1, templateId: GOBLIN, maxHp: 7, currentHp: 7 }),
  ],
});

beforeEach(() => {
  stored = {
    [BRAM]: template(BRAM, "Bram", "pc", 30),
    [CORA]: template(CORA, "Cora", "pc", 28),
    [GOBLIN]: template(GOBLIN, "Goblin", "creature", 7),
  };
  templateReads = 0;
  encounterReads = 0;
  joined = fight();
  server.use(
    http.get("/api/dnd5e/encounters/summaries", () => {
      encounterReads += 1;
      return json({ encounters: [{ ...board, entityCount: joined.entityStates.length }] });
    }),
    http.get("/api/dnd5e/entities/summary", () => json({ entities: Object.values(stored).map(toSummary) })),
    http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      templateReads += 1;
      const { entityIds } = await request.json() as { entityIds: number[] };
      return json({ entities: entityIds.map(id => stored[id]) });
    }),
  );
  const socket = fakeSocket("/encounter");
  socket.autoAck("encounter:leave", () => ({ success: true }));
  socket.autoAck("encounter:join", () => ({ success: true, encounterState: joined }));
});

afterEach(() => resetFakeSockets());

test("another GM can switch Home and delete the open fight while its name and notice stay until the GM returns to the list", async () => {
  installLayoutApis();
  const socket = fakeSocket("/encounter");
  const path = `/encounter-manager/${CAMPAIGN_ID}`;
  const mine = { ...board, id: 302, name: "Copper Mine" };
  let selected = board;
  // The campaign list has not caught up with the direct address yet.
  let rows = [mine];
  let deleted = false;
  joined.entityStates[1].privateLabel = "Secret lookout";
  server.use(
    http.get("/api/dnd5e/encounters/301/details", () => deleted
      ? apiError(404, "Encounter not found") : json({ encounterDetails: board })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: rows })),
    http.get("/api/dnd5e/encounters/301/history", () => json({
      encounterId: board.id, runId: "fight", version: joined.version, phase: "running", nextCursor: null, entries: [],
    })),
    http.get("/api/campaigns/11/current-encounter", () => json({ encounter: selected })),
    http.get("/api/campaigns/11/members", () => json({ members: [] })),
    http.get("/api/campaigns/11/stats", () => json({ partyStats: [], encounterTimeline: [] })),
  );
  const { unmount } = renderWithProviders(<><EncounterManager /><Home /><RouterProbe /></>, {
    user: gm, campaigns: [testCampaign({ id: CAMPAIGN_ID })], route: `${path}/301`,
  });
  const heading = await screen.findByRole("heading", { name: board.name });
  expect(screen.getAllByText("Secret lookout").length).toBeGreaterThan(0);
  rows = [board, mine];
  await go("/");
  const home = within(await screen.findByRole("region", { name: "Shown to players" }));
  expect(await home.findByRole("link", { name: "Resume" })).toHaveAttribute("href", `${path}/301`);

  const signal = () => act(() => socket.serverEmit("campaign:currentEncounterChanged", { campaignId: CAMPAIGN_ID }));
  selected = mine;
  const renamed = "Ford at midnight";
  rows = [{ ...board, name: renamed }, mine];
  signal();
  expect(await home.findByText(mine.name)).toBeInTheDocument();
  expect(home.getByRole("link", { name: "Resume" })).toHaveAttribute("href", `${path}/302`);
  await waitFor(() => expect(heading).toHaveTextContent(renamed));

  deleted = true;
  rows = [mine];
  act(() => socket.serverEmit("encounter:end", { encounterId: board.id }));
  signal();
  const recent = within(screen.getByRole("region", { name: "Recent encounters" }));
  await waitFor(() => expect(recent.queryByText(renamed)).toBeNull());
  await go("/encounter-manager");
  expect(screen.getByText(/This encounter was deleted/)).toBeInTheDocument();
  expect(heading).toBeInTheDocument();
  expect(heading).toHaveTextContent(renamed);
  // Deletion left no roster to show, and nothing to wait for, edit or join again.
  const deletedBoard = () => {
    expect(screen.queryByText(/Connecting to encounter/)).toBeNull();
    expect(screen.queryByText("Secret lookout")).toBeNull();
    expect(screen.queryByRole("button", { name: /reset|settings|Stats|Add|End/i })).toBeNull();
    expect(screen.getByText(/This encounter was deleted/)).toBeInTheDocument();
  };
  deletedBoard();
  act(() => { socket.serverDisconnect(); socket.serverConnect(); });
  deletedBoard();

  selected = { ...mine, name: "Lower mine" };
  rows = [selected];
  await userEvent.click(screen.getByRole("button", { name: "← Encounters" }));
  expect(currentUrl()).toBe(path);
  expect(await screen.findByText("Lower mine")).toBeInTheDocument();
  expect(screen.queryByText(renamed)).toBeNull();
  await go(`${path}/301`);
  expect(await screen.findByText(/not part of/)).toBeInTheDocument();
  expect(socket.emitsOf("encounter:join")).toHaveLength(1);
  // The one watch, sent again by the reconnect.
  expect(socket.emitsOf("campaign:watch")).toEqual([[{ campaignId: CAMPAIGN_ID }], [{ campaignId: CAMPAIGN_ID }]]);
  expect(socket.listenerCount("campaign:currentEncounterChanged")).toBe(1);
  unmount();
  expect(socket.emitsOf("campaign:unwatch")).toEqual([[{ campaignId: CAMPAIGN_ID }]]);
});

test("reconnecting the campaign socket keeps a deleted encounter in its final read-only view", async () => {
  const { result } = await readyBoard();
  const socket = fakeSocket("/encounter");
  const joins = socket.emitsOf("encounter:join").length;
  socket.autoAck("encounter:join", () => ({ success: false, error: "Encounter not found" }));
  await act(async () => {
    socket.serverEmit("encounter:end", { encounterId: board.id });
    socket.serverDisconnect();
    socket.serverConnect();
  });
  expect(result.current.live.encounterEnded).toBe(true);
  expect(result.current.live.isLifecycleReady).toBe(false);
  expect(result.current.live.encounter?.name).toBe(board.name);
  expect(socket.emitsOf("encounter:join")).toHaveLength(joins);
});

test("a fight deleted behind Home before its first templates arrive keeps the validated name and does not load forever", async () => {
  installLayoutApis();
  const socket = fakeSocket("/encounter");
  const path = `/encounter-manager/${CAMPAIGN_ID}`;
  const templates = Promise.withResolvers<void>();
  let deleted = false;
  server.use(
    http.post("/api/dnd5e/entities/batch", async () => {
      templateReads += 1;
      await templates.promise;
      return json({ entities: Object.values(stored) });
    }),
    http.get("/api/dnd5e/encounters/301/details", () => deleted
      ? apiError(404, "Encounter not found") : json({ encounterDetails: board })),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: deleted ? [] : [board] })),
    http.get("/api/campaigns/11/current-encounter", () => json({ encounter: null })),
    http.get("/api/campaigns/11/members", () => json({ members: [] })),
    http.get("/api/campaigns/11/stats", () => json({ partyStats: [], encounterTimeline: [] })),
  );
  renderWithProviders(<><EncounterManager /><Home /><RouterProbe /></>, {
    user: gm, campaigns: [testCampaign({ id: CAMPAIGN_ID })], route: `${path}/301`,
  });
  await waitFor(() => expect(templateReads).toBe(1));
  await go("/");
  deleted = true;
  act(() => {
    socket.serverEmit("encounter:end", { encounterId: board.id });
    socket.serverEmit("campaign:currentEncounterChanged", { campaignId: CAMPAIGN_ID });
  });
  await act(async () => templates.resolve());
  act(() => { socket.serverDisconnect(); socket.serverConnect(); });
  await go("/encounter-manager");

  expect(await screen.findByText(/This encounter was deleted/)).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 1, name: board.name })).toBeInTheDocument();
  expect(screen.queryByText(/Loading Encounter|Connecting to encounter/)).toBeNull();
  expect(screen.queryByRole("button", { name: /reset|settings|Stats|Add|End|library/i })).toBeNull();
  expect(socket.emitsOf("encounter:join")).toHaveLength(1);
  await userEvent.click(screen.getByRole("button", { name: "← Encounters" }));
  expect(currentUrl()).toBe(path);
  await go(`${path}/301`);
  expect(await screen.findByText(/not part of/)).toBeInTheDocument();
  expect(socket.emitsOf("encounter:join")).toHaveLength(1);
});

test("End, unlike a deletion, keeps the final roster on the GM's board", async () => {
  installLayoutApis();
  joined = fight("ended");
  joined.entityStates[1].privateLabel = "Secret lookout";
  server.use(
    http.get("/api/dnd5e/encounters/301/details", () => json({ encounterDetails: board })),
    http.get("/api/dnd5e/encounters/301/history", () => json({
      encounterId: board.id, runId: "fight", version: joined.version, phase: "ended", nextCursor: null, entries: [],
    })),
    http.get("/api/campaigns/11/current-encounter", () => json({ encounter: board })),
  );
  renderWithProviders(<EncounterManager />, {
    user: gm, campaigns: [testCampaign({ id: CAMPAIGN_ID })], route: `/encounter-manager/${CAMPAIGN_ID}/301`,
  });
  expect(await screen.findByText(/Ended · Round/)).toBeInTheDocument();
  expect((await screen.findAllByText("Secret lookout")).length).toBeGreaterThan(0);
  expect(screen.getByRole("button", { name: "Encounter" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "← Encounters" })).toBeInTheDocument();
});

/** The board, the GM's entity list for the campaign and a PC's detail, as the screens read them. */
function renderBoard(detailId = BRAM) {
  return renderHookWithProviders(() => ({
    live: useLiveEncounter("dnd5e", CAMPAIGN_ID, board.id),
    summaries: useDnD5eEntitySummaries(CAMPAIGN_ID),
    detail: useDnD5eEntity(detailId),
  }), { user: gm, sessionToken: "gm-token" });
}

type Rendered = ReturnType<typeof renderBoard>["result"];
const listedHp = (result: Rendered, id: number) => result.current.summaries.data?.find(item => item.templateId === id)?.hp;
const boardHp = (result: Rendered, id: number) => result.current.live.encounter?.entities.find(item => item.templateId === id)?.hp;

async function readyBoard(detailId = BRAM) {
  const rendered = renderBoard(detailId);
  const { result } = rendered;
  await waitFor(() => expect(result.current.live.isLifecycleReady).toBe(true));
  await waitFor(() => expect(result.current.live.encounter).not.toBeNull());
  await waitFor(() => expect(result.current.detail.data).toBeDefined());
  await waitFor(() => expect(result.current.summaries.data).toBeDefined());
  return rendered;
}

let version = 3;
beforeEach(() => { version = 3; });
const operationAt = (at: number, appliedEvents: DnD5eEncounterEvent[], causedByRequestId?: string): EncounterOperation<DnD5eEncounterEvent> => ({
  encounterId: board.id, operationId: `op-${at}`, version: at, createdAt: "2026-11-29T00:00:00.000Z", appliedEvents, causedByRequestId,
});
const operate = (...appliedEvents: DnD5eEncounterEvent[]) => act(async () => {
  version += 1;
  fakeSocket("/encounter").serverEmit("encounter:operation", operationAt(version, appliedEvents));
});

describe("released PCs read their carried HP again", () => {
  test("ending the fight brings Bram's list entry, detail and board to the 40 max HP the board carried, without a template signal", async () => {
    const { result } = await readyBoard();
    expect([listedHp(result, BRAM), result.current.detail.data?.hp, boardHp(result, BRAM)]).toEqual([30, 30, 30]);

    // The End commits the board's 40 max HP to Bram's character before the operation is broadcast.
    stored[BRAM] = { ...stored[BRAM], hp: 40 };
    await operate({ type: "endCombat", values: {} });

    // No encounter:templateUpdated arrives: the operation alone refreshes them.
    await waitFor(() => expect([listedHp(result, BRAM), result.current.detail.data?.hp, boardHp(result, BRAM)]).toEqual([40, 40, 40]));
  });

  test("removing Bram's running copy reads Bram again, though the new state no longer holds him", async () => {
    const { result } = await readyBoard();
    stored[BRAM] = { ...stored[BRAM], hp: 40 };
    await operate({ type: "removeEntity", values: { instanceId: 0 } });

    await waitFor(() => expect([listedHp(result, BRAM), result.current.detail.data?.hp]).toEqual([40, 40]));
    expect(result.current.live.encounter?.entities.map(item => item.templateId)).toEqual([GOBLIN]);
  });

  test("a player whose board loses Bram sees no failure, though Bram may not be read once he is off it", async () => {
    const onBoard = () => version === 3;
    const asked: number[][] = [];
    server.use(http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      const { entityIds } = await request.json() as { entityIds: number[] };
      asked.push(entityIds);
      return json({ entities: entityIds.filter(id => id !== BRAM || onBoard()).map(id => stored[id]) });
    }));
    const { result, queryClient } = renderHookWithProviders(() => useLiveEncounter("dnd5e", CAMPAIGN_ID, board.id, board),
      { user: testUser({ id: 2, isGm: false }), sessionToken: "player-token" });
    await waitFor(() => expect(result.current.encounter?.entities).toHaveLength(2));

    await operate({ type: "removeEntity", values: { instanceId: 0 } });
    await waitFor(() => expect(asked.at(-1)).toEqual([BRAM]));
    await waitFor(() => expect(result.current.encounter?.entities.map(item => item.templateId)).toEqual([GOBLIN]));
    // Give a failed read time to be reported.
    await waitFor(() => expect(queryClient.getQueryState(ENTITY_KEYS.template(BRAM))?.status).toBe("error"));
    expect(result.current.lifecycleError).toBeNull();
  });

  test("a copy that leaves while a player's rejoin reads the board does not keep the board shut", async () => {
    const { result } = renderHookWithProviders(() => useLiveEncounter("dnd5e", CAMPAIGN_ID, board.id, board),
      { user: testUser({ id: 2, isGm: false }), sessionToken: "player-token" });
    await waitFor(() => expect(result.current.encounter?.entities).toHaveLength(2));
    const socket = fakeSocket("/encounter");
    act(() => socket.serverDisconnect());

    const asked = Promise.withResolvers<void>(), removed = Promise.withResolvers<void>();
    server.use(http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      const { entityIds } = await request.json() as { entityIds: number[] };
      asked.resolve();
      await removed.promise;
      return json({ entities: entityIds.filter(id => id !== BRAM).map(id => stored[id]) });
    }));
    act(() => socket.serverConnect());
    await asked.promise;
    // The removal commits after the join answered and before its read does.
    await operate({ type: "removeEntity", values: { instanceId: 0 } });
    removed.resolve();

    await waitFor(() => expect(result.current.isLifecycleReady).toBe(true));
    await waitFor(() => expect(result.current.encounter?.entities.map(item => item.templateId)).toEqual([GOBLIN]));
    expect(result.current.lifecycleError).toBeNull();
  });

  test("a rejoined board whose details could not be read again is held with a retry, never shown as current", async () => {
    const { result } = renderHookWithProviders(() => useLiveEncounter("dnd5e", CAMPAIGN_ID, board.id, board),
      { user: testUser({ id: 2, isGm: false }), sessionToken: "player-token" });
    await waitFor(() => expect(result.current.encounter?.entities).toHaveLength(2));
    const socket = fakeSocket("/encounter");
    act(() => socket.serverDisconnect());

    // The goblin was removed, edited and added back. The first read falls between, the next ones fail.
    let reads = 0, down = true;
    stored[GOBLIN] = template(GOBLIN, "Goblin boss", "creature", 24);
    joined = { ...fight(), version: 5 };
    joined.entityStates[1] = entity({ instanceId: 2, templateId: GOBLIN, maxHp: 24, currentHp: 24 });
    server.use(http.post("/api/dnd5e/entities/batch", async ({ request }) => {
      const { entityIds } = await request.json() as { entityIds: number[] };
      reads += 1;
      if (reads > 1 && down) return apiError(503, "Busy");
      return json({ entities: entityIds.filter(id => reads > 1 || id !== GOBLIN).map(id => stored[id]) });
    }));
    act(() => socket.serverConnect());
    await waitFor(() => expect(result.current.hold?.failed).toBe(true));
    expect(result.current.isLifecycleReady).toBe(true);

    down = false;
    act(() => result.current.hold!.retry());
    await waitFor(() => expect(result.current.encounter?.entities.map(({ name, maxHp }) => [name, maxHp])).toContainEqual(["Goblin boss", 24]));
    expect(result.current.hold).toBeUndefined();
  });

  test("a Start, which replaces the campaign's selected board, reads every cached PC again, also one from that other board", async () => {
    joined = state(1, {
      id: board.id, version: 3, phase: "setup",
      entityStates: [entity({ instanceId: 0, templateId: GOBLIN, maxHp: 7, currentHp: 7 })],
    });
    // Cora was released from the replaced board; this client cannot know which PCs that board had.
    const { result } = await readyBoard(CORA);
    expect([listedHp(result, CORA), result.current.detail.data?.hp]).toEqual([28, 28]);

    stored[CORA] = { ...stored[CORA], hp: 35 };
    await operate({ type: "startCombat", values: {} });

    await waitFor(() => expect([listedHp(result, CORA), result.current.detail.data?.hp]).toEqual([35, 35]));
  });

  test("ordinary damage and a refused removal read no template again", async () => {
    const { result, queryClient } = await readyBoard();
    const reads = templateReads;
    const refreshed = () => [
      queryClient.getQueryState(ENTITY_KEYS.template(BRAM))?.isInvalidated,
      queryClient.getQueryState(ENTITY_KEYS.summaries({ userId: gm.id, isGm: true, campaignId: CAMPAIGN_ID }))?.isInvalidated,
    ];

    await operate({ type: "damage", values: { targetId: 0, amount: 5 } });
    await waitFor(() => expect(result.current.live.encounter?.entities[0].currentHp).toBe(20));

    let removal!: Promise<void>;
    act(() => { removal = Promise.resolve(result.current.live.actions.global.removeEntity(0)); });
    await waitFor(() => expect(fakeSocket("/encounter").emitsOf("encounter:request")).toHaveLength(1));
    await act(async () => {
      fakeSocket("/encounter").ack("encounter:request", { success: false, error: "Not allowed" });
      await removal;
    });
    await waitFor(() => expect(result.current.live.commandError).toBe("Not allowed"));

    expect(refreshed()).toEqual([false, false]);
    expect(templateReads).toBe(reads);
    expect([listedHp(result, BRAM), result.current.detail.data?.hp, boardHp(result, BRAM)]).toEqual([30, 30, 30]);
  });
});

test("a snapshot overtaking buffered changes never delivers them as live feedback", async () => {
  const live: number[] = [];
  const receive = (_state: DnD5eEncounterState, operation?: EncounterOperation<DnD5eEncounterEvent>) => {
    if (operation) live.push(operation.version);
  };
  const { result } = renderHookWithProviders(() => useLiveEncounter("dnd5e", CAMPAIGN_ID, board.id, undefined, receive),
    { user: gm, sessionToken: "gm-token" });
  await waitFor(() => expect(result.current.isLifecycleReady).toBe(true));
  const hit = { type: "damage", values: { targetId: 0, amount: 1 } } satisfies DnD5eEncounterEvent;
  const send = (version: number) => fakeSocket("/encounter").serverEmit("encounter:operation", operationAt(version, [hit]));
  act(() => send(5));
  joined = { ...joined, version: 5 };
  await act(async () => { await result.current.rejoin(); });
  await waitFor(() => expect(result.current.encounter?.version).toBe(5));
  act(() => { send(5); send(7); send(6); send(6); });
  await waitFor(() => expect(result.current.encounter?.version).toBe(7));
  expect(live).toEqual([6, 7]);
});

describe("releases this session did not apply", () => {
  /** The board's state as the server holds it after Bram's copy was removed at v5. */
  const withoutBram = (phase: DnD5eEncounterState["phase"] = "running"): DnD5eEncounterState => ({
    ...fight(phase), version: 5, entityStates: fight(phase).entityStates.filter(item => item.templateId !== BRAM),
  });

  test("a removal of Bram buffered behind a missing operation and overtaken by the resync still reads Bram again", async () => {
    const { result } = await readyBoard();
    stored[BRAM] = { ...stored[BRAM], hp: 40 };
    joined = withoutBram();
    // v4 never arrives, so v5 waits until the gap resync installs the server's v5 state.
    await act(async () => {
      fakeSocket("/encounter").serverEmit("encounter:operation", operationAt(5, [{ type: "removeEntity", values: { instanceId: 0 } }]));
    });
    await waitFor(() => expect(result.current.live.encounter?.entities.map(item => item.templateId)).toEqual([GOBLIN]));

    await waitFor(() => expect([listedHp(result, BRAM), result.current.detail.data?.hp]).toEqual([40, 40]));
  });

  test("a reconnect after Bram's copy was removed meanwhile reads Bram again", async () => {
    const { result } = await readyBoard();
    const socket = fakeSocket("/encounter");
    act(() => socket.serverDisconnect());
    stored[BRAM] = { ...stored[BRAM], hp: 40 };
    joined = withoutBram();
    act(() => socket.serverConnect());
    await waitFor(() => expect(result.current.live.encounter?.entities.map(item => item.templateId)).toEqual([GOBLIN]));

    await waitFor(() => expect([listedHp(result, BRAM), result.current.detail.data?.hp]).toEqual([40, 40]));
  });

  test("a Start overtaken by the resync reads every cached PC again, also one from the replaced board", async () => {
    joined = state(1, {
      id: board.id, version: 3, phase: "setup",
      entityStates: [entity({ instanceId: 0, templateId: GOBLIN, maxHp: 7, currentHp: 7 })],
    });
    const { result } = await readyBoard(CORA);
    stored[CORA] = { ...stored[CORA], hp: 35 };
    joined = { ...joined, version: 5, phase: "running" };
    await act(async () => {
      fakeSocket("/encounter").serverEmit("encounter:operation", operationAt(5, [{ type: "nextTurn", values: {} }]));
    });
    await waitFor(() => expect(result.current.live.encounter?.phase).toBe("running"));

    await waitFor(() => expect([listedHp(result, CORA), result.current.detail.data?.hp]).toEqual([35, 35]));
  });

  /** A board in setup with only a goblin, so Cora is known only from another board. */
  const setupBoard = (at = 3): DnD5eEncounterState => state(1, {
    id: board.id, version: at, phase: "setup",
    entityStates: [entity({ instanceId: 0, templateId: GOBLIN, maxHp: 7, currentHp: 7 })],
  });

  test("a Start then a reset, buffered behind a missing operation and overtaken by a setup resync, reads Cora from the replaced board again", async () => {
    joined = setupBoard();
    const { result } = await readyBoard(CORA);
    expect([listedHp(result, CORA), result.current.detail.data?.hp]).toEqual([28, 28]);
    const socket = fakeSocket("/encounter");
    const joins = socket.emitsOf("encounter:join").length;

    // The Start commits 35 to Cora from the replaced board; the reset does not undo it.
    stored[CORA] = { ...stored[CORA], hp: 35 };
    joined = setupBoard(6);
    // v4 never arrives, so v5 and v6 wait until the gap resync installs the server's setup v6.
    await act(async () => {
      socket.serverEmit("encounter:operation", operationAt(5, [{ type: "startCombat", values: {} }]));
      socket.serverEmit("encounter:operation", operationAt(6, [{ type: "resetEncounter", values: {} }]));
    });
    await waitFor(() => expect(socket.emitsOf("encounter:join").length).toBeGreaterThan(joins));

    // No encounter:templateUpdated arrives.
    await waitFor(() => expect([listedHp(result, CORA), result.current.detail.data?.hp]).toEqual([35, 35]));
    expect(result.current.live.encounter?.phase).toBe("setup");
  });

  test("an acknowledged Start whose operation never arrived, overtaken by a setup resync after a reset, reads Cora again", async () => {
    joined = setupBoard();
    const { result } = await readyBoard(CORA);
    const socket = fakeSocket("/encounter");
    act(() => { void result.current.live.actions.global.start(); });
    await waitFor(() => expect(socket.emitsOf("encounter:request")).toHaveLength(1));
    const joins = socket.emitsOf("encounter:join").length;

    stored[CORA] = { ...stored[CORA], hp: 35 };
    joined = setupBoard(6);
    await act(async () => {
      socket.ack("encounter:request", { success: true });
      // The Start's v5 is lost; the reset at v6 waits for the gap resync.
      socket.serverEmit("encounter:operation", operationAt(6, [{ type: "resetEncounter", values: {} }]));
    });
    await waitFor(() => expect(socket.emitsOf("encounter:join").length).toBeGreaterThan(joins));

    await waitFor(() => expect([listedHp(result, CORA), result.current.detail.data?.hp]).toEqual([35, 35]));
  });

  test("a gap holding only damage, overtaken by the resync, reads no template again", async () => {
    const { result, queryClient } = await readyBoard();
    const socket = fakeSocket("/encounter");
    const joins = socket.emitsOf("encounter:join").length;
    const reads = templateReads;
    const activity = ENCOUNTER_KEYS.history(gm.id, CAMPAIGN_ID, board.id);
    queryClient.setQueryData(activity, { pages: [], pageParams: [] });
    const damaged = fight();
    joined = { ...damaged, version: 5, entityStates: damaged.entityStates.map(item => (item.instanceId === 0 ? { ...item, currentHp: 15 } : item)) };

    await act(async () => {
      socket.serverEmit("encounter:operation", operationAt(5, [{ type: "damage", values: { targetId: 0, amount: 5 } }]));
    });
    await waitFor(() => expect(socket.emitsOf("encounter:join").length).toBeGreaterThan(joins));
    await waitFor(() => expect(result.current.live.encounter?.entities.find(item => item.templateId === BRAM)?.currentHp).toBe(15));

    expect(queryClient.getQueryState(activity)?.isInvalidated).toBe(true);
    expect([
      queryClient.getQueryState(ENTITY_KEYS.template(BRAM))?.isInvalidated,
      queryClient.getQueryState(ENTITY_KEYS.summaries({ userId: gm.id, isGm: true, campaignId: CAMPAIGN_ID }))?.isInvalidated,
    ]).toEqual([false, false]);
    expect(templateReads).toBe(reads);
  });

  /**
   * The board in a child that closes (Exit or Back), beside the encounter list, Bram's list entry and
   * his detail, which stay shown.
   */
  function renderClosableBoard() {
    const views: { list?: number; listed?: number; detail?: number } = {};
    let live: ReturnType<typeof useLiveEncounter> | undefined;
    const Board = () => {
      live = useLiveEncounter("dnd5e", CAMPAIGN_ID, board.id);
      return null;
    };
    const Views = ({ open }: { open: boolean }) => {
      views.list = useDnD5eEncounterSummaries(CAMPAIGN_ID).data?.[0]?.entityCount;
      views.listed = useDnD5eEntitySummaries(CAMPAIGN_ID).data?.find(item => item.templateId === BRAM)?.hp;
      views.detail = useDnD5eEntity(BRAM).data?.hp;
      return open ? <Board /> : null;
    };
    const rendered = renderWithProviders(<Views open />, { user: gm, sessionToken: "gm-token" });
    return { ...rendered, views, live: () => live!, close: () => rendered.rerender(<Views open={false} />) };
  }

  async function removeBramThenClose() {
    const board = renderClosableBoard();
    await waitFor(() => expect(board.live().isLifecycleReady).toBe(true));
    await waitFor(() => expect([board.views.list, board.views.listed, board.views.detail]).toEqual([2, 30, 30]));
    let removal!: Promise<void>;
    act(() => { removal = Promise.resolve(board.live().actions.global.removeEntity(0)).catch(() => {}); });
    const socket = fakeSocket("/encounter");
    await waitFor(() => expect(socket.emitsOf("encounter:request")).toHaveLength(1));
    const [request] = socket.emitsOf("encounter:request")[0] as [{ requestId: string }];
    // The GM leaves while the removal waits in the server's queue.
    act(() => board.close());
    await waitFor(() => expect(socket.listenerCount("encounter:operation")).toBe(0));
    return { ...board, socket, removal, requestId: request.requestId };
  }

  test("a removal of Bram accepted after the board was left updates the list's count and Bram's HP", async () => {
    const { views, socket, removal, requestId } = await removeBramThenClose();
    const reads = { encounters: encounterReads, templates: templateReads };

    // The server commits: the operation reaches no listener, then the request is acknowledged.
    stored[BRAM] = { ...stored[BRAM], hp: 40 };
    joined = withoutBram();
    await act(async () => {
      socket.serverEmit("encounter:operation", operationAt(4, [{ type: "removeEntity", values: { instanceId: 0 } }], requestId));
      socket.ack("encounter:request", { success: true });
      await removal;
    });

    await waitFor(() => expect([views.list, views.listed, views.detail]).toEqual([1, 40, 40]));
    expect(encounterReads).toBeGreaterThan(reads.encounters);
    expect(templateReads).toBeGreaterThan(reads.templates);
  });

  test("a removal acknowledged while its operation waits behind a missing one, then the board left, reads Bram again", async () => {
    const board = renderClosableBoard();
    await waitFor(() => expect(board.live().isLifecycleReady).toBe(true));
    await waitFor(() => expect([board.views.listed, board.views.detail]).toEqual([30, 30]));
    let removal!: Promise<void>;
    act(() => { removal = Promise.resolve(board.live().actions.global.removeEntity(0)).catch(() => {}); });
    const socket = fakeSocket("/encounter");
    await waitFor(() => expect(socket.emitsOf("encounter:request")).toHaveLength(1));
    const [request] = socket.emitsOf("encounter:request")[0] as [{ requestId: string }];

    // v4 is missing, so the removal at v5 is buffered; the GM leaves before the gap resync.
    const joins = socket.emitsOf("encounter:join").length;
    stored[BRAM] = { ...stored[BRAM], hp: 40 };
    await act(async () => {
      socket.serverEmit("encounter:operation", operationAt(5, [{ type: "removeEntity", values: { instanceId: 0 } }], request.requestId));
      socket.ack("encounter:request", { success: true });
      await removal;
    });
    act(() => board.close());

    await waitFor(() => expect([board.views.listed, board.views.detail]).toEqual([40, 40]));
    expect(socket.emitsOf("encounter:join")).toHaveLength(joins);
  });

  test("a removal refused after the board was left reads nothing again", async () => {
    const { views, socket, removal } = await removeBramThenClose();
    const reads = { encounters: encounterReads, templates: templateReads };

    await act(async () => {
      socket.ack("encounter:request", { success: false, error: "Not allowed" });
      await removal;
    });

    expect([encounterReads, templateReads]).toEqual([reads.encounters, reads.templates]);
    expect([views.list, views.listed, views.detail]).toEqual([2, 30, 30]);
  });

  test("a removal that got no answer after the board was left reads Bram again, since it may have applied, and sends nothing again", async () => {
    const { views, socket, removal } = await removeBramThenClose();
    const reads = { encounters: encounterReads, templates: templateReads };
    stored[BRAM] = { ...stored[BRAM], hp: 40 };
    joined = withoutBram();

    await act(async () => {
      socket.ack("encounter:request");
      await removal;
    });

    await waitFor(() => expect([views.list, views.listed, views.detail]).toEqual([1, 40, 40]));
    expect(encounterReads).toBeGreaterThan(reads.encounters);
    expect(templateReads).toBeGreaterThan(reads.templates);
    expect(socket.emitsOf("encounter:request")).toHaveLength(1);
  });

  async function removeBramWhileOpen() {
    const board = renderClosableBoard();
    await waitFor(() => expect(board.live().isLifecycleReady).toBe(true));
    await waitFor(() => expect([board.views.list, board.views.listed, board.views.detail]).toEqual([2, 30, 30]));
    let removal!: Promise<void>;
    act(() => { removal = Promise.resolve(board.live().actions.global.removeEntity(0)).catch(() => {}); });
    const socket = fakeSocket("/encounter");
    await waitFor(() => expect(socket.emitsOf("encounter:request")).toHaveLength(1));
    return { ...board, socket, removal };
  }

  test("P09-R4 · a removal whose connection dropped while the board was still open, and the GM left before any reconnect, reads Bram again", async () => {
    const { views, socket, removal, close } = await removeBramWhileOpen();
    const reads = { encounters: encounterReads, templates: templateReads };
    // The server committed it: Bram's HP carried to his template. The reply never comes.
    stored[BRAM] = { ...stored[BRAM], hp: 40 };
    joined = withoutBram();

    // The disconnect settles the request as unanswered while the hook is still current; no rejoin follows.
    await act(async () => { socket.serverDisconnect(); socket.ack("encounter:request"); await removal; });
    expect([views.listed, views.detail]).toEqual([30, 30]);
    const joins = socket.emitsOf("encounter:join").length;

    act(() => close());
    await waitFor(() => expect([views.list, views.listed, views.detail]).toEqual([1, 40, 40]));
    expect(encounterReads).toBeGreaterThan(reads.encounters);
    expect(templateReads).toBeGreaterThan(reads.templates);
    expect(socket.emitsOf("encounter:join")).toHaveLength(joins);
    expect(socket.emitsOf("encounter:request")).toHaveLength(1);
  });

  test("P09-R4 · a removal refused while the board was open, then the GM leaves, reads nothing and writes nothing", async () => {
    const { views, socket, removal, close } = await removeBramWhileOpen();
    const reads = { encounters: encounterReads, templates: templateReads };
    await act(async () => {
      socket.ack("encounter:request", { success: false, error: "Not allowed" });
      await removal;
    });
    act(() => close());
    await waitFor(() => expect(socket.listenerCount("encounter:operation")).toBe(0));
    expect([encounterReads, templateReads]).toEqual([reads.encounters, reads.templates]);
    expect([views.list, views.listed, views.detail]).toEqual([2, 30, 30]);
  });
});

test("running player activity follows commits, control changes and missed versions without reading statistics", async () => {
  const player = testUser({ id: 7, isGm: false });
  let summary = "Damage";
  server.use(http.get("/api/dnd5e/encounters/301/history", () => json({
    encounterId: board.id, runId: "run", version: joined.version, phase: "running", nextCursor: null,
    entries: [{ summary }],
  })));
  const { result } = renderHookWithProviders(() => ({
    live: useLiveEncounter("dnd5e", CAMPAIGN_ID, board.id, board),
    history: useHistory({ userId: player.id, campaignId: CAMPAIGN_ID, encounterId: board.id }),
  }), { user: player, sessionToken: "player-token" });
  const activity = () => result.current.history.entries?.[0]?.summary;
  await waitFor(() => expect(result.current.live.isLifecycleReady && activity()).toBe("Damage"));
  summary = "Healing";
  await operate({ type: "nextTurn", values: {} });
  await waitFor(() => expect(activity()).toBe("Healing"));
  summary = "Control changed";
  act(() => fakeSocket("/encounter").serverEmit("encounter:templateUpdated", { templateId: BRAM }));
  await waitFor(() => expect(activity()).toBe("Control changed"));
  summary = "After gap";
  joined = { ...joined, version: 6 };
  act(() => fakeSocket("/encounter").serverEmit("encounter:operation", operationAt(6, [])));
  await waitFor(() => expect(activity()).toBe("After gap"));
});

test("a restore that cannot replay leaves the drifted board intact until a fresh join", async () => {
  const { result } = await readyBoard();
  const socket = fakeSocket("/encounter");
  socket.autoAck("encounter:join", () => ({ success: false, error: "Resync refused" }));
  await operate({ type: "restoreCombat", values: {
    direction: "before", advanceTurn: false,
    steps: [[{ scope: "entity", instanceId: 0, before: { currentHp: 40 }, after: { currentHp: 20 } }]],
  } });
  await waitFor(() => expect(result.current.live.lifecycleError).toBe("Resync refused"));
  expect(result.current.live.encounter?.version).toBe(3);
  expect(result.current.live.encounter?.entities[0].currentHp).toBe(25);
  joined = { ...fight(), version: 5 };
  joined.entityStates[0].currentHp = 40;
  socket.autoAck("encounter:join", () => ({ success: true, encounterState: joined }));
  await operate({ type: "nextTurn", values: {} });
  await waitFor(() => expect(result.current.live.encounter?.version).toBe(5));
  expect(result.current.live.encounter?.entities[0].currentHp).toBe(40);
  expect(result.current.live.lifecycleError).toBeNull();
});

describe("one HP gesture for several recipients", () => {
  const damage = {
    type: "damage", amount: 3, actionSource: { kind: "combatant", instanceId: 0 }, guardedDamageTargetId: 0,
  } as const;
  const hp = (result: Rendered) => result.current.live.encounter?.entities.map(row => row.currentHp);
  const requests = () => fakeSocket("/encounter").emitsOf("encounter:request").map(([request]) => request as EncounterRequest);

  test("a replay after a rejoin leaves HP alone, and the next equal hit is a new operation", async () => {
    const { result } = await readyBoard();
    const socket = fakeSocket("/encounter");
    const key = Symbol();
    const send = () => result.current.live.actions.hp.applyBatch([0, 1], damage, key);
    socket.autoAck("encounter:request", () => undefined);
    await act(async () => { expect(await send()).toBe(false); });
    const [first] = requests();
    joined = { ...fight(), version: 4 };
    joined.entityStates[0].currentHp = 22;
    joined.entityStates[1].currentHp = 4;
    await act(async () => { await result.current.live.rejoin(); });
    const original = operationAt(4, first.requestedEvents, first.requestId);
    socket.autoAck("encounter:request", () => {
      socket.serverEmit("encounter:operation", original);
      return { success: true };
    });
    await act(async () => { expect(await send()).toBe(true); });
    expect(requests()[1]).toMatchObject({ baseVersion: 4, requestId: first.requestId });
    expect(result.current.live.lastSendOperation()).toMatchObject({ operationId: original.operationId, replayed: true });
    expect(hp(result)).toEqual([22, 4]);

    socket.autoAck("encounter:request", () => ({ success: true }));
    await act(async () => { expect(await send()).toBe(true); });
    expect(requests()[2].requestId).not.toBe(first.requestId);
  });

  test("identical drafts have separate retries and changing the amount starts a new request", async () => {
    const { result } = await readyBoard();
    const first = Symbol(), held = Symbol();
    fakeSocket("/encounter").autoAck("encounter:request", () => undefined);
    const hit = (key: symbol, amount: number) => result.current.live.actions.hp.applyBatch([0, 1], { ...damage, amount }, key);
    await act(async () => {
      await hit(first, 3);
      await hit(held, 3);
      await hit(first, 3);
      await hit(held, 4);
    });
    const [one, two, retry, edited] = requests().map(request => request.requestId);
    expect(retry).toBe(one);
    expect(new Set([one, two, edited]).size).toBe(3);
  });

  test("one ID, no optimistic prefix and no resend when the acknowledged operation is missed", async () => {
    const { result, queryClient } = await readyBoard();
    const socket = fakeSocket("/encounter");
    const activity = ENCOUNTER_KEYS.history(gm.id, CAMPAIGN_ID, board.id);
    queryClient.setQueryData(activity, { pages: [], pageParams: [] });
    const pending = result.current.live.actions.hp.applyBatch([1, 0], damage);
    const [request] = requests();
    expect(requests()).toEqual([expect.objectContaining({
      encounterId: board.id, baseVersion: 3, requestId: expect.any(String),
      requestedEvents: [
        { type: "damage", values: { targetId: 1, amount: 3, source: damage.actionSource } },
        { type: "damage", values: { targetId: 0, amount: 3, source: { kind: "unknown" } } },
      ],
    })]);
    expect(hp(result)).toEqual([25, 7]);
    await act(async () => {
      socket.ack("encounter:request", { success: true });
      expect(await pending).toBe(true);
      socket.serverDisconnect();
    });
    expect(hp(result)).toEqual([25, 7]);
    expect(result.current.live.isLifecycleReady).toBe(false);
    joined = { ...fight(), version: 4 };
    joined.entityStates[0].currentHp = 22;
    joined.entityStates[1].currentHp = 4;
    act(() => socket.serverConnect());
    await waitFor(() => expect(hp(result)).toEqual([22, 4]));
    expect(queryClient.getQueryState(activity)?.isInvalidated).toBe(true);
    act(() => socket.serverEmit("encounter:operation", operationAt(4, request.requestedEvents, request.requestId)));
    expect(hp(result)).toEqual([22, 4]);
    expect(requests()).toEqual([request]);
  });

  test("only the canonical operation changes HP, once, even when it arrives before the answer", async () => {
    const { result } = await readyBoard();
    const socket = fakeSocket("/encounter");
    const pending = result.current.live.actions.hp.applyBatch([0, 1], damage);
    const [request] = requests();
    const operation = operationAt(4, [
      { type: "damage", values: { targetId: 0, amount: 2 } },
      { type: "damage", values: { targetId: 1, amount: 7 } },
      { type: "moveToGrave", values: { targetId: 1 } },
    ], request.requestId);
    act(() => socket.serverEmit("encounter:operation", operation));
    await waitFor(() => expect(hp(result)).toEqual([23, 0]));
    expect(result.current.live.encounter?.entities[1].inGrave).toBe(true);
    await act(async () => {
      socket.ack("encounter:request", { success: true });
      expect(await pending).toBe(true);
      socket.serverEmit("encounter:operation", operation);
    });
    expect(hp(result)).toEqual([23, 0]);
  });

  describe("that fails", () => {
    const socket = () => fakeSocket("/encounter");
    const hit = (result: Rendered, target = 0) => result.current.live.actions.hp.applyBatch([target], damage);
    /** Sends a hit and returns the callback that Socket.IO calls with an error, or with the answer. */
    function holdHit(result: Rendered, target?: number) {
      let answer!: (error: Error | null, response?: unknown) => void;
      const timeout = vi.spyOn(socket(), "timeout").mockReturnValueOnce({
        emit: (event, ...args) => {
          answer = args.pop() as typeof answer;
          return socket().emit(event, ...args);
        },
      });
      const settled = hit(result, target);
      expect(timeout).toHaveBeenLastCalledWith(10_000);
      return { settled, answer };
    }

    test.each(["timeout", "disconnect", "refusal"])("settles at once as not applied after a %s, with nothing sent or joined for it", async kind => {
      const { result } = await readyBoard();
      const joins = socket().emitsOf("encounter:join").length;
      const { settled, answer } = holdHit(result);
      await act(async () => {
        if (kind === "disconnect") socket().serverDisconnect();
        if (kind === "refusal") answer(null, { success: false, error: "Target unavailable" });
        else answer(new Error("operation has timed out"));
        expect(await settled).toBe(false);
      });
      const wording = kind === "refusal" ? /^Target unavailable$/ : /did not answer.*may have applied.*Check the board/;
      expect(result.current.live.commandError).toMatch(wording);
      expect(result.current.live.lastSendUnconfirmed()).toBe(kind !== "refusal");
      expect(socket().emitsOf("encounter:join")).toHaveLength(joins);

      // The reconnect is when the player looks at the board again, so the message outlives it.
      if (kind === "disconnect") act(() => socket().serverConnect());
      await waitFor(() => expect(result.current.live.isLifecycleReady).toBe(true));
      expect(result.current.live.commandError).toMatch(wording);
      expect(requests()).toHaveLength(1);
      socket().autoAck("encounter:request", () => ({ success: true }));
      await act(async () => { expect(await hit(result)).toBe(true); });
      expect(new Set(requests().map(({ requestId }) => requestId)).size).toBe(2);
      expect(result.current.live.commandError).toBeNull();
    });

    test("without an answer reaches the board through its operation and is announced no further", async () => {
      const { result } = await readyBoard();
      const first = holdHit(result);
      const second = holdHit(result, 1);
      await act(async () => {
        first.answer(new Error("operation has timed out"));
        second.answer(new Error("operation has timed out"));
        expect(await Promise.all([first.settled, second.settled])).toEqual([false, false]);
      });
      const [hitOne, hitTwo] = requests();
      await act(async () => {
        socket().serverEmit("encounter:operation", operationAt(4, hitOne.requestedEvents as DnD5eEncounterEvent[], hitOne.requestId));
        socket().serverEmit("error", { code: "REQUEST_FAILED", message: "Refused", requestId: hitTwo.requestId, timestamp: 0 });
      });
      expect(hp(result)).toEqual([22, 7]);
      expect(result.current.live.commandError).toMatch(/may have applied/);
    });

    test("over a lost connection sends nothing, and a join that connection left behind does not reopen the board", async () => {
      const { result } = await readyBoard();
      const templates = Promise.withResolvers<void>();
      let reads = 0;
      server.use(http.post("/api/dnd5e/entities/batch", async () => {
        reads++;
        await templates.promise;
        return json({ entities: Object.values(stored) });
      }));
      joined = { ...joined, entityStates: [...joined.entityStates, entity({ instanceId: 2, templateId: CORA, maxHp: 28, currentHp: 28 })] };
      act(() => { socket().serverDisconnect(); socket().serverConnect(); });
      await waitFor(() => expect(reads).toBe(1));
      act(() => socket().serverDisconnect());
      await act(async () => templates.resolve());
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
      expect(result.current.live.isLifecycleReady).toBe(false);
      await act(async () => { expect(await hit(result)).toBe(false); });
      expect(requests()).toHaveLength(0);
      expect(result.current.live.lifecycleError).toBe("Not connected to the encounter");

      act(() => socket().serverConnect());
      await waitFor(() => expect(result.current.live.isLifecycleReady).toBe(true));
      void hit(result);
      expect(requests()).toHaveLength(1);
    });
  });

  test("a late acceptance after leaving marks the missed activity stale without restoring the board", async () => {
    const { result, queryClient, unmount } = await readyBoard();
    const activity = ENCOUNTER_KEYS.history(gm.id, CAMPAIGN_ID, board.id);
    queryClient.setQueryData(activity, { pages: [], pageParams: [] });
    const pending = result.current.live.actions.hp.applyBatch([0, 1], damage);
    unmount();
    expect(queryClient.getQueryState(activity)?.isInvalidated).toBe(false);
    fakeSocket("/encounter").ack("encounter:request", { success: true });
    expect(await pending).toBe(true);
    expect(queryClient.getQueryState(activity)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryData(ENCOUNTER_KEYS.state(board.id))).toBeUndefined();
  });

  test("empty, duplicate and oversized selections refuse the whole gesture before sending", async () => {
    const { result } = await readyBoard();
    for (const ids of [[], [0, 1, 0], Array.from({ length: 501 }, (_, i) => i)]) {
      expect(await result.current.live.actions.hp.applyBatch(ids, damage)).toBe(false);
    }
    expect(requests()).toEqual([]);
    expect(hp(result)).toEqual([25, 7]);
  });

  test.each(["removed", "hidden"])("a %s second target leaves the first untouched on refusal", async reason => {
    const player = testUser({ id: 7, isGm: false });
    stored[BRAM].controllerUserIds = [player.id];
    const { result } = renderHookWithProviders(() => useLiveEncounter("dnd5e", CAMPAIGN_ID, board.id, board), { user: player });
    await waitFor(() => expect(result.current.encounter?.entities).toHaveLength(2));
    const pending = result.current.actions.hp.applyBatch([0, 1], {
      type: "heal", amount: 4, actionSource: { kind: "unknown" },
    });
    await operate(reason === "removed"
      ? { type: "removeEntity", values: { instanceId: 1 } }
      : { type: "setHidden", values: { targetId: 1, hidden: true } });
    await act(async () => {
      fakeSocket("/encounter").ack("encounter:request", { success: false, error: "Target unavailable" });
      expect(await pending).toBe(false);
    });
    expect(result.current.commandError).toBe("Target unavailable");
    expect(requests()).toHaveLength(1);
    await waitFor(() => expect(result.current.encounter?.version).toBe(4));
    expect(result.current.encounter?.entities.map(row => row.currentHp)).toEqual(reason === "removed" ? [25] : [25, 7]);
  });

  test("temp HP and roster edits retain their opening version while a delta can follow a newer operation", async () => {
    const { result } = await readyBoard();
    const { actions } = result.current.live;
    const temp = { type: "setTempHp", tempHp: 0, expectedVersion: 3, actionSource: damage.actionSource } as const;
    const commands = [0, 1].map(instanceId => ({ type: "initiative" as const, instanceId, initiative: 13 }));
    fakeSocket("/encounter").autoAck("encounter:request", () => ({ success: true }));
    await act(async () => {
      expect(await actions.hp.applyBatch([0, 1], temp)).toBe(true);
      expect(await actions.applyRosterBatch(3, commands)).toBe(true);
    });
    expect(requests()[0].requestedEvents).toEqual([0, 1].map(targetId => ({
      type: "setTempHp", values: { targetId, tempHp: 0, source: temp.actionSource },
    })));
    expect(requests()[1].requestedEvents).toEqual(commands.map(command => ({
      type: "roster", values: { expectedVersion: 3, command },
    })));
    await operate({ type: "damage", values: { targetId: 1, amount: 1 } });
    await act(async () => {
      expect(await actions.hp.applyBatch([0, 1], temp)).toBe(false);
      expect(await actions.applyRosterBatch(3, commands)).toBe(false);
      expect(await actions.hp.applyBatch([0, 1], damage)).toBe(true);
    });
    expect(requests().map(request => request.baseVersion)).toEqual([3, 3, 4]);
  });

  test("an added effect goes out with the version it was opened at, while an edit of one is refused on a moved board", async () => {
    const { result } = await readyBoard();
    const { effects } = result.current.live.actions;
    fakeSocket("/encounter").autoAck("encounter:request", () => ({ success: true }));
    await operate({ type: "damage", values: { targetId: 1, amount: 1 } });
    const add = { type: "apply", source: 0, targets: [{ instanceId: 1 }], preset: { name: "Ward", concentration: true } } satisfies ApplicationIntent;
    await act(async () => {
      expect(await effects.apply(3, add)).toBe(true);
      expect(await effects.apply(3, { ...add, concentration: "replace", replaces: { source: 0, manual: true, applications: [] } })).toBe(true);
      expect(await effects.apply(3, { ...add, concentration: "replace" })).toBe(false);
      expect(await effects.apply(3, { type: "remove", applicationId: 1, revision: 1 })).toBe(false);
      expect(await effects.apply(3, { type: "endConcentration", instanceId: 0 })).toBe(false);
    });
    expect(result.current.live.encounter?.version).toBe(4);
    expect(requests().map(request => request.baseVersion)).toEqual([3, 3]);
  });

  test("a shared turn keeps pin, acting credit and recipients separate and drops a parked bound PC", async () => {
    joined = state(4, {
      ...fight(), nextInstanceId: 4, initiativeOrder: [0, 1, 2, 3],
      entityStates: [fight().entityStates[0], ...[1, 2, 3].map(instanceId => entity({ instanceId, templateId: GOBLIN }))],
      roster: {
        version: 1, nextGroupId: 2, lastCopyNumber: { [BRAM]: 1, [GOBLIN]: 3 },
        groups: [{ id: 1, memberIds: [0, 1, 2, 3], name: "Scouts", initiative: 20, initiativeEntered: true, rollerId: 2 }],
        schedule: { actNext: [], remaining: [] },
      },
    });
    server.use(http.get("/api/dnd5e/encounters/301/history", () => json({
      encounterId: board.id, runId: "fight", version: joined.version, phase: "running", entries: [], nextCursor: null,
    })));
    const socket = fakeSocket("/encounter");
    socket.autoAck("encounter:request", () => ({ success: true }));
    const { result } = renderHookWithProviders(() => useLiveEncounterController({
      system: "dnd5e", campaignId: CAMPAIGN_ID, encounterId: board.id, isGm: true,
    }), { user: gm, campaigns: [testCampaign({ id: CAMPAIGN_ID })], route: "/encounter-manager/11/301" });
    await waitFor(() => expect(result.current.orderedEntities).toHaveLength(4));
    act(() => result.current.handleSelectEntity(1));
    act(() => result.current.handleTogglePin());
    const hit = () => result.current.actions.hp.applyBatch([2, 3], {
      ...damage, actionSource: result.current.actionSource,
      guardedDamageTargetId: result.current.sourceKey === "auto" ? result.current.autoCombatant?.instanceId : undefined,
    });
    await act(async () => { expect(await hit()).toBe(true); });
    act(() => result.current.setSourceOverride({ scope: result.current.sourceScope, key: "0" }));
    await act(async () => { expect(await hit()).toBe(true); });
    expect(result.current.effectiveIsPinned && result.current.selectedEntityId).toBe(1);
    expect(requests().map(request => request.requestedEvents)).toEqual(
      [{ kind: "unknown" }, damage.actionSource].map(source => [2, 3].map(targetId => ({
        type: "damage", values: { targetId, amount: 3, source },
      })))
    );
    await operate({ type: "rosterChange", values: { type: "park", memberIds: [0] } });
    // Parking the only PC leaves a pooled group of three copies of the same NPC.
    await waitFor(() => expect(result.current.actionSource).toEqual({ kind: "group", groupId: 1 }));
    const parked = result.current.encounter!.entities.find(row => row.instanceId === 0)!;
    expect(parked).toMatchObject({ inReserve: true, pcCarryRevision: 1 });
    expect(result.current.canAdjustHpOf(parked)).toBe(false);
    expect(result.current.sourceCombatants.map(row => row.instanceId)).not.toContain(0);
  });
});
