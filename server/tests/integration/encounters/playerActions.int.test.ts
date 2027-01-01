import { reactionMark, reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import { confirmation, reviewed } from "../../fixtures/lifecycle.js";
import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import type { Socket } from "socket.io-client";
import type { RowDataPacket } from "mysql2";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { EncounterJoinAck, EncounterOperation } from "shared/sockets/encounters/types.js";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import encounterService from "src/api/encounters/encounterService.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { currentSlot } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { turnRequest } from "../../fixtures/encounters.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { emitWithAck, startSocketServer, waitForEvent } from "../../support/socket.js";

type Agent = ReturnType<typeof createHttpAgent>;
type Account = Awaited<ReturnType<typeof createGm>>;
type Ack = { success: boolean; error?: string };

async function createEncounter(gm: Account, campaignId: number, name: string): Promise<number> {
  return encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"),
    campaign_id: campaignId,
    name,
    gm_notes: [],
  }, gm.user);
}

async function createEntity(agent: Agent, gm: Account, name: string, role: "pc" | "npc" | "creature", controllers: number[] = []) {
  const response = await asToken(agent.post("/api/dnd5e/entities"), gm.token)
    .send({ data: { name: `${name} ${randomUUID().slice(0, 6)}`, role, hp: 20,
      ...(role === "npc" && { settings: { combat: { deathSaves: true } } }),
    }, placement: { campaignIds: null, hidden: false } })
    .expect(201);
  const entity = (response.body as { entity: DnD5eEntityDetails }).entity;
  if (controllers.length) {
    await asToken(agent.put(`/api/dnd5e/entities/${entity.templateId}/controllers`), gm.token).send({ userIds: controllers }).expect(200);
  }
  return entity;
}

const send = (socket: Socket, encounterId: number, event: DnD5eEncounterEvent, baseVersion?: number) =>
  emitWithAck(socket, "encounter:request", { encounterId, requestId: randomUUID(), requestedEvents: [event],
    ...(baseVersion !== undefined && { baseVersion }) }) as Promise<Ack>;

const join = (socket: Socket, encounterId: number) =>
  emitWithAck(socket, "encounter:join", { encounterId }) as Promise<EncounterJoinAck>;

const phase = (type: "startCombat" | "endCombat" | "resetEncounter"): DnD5eEncounterEvent => ({ type, values: {} });
const add = (entity: DnD5eEntityDetails, hidden = false): DnD5eEncounterEvent =>
  ({ type: "addEntity", values: { templateId: entity.templateId, name: entity.name, hp: entity.hp, ...(hidden ? { hidden } : {}) } });

const addParty: DnD5eEncounterEvent = { type: "addParty", values: {} };
const stored = async (encounterId: number) => (await dnd5eEncounterSnapshotsModel.getSnapshot(encounterId)) as DnD5eEncounterState;
const hpOf = async (encounterId: number) => (await stored(encounterId)).entityStates.map((entity) => entity.currentHp);

const historyOf = async (agent: Agent, account: Account, campaignId: number) =>
  ((await asToken(agent.get(`/api/campaigns/${campaignId}/encounter-history`), account.token).expect(200))
    .body as { encounters: CurrentEncounterDTO[] }).encounters.map((encounter) => encounter.id);

/**
 * Ashes: Bram (PC of `player`), Cora (PC of `other`), a goblin and a hidden lurker in Ambush,
 * started by the GM. `observer` is a member with no character in the fight.
 */
async function runningAmbush() {
  const agent = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const other = await createPlayer();
  const observer = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [player.user, other.user, observer.user] });
  const ambush = await createEncounter(gm, campaign.id, "Ambush");
  const bram = await createEntity(agent, gm, "Bram", "pc", [player.user.id]);
  const cora = await createEntity(agent, gm, "Cora", "pc", [other.user.id]);
  const goblin = await createEntity(agent, gm, "Goblin", "creature");
  const lurker = await createEntity(agent, gm, "Lurker", "creature", [player.user.id]);
  const server = await startSocketServer();
  const gmSocket = await server.connect("/encounter", gm.token);
  const playerSocket = await server.connect("/encounter", player.token);
  const observerSocket = await server.connect("/encounter", observer.token);
  expect(await join(gmSocket, ambush)).toMatchObject({ success: true });
  for (const event of [add(bram), add(cora), add(goblin), add(lurker, true), phase("startCombat")]) {
    expect(await send(gmSocket, ambush, event)).toEqual({ success: true });
  }
  expect(await join(playerSocket, ambush)).toMatchObject({ success: true });
  expect(await join(observerSocket, ambush)).toMatchObject({ success: true });
  // Instance IDs follow the order of addition.
  const ids = { bram: 0, cora: 1, goblin: 2, lurker: 3 };
  /** The GM ends the turn that is on, with the controllers its members have now. */
  const endTurn = async () => {
    const board = await stored(ambush);
    const templates = currentSlot(rosterState(board))!.memberIds.map(id => board.entityStates.find(member => member.instanceId === id)!.templateId);
    const batch = (await asToken(agent.post("/api/dnd5e/entities/batch"), gm.token).send({ entityIds: templates }).expect(200)).body as { entities: DnD5eEntityDetails[] };
    const controllers = templates.map(id => {
      const details = batch.entities.find(entity => entity.templateId === id)!;
      return { controllerUserIds: [...details.controllerUserIds ?? []].sort((a, b) => a - b), controllerRevision: details.controllerRevision ?? 0 };
    });
    return send(gmSocket, ambush, turnRequest(board, (await actionModel.currentRun(ambush, dnd5ePool))!.runId, controllers), board.version);
  };
  return { agent, gm, player, other, campaign, ambush, goblin, server, gmSocket, playerSocket, observerSocket, ids, endTurn };
}

