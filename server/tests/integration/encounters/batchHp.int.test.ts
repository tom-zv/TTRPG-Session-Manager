import { expect, test } from "vitest";
import type { EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation, EncounterRequest } from "shared/sockets/encounters/types.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { dnd5ePool } from "src/db.js";
import { DnD5eHpActions } from "../../../../client/src/pages/EncounterManager/services/dnd5e/Actions/HpActions.js";
import { addEntity, damage, encounterRequest, removeEntity } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

async function table() {
  const http = createHttpAgent();
  const host = await createGm();
  const player = await createPlayer();
  const campaign = await createCampaign(host.user, { members: [player.user] });
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Ford", gm_notes: [],
  }, host.user);
  async function createCreature(name: string) {
    const response = await asToken(http.post("/api/dnd5e/entities"), host.token)
      .send({ data: { name, role: "creature", hp: 10 }, placement: { campaignIds: null, hidden: false } }).expect(201);
    return (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  }
  const scout = await createCreature("Scout");
  const guard = await createCreature("Guard");
  await asToken(http.put(`/api/dnd5e/entities/${scout}/controllers`), host.token)
    .send({ userIds: [player.user.id] }).expect(200);
  const server = await startSocketServer();
  const joinGm = async () => scriptedEncounterClient(await server.connect("/encounter", host.token), id, "GM");
  const gm = await joinGm();
  await gm.send([addEntity(scout), addEntity(guard), addEntity(guard), { type: "startCombat", values: {} }]);
  const member = await scriptedEncounterClient(await server.connect("/encounter", player.token), id, "Player");
  const path = `/api/dnd5e/encounters/${id}`;
  const history = async () => (await asToken(http.get(path + "/history"), host.token).expect(200)).body as EncounterHistory;
  const saved = async () => ({
    snapshot: await snapshots.getSnapshot(id),
    journal: await actionModel.listAfter((await actionModel.currentRun(id, dnd5ePool))!, 0, dnd5ePool),
    stats: ((await asToken(http.get(path + "/stats"), host.token).expect(200)).body as EncounterCombatStats).events,
  });
  const requests: EncounterRequest[] = [];
  const operations: EncounterOperation[] = [];
  gm.socket.on("encounter:operation", operation => operations.push(operation));
  const submit = (request: EncounterRequest) => emitWithAck(member.socket, "encounter:request", request);
  // The player opened the selection at v1. A later change may invalidate just the second target.
  const baseVersion = member.state.version;
  async function send(events: DnD5eEncounterEvent[]) {
    const request = encounterRequest(events, { encounterId: id, baseVersion });
    requests.push(request);
    const ack = await submit(request) as { success: boolean };
    return ack.success;
  }
  const hp = new DnD5eHpActions(event => send([event]), send);
  const hit = (ids: number[]) => hp.applyBatch(ids, {
    type: "damage", amount: 3, actionSource: { kind: "combatant", instanceId: 0 }, guardedDamageTargetId: undefined,
  });
  return { gm, joinGm, member, saved, history, requests, operations, submit, hit };
}

test("two hits survive a missed broadcast, reconnect and same-ID retry as one reversible operation", async () => {
  const { gm, member, saved, history, requests, operations, submit, hit } = await table();
  const initial = await saved();
  expect(await hit([1, 1])).toBe(false);
  expect(requests).toEqual([]);
  expect(await saved()).toEqual(initial);

  await gm.send({ type: "setInitiative", values: { targetId: 0, initiative: 15 } });
  await member.waitForVersion(2);
  member.drop(3);
  expect(await hit([1, 2])).toBe(true);
  member.socket.disconnect();
  await gm.waitForVersion(3);
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request.baseVersion).toBe(1);
  expect(operations[1]).toMatchObject({ version: 3, causedByRequestId: request.requestId });
  expect(member.state.version).toBe(2);
  await member.reconnect();
  expect(member.state).toEqual(gm.state);
  expect(await submit(request)).toEqual({ success: true });
  const committed = await saved();
  expect(committed.snapshot).toEqual(gm.state);
  expect(gm.state.entityStates.map(row => row.currentHp)).toEqual([10, 7, 7]);
  expect(committed.journal.map(row => row.version)).toEqual([1, 2, 3]);
  expect(committed.journal[2].operationId).toBe(operations[1].operationId);
  expect(committed.stats.map(row => [row.targetInstanceId, row.sourceInstanceId]).sort()).toEqual([[1, 0], [2, 0]]);

  const correction = (await history()).entries.find(row => row.version === 3)?.correction;
  if (!correction?.ok) throw new Error("No undo for the multi-target hit");
  expect(correction.preview.targets).toHaveLength(1);
  await gm.send({ type: "history", values: correction.preview });
  await member.waitForVersion(4);
  const undone = await saved();
  expect(undone.snapshot).toEqual(member.state);
  expect(member.state.entityStates.map(row => row.currentHp)).toEqual([10, 10, 10]);
  expect(undone.stats).toEqual([]);
  expect(undone.journal[2]).toMatchObject({ isEffective: false, lastReversalId: undone.journal[3].operationId });
});

