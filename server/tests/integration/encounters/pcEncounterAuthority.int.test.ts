import type { LifecycleAction, LifecycleReview } from "shared/domain/encounters/dnd5e/lifecycle.js";
import { confirmation, reviewed } from "../../fixtures/lifecycle.js";
import type { EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import { pendingReminders } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import { expect, test, vi } from "vitest";
import type { RowDataPacket } from "mysql2";
import type { Socket } from "socket.io-client";
import type { PcClassId, PcRecoveryRule, PcCondition, PcFeatureId, PcManualPoolId, PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterEvent, OpeningHpChoice } from "shared/domain/encounters/dnd5e/events/types.js";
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
import { additionReceipt } from "../../../../client/src/pages/EncounterManager/components/dnd5e/Shared/Prep/partyAdditions.js";
import { previewPcSheetCommand } from "shared/domain/encounters/dnd5e/pcResources.js";
import { projectPcAuthority } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import { readPcCurrentHp, readPcSheetRow, storePcBuild } from "src/api/pcSheets/pcSheetModel.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { readNotes, writeNotes } from "src/api/encounters/library/libraryModel.js";
import combatEventsModel from "src/api/encounters/stats/combatEventsModel.js";
import { corePool, dnd5ePool, withTransaction } from "src/db.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { addEntity, damage, encounterEntity, encounterRequest, encounterState, removeEntity } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { asOlderServer } from "../../support/olderWithdrawals.js";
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
  const retained = await ended.stored();
  expect(await ended.send(ended.request([hp(19)]))).toMatchObject({ success: false, error: expect.stringMatching(/Combat has ended/) });
  expect(await ended.stored()).toEqual(retained);
  expect((await f.persistent()).binding).toBeNull();
  expect(await emitWithAck(first.socket, "encounter:join", { encounterId: first.id })).toMatchObject({ success: true });
  await first.apply(damage(3, 2));
  expect(await f.persistent()).toMatchObject({ binding: { encounterId: first.id, instanceId: 3 }, authorityInitializedAt: expect.any(Date) });
  expect((await f.read()).vitals.currentHp).toBe(10);

  await first.apply({ type: "setHidden", values: { targetId: 3, hidden: true } });
  expect((await f.read()).context.authority).toEqual({ kind: "other-scope" });
  expect((await f.read(f.home.id, f.gm.token)).vitals.currentHp).toBe(10);
  await first.apply(await reviewed(first.id, "endCombat"));
  expect((await f.read()).vitals.currentHp).toBe(10);
  expect((await f.read(f.away.id)).context.authority).toEqual({ kind: "persistent" });
  expect(await emitWithAck(other.socket, "encounter:join", { encounterId: other.id })).toMatchObject({ success: true });
  await other.apply(hp(1));
  await other.apply(await reviewed(other.id, "endCombat"));
  expect((await f.read()).vitals.currentHp).toBe(10);
});

test("hiding a class keeps the manual counter's rest and combat-start recovery visible without its catalog links", async () => {
  const f = await fixture();
  const { build } = await f.read();
  const created = await asToken(f.http.post("/api/dnd5e/pc-options"), f.gm.token)
    .send({ kind: "class", name: "Warden", description: "Private class notes.", placement: "global" }).expect(201);
  const { id: catalogId } = created.body as { id: number };
  const source = { name: "Warden", catalogId };
  const classId = "warden" as PcClassId;
  const id = "fragments" as PcManualPoolId;
  const allowanceId = "restore" as PcManualPoolId;
  const recovery: PcRecoveryRule[] = [
    { on: "long", kind: "all" },
    { on: "short", kind: "fixed", amount: 1, fromLevel: 15 },
    { on: "short", kind: "optional", allowance: "restore", fromLevel: 15 },
    { on: "initiative", kind: "fixed", amount: 1, whenEmpty: true, fromLevel: 15 },
  ];
  await withTransaction(dnd5ePool, db => storePcBuild(db, f.entityId, {
    ...build, startingClassId: classId, levels: Array.from({ length: 15 }, (_, i) => ({ level: i + 1, classId, spells: [] })),
    classes: [{ id: classId, origin: { ...source, choices: [] }, level: 15, hitDie: 10 }],
    pools: [
      { id, label: "Fragments", source, capacity: 4, resourceKey: "fragments", recovery },
      { id: allowanceId, label: "Restore", source, capacity: 1, resourceKey: "restore", recovery: [{ on: "long", kind: "all" }] },
    ],
  }, 1));
  await f.command({ kind: "spendPool", poolId: id, amount: 4, expected: (await f.read()).revisions }).expect(200);
  await asToken(f.http.put(`/api/dnd5e/pc-options/${catalogId}/visibility`), f.gm.token).send({ hidden: true }).expect(200);
  const empty = await f.read();
  const counter = (sheet: PcSheet) => sheet.calculated.pools.find(pool => pool.id === id)!;
  expect(empty.build.classes[0].origin.catalogId).toBeUndefined();
  expect(empty.build.pools[0].source.catalogId).toBeUndefined();
  expect(counter(empty).source.catalogId).toBeUndefined();
  expect(counter(empty)).toMatchObject({ current: 0, recovery });
  expect(empty.calculated.optionalRecoveries).toMatchObject([{ poolId: id, allowanceId, restores: 3 }]);
  await f.command({ kind: "rest", rest: { kind: "short", completed: true }, expected: empty.revisions }).expect(200);
  const rested = await f.read();
  expect(counter(rested).current).toBe(1);
  await f.command({ kind: "spendPool", poolId: id, amount: 1, expected: rested.revisions }).expect(200);
  const board = await f.board("Valley");
  await board.apply(addEntity(f.entityId), start);
  expect(counter(await f.read())).toMatchObject({ current: 1, recovery });
});