test("a player damages and heals other visible targets, runs only their own character, and is refused everything else", async () => {
  const { ambush, gmSocket, playerSocket, observerSocket, ids } = await runningAmbush();

  // Damage to another player's character reaches every board as an ordinary operation.
  const seenByGm = waitForEvent(gmSocket, "encounter:operation");
  const hit: DnD5eEncounterEvent = { type: "damage", values: { targetId: ids.cora, source: { kind: "combatant", instanceId: ids.bram }, amount: 6 } };
  expect(await send(playerSocket, ambush, hit)).toEqual({ success: true });
  expect(((await seenByGm)[0] as EncounterOperation).appliedEvents).toEqual([hit]);
  expect(await send(playerSocket, ambush, { type: "damage", values: { targetId: ids.goblin, source: { kind: "combatant", instanceId: ids.bram }, amount: 5 } }))
    .toEqual({ success: true });
  expect(await send(playerSocket, ambush, { type: "heal", values: { targetId: ids.cora, source: { kind: "combatant", instanceId: ids.bram }, amount: 2 } }))
    .toEqual({ success: true });

  // Own character: absolute HP, initiative and, once at 0 HP, death saves.
  for (const event of [
    { type: "setInitiative", values: { targetId: ids.bram, initiative: 25 } },
    { type: "setTempHp", values: { targetId: ids.bram, source: { kind: "combatant", instanceId: ids.bram }, tempHp: 3 } },
    { type: "setCurrentHp", values: { targetId: ids.bram, hp: 0 } },
    { type: "setDeathSaves", values: { targetId: ids.bram, successes: 1, failures: 2 } },
  ] satisfies DnD5eEncounterEvent[]) {
    expect(await send(playerSocket, ambush, event)).toEqual({ success: true });
  }
  expect((await stored(ambush)).entityStates).toMatchObject([
    { currentHp: 0, tempHp: 3, initiative: 25, deathSaveSuccesses: 1, deathSaveFailures: 2 },
    { currentHp: 16 },
    { currentHp: 15 },
    { currentHp: 20 },
  ]);
  const before = await stored(ambush);

  // Refused: a hidden target (even their own), another player's absolute HP, death saves of a
  // character that is not making them, maximum HP, unguarded turns and any write by an observer.
  const refusedOperations: EncounterOperation[] = [];
  const recordOperation = (operation: EncounterOperation) => refusedOperations.push(operation);
  playerSocket.on("encounter:operation", recordOperation);
  const refused: [Socket, DnD5eEncounterEvent][] = [
    [playerSocket, { type: "damage", values: { targetId: ids.lurker, amount: 1 } }],
    [playerSocket, { type: "setCurrentHp", values: { targetId: ids.lurker, hp: 1 } }],
    [playerSocket, { type: "setCurrentHp", values: { targetId: ids.cora, hp: 1 } }],
    [playerSocket, { type: "setInitiative", values: { targetId: ids.cora, initiative: 1 } }],
    [playerSocket, { type: "setHp", values: { targetId: ids.bram, hp: 40 } }],
    [playerSocket, { type: "setMaxHp", values: { targetId: ids.bram, hp: 40 } }],
    [playerSocket, { type: "setCurrentHp", values: { targetId: ids.bram, hp: 40 } }],

    [observerSocket, { type: "damage", values: { targetId: ids.goblin, amount: 1 } }],
    [observerSocket, { type: "heal", values: { targetId: ids.cora, amount: 1 } }],
  ];
  for (const socket of [playerSocket, gmSocket]) {
    expect(await send(socket, ambush, { type: "nextTurn", values: {} })).toMatchObject({ success: false });
  }
  for (const [socket, event] of refused) {
    expect(await send(socket, ambush, event)).toEqual({ success: false, error: `Not authorized to perform event: ${event.type}` });
  }
  expect(await send(playerSocket, ambush, { type: "setDeathSaves", values: { targetId: ids.cora, successes: 0, failures: 0 } }))
    .toMatchObject({ success: false });
  expect(await stored(ambush)).toEqual(before);
  expect(refusedOperations).toEqual([]);
  playerSocket.off("encounter:operation", recordOperation);

  const permitted = { type: "setCurrentHp", values: { targetId: ids.bram, hp: 20 } } as const;
  const atMax = waitForEvent(gmSocket, "encounter:operation");
  expect(await send(playerSocket, ambush, permitted)).toEqual({ success: true });
  expect((await atMax)[0]).toMatchObject({ appliedEvents: [permitted] });
  expect((await stored(ambush)).entityStates[ids.bram]).toMatchObject({ currentHp: 20, maxHp: 20 });
  // More than the maximum needs the GM to raise that first.
  const above = { ...permitted, values: { targetId: ids.bram, hp: 40 } };
  expect(await send(gmSocket, ambush, above)).toMatchObject({ success: false });
  expect(await send(gmSocket, ambush, { type: "setMaxHp", values: { targetId: ids.bram, hp: 40 } })).toEqual({ success: true });
  expect((await stored(ambush)).entityStates[ids.bram]).toMatchObject({ currentHp: 20, maxHp: 40 });
  expect(await send(gmSocket, ambush, above)).toEqual({ success: true });
  expect((await stored(ambush)).entityStates[ids.bram]).toMatchObject({ currentHp: 40, maxHp: 40 });
});