test.each(["removed", "hidden"] as const)("a %s second target refuses the whole player request", async reason => {
  const { gm, member, saved, operations, requests, hit } = await table();
  await gm.send(reason === "removed" ? removeEntity(2) : { type: "setHidden", values: { targetId: 2, hidden: true } });
  await member.waitForVersion(2);
  const before = await saved();
  expect(await hit([1, 2])).toBe(false);
  expect(requests).toHaveLength(1);
  expect(await saved()).toEqual(before);
  expect(operations.map(op => op.version)).toEqual([2]);
  member.socket.disconnect();
  await member.reconnect();
  expect(member.state).toEqual(before.snapshot);
  expect(member.state.entityStates[1].currentHp).toBe(10);
});

// Missing targets are refused with another reply, so 501 IDs prove the limit without 501 creatures on the board.
test.each([2, 501])("raw player damage refuses %i hits with duplicate or excessive targets", async count => {
  const { member, saved, operations, submit } = await table();
  const before = await saved();
  const hits = Array.from({ length: count }, (_, i) => damage(count === 2 ? 1 : i + 1, 3));
  const request = encounterRequest(hits, { encounterId: member.state.id, baseVersion: member.state.version });
  expect(await submit(request)).toEqual({ success: false, error: "Choose up to 500 distinct HP targets" });
  expect(await saved()).toEqual(before);
  expect(operations).toEqual([]);
  expect(member.state).toEqual(before.snapshot);
});

test("a competing grant survives stale and unversioned clears, then a fresh clear commits once", async () => {
  const { gm, joinGm, saved, operations } = await table();
  const other = await joinGm();
  const grant = (targetId: number, tempHp: number): DnD5eEncounterEvent => ({ type: "setTempHp", values: { targetId, tempHp } });
  await gm.send(grant(1, 4));
  await other.waitForVersion(2);
  const encounterId = gm.state.id;
  const clear = [grant(1, 0), grant(2, 0)];
  const stale = encounterRequest(clear, { encounterId, baseVersion: gm.state.version });
  const submit = (request: EncounterRequest) => emitWithAck(gm.socket, "encounter:request", request);

  await other.send(grant(2, 8));
  await gm.waitForVersion(3);
  const before = await saved();
  expect(before.snapshot?.entityStates.map(row => row.tempHp)).toEqual([0, 4, 8]);
  for (const request of [stale, encounterRequest(clear, { encounterId })]) {
    expect(await submit(request)).toMatchObject({ success: false });
    expect(await saved()).toEqual(before);
    expect(operations.map(op => op.version)).toEqual([2, 3]);
    expect(gm.state).toEqual(before.snapshot);
  }

  const fresh = encounterRequest(clear, { encounterId, baseVersion: gm.state.version });
  expect(await submit(fresh)).toEqual({ success: true });
  await gm.waitForVersion(4);
  const after = await saved();
  expect(after.snapshot).toEqual(gm.state);
  expect(gm.state.entityStates.map(row => row.tempHp)).toEqual([0, 0, 0]);
  expect(after.journal.map(row => row.version)).toEqual([1, 2, 3, 4]);
  expect(await submit(fresh)).toEqual({ success: true });
  expect(await saved()).toEqual(after);
  expect(operations[3]).toEqual(operations[2]);
});

const STALE = { success: false, error: "The encounter changed. Review the targets and try again." };
// A player sets HP values only where they see them.
const SHOW: DnD5eEncounterEvent = { type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "exact" } } } };
const exact = (targetId: number, hp: number): DnD5eEncounterEvent => ({ type: "setCurrentHp", values: { targetId, hp } });

