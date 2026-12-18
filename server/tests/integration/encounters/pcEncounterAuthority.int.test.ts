import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { expect, test, vi } from "vitest";
import type { RowDataPacket } from "mysql2";
import type { Socket } from "socket.io-client";
import type { PcClassId, PcCondition, PcManualPoolId, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { DnD5eEventProcessor } from "shared/domain/encounters/dnd5e/events/EventProcessor.js";
import { EncounterSocketEvents, PcSheetSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import type { SocketAck } from "shared/sockets/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import currentEncounterModel from "src/api/campaigns/currentEncounterModel.js";
import snapshotModel from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import { setPcAuthorityReader } from "src/api/pcSheets/pcSheetAccess.js";
import { setPcSheetListeners, type PcSheetChange } from "src/api/pcSheets/pcSheetChanges.js";
import { projectPcAuthority } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import { readPcCurrentHp, readPcSheetRow, storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import combatEventsModel from "src/api/encounters/stats/combatEventsModel.js";
import { corePool, dnd5ePool, withTransaction } from "src/db.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { addEntity, damage, encounterEntity, encounterRequest, encounterState, removeEntity } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { emitWithAck, startSocketServer, waitForEvent } from "../../support/socket.js";

const start: DnD5eEncounterEvent = { type: "startCombat", values: {} };
const end: DnD5eEncounterEvent = { type: "endCombat", values: {} };
const reset: DnD5eEncounterEvent = { type: "resetEncounter", values: {} };
const hp = (value: number, targetId = 0): DnD5eEncounterEvent => ({ type: "setCurrentHp", values: { targetId, hp: value } });
const temporary = (tempHp: number): DnD5eEncounterEvent => ({ type: "setTempHp", values: { targetId: 0, tempHp } });
const poison: PcCondition = { id: "poison" as PcCondition["id"], name: "Poisoned", expiresOn: "long" };
const conditions: DnD5eEncounterEvent = {
  type: "setConditions", values: {
    targetId: 0, exhaustion: 2,
    conditions: [
      { name: poison.name, duration: null, startedOnRound: null, carry: poison },
      { name: "Stunned", duration: 2, startedOnRound: null },
    ],
  },
};

async function fixture() {
  const http = createHttpAgent();
  const gm = await createGm();
  const owner = await createPlayer();
  const outsider = await createPlayer();
  const home = await createCampaign(gm.user, { members: [owner.user] });
  const away = await createCampaign(gm.user, { members: [owner.user] });
  const created = await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${home.id}`), owner.token)
    .send({
      name: "Lin", size: "medium", hp: 20, ac: 12, speed: 30, imageUrl: null,
      abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 10, cha: 10 },
    }).expect(201);
  const entityId = (created.body as { entity: DnD5eEntityDetails }).entity.templateId;
  await campaignService.addPartyMember(away.id, entityId);
  const sockets = await startSocketServer();
  const ownerSocket = await sockets.connect("/encounter", owner.token);
  const path = (campaignId: number, suffix = "") => `/api/dnd5e/entities/${entityId}/pc-sheet${suffix}?campaignId=${campaignId}`;
  const read = async (campaignId = home.id, token = owner.token) =>
    (await asToken(http.get(path(campaignId)), token).expect(200)).body as PcSheet;
  const command = (body: PcSheetCommand, campaignId = home.id) =>
    asToken(http.post(path(campaignId, "/commands")), owner.token).send(body);
  async function board(name: string, campaignId = home.id, connect = true) {
    const id = await encounterService.insertEncounter("dnd5e", {
      system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaignId, name, gm_notes: [],
    }, gm.user);
    const socket = await sockets.connect("/encounter", gm.token);
    if (connect) expect(await emitWithAck(socket, "encounter:join", { encounterId: id })).toMatchObject({ success: true });
    const request = (events: DnD5eEncounterEvent[]) => encounterRequest(events, { encounterId: id });
    const send = (payload: ReturnType<typeof request>) => emitWithAck(socket, "encounter:request", payload) as Promise<SocketAck>;
    const apply = async (...events: DnD5eEncounterEvent[]) => expect(await send(request(events))).toEqual({ success: true });
    const stored = async () => (await snapshotModel.getSnapshot(id))!;
    return { id, socket, apply, request, send, stored };
  }
  const watch = (socket: Socket, campaignId = home.id) =>
    emitWithAck(socket, PcSheetSocketEvents.WATCH, { watchId: "lin", campaignId, entityId });
  const persistent = () => readPcSheetRow(dnd5ePool, entityId);
  return { http, gm, owner, outsider, home, away, entityId, sockets, ownerSocket, read, command, board, watch, path, persistent };
}

/** Read on receipt through a separate connection. A join ack drains prior notices on this socket. */
function observeTemplate(board: { id: number; socket: Socket }, templateId: number) {
  const notices: unknown[][] = [];
  const reads: Promise<number | null>[] = [];
  board.socket.on(EncounterSocketEvents.TEMPLATE_UPDATED, (...args: unknown[]) => {
    notices.push(args);
    reads.push(readPcCurrentHp(dnd5ePool, templateId));
  });
  return async (...expectedHp: number[]) => {
    expect(await emitWithAck(board.socket, EncounterSocketEvents.JOIN, { encounterId: board.id })).toMatchObject({ success: true });
    expect(notices.splice(0)).toEqual(expectedHp.map(() => [{ templateId }]));
    expect(await Promise.all(reads.splice(0))).toEqual(expectedHp);
  };
}

async function waitOnRow(schema: string, table: string) {
  await vi.waitFor(async () => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>(
      `SELECT 1 FROM performance_schema.data_lock_waits w
       JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID
       WHERE l.OBJECT_SCHEMA = ? AND l.OBJECT_NAME = ?`, [schema, table],
    );
    expect(rows.length).toBeGreaterThan(0);
  });
}

function replay(previous: DnD5eEncounterState, operation: EncounterOperation): DnD5eEncounterState {
  const next = structuredClone(previous);
  for (const event of operation.appliedEvents) DnD5eEventProcessor.applyEvent(next, event);
  next.version = operation.version;
  return next;
}

test("legacy authority reads and recovers the earliest current running copy and redacts hidden or other-campaign bindings", async () => {
  const f = await fixture();
  const first = await f.board("Ambush", f.home.id, false);
  const other = await f.board("Across the sea", f.away.id, false);
  const ended = await f.board("History", f.home.id, false);
  const copy = (id: number, currentHp: number) => encounterEntity(id, { templateId: f.entityId, currentHp, maxHp: 20 });
  await snapshotModel.saveSnapshot(first.id, encounterState([copy(8, 1), copy(3, 12)], { id: first.id, version: 4 }));
  await snapshotModel.saveSnapshot(other.id, encounterState([copy(0, 3)], { id: other.id, version: 9 }));
  await snapshotModel.saveSnapshot(ended.id, encounterState([copy(0, 2)], { id: ended.id, version: 10, phase: "ended" }));
  await withTransaction(dnd5ePool, async db => {
    await currentEncounterModel.setCurrentEncounter(db, first.id);
    await currentEncounterModel.setCurrentEncounter(db, other.id);
    await db.execute("UPDATE core.campaign_current_encounters SET started_at = '2025-01-01 00:00:00' WHERE encounter_id IN (?, ?)", [first.id, other.id]);
  });

  const before = await f.read();
  expect(before.context.authority).toMatchObject({ kind: "live", encounterName: "Ambush", encounterId: first.id, instanceId: 3, operationVersion: 4 });
  expect(before.vitals.currentHp).toBe(12);
  expect((await f.read(f.away.id)).context.authority).toEqual({ kind: "other-scope" });
  expect(await f.persistent()).toMatchObject({ binding: null, authorityInitializedAt: null });
  await f.command({ kind: "rest", rest: { kind: "long", completed: true }, expected: before.revisions }).expect(409);

  expect(await emitWithAck(ended.socket, "encounter:join", { encounterId: ended.id })).toMatchObject({ success: true });
  await ended.apply(hp(19));
  expect((await f.persistent()).binding).toBeNull();
  expect(await emitWithAck(first.socket, "encounter:join", { encounterId: first.id })).toMatchObject({ success: true });
  await first.apply(damage(3, 2));
  expect(await f.persistent()).toMatchObject({ binding: { encounterId: first.id, instanceId: 3 }, authorityInitializedAt: expect.any(Date) });
  expect((await f.read()).vitals.currentHp).toBe(10);

  await first.apply({ type: "setHidden", values: { targetId: 3, hidden: true } });
  expect((await f.read()).context.authority).toEqual({ kind: "other-scope" });
  expect((await f.read(f.home.id, f.gm.token)).vitals.currentHp).toBe(10);
  await first.apply(end);
  expect((await f.read()).vitals.currentHp).toBe(10);
  expect((await f.read(f.away.id)).context.authority).toEqual({ kind: "persistent" });
  expect(await emitWithAck(other.socket, "encounter:join", { encounterId: other.id })).toMatchObject({ success: true });
  await other.apply(hp(1), end);
  expect((await f.read()).vitals.currentHp).toBe(10);
});

async function stagedMonk() {
  const f = await fixture();
  const initial = await f.read();
  const monk = "monk" as PcClassId;
  const focus = "focus" as PcManualPoolId;
  const uses = "uses" as PcManualPoolId;
  const allowanceId = "metabolism" as PcManualPoolId;
  const source = { name: "Monk" };
  // Seed the acquired build directly. Resource keys belong to the server.
  await withTransaction(dnd5ePool, db => storePcBuild(db, f.entityId, {
    ...initial.build, startingClassId: monk,
    levels: Array.from({ length: 15 }, (_, i) => ({ level: i + 1, classId: monk, spells: [] })),
    classes: [{ id: monk, origin: source, level: 15, hitDie: 8 }],
    pools: [
      { id: focus, label: "Focus", source, capacity: 0, scaling: { kind: "formula", by: "classLevel", factor: 1, classId: monk },
        recovery: [
          { on: "initiative", kind: "floor", amount: 4, fromLevel: 15 },
          { on: "initiative", kind: "optional", allowance: "uncanny-metabolism", healsLevelPlusDie: true },
        ] },
      { id: allowanceId, label: "Uncanny Metabolism", source, capacity: 0, resourceKey: "uncanny-metabolism",
        scaling: { kind: "fixed", amount: 1, classId: monk }, recovery: [{ on: "long", kind: "all" }] },
      { id: uses, label: "Uses", source, capacity: 0, scaling: { kind: "formula", by: "characterLevel", factor: 0, ability: "int" },
        recovery: [{ on: "initiative", kind: "fixed", amount: 1 }] },
    ],
  }, 1));
  const spend = async (poolId: PcManualPoolId, amount: number) =>
    f.command({ kind: "spendPool", poolId, amount, expected: (await f.read()).revisions }).expect(200);
  const answer = (sheet: PcSheet, accept: boolean) =>
    f.command({ kind: "answerRecovery", allowanceId, accept, expected: sheet.revisions });
  const board = await f.board("Crossing");
  await board.apply(addEntity(f.entityId));
  return { ...f, newBoard: f.board, board, spend, focus, uses, allowanceId, answer };
}

async function monkAtTwoFocus() {
  const f = await stagedMonk();
  await f.spend(f.focus, 13);
  await f.spend(f.uses, 3);
  return f;
}

test("GM start persists recovery once without changing carry, including after a reset but never on a running add", async () => {
  const f = await monkAtTwoFocus();
  const { board } = f;
  const before = await f.persistent();
  expect(before.play?.spent).toEqual({ focus: 13, uses: 3 });
  const request = board.request([start]);
  const changes: PcSheetChange[] = [];
  const restore = setPcSheetListeners({ changed: change => changes.push(change) });
  try {
    expect(await board.send(request)).toEqual({ success: true });
    expect(await board.send(request)).toEqual({ success: true });
    expect(changes).toEqual([{ entityId: f.entityId, reason: "sheet" }]);
  } finally {
    restore();
  }
  const active = await f.read();
  expect(active.calculated.pools.find(pool => pool.id === f.focus)?.current).toBe(4);
  expect(active.play.offers).toEqual([{ poolId: f.focus, allowanceId: f.allowanceId, restores: 11 }]);
  expect(active.vitals.currentHp).toBe(20);
  expect(await f.persistent()).toMatchObject({
    binding: { encounterId: board.id, instanceId: 0 }, playRevision: before.playRevision + 1,
    carryRevision: before.carryRevision, play: { spent: { focus: 11, uses: 2 } },
  });
  await f.spend(f.focus, 3);
  await board.apply(removeEntity(0));
  expect((await f.read()).play.offers).toEqual([]);
  await board.apply(addEntity(f.entityId));
  expect((await f.read()).play).toMatchObject({ spent: { focus: 14, uses: 2 }, offers: [] });
  await board.apply(reset);
  expect((await f.read()).play.spent).toEqual({ focus: 14, uses: 2 });
  await board.apply(start);
  expect((await f.read()).play).toMatchObject({ spent: { focus: 11, uses: 1 }, offers: active.play.offers });
});

test("a full Focus offer follows retained setup HP and refreshed carry, even on the first play write", async () => {
  const f = await stagedMonk();
  expect((await f.persistent()).play).toBeNull();
  await f.board.apply(hp(7), start);
  const first = await f.read();
  expect(first.vitals.currentHp).toBe(7);
  expect(first.calculated.offers).toMatchObject([{ allowanceId: f.allowanceId, restores: 0, healing: { level: 15 } }]);
  expect(await f.persistent()).toMatchObject({ playRevision: 1, carryRevision: 0, play: { spent: {}, offers: first.play.offers } });

  await f.board.apply(reset);
  const setup = await f.read();
  expect(setup.vitals.currentHp).toBe(20);
  expect(setup.play.offers).toEqual([]);
  await f.command({ kind: "setHp", hp: 12, expected: setup.revisions }).expect(200);
  await f.board.apply(start);
  const refreshed = await f.read();
  expect(refreshed.vitals.currentHp).toBe(12);
  expect(refreshed.calculated.offers).toEqual(first.calculated.offers);
  await f.answer(first, true).expect(409);
  expect(await f.read()).toEqual(refreshed);
  await f.answer(refreshed, true).expect(200);
  expect(await f.read()).toMatchObject({ vitals: { currentHp: 12 }, play: { spent: { metabolism: 1 }, offers: [] } });
  await f.board.apply(reset, start);
  expect((await f.read()).calculated.offers).toEqual([]);
});

test("Start includes campaign equipment when only the long-rest allowance uses an ability score", async () => {
  const f = await stagedMonk();
  const { build } = await f.read();
  build.pools = build.pools.filter(pool => pool.id !== f.uses);
  const allowance = build.pools.find(pool => pool.id === f.allowanceId)!;
  allowance.scaling = { classId: build.startingClassId, kind: "formula", by: "classLevel", factor: 0, ability: "wis" };
  await withTransaction(dnd5ePool, db => storePcBuild(db, f.entityId, build, 2));
  const { item } = (await asToken(f.http.post(`/api/dnd5e/items?campaignId=${f.home.id}`), f.gm.token).send({
    placement: { campaignIds: [f.home.id], hidden: false }, name: "Charm", source: "HB", category: "wondrous item",
    rarity: "uncommon", requiresAttunement: false, aliases: [],
    details: { effects: [{ kind: "abilityScore", ability: "wis", mode: "set", value: 12 }] },
  }).expect(201)).body as { item: { id: number } };
  await asToken(f.http.put(`/api/dnd5e/entities/${f.entityId}/inventory?campaignId=${f.home.id}`), f.owner.token)
    .send({ items: [{ name: "Charm", itemId: item.id, quantity: 1, equipped: true }] }).expect(200);
  await f.board.apply(hp(7), start);
  expect((await f.read()).calculated.offers).toMatchObject([{ allowanceId: f.allowanceId, restores: 0 }]);
});

test("declining keeps the allowance and a later acceptance recovers only the uses missing at Start", async () => {
  const f = await monkAtTwoFocus();
  await f.board.apply(start);
  const offered = await f.read();
  await asToken(f.http.post(f.path(f.home.id, "/commands")), f.gm.token)
    .send({ kind: "answerRecovery", allowanceId: f.allowanceId, accept: false, expected: offered.revisions }).expect(200);
  const declined = await f.read();
  expect(declined.play.spent).toEqual(offered.play.spent);
  expect(declined.play.offers).toEqual([]);
  await f.board.apply(reset, start);
  const fresh = await f.read();
  expect(fresh.calculated.offers).toMatchObject([{ restores: 11 }]);
  await f.spend(f.focus, 1);
  const later = await f.read();
  await f.answer(later, true).expect(200);
  const accepted = await f.read();
  expect(accepted.play.spent).toEqual({ focus: 1, uses: 1, metabolism: 1 });
  expect(accepted.calculated.offers).toEqual([]);
  await f.answer(later, true).expect(409);
  await f.answer(accepted, true).expect(409);
  expect(await f.read()).toEqual(accepted);
});

test("a secondary Start leaves the offer alone, replacement and End release it", async () => {
  const f = await monkAtTwoFocus();
  await f.board.apply(start);
  const first = await f.read();
  expect(first.calculated.offers).toHaveLength(1);
  const secondary = await f.newBoard("Secondary", f.away.id);
  await secondary.apply(addEntity(f.entityId), start);
  expect(await f.read()).toEqual(first);
  const next = await f.newBoard("Next");
  const { entity } = (await asToken(f.http.post("/api/dnd5e/entities"), f.gm.token)
    .send({ data: { name: "Azra", role: "pc", hp: 18 }, placement: { campaignIds: null, hidden: false } }).expect(201))
    .body as { entity: DnD5eEntityDetails };
  await next.apply(addEntity(entity.templateId), start);
  expect((await f.read()).play.offers).toEqual([]);
  await next.apply(reset, addEntity(f.entityId), start);
  expect((await f.read()).calculated.offers).toHaveLength(1);
  await next.apply(end);
  const ended = await f.read();
  expect(ended.play.offers).toEqual([]);
  await f.answer(ended, true).expect(409);
  expect(await f.read()).toEqual(ended);
});

test("a failed binding rolls back recovered uses and a retry claims the original balance", async () => {
  const f = await monkAtTwoFocus();
  const before = await f.persistent();
  const request = f.board.request([start]);
  await dnd5ePool.query(`CREATE TRIGGER fail_pc_start BEFORE UPDATE ON dnd5e.pc_sheets FOR EACH ROW
    BEGIN IF NEW.bound_encounter_id IS NOT NULL THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Test binding failure'; END IF; END`);
  try {
    expect(await f.board.send(request)).toEqual({ success: false, error: "Test binding failure" });
  } finally {
    await dnd5ePool.query("DROP TRIGGER IF EXISTS dnd5e.fail_pc_start");
  }
  expect(await f.persistent()).toEqual(before);
  expect((await f.board.stored()).phase).toBe("setup");
  expect(await f.board.send(request)).toEqual({ success: true });
  expect((await f.read()).play.spent).toEqual({ focus: 11, uses: 2 });
});

test("an encounter binding refuses undo even if that level had no recorded HP gain", async () => {
  const f = await fixture();
  const initial = await f.read();
  const wizard = "wizard" as PcClassId;
  const save = () => asToken(f.http.put(f.path(f.home.id, "/build")), f.gm.token);
  await save().send({ expectedRevision: initial.revisions.build, build: {
    ...initial.build, startingClassId: wizard, levels: [{ level: 1, classId: wizard, spells: [] }],
    classes: [{ id: wizard, origin: { name: "Wizard" }, level: 1, hitDie: 6 }],
  } }).expect(200);
  const board = await f.board("Bridge");
  await board.apply(addEntity(f.entityId), start);
  const active = await f.read();
  await save().send({ expectedRevision: active.revisions.build, build: initial.build }).expect(409);
  expect(await f.read()).toMatchObject({ build: active.build, revisions: active.revisions });
});

test("rest refreshes staged carry in the applied events, then damage and slot spending commit on independent versions", async () => {
  const f = await fixture();
  const initial = await f.read();
  const wizard = "wizard" as PcClassId;
  await asToken(f.http.put(f.path(f.home.id, "/build")), f.gm.token)
    .send({ expectedRevision: 0, build: { ...initial.build, startingClassId: wizard,
      levels: [1, 2, 3].map(level => ({ level, classId: wizard, spells: [] })),
      classes: [{ id: wizard, origin: { name: "Wizard" }, level: 3, hitDie: 6 }] } }).expect(200);
  await f.command({ kind: "setHp", hp: 12, expected: (await f.read()).revisions }).expect(200);
  await f.command({ kind: "setTempHp", hp: 4, expected: (await f.read()).revisions }).expect(200);
  await f.command({ kind: "setConditions", conditions: [poison], expected: (await f.read()).revisions }).expect(200);
  const board = await f.board("Bridge");
  await board.apply(addEntity(f.entityId), hp(5));
  const staged = await board.stored();
  expect(staged.entityStates[0]).toMatchObject({ currentHp: 5, tempHp: 4 });
  await f.command({ kind: "rest", rest: { kind: "long", completed: true }, expected: (await f.read()).revisions }).expect(200);
  const operation = waitForEvent(board.socket, "encounter:operation");
  await board.apply(start);
  const running = await board.stored();
  expect(replay(staged, (await operation)[0] as EncounterOperation)).toEqual(running);
  expect(running.entityStates[0]).toMatchObject({ currentHp: 20, tempHp: 0, conditions: [] });

  expect(await emitWithAck(f.ownerSocket, "encounter:join", { encounterId: board.id })).toMatchObject({ success: true });
  const active = await f.read();
  const [hit] = await Promise.all([
    emitWithAck(f.ownerSocket, "encounter:request", board.request([damage(0, 6)])),
    f.command({ kind: "spendPool", poolId: "slot:1", amount: 1, expected: active.revisions }).expect(200),
  ]);
  expect(hit).toEqual({ success: true });
  const after = await f.read();
  expect(after).toMatchObject({ vitals: { currentHp: 14 }, play: { spent: { "slot:1": 1 } }, revisions: { play: active.revisions.play + 1 } });
  expect(after.context.authority).toMatchObject({ operationVersion: running.version + 1 });
  for (const command of [
    { kind: "setHp", hp: 2, expected: active.revisions },
    { kind: "damage", amount: 2, expected: active.revisions },
    { kind: "rest", rest: { kind: "long", completed: true }, expected: active.revisions },
  ] satisfies PcSheetCommand[]) {
    expect((await f.command(command).expect(409)).body).toMatchObject({ reason: "liveAuthority", sheet: after });
  }
  await asToken(f.http.put(f.path(f.home.id, "/build")), f.owner.token)
    .send({ expectedRevision: after.revisions.build, build: after.build, entity: { hp: 30 } }).expect(409);
  await asToken(f.http.put(`/api/dnd5e/entities/${f.entityId}?campaignId=${f.home.id}`), f.gm.token)
    .send({ data: { hp: 30 } }).expect(409);
  await board.apply(reset);
  const resetSheet = await f.read();
  expect(resetSheet).toMatchObject({ vitals: { currentHp: 20 }, play: { spent: { "slot:1": 1 } } });
  await f.command({ kind: "setTempHp", hp: 4, expected: resetSheet.revisions }).expect(200);
  const beforeDamage = await f.read();
  const applied = (await f.command({ kind: "damage", amount: 9, expected: beforeDamage.revisions }).expect(200)).body as PcSheet;
  expect(applied).toMatchObject({ vitals: { currentHp: 15, tempHp: 0 }, revisions: { play: beforeDamage.revisions.play + 1 } });
  await f.command({ kind: "damage", amount: 9, expected: beforeDamage.revisions }).expect(409);
  expect((await f.read()).vitals).toEqual(applied.vitals);
});

test("reset restores stored PC vitals on the setup board and Start keeps a subsequent GM edit", async () => {
  const f = await fixture();
  await f.command({ kind: "setHp", hp: 12, expected: (await f.read()).revisions }).expect(200);
  await f.command({ kind: "setTempHp", hp: 4, expected: (await f.read()).revisions }).expect(200);
  await f.command({ kind: "setConditions", conditions: [poison], expected: (await f.read()).revisions }).expect(200);
  await f.command({ kind: "setExhaustion", level: 1, expected: (await f.read()).revisions }).expect(200);
  const board = await f.board("Reset");
  await board.apply(addEntity(f.entityId), addEntity(f.entityId), start, hp(3), temporary(0), conditions);

  const beforeReset = await board.stored();
  const operation = waitForEvent(board.socket, "encounter:operation");
  await board.apply(reset);
  const setup = await board.stored();
  expect(replay(beforeReset, (await operation)[0] as EncounterOperation)).toEqual(setup);
  expect(setup.phase).toBe("setup");
  expect(setup.entityStates).toHaveLength(2);
  for (const instance of setup.entityStates) {
    expect(instance).toMatchObject({
      currentHp: 12, tempHp: 4, exhaustion: 1, conditions: [{ name: poison.name, carry: poison }],
    });
  }
  expect((await f.read()).vitals.currentHp).toBe(12);

  await board.apply(hp(7));
  await board.apply(start);
  expect((await f.read()).vitals.currentHp).toBe(7);
});

test("only a saved HP change updates a template, after the operation and independently of sheet watches", async () => {
  const f = await fixture();
  const board = await f.board("Cave");
  const check = observeTemplate(board, f.entityId);
  await board.apply(addEntity(f.entityId), start);
  await board.apply(damage(0, 5));
  await board.apply(reset);
  await board.apply(start, end);
  await check();
  expect((await f.read()).vitals.currentHp).toBe(20);

  await board.apply(reset, start, temporary(4));
  expect(await f.watch(f.ownerSocket)).toEqual({ success: true });
  const changed = waitForEvent(f.ownerSocket, PcSheetSocketEvents.CHANGED);
  await board.apply(end);
  expect(await changed).toEqual([{ reason: "sheet" }]);
  expect((await f.read()).vitals.tempHp).toBe(4);
  await check();

  await board.apply(reset, start);
  const order: string[] = [];
  board.socket.on(EncounterSocketEvents.OPERATION, () => order.push("operation"));
  board.socket.on(EncounterSocketEvents.TEMPLATE_UPDATED, () => order.push("template"));
  await board.apply({ type: "setHp", values: { targetId: 0, hp: 30 } }, hp(20), end);
  expect(order).toEqual(["operation", "template"]);
  await check(20);
  expect((await f.read()).vitals).toMatchObject({ currentHp: 20, maxHp: 30 });
});

test("replacement, removal, deletion and archive finalize only the bound instance and reset discards live vitals", async () => {
  const f = await fixture();
  await f.command({ kind: "setConditions", conditions: [poison], expected: (await f.read()).revisions }).expect(200);
  const primary = await f.board("First");
  const secondary = await f.board("Elsewhere", f.away.id);
  const replacement = await f.board("Replacement");
  await primary.apply(addEntity(f.entityId), addEntity(f.entityId), start);
  await secondary.apply(addEntity(f.entityId), start, hp(2));
  await replacement.apply(addEntity(f.entityId));
  const checkPrimary = observeTemplate(primary, f.entityId);
  const checkReplacement = observeTemplate(replacement, f.entityId);
  expect((await f.read()).context.authority).toMatchObject({ encounterId: primary.id, instanceId: 0 });

  await primary.apply(hp(0), hp(1, 1), temporary(5), conditions,
    { type: "setDeathSaves", values: { targetId: 0, successes: 2, failures: 1 } });
  expect(await f.read()).toMatchObject({
    vitals: { conditions: [poison], exhaustion: 2 },
    context: { authority: { combat: { conditions: [{ name: "Stunned", duration: 2, startedOnRound: 1 }] } } },
  });
  await replacement.apply(start);
  await checkPrimary(0);
  await checkReplacement(0);
  expect((await replacement.stored()).entityStates[0]).toMatchObject({
    currentHp: 0, tempHp: 5, exhaustion: 2, deathSaveSuccesses: 0, deathSaveFailures: 0,
    conditions: [{ name: poison.name, carry: poison }],
  });
  await primary.apply(hp(8), end);
  await replacement.apply(hp(11), removeEntity(0));
  await checkPrimary(11);
  await checkReplacement();
  expect((await f.read()).vitals).toMatchObject({ currentHp: 11, tempHp: 5, exhaustion: 2, conditions: [poison] });
  await secondary.apply(removeEntity(0), addEntity(f.entityId), hp(1, 1));
  expect((await f.read(f.away.id)).context.authority).toEqual({ kind: "persistent" });

  await replacement.apply(addEntity(f.entityId), hp(9, 1));
  const observer = await dnd5ePool.getConnection();
  await observer.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
  const notifications: PcSheetChange[] = [];
  const committed: Promise<{ change: PcSheetChange; currentHp: number | null; binding: Awaited<ReturnType<typeof readPcSheetRow>>["binding"] }>[] = [];
  const changed = vi.fn((change: PcSheetChange) => {
    notifications.push(change);
    committed.push(Promise.all([
      readPcCurrentHp(observer, f.entityId),
      readPcSheetRow(observer, f.entityId),
    ]).then(([currentHp, sheet]) => ({ change, currentHp, binding: sheet.binding })));
  });
  const restore = setPcSheetListeners({ changed });
  try {
    await corePool.query(`CREATE TRIGGER fail_bound_encounter_delete BEFORE DELETE ON core.encounters
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Test encounter delete failure'`);
    try {
      await expect(encounterService.deleteEncounter(replacement.id)).rejects.toThrow("Test encounter delete failure");
    } finally {
      await corePool.query("DROP TRIGGER IF EXISTS core.fail_bound_encounter_delete");
    }
    await checkPrimary();
    expect(changed).not.toHaveBeenCalled();
    expect(committed).toEqual([]);
    expect((await f.persistent()).binding).toEqual({ encounterId: replacement.id, instanceId: 1 });

    await encounterService.deleteEncounter(replacement.id);
    await checkPrimary(9);
    expect(notifications).toEqual([{ entityId: f.entityId, reason: "sheet" }]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await committed[0]).toEqual({
      change: { entityId: f.entityId, reason: "sheet" }, currentHp: 9,
      binding: null,
    });
    expect((await f.read()).vitals.currentHp).toBe(9);

    await secondary.apply(reset, start, hp(6, 1));
    await Promise.all(committed);
    changed.mockClear();
    notifications.length = 0;
    committed.length = 0;
    await campaignService.archiveCampaign(f.away.id);
    await checkPrimary(6);
    expect(notifications).toEqual([{ entityId: f.entityId, reason: "sheet" }]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await committed[0]).toEqual({
      change: { entityId: f.entityId, reason: "sheet" }, currentHp: 6,
      binding: null,
    });
    expect((await f.read()).vitals.currentHp).toBe(6);
    expect(await currentEncounterModel.getCurrentEncounterId(f.away.id)).toBeNull();
    expect((await f.persistent()).binding).toBeNull();
    await secondary.apply(hp(1, 1), end);
    expect((await f.read()).vitals.currentHp).toBe(6);
  } finally {
    observer.release();
    restore();
  }

  const last = await f.board("Last");
  await last.apply(addEntity(f.entityId), hp(3), start);
  expect((await f.read()).vitals.currentHp).toBe(3); // no carry change since staging
  await last.apply(reset);
  expect((await f.read()).vitals.currentHp).toBe(6);

  await checkPrimary();
  const resized = await f.board("Resize");
  await resized.apply(addEntity(f.entityId), start);
  const beforeResize = await f.read();
  const carryBeforeResize = (await f.persistent()).carryRevision;
  await resized.apply({ type: "setHp", values: { targetId: 0, hp: 8 } }, end);
  expect(await f.read()).toMatchObject({
    vitals: { maxHp: 8, currentHp: 8 },
    revisions: { build: beforeResize.revisions.build + 1, play: beforeResize.revisions.play + 1 },
  });
  expect((await f.persistent()).carryRevision).toBe(carryBeforeResize + 1);
});

test("simultaneous starts with shared PCs in opposite instance order choose one board for both", async () => {
  const f = await fixture();
  const second = (await asToken(f.http.post("/api/dnd5e/entities"), f.gm.token)
    .send({ data: { name: "Azra", role: "pc", hp: 18 }, placement: { campaignIds: null, hidden: false } }).expect(201))
    .body as { entity: DnD5eEntityDetails };
  const secondId = second.entity.templateId;
  const left = await f.board("Left");
  const right = await f.board("Right", f.away.id);
  await left.apply(addEntity(f.entityId), addEntity(secondId));
  await right.apply(addEntity(secondId), addEntity(f.entityId));
  await Promise.all([left.apply(start), right.apply(start)]);

  const lin = (await f.persistent()).binding;
  const azra = (await readPcSheetRow(dnd5ePool, secondId)).binding;
  expect(lin?.encounterId).toBe(azra?.encounterId);
  expect([left.id, right.id]).toContain(lin?.encounterId);
  expect(lin?.instanceId).toBe(lin?.encounterId === left.id ? 0 : 1);
  expect(azra?.instanceId).toBe(lin?.encounterId === left.id ? 1 : 0);
  const loser = lin?.encounterId === left.id ? right : left;
  await loser.apply(hp(1), hp(2, 1), end);
  expect((await f.persistent()).binding).toEqual(lin);
  expect((await readPcSheetRow(dnd5ePool, secondId)).binding).toEqual(azra);
});

test("a running add blocks a racing sheet rest until the binding has committed", async () => {
  const f = await fixture();
  const board = await f.board("Already running");
  const creature = (await asToken(f.http.post("/api/dnd5e/entities"), f.gm.token)
    .send({ data: { name: "Wolf", role: "creature", hp: 9 }, placement: { campaignIds: null, hidden: false } }).expect(201))
    .body as { entity: DnD5eEntityDetails };
  await board.apply(addEntity(creature.entity.templateId), start);
  const before = await f.read();
  const waiting = await withTransaction(dnd5ePool, async db => {
    await db.execute("SELECT encounter_id FROM dnd5e.encounter_snapshots WHERE encounter_id = ? FOR UPDATE", [board.id]);
    const add = board.send(board.request([addEntity(f.entityId)]));
    void add.catch(() => {});
    await waitOnRow("dnd5e", "encounter_snapshots");
    const rest = f.command({ kind: "rest", expected: before.revisions, rest: { kind: "long", completed: true } })
      .then(result => result);
    void rest.catch(() => {});
    await waitOnRow("core", "entities");
    return { add, rest };
  });
  expect(await waiting.add).toEqual({ success: true });
  expect(await waiting.rest).toMatchObject({ status: 409, body: { reason: "liveAuthority" } });
  expect((await f.read()).context.authority).toMatchObject({ encounterId: board.id, instanceId: 1 });
  expect((await f.persistent()).play).toBeNull();
});

test("a start waiting behind a rest hydrates from the newly committed carry", async () => {
  const f = await fixture();
  await f.command({ kind: "setHp", hp: 9, expected: (await f.read()).revisions }).expect(200);
  const board = await f.board("Camp");
  await board.apply(addEntity(f.entityId));
  const before = await f.read();
  let reached!: () => void;
  let release!: () => void;
  const locked = new Promise<void>(resolve => { reached = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  const restore = setPcAuthorityReader(async input => {
    reached();
    await hold;
    return projectPcAuthority(input);
  });
  const rest = f.command({ kind: "rest", expected: before.revisions, rest: { kind: "long", completed: true } })
    .expect(200).then(response => response.body as PcSheet);
  void rest.catch(() => {});
  try {
    await Promise.race([locked, rest]);
    const starting = board.send(board.request([start]));
    void starting.catch(() => {});
    await waitOnRow("core", "entities");
    release();
    expect((await rest).vitals.currentHp).toBe(20);
    expect(await starting).toEqual({ success: true });
    expect((await f.read()).vitals.currentHp).toBe(20);
    expect((await board.stored()).entityStates[0].currentHp).toBe(20);
  } finally {
    release();
    restore();
  }
});

test("a failed carry write rolls back the snapshot, membership, combat rows and signals, then a retry commits once", async () => {
  const f = await fixture();
  const board = await f.board("Broken stair");
  const other = await f.board("Lookout");
  await other.apply(addEntity(f.entityId));
  const check = observeTemplate(other, f.entityId);
  await board.apply(addEntity(f.entityId), start);
  expect(await f.watch(f.ownerSocket)).toEqual({ success: true });
  const seen: unknown[] = [];
  f.ownerSocket.on(PcSheetSocketEvents.CHANGED, payload => seen.push(payload));
  const before = await board.stored();
  const storedPc = await f.persistent();
  const membership = async () => (await dnd5ePool.execute<RowDataPacket[]>(
    "SELECT entity_id, copies FROM core.encounter_entities WHERE encounter_id = ?", [board.id],
  ))[0];
  const beforeMembership = await membership();
  const request = board.request([damage(0, 7), removeEntity(0)]);
  await dnd5ePool.query(`CREATE TRIGGER fail_pc_authority_carry BEFORE UPDATE ON dnd5e.entities FOR EACH ROW
    BEGIN IF NEW.current_hp = 13 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Test carry failure'; END IF; END`);
  try {
    expect(await board.send(request)).toEqual({ success: false, error: "Test carry failure" });
  } finally {
    await dnd5ePool.query("DROP TRIGGER IF EXISTS dnd5e.fail_pc_authority_carry");
  }
  expect(await board.stored()).toEqual(before);
  expect(encounterEngineManager.getEngine(board.id)?.snapshot()).toEqual(before);
  expect(await membership()).toEqual(beforeMembership);
  expect(await combatEventsModel.listByEncounterId(board.id)).toEqual([]);
  expect(await currentEncounterModel.getCurrentEncounterId(f.home.id)).toBe(board.id);
  expect(await f.persistent()).toEqual(storedPc);
  await check();
  expect(seen).toEqual([]);

  const invalidation = waitForEvent(f.ownerSocket, PcSheetSocketEvents.CHANGED);
  expect(await board.send(request)).toEqual({ success: true });
  expect(await invalidation).toEqual([{ reason: "sheet" }]);
  expect(await board.send(request)).toEqual({ success: true });
  await check(13);
  expect(await membership()).toEqual([]);
  expect(await combatEventsModel.listByEncounterId(board.id)).toHaveLength(1);
  expect((await board.stored()).version).toBe(before.version + 1);
  expect((await f.read()).vitals.currentHp).toBe(13);
  expect(seen).toEqual([{ reason: "sheet" }]);
});

test("a rejected membership write after the snapshot write leaves both stored at the previous operation, then a retry commits once", async () => {
  const f = await fixture();
  const board = await f.board("Flooded crypt");
  const before = await board.stored();
  const storedPc = await f.persistent();
  const membership = async () => (await dnd5ePool.execute<RowDataPacket[]>(
    "SELECT entity_id, copies FROM core.encounter_entities WHERE encounter_id = ?", [board.id],
  ))[0];
  expect(await membership()).toEqual([]);
  const request = board.request([addEntity(f.entityId)]);
  // The snapshot UPDATE runs first in the same transaction; MySQL then refuses the membership row.
  await dnd5ePool.query(`CREATE TRIGGER core.fail_encounter_membership BEFORE INSERT ON core.encounter_entities FOR EACH ROW
    BEGIN IF NEW.encounter_id = ${board.id} THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Test membership failure'; END IF; END`);
  try {
    expect(await board.send(request)).toEqual({ success: false, error: "Test membership failure" });
  } finally {
    await dnd5ePool.query("DROP TRIGGER IF EXISTS core.fail_encounter_membership");
  }
  expect(await board.stored()).toEqual(before);
  expect(encounterEngineManager.getEngine(board.id)?.snapshot()).toEqual(before);
  expect(await membership()).toEqual([]);
  expect(await f.persistent()).toEqual(storedPc);

  expect(await board.send(request)).toEqual({ success: true });
  expect(await board.send(request)).toEqual({ success: true });
  const after = await board.stored();
  expect(after.version).toBe(before.version + 1);
  expect(after.entityStates.map(({ templateId }) => templateId)).toEqual([f.entityId]);
  expect(await membership()).toEqual([{ entity_id: f.entityId, copies: 1 }]);
});

test("ending combat carries the bound PC's HP when the status mirror fails, and a retry commits nothing more", async () => {
  const f = await fixture();
  const board = await f.board("Collapsed bridge");
  await board.apply(addEntity(f.entityId), start, damage(0, 7));
  expect((await f.persistent()).binding).toEqual({ encounterId: board.id, instanceId: 0 });
  // Outside combat the stored HP is still full (null) while the board holds 13.
  expect(await readPcCurrentHp(dnd5ePool, f.entityId)).toBeNull();
  const running = await board.stored();
  const ending = board.request([end]);
  const failure = new Error("Status mirror unavailable");
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const mirror = vi.spyOn(encounterModel, "updateEncounter").mockRejectedValueOnce(failure);
  try {
    expect(await board.send(ending)).toEqual({ success: true });
    expect(log).toHaveBeenCalledWith(expect.any(String), failure);
  } finally {
    mirror.mockRestore();
    log.mockRestore();
  }
  const ended = await board.stored();
  expect(ended).toMatchObject({ phase: "ended", version: running.version + 1 });
  expect(await readPcCurrentHp(dnd5ePool, f.entityId)).toBe(13);
  expect((await f.persistent()).binding).toBeNull();
  expect((await encounterModel.getEncounterDetailsById(board.id))?.status).toBe("active");

  expect(await board.send(ending)).toEqual({ success: true });
  expect(await board.stored()).toEqual(ended);
  expect(await readPcCurrentHp(dnd5ePool, f.entityId)).toBe(13);
  expect((await encounterModel.getEncounterDetailsById(board.id))?.status).toBe("active");
});

test("authorized watchers outside the board receive data-free signals and reauthorize after reconnect and revocation", async () => {
  const f = await fixture();
  const outsider = await f.sockets.connect("/encounter", f.outsider.token);
  const gmWatch = await f.sockets.connect("/encounter", f.gm.token);
  const awayWatch = await f.sockets.connect("/encounter", f.owner.token);
  const unrelated: unknown[] = [];
  outsider.on(PcSheetSocketEvents.CHANGED, payload => unrelated.push(payload));
  awayWatch.on(PcSheetSocketEvents.CHANGED, payload => {
    if (payload.reason === "live-vitals") unrelated.push(payload);
  });
  expect(await f.watch(outsider)).toMatchObject({ success: false });
  expect(await f.watch(f.ownerSocket)).toEqual({ success: true });
  expect(await f.watch(gmWatch)).toEqual({ success: true });
  expect(await f.watch(awayWatch, f.away.id)).toEqual({ success: true });

  const watchSignals = () => Promise.all([f.ownerSocket, gmWatch, awayWatch]
    .map(socket => waitForEvent(socket, PcSheetSocketEvents.CHANGED)));
  const changed = watchSignals();
  await f.command({ kind: "setInspiration", inspired: true, expected: (await f.read()).revisions }).expect(200);
  expect(await changed).toEqual(Array.from({ length: 3 }, () => [{ reason: "sheet" }]));

  const board = await f.board("Visible");
  const bound = watchSignals();
  await board.apply(addEntity(f.entityId), start);
  expect(await bound).toEqual(Array.from({ length: 3 }, () => [{ reason: "sheet" }]));
  const watchers = [f.ownerSocket, gmWatch].map(socket => waitForEvent(socket, PcSheetSocketEvents.CHANGED));
  await board.apply(damage(0, 3));
  expect(await Promise.all(watchers)).toEqual([[{ reason: "live-vitals" }], [{ reason: "live-vitals" }]]);
  expect(unrelated).toEqual([]);
  expect((await f.read()).vitals.currentHp).toBe(17);

  const playerBoard = await f.sockets.connect("/encounter", f.owner.token);
  expect(await emitWithAck(playerBoard, "encounter:join", { encounterId: board.id })).toMatchObject({ success: true });
  expect(await emitWithAck(playerBoard, "encounter:request", board.request([conditions])))
    .toEqual({ success: false, error: "Not authorized to perform event: setConditions" });
  expect(await board.send(board.request([{ type: "seedPcVitals", values: { targetId: 0, carryRevision: 92 } }])))
    .toMatchObject({ success: false });
  expect(await board.send(board.request([{ ...conditions, values: { targetId: 0, exhaustion: 7, conditions: [] } }])))
    .toMatchObject({ success: false });

  f.ownerSocket.disconnect();
  await board.apply(damage(0, 2));
  const connected = waitForEvent(f.ownerSocket, "connect");
  f.ownerSocket.connect();
  await connected;
  expect(await f.watch(f.ownerSocket)).toEqual({ success: true });
  expect((await f.read()).vitals.currentHp).toBe(15);

  const revoked = waitForEvent(f.ownerSocket, PcSheetSocketEvents.CHANGED);
  await campaignService.removePartyMember(f.home.id, f.entityId);
  expect(await revoked).toEqual([{ reason: "sheet" }]);
  await asToken(f.http.get(f.path(f.home.id)), f.owner.token).expect(404);
  expect(await f.watch(f.ownerSocket)).toMatchObject({ success: false });
  const afterRevocation: unknown[] = [];
  f.ownerSocket.on(PcSheetSocketEvents.CHANGED, payload => afterRevocation.push(payload));
  const gmSignal = waitForEvent(gmWatch, PcSheetSocketEvents.CHANGED);
  await board.apply(damage(0, 1));
  expect(await gmSignal).toEqual([{ reason: "live-vitals" }]);
  expect(afterRevocation).toEqual([]);
});

test("A reserve PC claims current carry on deployment, stays bound while parked and cannot undo across release", async () => {
  const f = await monkAtTwoFocus();
  const { board, entityId } = f;
  const wolf = (await asToken(f.http.post("/api/dnd5e/entities"), f.gm.token)
    .send({ data: { name: "Wolf", role: "creature", hp: 9 }, placement: { campaignIds: null, hidden: false } }).expect(201))
    .body as { entity: DnD5eEntityDetails };
  async function roster(...commands: RosterRequest[]) {
    const { version: expectedVersion } = await board.stored();
    await board.apply(...commands.map((command): DnD5eEncounterEvent => ({ type: "roster", values: { expectedVersion, command } })));
  }
  const park = { type: "park", memberIds: [0] } satisfies RosterRequest;
  const deploy = { type: "deploy", memberIds: [0], hidden: false, timing: "normal" } satisfies RosterRequest;
  await roster(park, { type: "add", templateId: wolf.entity.templateId });
  await board.apply(start);
  expect((await f.persistent()).binding).toBeNull();
  expect((await f.read()).context.authority).toEqual({ kind: "persistent" });
  await f.command({ kind: "setHp", hp: 13, expected: (await f.read()).revisions }).expect(200);
  await f.command({ kind: "setTempHp", hp: 3, expected: (await f.read()).revisions }).expect(200);
  expect(await emitWithAck(f.ownerSocket, "encounter:join", { encounterId: board.id })).toMatchObject({ success: true });
  const hit = () => emitWithAck(f.ownerSocket, "encounter:request", board.request([damage(1, 1)]));
  expect(await hit()).toMatchObject({ success: false });

  const reserve = await board.stored();
  const operation = waitForEvent(board.socket, "encounter:operation");
  await roster(deploy);
  const deployed = await board.stored();
  expect(replay(reserve, (await operation)[0] as EncounterOperation)).toEqual(deployed);
  expect(deployed.entityStates[0]).toMatchObject({ currentHp: 13, tempHp: 3, inReserve: false });
  const bound = await f.persistent();
  expect(bound).toMatchObject({ binding: { encounterId: board.id, instanceId: 0 }, play: { spent: { focus: 13, uses: 3 } } });
  expect(await hit()).toEqual({ success: true });
  await board.apply(damage(0, 5));
  await roster({ type: "group", name: "Escort", memberIds: [0, 1], rollerId: 1 });
  const grouped = await board.stored();
  await roster(park);
  expect(await f.persistent()).toEqual(bound);
  expect((await f.read()).context.authority).toEqual({ kind: "other-scope" });
  expect(await hit()).toMatchObject({ success: false });
  await f.command({ kind: "setHp", hp: 1, expected: (await f.read()).revisions }).expect(409);
  await roster(deploy);
  expect((await board.stored()).entityStates[0]).toMatchObject({ currentHp: 11, tempHp: 0 });
  expect(await f.persistent()).toEqual(bound);
  await roster(park);
  await board.apply(removeEntity(0));
  expect((await f.persistent()).binding).toBeNull();
  expect((await f.read()).vitals.currentHp).toBe(11);
  await f.command({ kind: "setHp", hp: 7, expected: (await f.read()).revisions }).expect(200);
  await roster({ type: "add", templateId: entityId });
  expect((await board.stored()).entityStates.at(-1)).toMatchObject({
    instanceId: 2, copyNumber: 2, affiliation: "party", currentHp: 7,
  });
  expect((await f.persistent()).binding).toEqual({ encounterId: board.id, instanceId: 2 });
  const history = (await asToken(f.http.get(`/api/dnd5e/encounters/${board.id}/history`), f.gm.token).expect(200)).body as EncounterHistory;
  for (const version of [deployed.version, grouped.version, grouped.version + 1]) {
    expect(history.entries.find(entry => entry.version === version)?.correction).toMatchObject({ ok: false, reason: "handoff" });
  }
});

test("The lowest deployed PC claims at Start even with an earlier reserve copy, which cannot displace it", async () => {
  const f = await fixture();
  const board = await f.board("Twins");
  const add = { type: "add", templateId: f.entityId } as const;
  const { version } = await board.stored();
  await board.apply(
    { type: "roster", values: { expectedVersion: version, command: { ...add, inReserve: true } } },
    { type: "roster", values: { expectedVersion: version, command: add } },
  );
  await board.apply(start, damage(1, 5));
  expect((await f.persistent()).binding).toEqual({ encounterId: board.id, instanceId: 1 });
  await board.apply({ type: "roster", values: {
    expectedVersion: (await board.stored()).version, command: { type: "deploy", memberIds: [0], hidden: false, timing: "normal" },
  } });
  expect((await f.persistent()).binding).toEqual({ encounterId: board.id, instanceId: 1 });
  expect((await f.read()).vitals.currentHp).toBe(15);
  expect((await board.stored()).secondaryPcIds).toBeUndefined();
});