test("a player write waiting behind a replacement fails when another fight becomes current", async () => {
  const { agent, gm, campaign, ambush, goblin, server, gmSocket, playerSocket, ids } = await runningAmbush();
  const bridge = await createEncounter(gm, campaign.id, "Bridge");
  const gmOnBridge = await server.connect("/encounter", gm.token);
  expect(await join(gmOnBridge, bridge)).toMatchObject({ success: true });
  expect(await send(gmOnBridge, bridge, add(goblin))).toEqual({ success: true });

  const before = await stored(ambush);
  const operations: EncounterOperation[] = [];
  gmSocket.on("encounter:operation", (operation: EncounterOperation) => operations.push(operation));
  const event: DnD5eEncounterEvent = { type: "damage", values: { targetId: ids.goblin, amount: 4 } };
  const pending = await withTransaction(dnd5ePool, async (blocker) => {
    await blocker.execute("SELECT encounter_id FROM dnd5e.encounter_snapshots WHERE encounter_id = ? FOR UPDATE", [bridge]);
    const start = send(gmOnBridge, bridge, phase("startCombat"));
    void start.catch(() => {});
    await vi.waitFor(async () => {
      const [waits] = await dnd5ePool.execute<RowDataPacket[]>(
        `SELECT 1 FROM performance_schema.data_lock_waits w
         JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID
         WHERE l.OBJECT_SCHEMA = 'dnd5e' AND l.OBJECT_NAME = 'encounter_snapshots'`,
      );
      expect(waits).not.toHaveLength(0);
    });
    const result = send(playerSocket, ambush, event);
    void result.catch(() => {});
    return { start, result };
  });

  expect(await pending.start).toEqual({ success: true });
  expect(await pending.result).toEqual({ success: false, error: "This encounter is no longer the campaign's current encounter" });
  expect((await asToken(agent.get(`/api/campaigns/${campaign.id}/current-encounter`), gm.token).expect(200)).body)
    .toMatchObject({ encounter: { id: bridge } });
  expect(await stored(ambush)).toEqual(before);
  // A fresh join flushes earlier room packets on this socket and also checks the in-memory engine.
  expect(await join(gmSocket, ambush)).toMatchObject({ success: true, encounterState: before });
  expect(operations).toEqual([]);
});

test("Add party waits behind a manual add and preserves deliberate copies", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const campaign = await createCampaign(gm.user);
  const encounterId = await createEncounter(gm, campaign.id, "Bridge");
  const bram = await createEntity(agent, gm, "Bram", "pc");
  const dax = await createEntity(agent, gm, "Dax", "pc");
  for (const character of [bram, dax]) {
    await asToken(agent.put(`/api/campaigns/${campaign.id}/party/${character.templateId}`), gm.token).expect(200);
  }
  const server = await startSocketServer();
  const gmSocket = await server.connect("/encounter", gm.token);
  expect(await join(gmSocket, encounterId)).toMatchObject({ success: true });
  const operations: EncounterOperation[] = [];
  gmSocket.on("encounter:operation", (operation: EncounterOperation) => operations.push(operation));

  const pending = await withTransaction(dnd5ePool, async (blocker) => {
    await blocker.execute("SELECT encounter_id FROM dnd5e.encounter_snapshots WHERE encounter_id = ? FOR UPDATE", [encounterId]);
    const manual = send(gmSocket, encounterId, add(bram));
    try {
      await vi.waitFor(async () => {
        const [waits] = await dnd5ePool.execute<RowDataPacket[]>(
          `SELECT 1 FROM performance_schema.data_lock_waits w
           JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID
           WHERE l.OBJECT_SCHEMA = 'dnd5e' AND l.OBJECT_NAME = 'encounter_snapshots'`,
        );
        expect(waits).not.toHaveLength(0);
      });
      return { results: Promise.all([manual, send(gmSocket, encounterId, addParty)]) };
    } catch (error) {
      void manual.catch(() => {});
      throw error;
    }
  });
  expect(await pending.results).toEqual([{ success: true }, { success: true }]);
  expect(operations.map(op => op.appliedEvents.filter(event => event.type === "addEntity"))).toEqual([[add(bram)], [add(dax)]]);
  const ids = async () => (await stored(encounterId)).entityStates.map(entity => entity.templateId);
  expect(await ids()).toEqual([bram.templateId, dax.templateId]);

  expect(await send(gmSocket, encounterId, add(bram))).toEqual({ success: true });
  expect(await send(gmSocket, encounterId, addParty)).toEqual({ success: true });
  expect(await ids()).toEqual([bram.templateId, dax.templateId, bram.templateId]);
  expect(operations.at(-1)?.appliedEvents).toEqual([]);
});

