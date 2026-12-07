import { act, waitFor } from "@testing-library/react";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DnD5eEncounterState, DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderHookWithProviders, testUser } from "src/test/render.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { ENTITY_KEYS } from "../api/dnd5e/entities/query/keys.js";
import { useDnD5eEntity, useDnD5eEntitySummaries } from "../api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { useLiveEncounter } from "./useLiveEncounter.js";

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
  joined = fight();
  server.use(
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [board] })),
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
const operate = (...appliedEvents: DnD5eEncounterEvent[]) => act(async () => {
  version += 1;
  const operation: EncounterOperation<DnD5eEncounterEvent> = {
    encounterId: board.id, operationId: `op-${version}`, version, createdAt: "2026-11-29T00:00:00.000Z", appliedEvents,
  };
  fakeSocket("/encounter").serverEmit("encounter:operation", operation);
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