test("Ever-Ready Shot offers one spent shot on each Start, never on a late arrival", async () => {
  const f = await fixture();
  const { build } = await f.read();
  const classId = "fighter" as PcClassId;
  const id = "shots" as PcManualPoolId;
  const source = { name: "Arcane Shot" };
  await withTransaction(dnd5ePool, db => storePcBuild(db, f.entityId, {
    ...build, startingClassId: classId, levels: Array.from({ length: 10 }, (_, i) => ({ level: i + 1, classId, spells: [] })),
    classes: [{ id: classId, origin: { name: "Fighter" }, level: 10, hitDie: 10 }],
    pools: [{ id, label: source.name, source, capacity: 0, resourceKey: "arcane-shot",
      scaling: { kind: "formula", by: "proficiency", factor: 0, ability: "int", minimum: 1, classId },
      recovery: [{ on: "initiative", kind: "optional", allowance: "ever-ready-shot", fromLevel: 10 }] }],
  }, 1));
  await f.command({ kind: "spendPool", poolId: id, amount: 2, expected: (await f.read()).revisions }).expect(200);
  const board = await f.board("Valley");
  await board.apply(addEntity(f.entityId), start);
  const first = await f.read();
  expect(first.calculated.offers).toMatchObject([{ poolId: id, restores: 1 }]);
  const answer = (sheet: PcSheet, accept: boolean) =>
    f.command({ kind: "answerRecovery", allowanceId: id, accept, expected: sheet.revisions });
  await answer(first, false).expect(200);
  expect((await f.read()).play).toMatchObject({ spent: { shots: 2 }, offers: [] });
  await board.apply(removeEntity(0));
  await board.apply(addEntity(f.entityId));
  expect((await f.read()).play).toMatchObject({ spent: { shots: 2 }, offers: [] });
  for (const left of [1, 0]) {
    await board.apply(await reviewed(board.id, "resetEncounter"));
    await board.apply(start);
    const offered = await f.read();
    await answer(offered, true).expect(200);
    await answer(offered, true).expect(409);
    expect((await f.read()).play.spent).toEqual(left ? { shots: left } : {});
  }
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
  await board.apply(await reviewed(board.id, "resetEncounter"));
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

  await f.board.apply(await reviewed(f.board.id, "resetEncounter"));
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
  await f.board.apply(await reviewed(f.board.id, "resetEncounter"));
  await f.board.apply(start);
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
  await f.board.apply(await reviewed(f.board.id, "resetEncounter"));
  await f.board.apply(start);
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
  await next.apply(await reviewed(next.id, "resetEncounter"));
  await next.apply(addEntity(f.entityId), start);
  expect((await f.read()).calculated.offers).toHaveLength(1);
  await next.apply(await reviewed(next.id, "endCombat"));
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
      classes: [{ id: wizard, origin: { name: "Wizard" }, level: 3, hitDie: 6, rules: { spellcasting: { progression: "full", preparation: "prepared" } } }] } }).expect(200);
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
  await board.apply(await reviewed(board.id, "resetEncounter"));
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
  await board.apply(await reviewed(board.id, "resetEncounter"));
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
  await board.apply(await reviewed(board.id, "resetEncounter"));
  await board.apply(start);
  await board.apply(await reviewed(board.id, "endCombat"));
  await check();
  expect((await f.read()).vitals.currentHp).toBe(20);

  await board.apply(await reviewed(board.id, "resetEncounter"));
  await board.apply(start, temporary(4));
  expect(await f.watch(f.ownerSocket)).toEqual({ success: true });
  const changed = waitForEvent(f.ownerSocket, PcSheetSocketEvents.CHANGED);
  await board.apply(await reviewed(board.id, "endCombat"));
  expect(await changed).toEqual([{ reason: "sheet" }]);
  expect((await f.read()).vitals.tempHp).toBe(4);
  await check();

  await board.apply(await reviewed(board.id, "resetEncounter"));
  await board.apply(start);
  const order: string[] = [];
  board.socket.on(EncounterSocketEvents.OPERATION, () => order.push("operation"));
  board.socket.on(EncounterSocketEvents.TEMPLATE_UPDATED, () => order.push("template"));
  await board.apply({ type: "setHp", values: { targetId: 0, hp: 30 } }, hp(20));
  await board.apply(await reviewed(board.id, "endCombat"));
  expect(order).toEqual(["operation", "operation", "template"]);
  await check(20);
  expect((await f.read()).vitals).toMatchObject({ currentHp: 20, fullHp: 30 });
});