test("one Add party request adds a large current party and respects campaign and phase", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const ashes = await createCampaign(gm.user, { members: [player.user] });
  const brine = await createCampaign(gm.user);
  const encounterId = await createEncounter(gm, ashes.id, "March");
  const characters = await Promise.all(Array.from({ length: 21 }, (_, index) =>
    createEntity(agent, gm, `PC ${index}`, "pc")));
  const departed = await createEntity(agent, gm, "Former PC", "pc");
  const other = await createEntity(agent, gm, "Brine PC", "pc");
  for (const character of [...characters, departed]) {
    await asToken(agent.put(`/api/campaigns/${ashes.id}/party/${character.templateId}`), gm.token).expect(200);
  }
  await asToken(agent.put(`/api/campaigns/${brine.id}/party/${other.templateId}`), gm.token).expect(200);
  const server = await startSocketServer();
  const gmSocket = await server.connect("/encounter", gm.token);
  expect(await join(gmSocket, encounterId)).toMatchObject({ success: true });

  await asToken(agent.delete(`/api/campaigns/${ashes.id}/party/${departed.templateId}`), gm.token).expect(204);
  const [arrival, ack] = await Promise.all([waitForEvent(gmSocket, "encounter:operation"), send(gmSocket, encounterId, addParty)]);
  expect(ack).toEqual({ success: true });
  expect(arrival[0]).toMatchObject({ appliedEvents: expect.arrayContaining(characters.map(character => add(character))) });
  const ids = (await stored(encounterId)).entityStates.map(entity => entity.templateId);
  expect(ids).toHaveLength(characters.length);
  expect(ids).toEqual(expect.arrayContaining(characters.map(character => character.templateId)));
  expect(await send(gmSocket, encounterId, phase("startCombat"))).toEqual({ success: true });
  expect(await send(gmSocket, encounterId, addParty)).toEqual({ success: false, error: "Add party is only available during setup" });
  const playerSocket = await server.connect("/encounter", player.token);
  expect(await join(playerSocket, encounterId)).toMatchObject({ success: true });
  expect(await send(playerSocket, encounterId, addParty)).toEqual({ success: false, error: "Not authorized to perform event: addParty" });
});

test("buried targets and a player with only buried or hidden combatants must wait for the GM to restore a combatant", async () => {
  const { ambush, gmSocket, playerSocket, ids } = await runningAmbush();
  const amount = { amount: 1 };
  expect(await send(gmSocket, ambush, { type: "moveToGrave", values: { targetId: ids.goblin } }, (await stored(ambush)).version)).toEqual({ success: true });
  for (const type of ["damage", "heal"] as const) {
    expect(await send(playerSocket, ambush, { type, values: { ...amount, targetId: ids.goblin } }))
      .toEqual({ success: false, error: `Not authorized to perform event: ${type}` });
  }
  expect(await send(gmSocket, ambush, { type: "moveToGrave", values: { targetId: ids.bram } }, (await stored(ambush)).version)).toEqual({ success: true });
  const before = await stored(ambush);
  for (const event of [
    { type: "damage", values: { ...amount, targetId: ids.cora } },
    { type: "heal", values: { ...amount, targetId: ids.cora } },
    { type: "setCurrentHp", values: { targetId: ids.bram, hp: 1 } },
    { type: "setTempHp", values: { targetId: ids.bram, tempHp: 1 } },
    { type: "setInitiative", values: { targetId: ids.bram, initiative: 25 } },
    { type: "setDeathSaves", values: { targetId: ids.bram, successes: 0, failures: 0 } },
  ] satisfies DnD5eEncounterEvent[]) {
    expect(await send(playerSocket, ambush, event)).toEqual({ success: false, error: `Not authorized to perform event: ${event.type}` });
  }
  expect(await stored(ambush)).toEqual(before);
  expect(await send(gmSocket, ambush, { type: "restoreFromGrave", values: { targetId: ids.bram, hp: 10 } }, before.version)).toEqual({ success: true });
  expect(await send(playerSocket, ambush, { type: "damage", values: { ...amount, targetId: ids.cora } })).toEqual({ success: true });
});