test("an exact HP read from an older board never replaces a newer balance, alone or in a batch, for the GM and a player", async () => {
  const { gm, member, saved, operations } = await table();
  const encounterId = gm.state.id;
  await gm.send(SHOW);
  const read = gm.state.version;
  await member.waitForVersion(read);
  await member.send(damage(0, 4));
  await gm.waitForVersion(3);
  const before = await saved();
  for (const [socket, events] of [
    [gm.socket, [exact(0, 9)]], [member.socket, [exact(0, 9)]], [gm.socket, [exact(1, 5), exact(0, 9)]],
  ] as const) {
    expect(await emitWithAck(socket, "encounter:request", encounterRequest([...events], { encounterId, baseVersion: read }))).toEqual(STALE);
    expect(await saved()).toEqual(before);
  }
  expect(operations.map(op => op.version)).toEqual([2, 3]);

  // The GM's private schedule changes nothing anyone read, so work opened before it still holds.
  const opened = gm.state.version;
  await gm.send({ type: "schedule", values: { type: "create", id: 1, plan: { text: "Check the gate", round: 3, repeat: false, count: 10, side: "end" } } });
  expect(await emitWithAck(gm.socket, "encounter:request", encounterRequest([exact(0, 9)], { encounterId, baseVersion: opened }))).toEqual({ success: true });
  await gm.waitForVersion(5);
  expect(gm.state.entityStates[0].currentHp).toBe(9);
  await member.waitForVersion(5);
  await member.send(exact(0, 6));
  await gm.waitForVersion(6);
  expect(gm.state.entityStates[0].currentHp).toBe(6);
});

test("quick exact HP edits in a row while preparing all apply, whichever version each was sent from", async () => {
  const { gm } = await table();
  await gm.send(await reviewed(gm.state.id, "endCombat"));
  await gm.send(await reviewed(gm.state.id, "resetEncounter"));
  const encounterId = gm.state.id, baseVersion = gm.state.version;
  const acks = await Promise.all([exact(1, 7), exact(2, 6), exact(1, 4)].map(event =>
    emitWithAck(gm.socket, "encounter:request", encounterRequest([event], { encounterId, baseVersion }))));
  expect(acks).toEqual([{ success: true }, { success: true }, { success: true }]);
  await gm.waitForVersion(baseVersion + 3);
  expect(gm.state.entityStates.map(row => row.currentHp)).toEqual([10, 4, 6]);
});

test("a correction read before a newer grant is refused like a clear, and a player may not send one", async () => {
  const { gm, member, saved } = await table();
  const encounterId = gm.state.id;
  await gm.send(SHOW);
  const baseVersion = gm.state.version;
  await member.waitForVersion(baseVersion);
  const correct: DnD5eEncounterEvent = { type: "setTempHp", values: { targetId: 0, tempHp: 4, correction: true } };
  await member.send({ type: "setTempHp", values: { targetId: 0, tempHp: 9 } });
  await gm.waitForVersion(3);
  const before = await saved();
  expect(await emitWithAck(gm.socket, "encounter:request", encounterRequest([correct], { encounterId, baseVersion }))).toEqual(STALE);
  expect(await emitWithAck(member.socket, "encounter:request", encounterRequest([correct], { encounterId, baseVersion: 3 })))
    .toMatchObject({ success: false, error: expect.stringMatching(/not authorized/i) });
  expect(await saved()).toEqual(before);
});

test("a stale correction is refused with whatever travels beside it, and an unmoved one still applies", async () => {
  const { gm, member, saved } = await table();
  const encounterId = gm.state.id;
  await gm.send(SHOW);
  const baseVersion = gm.state.version;
  await member.waitForVersion(baseVersion);
  const correct: DnD5eEncounterEvent = { type: "setTempHp", values: { targetId: 0, tempHp: 4, correction: true } };
  const hit: DnD5eEncounterEvent = { type: "damage", values: { targetId: 1, amount: 1, source: { kind: "unknown" } } };
  const mixed = (version: number) => emitWithAck(gm.socket, "encounter:request", encounterRequest([correct, hit], { encounterId, baseVersion: version }));
  await member.send({ type: "setTempHp", values: { targetId: 0, tempHp: 9 } });
  await gm.waitForVersion(baseVersion + 1);
  const before = await saved();
  expect(await mixed(baseVersion)).toEqual(STALE);
  expect(await saved()).toEqual(before);
  expect(await mixed(baseVersion + 1)).toEqual({ success: true });
  await gm.waitForVersion(baseVersion + 2);
  expect(gm.state.entityStates[0].tempHp).toBe(4);
});
