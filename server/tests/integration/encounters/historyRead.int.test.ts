import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import type { EncounterHistory, HistoryCursor, RewindPreview } from "shared/DTO/encounterHistory.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import campaignService from "src/api/campaigns/campaignService.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { corePool, withTransaction } from "src/db.js";
import encounterRequestQueue from "src/services/encounters/encounterRequestQueue.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { turnRequest, addEntity, damage, encounterRequest, removeEntity } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

afterEach(() => vi.restoreAllMocks());

const start: DnD5eEncounterEvent = { type: "startCombat", values: {} };
const reset: DnD5eEncounterEvent = { type: "resetEncounter", values: {} };
const hidden = (targetId: number, value: boolean): DnD5eEncounterEvent =>
  ({ type: "setHidden", values: { targetId, hidden: value } });
const visibility = (monsterHp: "hidden" | "exact"): DnD5eEncounterEvent =>
  ({ type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp } } } });

async function setup() {
  const agent = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  async function board(campaignId = campaign.id) {
    return encounterService.insertEncounter("dnd5e", {
      system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaignId, name: "Ambush", gm_notes: [],
    }, gm.user);
  }
  async function combatant(name: string, role: "pc" | "creature") {
    const response = await asToken(agent.post("/api/dnd5e/entities"), gm.token)
      .send({ data: { name, role, hp: 30 }, placement: { campaignIds: null, hidden: false } }).expect(201);
    return (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  }
  const id = await board();
  const pc = await combatant("Tess", "pc");
  const goblin = await combatant("Guard", "creature");
  const controllers = (userIds: number[]) => asToken(agent.put(`/api/dnd5e/entities/${pc}/controllers`), gm.token)
    .send({ userIds }).expect(200);
  await controllers([player.user.id]);
  async function apply(encounterId: number, user: typeof gm.user, ...events: DnD5eEncounterEvent[]) {
    const engine = await loadEncounterEngine(encounterId);
    return engine.dispatch(encounterRequest(events, { encounterId }), user);
  }
  const act = (...events: DnD5eEncounterEvent[]) => apply(id, gm.user, ...events);
  await act(addEntity(pc), addEntity(goblin));
  const base = (target: number) => `/api/dnd5e/encounters/${target}`;
  const history = (token: string, target = id) => asToken(agent.get(`${base(target)}/history`), token);
  const page = async (token: string, limit = 30, cursor?: HistoryCursor) =>
    (await history(token).query({ limit, ...cursor }).expect(200)).body as EncounterHistory;
  const preview = (operationId: string, token = gm.token) =>
    asToken(agent.get(`${base(id)}/history/${operationId}/rewind-preview`), token);
  const stats = () => asToken(agent.get(`${base(id)}/stats`), player.token);
  return { id, pc, goblin, gm, player, campaign, board, combatant, controllers, act, apply, history, page, preview, stats };
}

test("Only active members see their selected running board and ended fights, with stats still ended-only", async () => {
  const { gm, player, campaign, board, goblin, apply, act, history, page, stats, preview } = await setup();
  await history(player.token).expect(404);
  expect(await page(gm.token)).toMatchObject({ entries: [], runId: null });
  const other = await board((await createCampaign(gm.user)).id);
  await apply(other, gm.user, addEntity(goblin), start);
  await history(player.token, other).expect(404);
  await act(start);
  const hit = await act(damage(1, 2));
  await stats().expect(403);
  await preview(hit.operationId, player.token).expect(403);
  expect((await page(player.token)).entries[0]).toMatchObject({ operationId: hit.operationId, correction: null });
  await act({ type: "endCombat", values: {} });
  await apply(await board(), gm.user, addEntity(goblin), start);
  const ended = await page(player.token);
  expect(ended.phase).toBe("ended");
  expect(ended.entries.every(entry => entry.correction === null)).toBe(true);
  expect((await preview(hit.operationId).expect(200)).body).toEqual({ ok: false, reason: "boundary" });
  await stats().expect(200);
  await campaignService.archiveCampaign(campaign.id);
  await history(player.token).expect(404);
  await history(gm.token).expect(404);
  await preview(hit.operationId).expect(404);
});

test("A queued read loses selection and the GM sees a PC handoff even without a new board version", async () => {
  const { id, pc, gm, player, board, apply, act, history, page, preview } = await setup();
  await act(start);
  const hit = await act(damage(0, 4));
  expect((await preview(hit.operationId).expect(200)).body).toMatchObject({ ok: true });
  const other = await board();
  const enqueue = vi.spyOn(encounterRequestQueue, "enqueue");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const held = encounterRequestQueue.enqueue(id, async () => {
    await gate;
    await apply(other, gm.user, addEntity(pc), start);
  });
  const response = Promise.resolve(history(player.token));
  try {
    await vi.waitFor(() => expect(enqueue.mock.calls.filter(([key]) => key === id)).toHaveLength(2));
  } finally {
    release();
    await held;
  }
  expect((await response).status).toBe(404);
  expect((await preview(hit.operationId).expect(200)).body).toMatchObject({ ok: false, reason: "handoff" });
  const read = await page(gm.token);
  expect(read.version).toBe(hit.version);
  expect(read.entries[0].correction).toMatchObject({ ok: false, reason: "handoff" });
});

test("A hidden source cannot leak through paging or the blocker of a player's own hit", async () => {
  const { id, gm, player, combatant, controllers, act, apply, page, history } = await setup();
  await act(addEntity(await combatant("Mimic", "creature")), hidden(2, true));
  await act(start);
  const hit = await apply(id, player.user, damage(1, 2));
  const own = (await page(player.token)).entries[0];
  expect(own).toMatchObject({ actorUserId: player.user.id, correction: { ok: true, preview: { kind: "undo" } } });
  expect(own.affected).toEqual([{ instanceId: 1, name: "Guard" }]);
  await controllers([]);
  expect((await page(player.token)).entries[0].correction).toEqual({ ok: false, reason: "unavailable" });
  await controllers([player.user.id]);
  const secret = await act({ type: "damage", values: { targetId: 1, amount: 3, source: { kind: "combatant", instanceId: 2 } } });
  const later = await act(damage(0, 1));
  const first = await page(player.token, 1);
  expect(first.entries.map(entry => entry.operationId)).toEqual([later.operationId]);
  const older = await page(player.token, 1, first.nextCursor!);
  expect(older.entries[0]).toMatchObject({ operationId: hit.operationId, correction: { ok: false, reason: "unavailable" } });
  expect(JSON.stringify(older)).not.toContain(secret.operationId);
  expect((await page(gm.token)).entries.find(row => row.operationId === hit.operationId)?.correction)
    .toEqual({ ok: false, reason: "dependency", blockerId: secret.operationId });
  await act(removeEntity(2));
  const full = await page(player.token, 2);
  expect(full.entries.map(row => row.operationId)).toEqual([later.operationId, hit.operationId]);
  expect(JSON.stringify(full)).not.toContain("Mimic");
  await act(reset, start);
  await history(player.token).query(first.nextCursor!).expect(409);
  expect((await page(player.token)).runId).not.toBe(first.runId);
});

test("A mixed action keeps the strictest visibility after removal and never publishes private board data", async () => {
  const { id, gm, player, act, page } = await setup();
  const state = (await snapshots.getSnapshot(id))!;
  state.entityStates[1].displayName = "Private lieutenant";
  await snapshots.saveSnapshot(id, state);
  await act(visibility("exact"), start);
  const exact = await act(damage(1, 7));
  const mixed = await act(damage(1, 4), visibility("hidden"), { type: "heal", values: { targetId: 1, amount: 3 } }, visibility("exact"));
  const secret = await act(damage(1, 1), hidden(1, true), hidden(1, false));
  const read = async () => (await page(player.token)).entries;
  expect((await read()).find(row => row.operationId === exact.operationId)?.summary).toContain("7");
  await act(hidden(1, true));
  expect((await read()).some(row => row.operationId === exact.operationId)).toBe(false);
  await act(hidden(1, false));
  await act(visibility("hidden"));
  expect((await read()).find(row => row.operationId === exact.operationId)?.summary).not.toMatch(/\d/);
  await act(visibility("exact"));
  await act(removeEntity(1));
  const rows = await read();
  expect(rows.some(row => row.operationId === secret.operationId)).toBe(false);
  const entry = rows.find(row => row.operationId === mixed.operationId)!;
  expect(entry.summary).toMatch(/damage.*heal/i);
  expect(entry.summary).not.toMatch(/\d/);
  expect(entry.affected).toEqual([{ instanceId: 1, name: "Guard" }]);
  expect(JSON.stringify(rows)).not.toMatch(/Private lieutenant|settings|visibility|appliedEvents|changes|pending|pcAuthority|Keys|carryRevision/i);
  const gmRead = await page(gm.token);
  expect(gmRead.entries.find(row => row.operationId === mixed.operationId)?.summary).toMatch(/4.*3/);
  expect(JSON.stringify(gmRead)).not.toMatch(/appliedEvents|changes|pcAuthority|writeKeys|readKeys|carryRevision/);
});

test("The GM can confirm the precise chronological suffix across pages after an undo and redo", async () => {
  const { id, gm, player, act, history, page, preview } = await setup();
  await act(start);
  const hit = await act(damage(1, 3));
  // Seed the two linked journal rows as a pair. Their net effect on the saved HP is zero.
  const undoId = randomUUID();
  const redoId = randomUUID();
  await withTransaction(corePool, async db => {
    const run = (await actionModel.currentRun(id, db))!;
    const original = (await actionModel.findAction(run, hit.operationId, db))!;
    const state = (await snapshots.getSnapshot(id, db))!;
    for (const kind of ["undo", "redo"] as const) {
      state.version++;
      await actionModel.append({
        ...original, kind, operationId: kind === "undo" ? undoId : redoId, version: state.version,
        appliedEvents: [], changes: [], reversal: { kind, targets: [
          { operationId: hit.operationId, expectedLastReversalId: kind === "undo" ? null : undoId },
        ] },
      }, db);
    }
    await snapshots.saveSnapshot(id, state, db);
  });
  const latest = await page(gm.token, 2);
  expect(latest.entries.map(row => row.reversal)).toEqual(["redo", "undo"]);
  const turn = await act(turnRequest((await snapshots.getSnapshot(id))!, latest.runId, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]));
  const older = await page(gm.token, 1, latest.nextCursor!);
  expect(older.entries[0]).toMatchObject({ operationId: hit.operationId, isEffective: true });
  const rewind = (await preview(hit.operationId).expect(200)).body as RewindPreview;
  expect(rewind.ok).toBe(true);
  if (!rewind.ok) throw new Error(rewind.reason);
  expect(rewind.preview).toEqual({
    encounterId: id, runId: latest.runId, version: turn.version, kind: "rewind", anchorOperationId: hit.operationId,
    targets: [
      { operationId: hit.operationId, expectedLastReversalId: redoId },
      { operationId: turn.operationId, expectedLastReversalId: null },
    ],
  });
  expect(rewind.actions.map(row => row.operationId)).toEqual([hit.operationId, turn.operationId]);
  expect(JSON.stringify(rewind)).not.toMatch(/appliedEvents|restore|changes|pcAuthority|writeKeys|readKeys/);
  await history(gm.token).query({ beforeVersion: hit.version }).expect(400);
  await history(gm.token).query({ limit: 101 }).expect(400);
  expect((await preview(randomUUID()).expect(200)).body).toEqual({ ok: false, reason: "stale" });
  expect((await loadEncounterEngine(id)).snapshot()).toMatchObject({ version: turn.version });
  expect(await page(gm.token, 1, latest.nextCursor!)).toEqual(older);
});