test("a controlled NPC with concealed HP takes values and death saves only from the GM, while initiative and amount changes stay available", async () => {
  const { agent, gm, player, ambush, gmSocket, playerSocket } = await runningAmbush();
  const companion = await createEntity(agent, gm, "Companion", "npc", [player.user.id]);
  expect(await send(gmSocket, ambush, add(companion))).toEqual({ success: true });
  const targetId = 4;
  const setTemp = (tempHp: number): DnD5eEncounterEvent => ({ type: "setTempHp", values: { targetId, tempHp } });
  const setCurrentHp = { type: "setCurrentHp", values: { targetId, hp: 0 } } as const;
  const setSaves = { type: "setDeathSaves", values: { targetId, successes: 1, failures: 0 } } as const;

  for (const monsterHp of ["status", "hidden"] as const) {
    expect(await send(gmSocket, ambush, { type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp } } } }))
      .toEqual({ success: true });
    expect(await send(gmSocket, ambush, setCurrentHp)).toEqual({ success: true });
    const before = await stored(ambush);
    for (const event of [setCurrentHp, setTemp(4), setSaves]) {
      expect(await send(playerSocket, ambush, event)).toEqual({ success: false, error: `Not authorized to perform event: ${event.type}` });
    }
    expect(await stored(ambush)).toEqual(before);

    expect(await send(gmSocket, ambush, setSaves)).toEqual({ success: true });
    expect(await send(gmSocket, ambush, setTemp(4))).toEqual({ success: true });
    expect((await stored(ambush)).entityStates[targetId]).toMatchObject({ currentHp: 0, tempHp: 4, deathSaveSuccesses: 1 });
    expect(await send(gmSocket, ambush, setTemp(0))).toEqual({ success: true });
    expect(await send(playerSocket, ambush, { type: "setInitiative", values: { targetId, initiative: 24 } })).toEqual({ success: true });
    const amount = { targetId, amount: 2 };
    expect(await send(playerSocket, ambush, { type: "heal", values: amount })).toEqual({ success: true });
    expect(await send(playerSocket, ambush, { type: "damage", values: { ...amount, amount: 1 } })).toEqual({ success: true });
    expect((await stored(ambush)).entityStates[targetId]).toMatchObject({ currentHp: 1, tempHp: 0, initiative: 24 });
  }

  expect(await send(gmSocket, ambush, { type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "exact" } } } }))
    .toEqual({ success: true });
  for (const event of [setCurrentHp, setTemp(3), setSaves]) {
    expect(await send(playerSocket, ambush, event)).toEqual({ success: true });
  }
});

test("a request sent from a board that another start has replaced changes nothing; after End the final board is read-only", async () => {
  const { agent, gm, player, campaign, ambush, goblin, server, playerSocket, ids } = await runningAmbush();
  const previous = await stored(ambush);
  const turn = turnRequest(previous, (await actionModel.currentRun(ambush, dnd5ePool))!.runId, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]);
  const bridge = await createEncounter(gm, campaign.id, "Bridge");
  const gmOnBridge = await server.connect("/encounter", gm.token);
  expect(await join(gmOnBridge, bridge)).toMatchObject({ success: true });
  expect(await send(gmOnBridge, bridge, add(goblin))).toEqual({ success: true });
  expect(await send(gmOnBridge, bridge, phase("startCombat"))).toEqual({ success: true });

  // The player is still in Ambush's room; their damage arrives after Bridge became current.
  const hpBefore = await hpOf(ambush);
  expect(await send(playerSocket, ambush, { type: "damage", values: { targetId: ids.goblin, amount: 4 } }))
    .toEqual({ success: false, error: "This encounter is no longer the campaign's current encounter" });
  expect(await hpOf(ambush)).toEqual(hpBefore);

  expect(await send(playerSocket, ambush, turn, previous.version)).toMatchObject({ success: false, error: expect.stringMatching(/current encounter/) });
  expect(await stored(ambush)).toEqual(previous);

  // Bridge ends and stays the selected board, read-only for players and the GM.
  expect(await join(playerSocket, bridge)).toMatchObject({ success: true });
  expect(await send(gmOnBridge, bridge, await reviewed(bridge, "endCombat"))).toEqual({ success: true });
  const final = await stored(bridge);
  expect(final.phase).toBe("ended");
  expect(await send(playerSocket, bridge, { type: "damage", values: { targetId: 0, amount: 1 } }))
    .toMatchObject({ success: false });
  expect(await send(gmOnBridge, bridge, { type: "damage", values: { targetId: 0, amount: 1 } }))
    .toMatchObject({ success: false, error: expect.stringMatching(/Combat has ended/) });
  expect(await stored(bridge)).toEqual(final);
  expect((await asToken(agent.get(`/api/campaigns/${campaign.id}/current-encounter`), gm.token).expect(200)).body)
    .toMatchObject({ encounter: { id: bridge } });
});

