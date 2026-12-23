import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { scheduledSuccessor } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import type { RowDataPacket } from "mysql2";
import { expect, test, vi } from "vitest";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import encounterService from "src/api/encounters/encounterService.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import encounterRequestQueue from "src/services/encounters/encounterRequestQueue.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import combatEventsModel from "src/api/encounters/stats/combatEventsModel.js";
import { readPcCurrentHp, readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { turnRequest, addEntity, damage, encounterRequest, removeEntity } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { joinEncounter, scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

type Client = Awaited<ReturnType<typeof scriptedEncounterClient>>;
const heal = (targetId: number, amount: number): DnD5eEncounterEvent => ({ type: "heal", values: { targetId, amount } });

async function runningTable() {
  const [host, ...accounts] = await Promise.all([createGm(), createPlayer(), createPlayer(), createPlayer()]);
  const campaign = await createCampaign(host.user, { members: accounts.map(account => account.user) });
  const encounterId = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"),
    campaign_id: campaign.id, name: "Siege", gm_notes: [],
  }, host.user);

  const http = createHttpAgent();
  async function combatant(name: string, controller?: number) {
    const response = await asToken(http.post("/api/dnd5e/entities"), host.token)
      .send({ data: { name, role: controller ? "pc" : "creature", hp: 100 }, placement: { campaignIds: null, hidden: false } })
      .expect(201);
    const { entity } = response.body as { entity: DnD5eEntityDetails };
    if (controller) {
      await asToken(http.put(`/api/dnd5e/entities/${entity.templateId}/controllers`), host.token)
        .send({ userIds: [controller] }).expect(200);
    }
    return addEntity(entity.templateId);
  }

  const pcs = [];
  for (const [i, { user }] of accounts.entries()) pcs.push(await combatant(`Hero ${i}`, user.id));
  const guard = await combatant("Guard");
  const server = await startSocketServer();
  const connect = (token: string) => server.connect("/encounter", token);
  const gm = await scriptedEncounterClient(await connect(host.token), encounterId, "GM");
  // One setup operation. Each player's index is also their PC's instance ID.
  await gm.send([...pcs, guard, { type: "startCombat", values: {} }]);
  const players = await Promise.all(accounts.map(async ({ token }, i) =>
    scriptedEncounterClient(await connect(token), encounterId, `Player ${i}`)));

  async function converged(version: number, recovery?: { client: Client; through: number }) {
    const engine = encounterEngineManager.getEngine(encounterId)?.snapshot();
    expect(engine?.version, "committed version").toBe(version);
    const clients = [gm, ...players];
    await Promise.all(clients.map(client => client.waitForVersion(version)));
    for (const client of clients) {
      const initial = client === gm ? 0 : 1;
      const through = recovery?.client === client ? recovery.through : initial;
      expect(client.joins, `${client.name} join versions`).toEqual(through === initial ? [initial] : [initial, through]);
      expect(client.applied, `${client.name} applied versions`).toEqual(
        Array.from({ length: version - through }, (_, i) => through + i + 1),
      );
      expect(client.state, `${client.name} cached state`).toEqual(engine);
    }
    const fresh = await connect(host.token);
    expect(await joinEncounter(fresh, encounterId), "fresh join").toEqual(engine);
    fresh.disconnect();
    expect(await dnd5eEncounterSnapshotsModel.getSnapshot(encounterId), "stored snapshot").toEqual(engine);
  }

  const run = (await actionModel.currentRun(encounterId, dnd5ePool))!;
  function turn(runId = run.runId) {
    const actor = accounts[gm.state.initiativeOrder[gm.state.currentTurn]];
    return turnRequest(gm.state, runId, [{ controllerUserIds: actor ? [actor.user.id] : [], controllerRevision: actor ? 1 : 0 }]);
  }
  return { gm, players, guard, encounterId, converged, turn };
}

test("GM and player hits, then two players' stale damage and healing, all count on the same target", async () => {
  const { gm, players: [first, second], converged } = await runningTable();
  const baseVersion = first.state.version;
  await Promise.all([gm.send(damage(0, 16)), first.send(damage(0, 9))]);
  await converged(3);
  expect(gm.state.entityStates[0].currentHp).toBe(75);

  await Promise.all([first.send(heal(0, 7), baseVersion), second.send(damage(0, 11), baseVersion)]);
  await converged(5);
  expect(gm.state.entityStates[0].currentHp).toBe(71);
});