test("A buried PC whose maximum another client lowered returns only within it, and the sheet keeps the lower maximum", async () => {
  const f = await fixture();
  const board = await f.board("Cave");
  await board.apply(addEntity(f.entityId), start, damage(0, 20));
  const act = async (event: DnD5eEncounterEvent) =>
    board.send({ ...board.request([event]), baseVersion: (await board.stored()).version });
  const restore = (value: number): DnD5eEncounterEvent => ({ type: "restoreFromGrave", values: { targetId: 0, hp: value } });
  expect(await act({ type: "moveToGrave", values: { targetId: 0 } })).toEqual({ success: true });
  // Only the live board may change the maximum of a bound character.
  await board.apply({ type: "setHp", values: { targetId: 0, hp: 12 } });
  const lowered = [await board.stored(), await f.read()];
  expect(await act(restore(20))).toEqual({ success: false, error: "Maximum 12 HP. Change maximum HP separately." });
  expect([await board.stored(), await f.read()]).toEqual(lowered);
  expect(await act(restore(12))).toEqual({ success: true });
  await board.apply(await reviewed(board.id, "endCombat"));
  expect((await f.read()).vitals).toMatchObject({ currentHp: 12, fullHp: 12 });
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
  await primary.apply(hp(8));
  await primary.apply(await reviewed(primary.id, "endCombat"));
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
      await expect(encounterService.deleteEncounter(replacement.id, await confirmation(replacement.id, "deleteEncounter"))).rejects.toThrow("Test encounter delete failure");
    } finally {
      await corePool.query("DROP TRIGGER IF EXISTS core.fail_bound_encounter_delete");
    }
    await checkPrimary();
    expect(changed).not.toHaveBeenCalled();
    expect(committed).toEqual([]);
    expect((await f.persistent()).binding).toEqual({ encounterId: replacement.id, instanceId: 1 });

    await encounterService.deleteEncounter(replacement.id, await confirmation(replacement.id, "deleteEncounter"));
    await checkPrimary(9);
    expect(notifications).toEqual([{ entityId: f.entityId, reason: "sheet" }]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await committed[0]).toEqual({
      change: { entityId: f.entityId, reason: "sheet" }, currentHp: 9,
      binding: null,
    });
    expect((await f.read()).vitals.currentHp).toBe(9);

    await secondary.apply(await reviewed(secondary.id, "resetEncounter"));
    await secondary.apply(start, hp(6, 1));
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
    await campaignService.restoreCampaign(f.away.id);
    await secondary.apply(hp(1, 1));
    await secondary.apply(await reviewed(secondary.id, "endCombat"));
    expect((await f.read()).vitals.currentHp).toBe(6);
  } finally {
    observer.release();
    restore();
  }

  const last = await f.board("Last");
  await last.apply(addEntity(f.entityId), hp(3), start);
  expect((await f.read()).vitals.currentHp).toBe(3); // no carry change since staging
  await last.apply(await reviewed(last.id, "resetEncounter"));
  expect((await f.read()).vitals.currentHp).toBe(6);

  await checkPrimary();
  const resized = await f.board("Resize");
  await resized.apply(addEntity(f.entityId), start);
  const beforeResize = await f.read();
  const carryBeforeResize = (await f.persistent()).carryRevision;
  await resized.apply({ type: "setHp", values: { targetId: 0, hp: 8 } });
  await resized.apply(await reviewed(resized.id, "endCombat"));
  expect(await f.read()).toMatchObject({
    vitals: { fullHp: 8, currentHp: 8 },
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
  await loser.apply(hp(1), hp(2, 1));
  await loser.apply(await reviewed(loser.id, "endCombat"));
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
  const ending = board.request([await reviewed(board.id, "endCombat")]);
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

  const released = await f.persistent();
  for (const late of [[damage(0, 5)], [removeEntity(0)], [addEntity(f.entityId)], [reset, start, end, hp(1)]]) {
    expect(await board.send(board.request(late))).toMatchObject({ success: false, error: expect.stringMatching(late.length > 1 ? /separately/ : /Combat has ended/) });
  }
  expect(await board.stored()).toEqual(ended);
  expect(await f.persistent()).toEqual(released);
  expect(await readPcCurrentHp(dnd5ePool, f.entityId)).toBe(13);
  // The sheet is the character's own again, so its commands still work and leave the final board alone.
  await f.command({ kind: "damage", amount: 2, expected: (await f.read()).revisions }).expect(200);
  expect(await readPcCurrentHp(dnd5ePool, f.entityId)).toBe(11);
  expect(await board.stored()).toEqual(ended);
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
  await roster(park, { type: "add", templateId: wolf.entity.templateId }, { type: "add", templateId: wolf.entity.templateId });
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
  await roster({ type: "group", name: "Escort", memberIds: [0, 2], rollerId: 2 });
  const grouped = await board.stored();
  await asOlderServer(() => roster(park));
  expect(await f.persistent()).toEqual(bound);
  expect((await f.read()).context.authority).toEqual({ kind: "other-scope" });
  expect(await hit()).toMatchObject({ success: false });
  await f.command({ kind: "setHp", hp: 1, expected: (await f.read()).revisions }).expect(409);
  await roster(deploy);
  expect((await board.stored()).entityStates[0]).toMatchObject({ currentHp: 11, tempHp: 0 });
  expect(await f.persistent()).toEqual(bound);
  await asOlderServer(() => roster(park));
  await board.apply(removeEntity(0));
  expect((await f.persistent()).binding).toBeNull();
  expect((await f.read()).vitals.currentHp).toBe(11);
  await f.command({ kind: "setHp", hp: 7, expected: (await f.read()).revisions }).expect(200);
  await roster({ type: "add", templateId: entityId });
  expect((await board.stored()).entityStates.at(-1)).toMatchObject({
    instanceId: 3, copyNumber: 2, affiliation: "party", currentHp: 7,
  });
  expect((await f.persistent()).binding).toEqual({ encounterId: board.id, instanceId: 3 });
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

type Board = Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>["board"]>>;

/** Deploy PCs on the party's side, as the roster does for enrolled characters. */
async function deployParty(board: Board, ...templateIds: number[]) {
  const before = await board.stored();
  await board.apply(...templateIds.flatMap((templateId, index): DnD5eEncounterEvent[] => [
    { type: "roster", values: { expectedVersion: before.version, command: { type: "add", templateId } } },
    { type: "roster", values: { expectedVersion: before.version, command: {
      type: "edit", instanceId: before.nextInstanceId + index, affiliation: "party",
    } } },
  ]));
}

type ReviewedStart = Extract<DnD5eEncounterEvent, { type: "startCombat" }>;

/** The staged vitals, the carry revision they came from and the fight that holds the PC right now. */
async function review(board: Board, choices: Record<number, OpeningHpChoice["hp"]>, wholeParty?: true): Promise<ReviewedStart> {
  const { version, entityStates } = await board.stored();
  return { type: "startCombat", values: { openingHp: { expectedVersion: version, ...(wholeParty && { wholeParty }),
    choices: await Promise.all(Object.entries(choices).map(async ([id, value]) => {
      const { templateId, currentHp, maxHp, tempHp, pcCarryRevision } = entityStates.find(entity => entity.instanceId === Number(id))!;
      const { binding } = await readPcSheetRow(dnd5ePool, templateId);
      return { instanceId: Number(id), hp: value, reviewed: { currentHp, maxHp, fullHp: maxHp, tempHp, carryRevision: pcCarryRevision!, source: binding } };
    })) } } };
}

async function openingParty() {
  const f = await fixture();
  const create = async (name: string, role: "pc" | "creature", maxHp: number) =>
    ((await asToken(f.http.post("/api/dnd5e/entities"), f.gm.token)
      .send({ data: { name, role, hp: maxHp }, placement: { campaignIds: null, hidden: false } }).expect(201))
      .body as { entity: DnD5eEntityDetails }).entity.templateId;
  const mira = await create("Mira", "pc", 24);
  const wolf = await create("Wolf", "creature", 9);
  const sheetHp = async (id: number, value: number, token = f.owner.token) => {
    const path = `/api/dnd5e/entities/${id}/pc-sheet`;
    const { revisions } = (await asToken(f.http.get(`${path}?campaignId=${f.home.id}`), token).expect(200)).body as PcSheet;
    await asToken(f.http.post(`${path}/commands?campaignId=${f.home.id}`), token)
      .send({ kind: "setHp", hp: value, expected: revisions }).expect(200);
  };
  await sheetHp(mira, 7, f.gm.token);
  await sheetHp(f.entityId, 18);
  await f.command({ kind: "setTempHp", hp: 3, expected: (await f.read()).revisions }).expect(200);
  const selected = async () => (await asToken(f.http.get(`/api/campaigns/${f.home.id}/current-encounter`), f.gm.token)
    .expect(200)).body.encounter?.id as number | undefined;
  const sheets = async () => Promise.all([f.persistent(), readPcSheetRow(dnd5ePool, mira),
    readPcCurrentHp(dnd5ePool, f.entityId), readPcCurrentHp(dnd5ePool, mira)]);
  const former = await f.board("Blackwater Ford");
  const board = await f.board("Bridge Patrol");
  return { ...f, mira, wolf, sheetHp, selected, sheets, former, newBoard: f.board, board };
}

test("reviewed starting HP survives a changed sheet and a failed binding, then applies once without healing credit", async () => {
  const f = await openingParty();
  const { board, former } = f;
  await former.apply(addEntity(f.wolf), start);
  await deployParty(board, f.mira, f.entityId);

  // Orin's sheet changes after the review, without moving the board version.
  const stale = await review(board, { 0: "full", 1: 15 });
  await f.sheetHp(f.entityId, 14);
  const setup = await board.stored();
  const sheets = await f.sheets();
  expect(await board.send(board.request([stale]))).toEqual({
    success: false, error: "Starting HP changed for Lin. Review it before starting combat.",
  });
  const unchanged = async () => {
    expect(await board.stored()).toEqual(setup);
    expect(await f.sheets()).toEqual(sheets);
    expect(await f.selected()).toBe(former.id);
    expect((await former.stored()).phase).toBe("running");
    expect(await actionModel.currentRun(board.id, dnd5ePool)).toBeNull();
  };
  await unchanged();

  // The staged board still shows 18. A read of the sheet supplies the carried 14 and its revision.
  const { currentHp, fullHp, tempHp } = (await f.read()).vitals;
  const fresh = structuredClone(stale);
  fresh.values.openingHp!.choices[1].reviewed = {
    currentHp, maxHp: fullHp, fullHp, tempHp, source: null, carryRevision: (await f.persistent()).carryRevision,
  };
  const request = board.request([fresh]);
  await dnd5ePool.query(`CREATE TRIGGER fail_opening BEFORE UPDATE ON dnd5e.pc_sheets FOR EACH ROW
    BEGIN IF NEW.bound_encounter_id IS NOT NULL THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Test binding failure'; END IF; END`);
  try {
    expect(await board.send(request)).toEqual({ success: false, error: "Test binding failure" });
  } finally {
    await dnd5ePool.query("DROP TRIGGER IF EXISTS dnd5e.fail_opening");
  }
  await unchanged();

  const operation = waitForEvent(board.socket, "encounter:operation");
  expect(await board.send(request)).toEqual({ success: true });
  const applied = (await operation)[0] as EncounterOperation;
  const running = await board.stored();
  expect(running).toMatchObject({ phase: "running", currentRound: 1, currentTurn: 0, entityStates: [
    { templateId: f.mira, currentHp: 24, maxHp: 24, tempHp: 0 }, { templateId: f.entityId, currentHp: 15, maxHp: 20, tempHp: 3 },
  ] });
  expect(applied.appliedEvents.map(event => event.type)).toEqual(["startCombat", "seedPcVitals", "seedPcVitals"]);
  // Starting HP is resolved into the seeds; the recorded Start is the plain one plus the blank-score rule.
  expect(applied.appliedEvents[0]).toEqual({ type: "startCombat", values: { blanksLast: true } });
  expect(replay(setup, applied)).toEqual(running);
  expect(await f.selected()).toBe(board.id);
  // Opening the fight leaves the sheet's own HP alone until End.
  expect((await f.sheets()).slice(2)).toEqual([14, 7]);

  // A repeated delivery and a reloaded engine add nothing.
  expect(await board.send(request)).toEqual({ success: true });
  encounterEngineManager.discardEngine(board.id);
  expect(await emitWithAck(board.socket, "encounter:join", { encounterId: board.id })).toMatchObject({ success: true });
  expect(await board.stored()).toEqual(running);
  expect(await combatEventsModel.listByEncounterId(board.id)).toEqual([]);
  const run = await actionModel.currentRun(board.id, dnd5ePool);
  const journal = await actionModel.listAfter(run!, 0, dnd5ePool);
  expect(journal).toMatchObject([{ kind: "startCombat" }]);
  expect(journal[0].pcAuthority.filter(fact => fact.kind === "claim")).toHaveLength(2);

  // Ordinary healing still counts, End carries as usual and Reset does not repeat the choice.
  await board.apply({ type: "heal", values: { targetId: 1, amount: 2 } });
  await board.apply(await reviewed(board.id, "endCombat"));
  expect(await combatEventsModel.listByEncounterId(board.id)).toMatchObject([{ event_type: "heal", effective_amount: 2 }]);
  expect((await f.sheets()).slice(2)).toEqual([17, 24]);
  await f.sheetHp(f.mira, 5, f.gm.token);
  await board.apply(await reviewed(board.id, "resetEncounter"));
  await board.apply(start);
  expect((await board.stored()).entityStates.map(entity => entity.currentHp)).toEqual([5, 17]);
});

test("a Start waiting behind a sheet write refuses the reviewed HP it was sent with", async () => {
  const f = await openingParty();
  await deployParty(f.board, f.entityId);
  const reviewed = await review(f.board, { 0: "full" });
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
  const write = f.command({ kind: "setHp", hp: 11, expected: before.revisions }).expect(200).then(response => response);
  void write.catch(() => {});
  try {
    await Promise.race([locked, write]);
    const starting = f.board.send(f.board.request([reviewed]));
    void starting.catch(() => {});
    await waitOnRow("core", "entities");
    release();
    await write;
    expect(await starting).toMatchObject({ success: false, error: expect.stringContaining("Starting HP changed for Lin") });
  } finally {
    release();
    restore();
  }
  expect((await f.board.stored()).phase).toBe("setup");
  expect((await f.persistent()).binding).toBeNull();
  expect((await f.read()).vitals.currentHp).toBe(11);
  expect(await f.selected()).toBeUndefined();
});

test("replacing a fight reviews its live HP, while a PC claimed in another campaign refuses the choice", async () => {
  const f = await openingParty();
  const { former, board } = f;
  await deployParty(former, f.entityId);
  await former.apply(start);
  await deployParty(board, f.entityId, f.mira);
  const stale = await review(board, { 0: 15, 1: "full" });
  await former.apply(damage(0, 9));
  const live = await former.stored();
  expect(live.entityStates[0]).toMatchObject({ currentHp: 12, tempHp: 0 });

  expect(await board.send(board.request([stale]))).toMatchObject({ success: false, error: expect.stringContaining("Lin") });
  expect(await former.stored()).toEqual(live);
  expect((await f.persistent()).binding).toEqual({ encounterId: former.id, instanceId: 0 });
  expect(await f.selected()).toBe(former.id);
  const fresh = structuredClone(stale);
  Object.assign(fresh.values.openingHp!.choices[0].reviewed, { currentHp: 12, tempHp: 0 });
  await board.apply(fresh);
  expect((await board.stored()).entityStates).toMatchObject([{ currentHp: 15, tempHp: 0 }, { currentHp: 24 }]);
  expect(await former.stored()).toEqual(live);

  // The other campaign's Start would only take a secondary copy.
  const away = await f.newBoard("Across the sea", f.away.id);
  await deployParty(away, f.entityId);
  const secondary = await review(away, { 0: "full" });
  expect(await away.send(away.request([secondary]))).toMatchObject({ success: false, error: expect.stringContaining("Lin") });
  expect(await away.stored()).toMatchObject({ phase: "setup" });
  await away.apply(start);
  expect((await away.stored()).secondaryPcIds).toEqual([f.entityId]);
});

test("starting HP refuses later copies, companions, reserves and a changed roster before anything is claimed", async () => {
  const f = await openingParty();
  const { board } = f;
  await deployParty(board, f.entityId, f.entityId, f.wolf, f.mira);
  await board.apply({ type: "roster", values: {
    expectedVersion: (await board.stored()).version, command: { type: "park", memberIds: [3] },
  } });
  const entityStates = (await board.stored()).entityStates;
  const seeded = entityStates[0].pcCarryRevision!;
  for (const id of [1, 2, 3, 99]) {
    const source = entityStates.find(entity => entity.instanceId === id) ?? entityStates[0];
    const event: DnD5eEncounterEvent = { type: "startCombat", values: { openingHp: {
      expectedVersion: (await board.stored()).version, choices: [{ instanceId: id, hp: "full", reviewed: {
        currentHp: source.currentHp, maxHp: source.maxHp, fullHp: source.maxHp, tempHp: source.tempHp, source: null,
        carryRevision: source.pcCarryRevision ?? seeded,
      } }],
    } } };
    expect(await board.send(board.request([event]))).toMatchObject({ success: false, error: expect.stringContaining("Starting HP changed") });
  }
  const reviewed = await review(board, { 0: "full" });
  await board.apply(addEntity(f.wolf));
  expect(await board.send(board.request([reviewed]))).toMatchObject({ success: false, error: expect.stringContaining("Review starting HP") });
  expect((await f.persistent()).binding).toBeNull();
  await board.apply(await review(board, { 0: "full" }));
  // The later copy opens on its own vitals.
  expect((await board.stored()).entityStates.map(entity => entity.currentHp)).toEqual([20, 18, 9, 7, 9]);
});

test("starting HP replaces only current HP on a prepared board and may cross zero either way", async () => {
  const f = await openingParty();
  const { board } = f;
  await deployParty(board, f.entityId, f.mira);
  await board.apply(hp(0), temporary(5), hp(9, 1), { type: "setConditions", values: { targetId: 0, exhaustion: 2,
    conditions: [{ name: "Blinded", duration: null, startedOnRound: null }] } });
  await board.apply({ type: "effect", values: {
    type: "apply", source: 1, preset: { name: "Bless", concentration: true }, targets: [{ instanceId: 0 }],
  } });
  const before = await board.stored();
  await board.apply(await review(board, { 0: 15, 1: 0 }));
  const after = await board.stored();
  // Their turn begins with the fight.
  expect(after.entityStates[0]).toEqual({ ...before.entityStates[0], currentHp: 15, lastStart: 1 });
  // A caster who opens at 0 is not concentrating.
  expect([before, after].map(state => state.effects?.applications.length)).toEqual([1, 0]);
  expect(after.entityStates[1]).toMatchObject({ currentHp: 0, deathSaveSuccesses: 0, deathSaveFailures: 0 });
  expect(await combatEventsModel.listByEncounterId(board.id)).toEqual([]);
});

test("the recovery offer follows the chosen starting HP, and automatic recovery still runs once", async () => {
  const f = await stagedMonk();
  await f.spend(f.uses, 3);
  await f.board.apply(hp(7));
  await f.board.apply({ type: "roster", values: { expectedVersion: (await f.board.stored()).version, command: {
    type: "edit", instanceId: 0, affiliation: "party",
  } } });
  // Focus is full, so only missing HP earns the offer.
  await f.board.apply(await review(f.board, { 0: "full" }));
  expect(await f.read()).toMatchObject({ vitals: { currentHp: 20 }, play: { spent: { uses: 2 }, offers: [] } });
  await f.board.apply(await reviewed(f.board.id, "resetEncounter"));
  await f.board.apply(await review(f.board, { 0: 7 }));
  const wounded = await f.read();
  expect(wounded).toMatchObject({ vitals: { currentHp: 7 }, play: { spent: { uses: 1 } } });
  expect(wounded.calculated.offers).toMatchObject([{ allowanceId: f.allowanceId, restores: 0 }]);
});

test("a reviewed Start waiting behind another fight's claim at the same HP refuses, and a fresh review replaces that fight", async () => {
  const f = await openingParty();
  const { former, board } = f;
  await deployParty(former, f.mira);
  await deployParty(board, f.mira);
  const stale = await review(board, { 0: "full" });
  expect(stale.values.openingHp!.choices[0].reviewed.source).toBeNull();
  // The other Start holds the campaign and waits for the character, so the reviewed one queues behind it.
  const waiting = await withTransaction(corePool, async db => {
    await db.execute("SELECT id FROM core.entities WHERE id = ? FOR UPDATE", [f.mira]);
    const claiming = former.send(former.request([start]));
    void claiming.catch(() => {});
    await waitOnRow("core", "entities");
    const reviewed = board.send(board.request([stale]));
    void reviewed.catch(() => {});
    await waitOnRow("core", "campaigns");
    return { claiming, reviewed };
  });
  expect(await waiting.claiming).toEqual({ success: true });
  expect(await waiting.reviewed).toEqual({ success: false, error: "Starting HP changed for Mira. Review it before starting combat." });
  const row = await readPcSheetRow(dnd5ePool, f.mira);
  expect(row.binding).toEqual({ encounterId: former.id, instanceId: 0 });
  expect(await f.selected()).toBe(former.id);
  expect((await board.stored()).phase).toBe("setup");

  await board.apply(await review(board, { 0: "full" }));
  expect((await board.stored()).entityStates[0].currentHp).toBe(24);
  expect((await readPcSheetRow(dnd5ePool, f.mira)).binding).toEqual({ encounterId: board.id, instanceId: 0 });
  expect(await f.selected()).toBe(board.id);
  expect(await readPcCurrentHp(dnd5ePool, f.mira)).toBe(7);
});

test("a hit absorbed by temporary HP in the fight being replaced refuses the reviewed Start until it is reviewed again", async () => {
  const f = await openingParty();
  const { former, board } = f;
  await deployParty(former, f.entityId);
  await former.apply(start);
  await deployParty(board, f.entityId);
  const stale = await review(board, { 0: "full" });
  await former.apply(damage(0, 2));
  const live = await former.stored();
  expect(live.entityStates[0]).toMatchObject({ currentHp: 18, tempHp: 1 });
  const sheets = await f.sheets();
  expect(await board.send(board.request([stale]))).toMatchObject({ success: false, error: expect.stringContaining("Lin") });
  expect(await f.sheets()).toEqual(sheets);
  expect(await former.stored()).toEqual(live);
  expect(await f.selected()).toBe(former.id);

  const fresh = structuredClone(stale);
  fresh.values.openingHp!.choices[0].reviewed.tempHp = 1;
  await board.apply(fresh);
  expect((await board.stored()).entityStates[0]).toMatchObject({ currentHp: 20, tempHp: 1 });
});

test("Set all to full waiting behind a release elsewhere refuses once another PC could be claimed, while an individual choice starts", async () => {
  const f = await openingParty();
  const { board } = f;
  const away = await f.newBoard("Across the sea", f.away.id);
  await deployParty(away, f.entityId);
  await away.apply(start);
  await deployParty(board, f.mira, f.entityId);
  // Lin cannot be claimed yet, so the review covers Mira alone.
  const all = await review(board, { 0: "full" }, true);
  const waiting = await withTransaction(dnd5ePool, async db => {
    await db.execute("SELECT encounter_id FROM dnd5e.encounter_snapshots WHERE encounter_id = ? FOR UPDATE", [away.id]);
    const ending = away.send(away.request([await reviewed(away.id, "endCombat")]));
    void ending.catch(() => {});
    await waitOnRow("dnd5e", "encounter_snapshots");
    const starting = board.send(board.request([all]));
    void starting.catch(() => {});
    await waitOnRow("core", "entities");
    return { ending, starting };
  });
  expect(await waiting.ending).toEqual({ success: true });
  expect(await waiting.starting).toEqual({ success: false, error: "Starting HP changed for Lin. Review it before starting combat." });
  expect(await board.stored()).toMatchObject({ phase: "setup", version: all.values.openingHp!.expectedVersion });
  expect((await f.persistent()).binding).toBeNull();
  expect((await readPcSheetRow(dnd5ePool, f.mira)).binding).toBeNull();
  expect(await f.selected()).toBeUndefined();

  // The same review of Mira alone is an individual edit. Lin keeps the ordinary carry.
  await board.apply(await review(board, { 0: "full" }));
  expect((await board.stored()).entityStates).toMatchObject([{ currentHp: 24 }, { currentHp: 18, tempHp: 3 }]);
});

test("an accepted party request names each copy it added in its own operation", async () => {
  const f = await openingParty();
  const { board } = f;
  const party: DnD5eEncounterEvent[] = [{ type: "addParty", values: {} }];
  const first = waitForEvent(board.socket, "encounter:operation");
  await board.apply(party[0]);
  const [operation] = (await first) as [EncounterOperation];
  const stored = await board.stored();
  expect(stored.entityStates.map(member => member.templateId)).toEqual([f.entityId]);
  // The operation, not a comparison of boards, names the copy and how it looked when it arrived.
  const receipt = additionReceipt(operation, party, stored)!;
  expect(receipt.ids).toEqual(stored.entityStates.map(member => member.instanceId));
  expect(receipt.added.get(receipt.ids[0])).toMatchObject({ currentHp: stored.entityStates[0].currentHp, affiliation: "party" });
});

test("Set all to full covers full, overridden and kept PCs, and refuses a party changed earlier in the same request", async () => {
  const f = await openingParty();
  const { board } = f;
  await f.sheetHp(f.mira, 24, f.gm.token);
  await deployParty(board, f.mira, f.entityId);
  const { entity } = (await asToken(f.http.post("/api/dnd5e/entities"), f.gm.token)
    .send({ data: { name: "Azra", role: "pc", hp: 18 }, placement: { campaignIds: null, hidden: false } }).expect(201))
    .body as { entity: DnD5eEntityDetails };
  await campaignService.addPartyMember(f.home.id, entity.templateId);
  const setup = await board.stored();
  const refused = async (events: DnD5eEncounterEvent[], name: string) => {
    expect(await board.send(board.request(events))).toEqual({
      success: false, error: `Starting HP changed for ${name}. Review it before starting combat.`,
    });
    expect(await board.stored()).toEqual(setup);
    expect(await f.selected()).toBeUndefined();
  };
  // Mira is already full, but leaving her out hides a change to her.
  await refused([await review(board, { 1: "full" }, true)], "Mira");
  const all = await review(board, { 0: "full", 1: 15 }, true);
  await refused([{ type: "addParty", values: {} }, all], "Azra");
  await refused([removeEntity(1), all], "a character");
  await refused([hp(9, 1), all], "Lin");

  // An individual choice leaves the PC added in the same request on ordinary carry.
  await board.apply({ type: "addParty", values: {} }, await review(board, { 1: 15 }));
  expect((await board.stored()).entityStates.map(member => member.currentHp)).toEqual([24, 15, 18]);
  // Reset and Start are separate choices. Starting HP reviews the restored vitals.
  await board.apply(damage(1, 4));
  const running = await board.stored();
  await board.apply(await reviewed(board.id, "resetEncounter"));
  const again = await review(board, { 0: "full", 1: "keep", 2: 11 }, true);
  for (const { reviewed } of again.values.openingHp!.choices) reviewed.source = null;
  Object.assign(again.values.openingHp!.choices[1].reviewed, { currentHp: 18, tempHp: 3 });
  await board.apply(again);
  expect((await board.stored()).entityStates.map(member => [member.currentHp, member.tempHp])).toEqual([[24, 0], [18, 3], [11, 0]]);
  expect(running.version + 2).toBe((await board.stored()).version);
  expect(await combatEventsModel.listByEncounterId(board.id)).toEqual([]);
});

async function lifecycleTable(prepare: (wolf: number) => DnD5eEncounterEvent[] = () => []) {
  const f = await openingParty();
  const { board, mira } = f;
  await deployParty(board, mira, mira);
  const more = prepare(f.wolf);
  if (more.length) await board.apply(...more);
  await board.apply(await review(board, { 0: "full" }, true));
  await board.apply(damage(0, 8), hp(1, 1));
  const path = `/api/dnd5e/encounters/${board.id}`;
  const campaignId = f.home.id;
  const readReview = (action: LifecycleAction, campaign = campaignId) =>
    f.http.get(`${path}/lifecycle?campaignId=${campaign}&action=${action}`);
  const read = async (action: LifecycleAction) =>
    (await asToken(readReview(action), f.gm.token).expect(200)).body as LifecycleReview;
  const remove = (review: string, token = f.gm.token) => asToken(f.http.delete(path), token).send({ campaignId, review });
  const storedHp = () => readPcCurrentHp(dnd5ePool, mira);
  /** Answer an earlier review, by the route each action has. */
  const confirm = async ({ action, review }: LifecycleReview) => action === "deleteEncounter"
    ? (await remove(review)).status === 200
    : (await board.send(board.request([{ type: action, values: { review } }]))).success;
  return { ...f, readReview, readLifecycle: read, remove, confirm, storedHp, path };
}

async function reviewedTable(action: LifecycleAction) {
  const f = await lifecycleTable();
  const { board } = f;
  const facts = await f.readLifecycle(action);
  expect(facts).toMatchObject({
    name: "Bridge Patrol", selected: { id: board.id }, phase: "running",
    sheets: [{ name: "Mira", instanceId: 0, stored: { currentHp: 7 }, live: { currentHp: 16 } }],
  });
  expect(await f.storedHp()).toBe(7);
  const checkDiscarded = async (expectedHp: number) => {
    expect(await actionModel.listAfter({ encounterId: board.id, runId: facts.runId! }, 0, dnd5ePool)).toEqual([]);
    expect(await combatEventsModel.listByEncounterId(board.id)).toEqual([]);
    expect(await f.selected()).toBeUndefined();
    expect(await f.storedHp()).toBe(expectedHp);
    expect((await readPcSheetRow(dnd5ePool, f.mira)).binding).toBeNull();
  };
  return { f, board, facts, checkDiscarded };
}

test("direct Delete saves 16 HP from the bound copy and removes the fight", async () => {
  const { f, board, facts, checkDiscarded } = await reviewedTable("deleteEncounter");
  await f.remove(facts.review).expect(200);
  expect(await snapshotModel.getSnapshot(board.id)).toBeNull();
  expect(await encounterModel.getEncounterDetailsById(board.id)).toBeNull();
  await checkDiscarded(16);
});

test("Reset discards 16 live HP and restores 7 stored HP on both copies", async () => {
  const { board, facts, checkDiscarded } = await reviewedTable("resetEncounter");
  await board.apply({ type: "resetEncounter", values: { review: facts.review } });
  const setup = await board.stored();
  expect(setup.phase).toBe("setup");
  expect(setup.entityStates.map(e => e.currentHp)).toEqual([7, 7]);
  await checkDiscarded(7);
});

test("End without a reply saves 16 HP, and Reset preserves it after a reload", async () => {
  const { f, board, facts, checkDiscarded } = await reviewedTable("endCombat");
  const before = await board.stored();
  const request = board.request([{ type: "endCombat", values: { review: facts.review } }]);
  const operation = waitForEvent(board.socket, EncounterSocketEvents.OPERATION);
  board.socket.emit("encounter:request", request);
  expect((await operation)[0]).toMatchObject({ appliedEvents: [end] });
  expect(await f.selected()).toBe(board.id);
  expect(await f.storedHp()).toBe(16);
  encounterEngineManager.discardEngine(board.id);
  expect(await emitWithAck(board.socket, "encounter:join", { encounterId: board.id })).toMatchObject({
    encounterState: { phase: "ended", currentRound: before.currentRound, currentTurn: before.currentTurn,
      entityStates: before.entityStates },
  });
  expect(await board.send(request)).toMatchObject({ success: false });
  expect((await f.readLifecycle("resetEncounter")).sheets).toEqual([]);
  await board.apply(await reviewed(board.id, "resetEncounter"));
  expect((await board.stored()).entityStates.map(e => e.currentHp)).toEqual([16, 16]);
  await checkDiscarded(16);
});

test("a replacement without a board edit invalidates all three reviews, and the older End cannot release the new claim", async () => {
  const f = await lifecycleTable();
  const { board, former } = f;
  const before = await board.stored();
  const ending = await reviewed(board.id, "endCombat");
  const resetting = await reviewed(board.id, "resetEncounter");
  const deleting = await f.readLifecycle("deleteEncounter");
  await deployParty(former, f.mira);
  await former.apply(start, hp(4));
  expect(await board.send(board.request([ending]))).toMatchObject({ success: false });
  expect(await board.send(board.request([resetting]))).toMatchObject({ success: false });
  await f.remove(deleting.review).expect(409);
  expect(await board.stored()).toEqual(before);
  expect(await f.readLifecycle("endCombat")).toMatchObject({ selected: { id: former.id, name: "Blackwater Ford" }, sheets: [] });
  await board.apply(hp(2));
  await board.apply(await reviewed(board.id, "endCombat"));
  expect(await f.storedHp()).toBe(16);
  expect((await readPcSheetRow(dnd5ePool, f.mira)).binding?.encounterId).toBe(former.id);
  expect(await f.selected()).toBe(former.id);
});

/** A reminder at the start of this round and every later one. */
const reminder = (id: number, text: string, round = 1): DnD5eEncounterEvent => ({
  type: "schedule", values: { type: "create", id, plan: { text, round, repeat: true, count: null, side: "start" } },
});
const actionsUnderReview: LifecycleAction[] = ["endCombat", "resetEncounter", "deleteEncounter"];

test.each(actionsUnderReview)("1570 · %s holds while a private reminder and a save are settled, and asks nothing about those still waiting", async action => {
  const f = await lifecycleTable(wolf => [
    addEntity(wolf), reminder(1, "The dam groans"), reminder(2, "The horn sounds"),
    { type: "updateEncounterSettings", values: { patch: { automation: { concentrationChecks: true } } } },
  ]);
  const { board } = f;
  const hitWolf = () => board.apply(damage(2, 1));
  await board.apply({ type: "effect", values: { type: "apply", source: 2, targets: [{ instanceId: 2 }],
    preset: { name: "Ward", concentration: true } } });
  await hitWolf();
  const before = await board.stored();
  const due = pendingReminders(before.schedule!);
  const [save] = before.effects!.pending;
  expect(due.map(item => item.text)).toEqual(["The dam groans", "The horn sounds"]);
  expect(save).toMatchObject({ instanceId: 2 });
  const facts = await f.readLifecycle(action);

  await board.apply({ type: "schedule", values: { type: "done", dueId: due[0].id } });
  await board.apply(reminder(3, "The rope frays", 2));
  await board.apply({ type: "schedule", values: { type: "stop", id: 2, revision: 1 } });
  expect(await board.send({ ...board.request([{ type: "effect", values: { type: "resolve", resolutions: [
    { pendingId: save.id, revision: save.revision, outcome: "success" },
  ] } }]), baseVersion: (await board.stored()).version })).toEqual({ success: true });
  await hitWolf();
  const waiting = await board.stored();
  expect(pendingReminders(waiting.schedule!)).toHaveLength(1);
  expect(waiting.effects!.pending).toHaveLength(1);
  const run = { encounterId: board.id, runId: facts.runId! };
  const recorded = await actionModel.listAfter(run, 0, dnd5ePool);

  expect(await f.readLifecycle(action)).toEqual(facts);
  expect(await f.confirm(facts)).toBe(true);
  const after = await snapshotModel.getSnapshot(board.id);
  const appended = (await actionModel.listAfter(run, 0, dnd5ePool)).slice(recorded.length)
    .map(entry => entry.appliedEvents.map(event => event.type));
  // End settled nothing for the GM and passed no turn. After Reset the stopped reminder stays stopped.
  const { schedule, currentRound, currentTurn, turnGeneration, effects } = waiting;
  const outcome = {
    endCombat: { hp: 16, appended: [["endCombat"]],
      board: { phase: "ended", schedule, currentRound, currentTurn, turnGeneration, pending: effects!.pending } },
    resetEncounter: { hp: 7, appended: [], board: { phase: "setup", currentRound: 0, pending: [],
      schedule: { ...schedule, due: [], done: [], reminders: [{ id: 1 }, { id: 3 }] } } },
    deleteEncounter: { hp: 16, appended: [], board: {} },
  }[action];
  expect({ hp: await f.storedHp(), appended, board: { ...after, pending: after?.effects?.pending ?? [] } }).toMatchObject(outcome);
  expect(after === null).toBe(action === "deleteEncounter");
});

test.each(actionsUnderReview)("%s asks again after a player's hit on a PC whose sheet it names", async action => {
  const f = await lifecycleTable();
  const { board } = f;
  await asToken(f.http.put(`/api/dnd5e/entities/${f.mira}/controllers`), f.gm.token).send({ userIds: [f.owner.user.id] }).expect(200);
  expect(await emitWithAck(f.ownerSocket, "encounter:join", { encounterId: board.id })).toMatchObject({ success: true });
  const facts = await f.readLifecycle(action);
  expect(await emitWithAck(f.ownerSocket, "encounter:request", board.request([damage(0, 5)]))).toEqual({ success: true });
  const hit = await board.stored();
  expect(await f.confirm(facts)).toBe(false);
  expect(await board.stored()).toEqual(hit);
  expect(await f.storedHp()).toBe(7);
  const fresh = await f.readLifecycle(action);
  expect(fresh.sheets[0].live.currentHp).toBe(11);
  expect(await f.confirm(fresh)).toBe(true);
  expect(await f.storedHp()).toBe(action === "resetEncounter" ? 7 : 11);
});

test.each(actionsUnderReview)("%s of a fight from before runs were recorded holds when its first private edit starts one", async action => {
  const f = await lifecycleTable();
  const { board } = f;
  await dnd5ePool.execute("DELETE FROM dnd5e.encounter_action_runs WHERE encounter_id = ?", [board.id]);
  const facts = await f.readLifecycle(action);
  expect(facts.runId).toBeNull();
  await board.apply(reminder(1, "The dam groans", 2));
  expect(await actionModel.currentRun(board.id, dnd5ePool)).not.toBeNull();
  expect(await f.confirm(facts)).toBe(true);
});

test.each([["resetEncounter", 7], ["endCombat", 16]] as const)("1570 · %s and then Delete leaves %i HP, and a spent use stays spent", async (first, expectedHp) => {
  const f = await lifecycleTable();
  const { mira } = f;
  const poolId = "luck" as PcManualPoolId;
  const sheetPath = `/api/dnd5e/entities/${mira}/pc-sheet`;
  const sheet = async () => (await asToken(f.http.get(`${sheetPath}?campaignId=${f.home.id}`), f.gm.token).expect(200)).body as PcSheet;
  const { build, revisions } = await sheet();
  await withTransaction(dnd5ePool, db => storePcBuild(db, mira, { ...build, pools: [
    { id: poolId, label: "Luck", source: { name: "Lucky" }, capacity: 3, recovery: [{ on: "long", kind: "all" }] },
  ] }, revisions.build + 1));
  await asToken(f.http.post(`${sheetPath}/commands?campaignId=${f.home.id}`), f.gm.token)
    .send({ kind: "spendPool", poolId, amount: 2, expected: (await sheet()).revisions }).expect(200);

  expect(await f.confirm(await f.readLifecycle(first))).toBe(true);
  expect(await f.storedHp()).toBe(expectedHp);
  const deleting = await f.readLifecycle("deleteEncounter");
  expect(deleting.sheets).toEqual([]);
  expect(await f.confirm(deleting)).toBe(true);
  expect(await f.storedHp()).toBe(expectedHp);
  expect((await sheet()).play.spent).toEqual({ [poolId]: 2 });
  expect(await f.selected()).toBeUndefined();
});

test("a note saved after the review refuses Delete, also when its save is only just being written", async () => {
  const f = await lifecycleTable();
  const { board } = f;
  const notes = `/api/dnd5e/encounters/library/notes/${board.id}?campaignId=${f.home.id}`;
  const first = await f.readLifecycle("deleteEncounter");
  expect(first.notesRevision).toBe(0);
  expect((await f.readLifecycle("resetEncounter")).notesRevision).toBeUndefined();
  await asToken(f.http.put(notes), f.gm.token).send({ revision: 0, text: "The ferryman lies" }).expect(200);
  await f.remove(first.review).expect(409);

  const second = await f.readLifecycle("deleteEncounter");
  expect(second.notesRevision).toBe(1);
  // This save holds the encounter row, so the Delete behind it must not decide on notes it read earlier.
  let removing!: Promise<{ status: number }>;
  await withTransaction(dnd5ePool, async db => {
    const current = (await readNotes(db, f.home.id, board.id, true))!;
    removing = Promise.resolve(f.remove(second.review));
    await waitOnRow("core", "encounters");
    await writeNotes(db, board.id, { revision: current.revision + 1, text: "The ferryman is Alex" });
  });
  expect((await removing).status).toBe(409);
  expect((await asToken(f.http.get(notes), f.gm.token).expect(200)).body).toEqual({ revision: 2, text: "The ferryman is Alex" });
  expect((await board.stored()).phase).toBe("running");
  expect(await f.storedHp()).toBe(7);
  expect(await f.confirm(await f.readLifecycle("deleteEncounter"))).toBe(true);
});

test.each(["resetEncounter", "deleteEncounter"] as const)("a fresh %s of the replaced fight writes no sheet and keeps the players' board", async action => {
  const f = await lifecycleTable();
  const { board, former } = f;
  await deployParty(former, f.mira);
  await former.apply(start, hp(4));
  await board.apply(hp(2));
  const facts = await f.readLifecycle(action);
  expect(facts).toMatchObject({ selected: { id: former.id }, sheets: [] });
  const sheet = await readPcSheetRow(dnd5ePool, f.mira);
  expect(await f.confirm(facts)).toBe(true);
  expect(await readPcSheetRow(dnd5ePool, f.mira)).toEqual(sheet);
  expect(await f.storedHp()).toBe(16);
  expect(await f.selected()).toBe(former.id);
  expect((await former.stored()).entityStates[0].currentHp).toBe(4);
});

test("1574 · a GM's credit correction after End changes the totals and leaves the ended roster, the sheet and the next fight alone", async () => {
  const f = await lifecycleTable();
  const { board, former } = f;
  await board.apply({ type: "damage", values: { targetId: 1, amount: 1, source: { kind: "combatant", instanceId: 0 } } });
  await board.apply(await reviewed(board.id, "endCombat"));
  await deployParty(former, f.mira);
  await former.apply(start, damage(0, 3));
  const untouched = async () => ({ ended: await board.stored(), next: await former.stored(), hp: await f.storedHp(),
    sheet: await readPcSheetRow(dnd5ePool, f.mira), nextRows: await combatEventsModel.listByEncounterId(former.id) });
  const dealt = async () => ((await asToken(f.http.get(`${f.path}/stats`), f.gm.token).expect(200)).body as EncounterCombatStats)
    .combatants.reduce((sum, row) => sum + row.damageDealt, 0);
  const before = await untouched();
  expect(before.hp).toBe(16);
  expect(await dealt()).toBe(1);
  const credited = (await combatEventsModel.listByEncounterId(board.id)).find(row => row.source_instance_id === 0)!;
  const patch = (body: object) => asToken(f.http.patch(`${f.path}/combat-events/${credited.id}`), f.gm.token).send(body).expect(200);
  await patch({ isVoided: true });
  expect(await dealt()).toBe(0);
  await patch({ isVoided: false, source: { kind: "environment" } });
  expect(await dealt()).toBe(0);
  await patch({ source: { kind: "combatant", instanceId: 0 } });
  expect(await dealt()).toBe(1);
  expect(await untouched()).toEqual(before);
});

test("only a GM in the right campaign can review or confirm, and neither changed vitals nor a replacement run can reuse End", async () => {
  const f = await lifecycleTable();
  const { board } = f;
  await f.readReview("endCombat").expect(401);
  await asToken(f.readReview("endCombat"), f.owner.token).expect(403);
  await asToken(f.readReview("endCombat", f.away.id), f.gm.token).expect(404);
  await asToken(f.http.delete(f.path), f.gm.token).expect(400);
  const deleting = await f.readLifecycle("deleteEncounter");
  await f.remove(deleting.review, f.owner.token).expect(403);
  const ending = await reviewed(board.id, "endCombat");
  expect(await emitWithAck(f.ownerSocket, "encounter:join", { encounterId: board.id })).toMatchObject({ success: true });
  expect(await emitWithAck(f.ownerSocket, "encounter:request", board.request([ending]))).toMatchObject({ success: false });
  expect(await board.send(board.request([end]))).toMatchObject({ success: false });
  await board.apply(temporary(3));
  expect(await board.send(board.request([ending]))).toMatchObject({ success: false });
  expect((await f.readLifecycle("endCombat")).sheets[0].live.tempHp).toBe(3);
  await board.apply(await reviewed(board.id, "resetEncounter"));
  await board.apply(start, hp(16), hp(1, 1));
  expect(await board.send(board.request([ending]))).toMatchObject({ success: false });
  expect((await board.stored()).phase).toBe("running");
  expect(await f.storedHp()).toBe(7);
});

test("a failed End history write rolls back the locked board and keeps the selected sheet live", async () => {
  const f = await lifecycleTable();
  const { board } = f;
  const ending = await reviewed(board.id, "endCombat");
  const before = await board.stored();
  const append = vi.spyOn(actionModel, "append").mockRejectedValueOnce(new Error("History unavailable"));
  try {
    expect(await board.send(board.request([ending]))).toMatchObject({ success: false });
    expect(append).toHaveBeenCalledOnce();
  } finally {
    append.mockRestore();
  }
  expect(await board.stored()).toEqual(before);
  expect(await f.selected()).toBe(board.id);
  expect(await f.storedHp()).toBe(7);
  expect((await readPcSheetRow(dnd5ePool, f.mira)).binding).toEqual({ encounterId: board.id, instanceId: 0 });
});

test("an ended Reset cannot silently use a newer sheet seed without a board edit", async () => {
  const f = await lifecycleTable();
  const { board } = f;
  await board.apply(await reviewed(board.id, "endCombat"));
  const before = await board.stored();
  const resetting = await reviewed(board.id, "resetEncounter");
  await f.sheetHp(f.mira, 10, f.gm.token);
  expect(await board.send(board.request([resetting]))).toMatchObject({ success: false });
  expect(await board.stored()).toEqual(before);
  await board.apply(await reviewed(board.id, "resetEncounter"));
  expect((await board.stored()).entityStates.map(e => e.currentHp)).toEqual([10, 10]);
});

test("points become a slot in an encounter for the player and the GM, and the slot outlasts the board", async () => {
  const f = await fixture();
  const initial = await f.read();
  const classId = "font" as PcClassId;
  const poolId = "sorcery" as PcManualPoolId;
  const source = { name: "Font of Magic" };
  // Seed the acquired build directly. Marks and resource keys belong to the server.
  await withTransaction(dnd5ePool, db => storePcBuild(db, f.entityId, {
    ...initial.build, startingClassId: classId,
    levels: Array.from({ length: 5 }, (_, i) => ({ level: i + 1, classId, spells: [] })),
    classes: [{ id: classId, origin: { name: "Sorcerer" }, level: 5, hitDie: 6, spellcasting: "full" }],
    features: [{ id: "feature" as PcFeatureId, name: source.name, source: { ...source, applied: ["effect.slotConversion=sorcery-points:create:2@2,3@3,5@5"] }, classId, category: "class", choices: [], paragraphs: [] }],
    pools: [{ id: poolId, label: "Sorcery Points", source, capacity: 0, resourceKey: "sorcery-points",
      scaling: { kind: "formula", by: "classLevel", factor: 1, classId }, recovery: [{ on: "long", kind: "all" }] }],
  }, 1));
  const board = await f.board("Crossing");
  await board.apply(addEntity(f.entityId), start);
  const convert = async (token: string) => {
    const before = await f.read(f.home.id, token);
    const request: PcSheetCommand = { kind: "convertSlot", poolId, slotPoolId: "slot:1", gain: "slot", expected: { build: before.revisions.build, play: before.revisions.play } };
    const predicted = previewPcSheetCommand(before, request);
    await asToken(f.http.post(f.path(f.home.id, "/commands")), token).send(request).expect(200);
    await asToken(f.http.post(f.path(f.home.id, "/commands")), token).send(request).expect(409);
    const after = await f.read(f.home.id, token);
    expect(predicted).toMatchObject({ ok: true, change: { play: { spent: after.play.spent, createdSlots: after.play.createdSlots } } });
    return after.calculated.pools.filter(pool => pool.id === poolId || pool.id === "slot:1").map(pool => [pool.id, pool.current, pool.capacity]);
  };
  expect((await f.read()).context.authority.kind).toBe("live");
  expect(await convert(f.owner.token)).toEqual(expect.arrayContaining([[poolId, 3, 5], ["slot:1", 5, 5]]));
  expect(await convert(f.gm.token)).toEqual(expect.arrayContaining([[poolId, 1, 5], ["slot:1", 6, 6]]));
  await board.apply(await reviewed(board.id, "resetEncounter"));
  await board.apply(start, removeEntity(0));
  expect((await f.read()).play.createdSlots).toEqual({ "slot:1": 2 });
});