test("history lists ended fights by phase only; players open them read-only; reset and delete take them out", async () => {
  const { agent, gm, player, campaign, ambush, goblin, server, playerSocket, ids } = await runningAmbush();
  const outsider = await createPlayer();
  const elsewhere = await createCampaign(gm.user, { members: [outsider.user] });
  const gmSocket = await server.connect("/encounter", gm.token);
  expect(await join(gmSocket, ambush)).toMatchObject({ success: true });

  // A planned encounter whose status label says completed is still prep.
  const labelled = await createEncounter(gm, campaign.id, "Labelled");
  await asToken(agent.put(`/api/dnd5e/encounters/${labelled}`), gm.token).send({ data: { status: "completed" } }).expect(200);
  expect(await historyOf(agent, player, campaign.id)).toEqual([]);

  expect(await send(gmSocket, ambush, await reviewed(ambush, "endCombat"))).toEqual({ success: true });
  const bridge = await createEncounter(gm, campaign.id, "Bridge");
  expect(await join(gmSocket, bridge)).toMatchObject({ success: true });
  expect(await send(gmSocket, bridge, add(goblin))).toEqual({ success: true });
  expect(await send(gmSocket, bridge, phase("startCombat"))).toEqual({ success: true });
  expect(await send(gmSocket, bridge, await reviewed(bridge, "endCombat"))).toEqual({ success: true });
  expect(await historyOf(agent, player, campaign.id)).toEqual([bridge, ambush]);
  await asToken(agent.get(`/api/campaigns/${campaign.id}/encounter-history`), outsider.token).expect(404);
  expect(await historyOf(agent, gm, elsewhere.id)).toEqual([]);

  // Starting a third fight makes Ambush and Bridge history only; the player can still open both.
  const third = await createEncounter(gm, campaign.id, "Third");
  expect(await join(gmSocket, third)).toMatchObject({ success: true });
  expect(await send(gmSocket, third, add(goblin))).toEqual({ success: true });
  expect(await send(gmSocket, third, phase("startCombat"))).toEqual({ success: true });
  expect(await join(playerSocket, ambush)).toMatchObject({ success: true, encounterState: { phase: "ended" } });
  expect(await send(playerSocket, ambush, { type: "damage", values: { targetId: ids.goblin, amount: 1 } }))
    .toEqual({ success: false, error: "This encounter is no longer the campaign's current encounter" });
  // Neither the label nor membership opens prep; an outsider opens no history.
  expect(await join(playerSocket, labelled)).toMatchObject({ success: false, error: "Encounter not found" });
  const outsiderSocket = await server.connect("/encounter", outsider.token);
  expect(await join(outsiderSocket, ambush)).toMatchObject({ success: false, error: "Encounter not found" });

  // Resetting a past fight (not current) returns it to prep, out of history, and the third stays current.
  expect(await join(gmSocket, ambush)).toMatchObject({ success: true });
  expect(await send(gmSocket, ambush, await reviewed(ambush, "resetEncounter"))).toEqual({ success: true });
  expect(await historyOf(agent, player, campaign.id)).toEqual([bridge]);
  const fresh = await server.connect("/encounter", player.token);
  expect(await join(fresh, ambush)).toMatchObject({ success: false, error: "Encounter not found" });
  await asToken(agent.delete(`/api/dnd5e/encounters/${bridge}`), gm.token).send(await confirmation(bridge, "deleteEncounter")).expect(200);
  expect(await historyOf(agent, player, campaign.id)).toEqual([]);
  expect((await asToken(agent.get(`/api/campaigns/${campaign.id}/current-encounter`), player.token).expect(200)).body)
    .toMatchObject({ encounter: { id: third } });
});

test("opening and unloading an older past fight, or refusing a late GM hit on it, preserves its snapshot and place", async () => {
  const { agent, gm, player, campaign, ambush, goblin, gmSocket, playerSocket, observerSocket, ids } = await runningAmbush();
  expect(await send(gmSocket, ambush, await reviewed(ambush, "endCombat"))).toEqual({ success: true });
  const bridge = await createEncounter(gm, campaign.id, "Bridge");
  expect(await join(gmSocket, bridge)).toMatchObject({ success: true });
  for (const event of [add(goblin), phase("startCombat")]) {
    expect(await send(gmSocket, bridge, event)).toEqual({ success: true });
  }
  expect(await send(gmSocket, bridge, await reviewed(bridge, "endCombat"))).toEqual({ success: true });
  // Distinct ages avoid a wait for timestamp precision. The older snapshot needs load-time defaults.
  await dnd5ePool.execute(
    `UPDATE dnd5e.encounter_snapshots SET snapshot_at = ?, snapshot = JSON_REMOVE(snapshot, '$.settings') WHERE encounter_id = ?`,
    ["2020-01-01 00:00:00", ambush],
  );
  await dnd5ePool.execute("UPDATE dnd5e.encounter_snapshots SET snapshot_at = ? WHERE encounter_id = ?", ["2020-01-02 00:00:00", bridge]);
  expect(await historyOf(agent, player, campaign.id)).toEqual([bridge, ambush]);
  const final = await stored(ambush);

  await encounterEngineManager.discardEngine(ambush);
  expect(await join(playerSocket, ambush)).toMatchObject({ success: true, encounterState: { phase: "ended" } });
  expect(await join(playerSocket, bridge)).toMatchObject({ success: true });
  expect(await join(observerSocket, bridge)).toMatchObject({ success: true });
  await encounterEngineManager.cleanupEngine(ambush, { onlyIfInactive: true });
  expect(encounterEngineManager.hasEngine(ambush)).toBe(false);
  expect(await historyOf(agent, player, campaign.id)).toEqual([bridge, ambush]);

  expect(await join(gmSocket, ambush)).toMatchObject({ success: true });
  expect(await send(gmSocket, ambush, { type: "damage", values: { targetId: ids.goblin, amount: 1 } }))
    .toMatchObject({ success: false, error: expect.stringMatching(/Combat has ended/) });
  // Unloading writes the engine's state, so a hit left in memory would surface here.
  expect(await join(gmSocket, bridge)).toMatchObject({ success: true });
  await encounterEngineManager.cleanupEngine(ambush, { onlyIfInactive: true });
  expect(encounterEngineManager.hasEngine(ambush)).toBe(false);
  expect(await historyOf(agent, player, campaign.id)).toEqual([bridge, ambush]);
  expect((await stored(ambush)).entityStates).toEqual(final.entityStates);
  expect(await join(gmSocket, ambush)).toMatchObject({ success: true, encounterState: {
    phase: "ended", version: final.version, entityStates: final.entityStates,
  } });
  expect((await asToken(agent.get(`/api/campaigns/${campaign.id}/current-encounter`), gm.token).expect(200)).body)
    .toMatchObject({ encounter: { id: bridge } });
});