test("a player who misses the ack and other actions rejoins and retries without taking damage twice", async () => {
  const { gm, players: [player, other], encounterId, converged, turn } = await runningTable();
  const request = encounterRequest([damage(0, 17)], { encounterId, baseVersion: player.state.version });

  // Hold the real save until the request is in flight and its sender has disconnected.
  await withTransaction(dnd5ePool, async blocker => {
    await blocker.execute("SELECT encounter_id FROM dnd5e.encounter_snapshots WHERE encounter_id = ? FOR UPDATE", [encounterId]);
    const interrupted = emitWithAck(player.socket, "encounter:request", request).then(() => false, () => true);
    await vi.waitFor(async () => {
      const [waits] = await dnd5ePool.execute<RowDataPacket[]>(
        `SELECT 1 FROM performance_schema.data_lock_waits w
         JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID
         WHERE l.OBJECT_SCHEMA = 'dnd5e' AND l.OBJECT_NAME = 'encounter_snapshots'`,
      );
      expect(waits.length).toBeGreaterThan(0);
    }, { timeout: 3000 });
    player.socket.disconnect();
    expect(await interrupted).toBe(true);
  });

  await gm.waitForVersion(2);
  await Promise.all([gm.send(turn()), other.send(heal(0, 4))]);
  expect(player.state.version).toBe(1);
  await player.reconnect();
  expect(player.state.entityStates[0].currentHp).toBe(87);
  expect(await emitWithAck(player.socket, "encounter:request", request)).toEqual({ success: true });
  expect(encounterEngineManager.getEngine(encounterId)?.snapshot().entityStates[0].currentHp,
    "retry must not apply the same 17 damage twice").toBe(87);
  await gm.send(damage(0, 1));
  await converged(5, { client: player, through: 4 });
  expect(player.state.entityStates[0].currentHp).toBe(86);
});

test("a missing operation triggers a rejoin and the player resumes at the next version", async () => {
  const { gm, players: [player], converged } = await runningTable();
  player.drop(2);
  await gm.send(damage(0, 13));
  await gm.send(heal(0, 5));
  // Only LiveOperationQueue's real gap timer can request the replacement snapshot.
  await player.waitForVersion(3);
  expect(player.joins).toEqual([1, 3]);
  expect(player.state.entityStates[0].currentHp).toBe(92);
  await player.send(damage(0, 4));
  await converged(4, { client: player, through: 3 });
});

test("Reset ahead of a delayed player hit restores stored carry and rejects both the old turn and a first delivery after restart", async () => {
  const { gm, players: [player], encounterId, converged, turn } = await runningTable();
  const pc = gm.state.entityStates[0].templateId;
  const start = { type: "startCombat", values: {} } satisfies DnD5eEncounterEvent;
  // Seed a distinguishable carry. A direct reset must use neither maximum nor damaged live HP.
  await gm.send(damage(0, 9));
  await gm.send(await reviewed(gm.state.id, "endCombat"));
  await gm.send(await reviewed(gm.state.id, "resetEncounter"));
  await gm.send(start);
  await gm.send(damage(0, 13));
  await converged(6);
  expect(player.state.entityStates[0].currentHp).toBe(78);
  const run = (await actionModel.currentRun(encounterId, dnd5ePool))!;
  const request = (event: DnD5eEncounterEvent) => encounterRequest([event], { encounterId, baseVersion: 6 });
  const oldTurn = request(turn(run.runId));
  const lateHit = request(damage(0, 7));

  const reset = await reviewed(encounterId, "resetEncounter");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const held = encounterRequestQueue.enqueue(encounterId, () => gate);
  const enqueue = vi.spyOn(encounterRequestQueue, "enqueue");
  try {
    const resetting = emitWithAck(gm.socket, "encounter:request", request(reset));
    await vi.waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    const delayed = emitWithAck(player.socket, "encounter:request", request(damage(0, 7)));
    await vi.waitFor(() => expect(enqueue).toHaveBeenCalledTimes(2));
    release();
    expect(await resetting).toEqual({ success: true });
    expect(await delayed).toMatchObject({ success: false });
  } finally {
    release();
    await held;
    enqueue.mockRestore();
  }

  await converged(7);
  expect(player.state.phase).toBe("setup");
  expect(player.state.entityStates[0].currentHp).toBe(91);
  expect(await readPcCurrentHp(dnd5ePool, pc)).toBe(91);
  expect((await readPcSheetRow(dnd5ePool, pc)).binding).toBeNull();
  expect(await actionModel.listAfter(run, 0, dnd5ePool)).toEqual([]);
  await gm.send(start);
  const rebound = await readPcSheetRow(dnd5ePool, pc);
  expect(rebound.binding).toEqual({ encounterId, instanceId: 0 });
  expect(await emitWithAck(player.socket, "encounter:request", oldTurn)).toMatchObject({ success: false });
  expect(await emitWithAck(player.socket, "encounter:request", lateHit)).toMatchObject({ success: false });
  await converged(8);
  expect(await readPcSheetRow(dnd5ePool, pc)).toEqual(rebound);
  const next = (await actionModel.currentRun(encounterId, dnd5ePool))!;
  expect(next.runId).not.toBe(run.runId);
  expect(await actionModel.listAfter(next, 0, dnd5ePool)).toMatchObject([{ version: 8, kind: "startCombat" }]);
  expect(await combatEventsModel.listByEncounterId(encounterId)).toEqual([]);
  expect(player.state.entityStates[0].currentHp).toBe(91);
});