test("A player settles a save on their own character and removes an effect from it while its source is hidden", async () => {
  const { player, ambush, gmSocket, playerSocket, ids } = await runningAmbush();
  const versioned = async (socket: Socket, event: DnD5eEncounterEvent) => emitWithAck(socket, "encounter:request", {
    encounterId: ambush, requestId: randomUUID(), baseVersion: (await stored(ambush)).version, requestedEvents: [event],
  }) as Promise<Ack>;
  const afflict = (name: string, source: number, ...targets: number[]): DnD5eEncounterEvent => ({ type: "effect", values: {
    type: "apply", source, targets: targets.map(instanceId => ({ instanceId })), preset: { name, saves: [{
      anchor: "target", boundary: "end", ability: "wis", dc: { kind: "fixed", value: 14 },
      onSuccess: "endRecipient", onFailure: "continue",
    }] },
  } });
  expect(await versioned(gmSocket, afflict("Hold", ids.lurker, ids.bram))).toEqual({ success: true });
  expect(await versioned(gmSocket, afflict("Hex", ids.lurker, ids.bram, ids.lurker))).toEqual({ success: true });
  const before = await stored(ambush);
  const [hold, hex] = before.effects!.applications;
  const refusal = { success: false, error: "Not authorized to perform event: effect" };
  const drop = { type: "remove", applicationId: hex.id, revision: hex.revision } as const;
  // Hidden recipients and a hidden source of the player's own choosing stay out of reach.
  expect(await versioned(playerSocket, { type: "effect", values: drop })).toEqual(refusal);
  expect(await versioned(playerSocket, { type: "effect", values: { ...drop, recipientId: hex.recipients[1].id } })).toEqual(refusal);
  expect(await versioned(playerSocket, afflict("Copy", ids.lurker, ids.bram))).toEqual(refusal);
  // Nor may the player add a link to the hidden source that the effect did not have.
  const edit = { type: "edit", applicationId: hold.id, revision: hold.revision } as const;
  expect(await versioned(playerSocket, { type: "effect", values: {
    ...edit, overrides: { concentration: true }, concentration: "replace" } })).toEqual(refusal);
  expect(await versioned(playerSocket, { type: "effect", values: {
    ...edit, overrides: { duration: { kind: "nextTurn", anchor: { instanceId: ids.lurker }, boundary: "end" } } } })).toEqual(refusal);
  expect(await stored(ambush)).toEqual(before);

  expect(await versioned(playerSocket, { type: "effect", values: { ...drop, recipientId: hex.recipients[0].id } }))
    .toEqual({ success: true });
  const board = await stored(ambush);
  const [prompt] = pendingForTurn(rosterState(board));
  const turn = turnRequest(board, (await actionModel.currentRun(ambush, dnd5ePool))!.runId,
    [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]);
  expect(await versioned(playerSocket, { type: "advanceTurn", values: { ...turn.values, pendingIds: [String(prompt.id)],
    resolutions: [{ pendingId: prompt.id, revision: prompt.revision, outcome: "success" }] } })).toEqual({ success: true });
  const after = await stored(ambush);
  expect(after.currentTurn).toBe(1);
  expect(after.effects!.pending).toEqual([]);
  expect(after.effects!.applications.map(app => [app.snapshot.name, app.recipients.map(row => row.instanceId)]))
    .toEqual([["Hex", [ids.lurker]]]);
});

test("a manual reaction mark follows the board's authority, persists for a joiner, and only a member's own turn start refreshes it", async () => {
  const { gm, ambush, gmSocket, playerSocket, observerSocket, server, ids, endTurn } = await runningAmbush();
  const mark = async (target: number, used = true) => reactionMark(await stored(ambush), target, used);
  const markNow = async (socket: Socket, target: number, used = true) => send(socket, ambush, await mark(target, used), (await stored(ambush)).version);
  const allFlags = (board: DnD5eEncounterState) => board.entityStates.map(member => reactionSpent(board, member.instanceId));
  const flags = async () => allFlags(await stored(ambush));
  const refusal = { success: false, error: "Not authorized to perform event: setSpend" };

  // A player marks and corrects their own character in one event. Nothing else about the board changes.
  const seen = waitForEvent(gmSocket, "encounter:operation"), first = await mark(ids.bram);
  expect(await send(playerSocket, ambush, first, (await stored(ambush)).version)).toEqual({ success: true });
  expect(((await seen)[0] as EncounterOperation).appliedEvents).toEqual([first]);
  expect(await flags()).toEqual([true, false, false, false]);
  const marked = await stored(ambush);
  expect(await markNow(playerSocket, ids.bram, false)).toEqual({ success: true });
  expect(await markNow(playerSocket, ids.bram)).toEqual({ success: true });
  const again = await stored(ambush);
  expect(again).toEqual({ ...marked, version: again.version });

  // A teammate's character, an unrelated creature, a hidden character of their own, an observer and a malformed mark.
  const before = await stored(ambush);
  for (const [socket, target] of [[playerSocket, ids.cora], [playerSocket, ids.goblin], [playerSocket, ids.lurker], [observerSocket, ids.bram]] as const) {
    expect(await markNow(socket, target)).toEqual(refusal);
  }
  expect(await send(playerSocket, ambush, { type: "setSpend", values: { ...(await mark(ids.bram)).values, used: "yes" } } as never, (await stored(ambush)).version)).toMatchObject({ success: false });
  expect(await stored(ambush)).toEqual(before);

  // The GM corrects anyone's, including one the table cannot see.
  for (const target of [ids.cora, ids.goblin, ids.lurker]) expect(await markNow(gmSocket, target)).toEqual({ success: true });
  expect(await flags()).toEqual([true, true, true, true]);

  // A joiner receives the persisted marks.
  const joiner = await server.connect("/encounter", gm.token);
  const joined = async () => {
    const ack = await join(joiner, ambush);
    if (!ack.success) throw new Error(ack.error);
    return ack.encounterState as DnD5eEncounterState;
  };
  expect(allFlags(await joined())).toEqual([true, true, true, true]);

  // Ending a turn refreshes only the members whose turn begins: Cora, then the goblin, then the lurker, then Bram.
  for (const expected of [[true, false, true, true], [true, false, false, true], [true, false, false, false], [false, false, false, false]]) {
    expect(await endTurn()).toEqual({ success: true });
    expect(await flags()).toEqual(expected);
  }
  // A mark sent before a turn began cannot spend the reaction that turn refreshed. A fresh one still can.
  expect(await markNow(gmSocket, ids.cora)).toEqual({ success: true });
  const stale = await mark(ids.cora);
  expect(await endTurn()).toEqual({ success: true });
  const refreshed = await stored(ambush);
  expect(reactionSpent(refreshed, ids.cora)).toBe(false);
  expect(await send(playerSocket, ambush, stale, refreshed.version)).toMatchObject({ success: false });
  expect(await send(gmSocket, ambush, stale, refreshed.version)).toMatchObject({ success: false });
  expect(await stored(ambush)).toEqual(refreshed);
  expect(await markNow(gmSocket, ids.cora)).toEqual({ success: true });
  expect(reactionSpent(await stored(ambush), ids.cora)).toBe(true);
  // The client replay of those turns agrees with the stored board.
  expect(await joined()).toEqual(await stored(ambush));

  // After End nobody marks anything.
  expect(await send(gmSocket, ambush, await reviewed(ambush, "endCombat"))).toEqual({ success: true });
  const final = await stored(ambush);
  expect(reactionSpent(final, ids.cora)).toBe(true);
  for (const socket of [playerSocket, gmSocket]) {
    expect(await send(socket, ambush, await mark(ids.cora, false), final.version)).toMatchObject({ success: false });
    expect(await send(socket, ambush, { type: "setCurrentHp", values: { targetId: ids.cora, hp: 1 } }, final.version))
      .toMatchObject({ success: false });
  }
  expect(await stored(ambush)).toEqual(final);
});

test("1556 · a heal stops at the maximum, a hit lands off the player's turn, and a refused batch changes nothing", async () => {
  const { ambush, gmSocket, playerSocket, ids, endTurn } = await runningAmbush();
  const source = { kind: "combatant", instanceId: ids.bram } as const;
  const batch = (events: DnD5eEncounterEvent[], baseVersion: number) =>
    emitWithAck(playerSocket, "encounter:request", { encounterId: ambush, requestId: randomUUID(), requestedEvents: events, baseVersion }) as Promise<Ack>;
  const acting = async () => currentSlot(rosterState(await stored(ambush)))!.memberIds;
  expect(await acting()).toEqual([ids.bram]);
  expect(await endTurn()).toEqual({ success: true });
  expect(await acting()).toEqual([ids.cora]);

  const version = async () => (await stored(ambush)).version;
  const each = (type: "damage" | "heal", amount: number, ...targets: number[]) =>
    targets.map((targetId): DnD5eEncounterEvent => ({ type, values: { targetId, amount, source } }));
  expect(await batch(each("damage", 6, ids.cora, ids.goblin), await version())).toEqual({ success: true });
  expect(await hpOf(ambush)).toEqual([20, 14, 14, 20]);
  expect(await batch(each("heal", 50, ids.bram, ids.cora), await version())).toEqual({ success: true });
  expect(await hpOf(ambush)).toEqual([20, 20, 14, 20]);

  // One target hidden after the player chose them takes the whole submission down with it.
  const opened = await version();
  expect(await send(gmSocket, ambush, { type: "setHidden", values: { targetId: ids.goblin, hidden: true } })).toEqual({ success: true });
  const before = await stored(ambush);
  const refusal = await batch(each("damage", 3, ids.cora, ids.goblin), opened);
  expect(refusal.success).toBe(false);
  expect(refusal.error).not.toMatch(/Goblin/);
  expect(await stored(ambush)).toEqual(before);
});