const seed = Number(process.env.LIVE_SYNC_SEED ?? 20261214);

test(`all boards converge after 240 GM and player actions in concurrent batches (seed ${seed})`, async () => {
  expect(Number.isSafeInteger(seed), "LIVE_SYNC_SEED must be an integer").toBe(true);
  const { gm, players, guard, encounterId, converged, turn } = await runningTable();
  let random = seed;
  function roll(sides: number) {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    return 1 + Math.floor(random / 2 ** 32 * sides);
  }

  // Every four moves include all four player actions, staggered across the table.
  // PCs stay in play even if every hit lands before the next heal.
  function playerMove(targetId: number, step: number): DnD5eEncounterEvent {
    switch ((step + targetId) % 4) {
      case 0: return { type: "setCurrentHp", values: { targetId, hp: 50 + roll(35) } };
      case 1: return damage(targetId, roll(12));
      case 2: return heal(targetId, roll(8));
      default: return { type: "setInitiative", values: { targetId, initiative: roll(20) } };
    }
  }

  // A player's roll can land first and put someone else next. Only then is the GM's advance refused.
  async function advance() {
    const upNext = () => scheduledSuccessor(rosterState(gm.state))?.id;
    const shown = upNext();
    const request = encounterRequest([turn()], { encounterId, baseVersion: gm.state.version });
    const ack = await emitWithAck(gm.socket, "encounter:request", request) as { success: boolean };
    if (ack.success) return;
    expect(ack).toEqual({ success: false, error: "The next turn changed. Refresh the encounter and try again." });
    await vi.waitFor(() => expect(upNext()).not.toBe(shown));
    await gm.send(turn());
  }

  // Several exact HP edits meet other actions here. Each is asked to read again, and lands in the end.
  let readAgain = 0;
  async function move(client: Client, event: DnD5eEncounterEvent) {
    if (event.type === "setCurrentHp") readAgain += await client.sendExactHp(event);
    else await client.send(event);
  }

  // Move only the wall clock between bursts to respect the 20 requests/user/second limit.
  // Socket deadlines and the operation queue's gap timer run in real time.
  const now = vi.spyOn(Date, "now");
  try {
    for (let round = 0; round < 10; round++) {
      now.mockReturnValue(Date.now() + 1000);
      const targetId = gm.state.nextInstanceId;
      const moves: (DnD5eEncounterEvent | null)[] = [
        guard,
        { type: "setInitiative", values: { targetId, initiative: roll(20) } },
        null,
        { type: "setHidden", values: { targetId, hidden: true } },
        { type: "setCurrentHp", values: { targetId, hp: roll(90) } },
        removeEntity(targetId),
      ];
      for (const [i, event] of moves.entries()) {
        const step = round * moves.length + i;
        await Promise.all([event ? move(gm, event) : advance(), ...players.map((player, id) => move(player, playerMove(id, step)))]);
      }
    }
  } finally {
    now.mockRestore();
  }

  expect(readAgain, "exact HP edits asked to read the board again").toBeGreaterThan(0);
  await converged(241);
}, 20_000);
