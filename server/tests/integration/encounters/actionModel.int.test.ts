import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import encounterModel from "src/api/encounters/encounterModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { corePool, dnd5ePool, withReadSnapshot, withTransaction } from "src/db.js";
import type { ActionRun, NewAction } from "src/services/encounters/dnd5e/history/actionRecord.js";
import { createCampaign, createGm } from "../../support/factories.js";

async function setup() {
  const { user } = await createGm();
  const campaign = await createCampaign(user);
  const systemId = await encounterService.getSystemId("dnd5e");
  const encounter = (name: string) => encounterService.insertEncounter("dnd5e", {
    system_id: systemId, campaign_id: campaign.id, name, gm_notes: [],
  }, user);
  return { actorUserId: user.id, encounter };
}

function hit(run: ActionRun, actorUserId: number, version: number): NewAction {
  return {
    ...run, version, actorUserId,
    operationId: randomUUID(),
    causedByRequestId: "recycled",
    createdAt: "2026-12-17T12:34:56.789Z",
    schemaVersion: 1, source: "gm", kind: "damage", round: 2, turnIndex: 1,
    appliedEvents: [
      { type: "damage", values: { targetId: 2, amount: 14 } },
      { type: "moveToGrave", values: { targetId: 2 } },
    ],
    visibility: { monsterHp: "status" },
    participants: [{ instanceId: 2, templateId: 18, publicName: "Goblin", role: "creature", hidden: true }],
    changes: [{
      scope: "entity", instanceId: 2,
      before: { currentHp: 10, tempHp: 2, inGrave: false },
      after: { currentHp: 0, tempHp: 0, inGrave: true },
    }],
    readKeys: ["settings:automation"], writeKeys: ["vitals:2", "initiativeOrder"], pcAuthority: [],
  };
}

const start = (encounterId: number) => withTransaction(corePool, db => actionModel.ensureRun(encounterId, db));
const save = (action: NewAction) => withTransaction(corePool, db => actionModel.append(action, db));

test("recycled requests remain distinct, with stable pages and scoped chronological reads", async () => {
  const { actorUserId, encounter } = await setup();
  const run = await start(await encounter("Ambush"));
  const other = await start(await encounter("Siege"));
  const first = hit(run, actorUserId, 41);
  await save(first);
  await save(hit(other, actorUserId, 41));
  await save(hit(run, actorUserId, 42));
  await save(hit(run, actorUserId, 44));
  const page = await actionModel.listPage(run, 2, dnd5ePool);
  expect(page.map(a => a.version)).toEqual([44, 42]);
  await save(hit(run, actorUserId, 45));
  const older = await actionModel.listPage({ ...run, beforeVersion: page[1].version }, 2, dnd5ePool);
  expect(older).toEqual([{ ...first, isEffective: true, lastReversalId: null }]);
  expect((await actionModel.listAfter(run, 41, dnd5ePool)).map(a => a.version)).toEqual([42, 44, 45]);
  expect(await actionModel.findAction(other, first.operationId, dnd5ePool)).toBeNull();
  expect(await actionModel.listPage(other, 2, dnd5ePool)).toHaveLength(1);
});

test("duplicate versions, duplicate identities and late failures leave no partial action or version advance", async () => {
  const { actorUserId, encounter } = await setup();
  const encounterId = await encounter("Ambush");
  expect(await actionModel.currentRun(encounterId, dnd5ePool)).toBeNull();
  const run = await start(encounterId);
  const first = hit(run, actorUserId, 6);
  await save(first);
  await expect(save(hit(run, actorUserId, 6))).rejects.toThrow("Stale");
  await expect(save(hit(run, actorUserId, 5))).rejects.toThrow("Stale");
  await expect(save({ ...first, version: 7 })).rejects.toMatchObject({ code: "ER_DUP_ENTRY" });
  const next = hit(run, actorUserId, 7);
  await expect(withTransaction(corePool, async db => {
    await actionModel.append(next, db);
    throw new Error("selection failed");
  })).rejects.toThrow("selection failed");
  expect(await actionModel.listAfter(run, 0, dnd5ePool)).toEqual([{ ...first, isEffective: true, lastReversalId: null }]);
  await save(next);
  expect(await actionModel.findAction(run, next.operationId, dnd5ePool)).toMatchObject(next);
});

test("reset and encounter deletion clear only their generation, including on an old cursor", async () => {
  const { actorUserId, encounter } = await setup();
  const run = await start(await encounter("Ambush"));
  const other = await start(await encounter("Siege"));
  await save(hit(run, actorUserId, 1));
  await save(hit(other, actorUserId, 1));
  const cursor = { ...run, beforeVersion: 2 };
  const fresh = await withTransaction(corePool, db => actionModel.resetRun(run.encounterId, db));
  expect(fresh.runId).not.toBe(run.runId);
  expect(await start(run.encounterId)).toEqual(fresh);
  await save(hit(fresh, actorUserId, 1));
  await expect(save(hit(run, actorUserId, 2))).rejects.toThrow("Stale");
  expect(await actionModel.listPage(cursor, 1, dnd5ePool)).toEqual([]);
  expect(await actionModel.listPage(fresh, 1, dnd5ePool)).toHaveLength(1);
  await encounterModel.deleteEncounter(run.encounterId);
  expect(await actionModel.currentRun(run.encounterId, dnd5ePool)).toBeNull();
  expect(await actionModel.listAfter(fresh, 0, dnd5ePool)).toEqual([]);
  expect(await actionModel.listPage(other, 1, dnd5ePool)).toHaveLength(1);
});

test("a release survives a fresh read separately from a later claim of the same PC without a vitals change", async () => {
  const { actorUserId, encounter } = await setup();
  const run = await start(await encounter("Ambush"));
  const pc = { entityId: 18, encounterId: run.encounterId, instanceId: 2 };
  const release = { ...pc, kind: "release" as const, bindingGeneration: "9007199254740993" };
  const claim = { ...pc, instanceId: 3, kind: "claim" as const, bindingGeneration: "9007199254740994" };
  const base = {
    ...hit(run, actorUserId, 2), changes: [], readKeys: [], writeKeys: ["authority:18"],
    participants: [{ instanceId: 2, templateId: 18, publicName: "Aria", role: "pc" as const, hidden: false }],
  };
  await save({ ...base, kind: "removeEntity", appliedEvents: [{ type: "removeEntity", values: { instanceId: 2 } }],
    pcAuthority: [release] });
  await save({ ...base, version: 3, operationId: randomUUID(), kind: "addEntity",
    participants: [{ ...base.participants[0], instanceId: 3 }],
    appliedEvents: [{ type: "addEntity", values: { templateId: 18, name: "Aria", hp: 10 } }],
    pcAuthority: [claim] });

  // The snapshot uses a different pool from the writer.
  const history = await withReadSnapshot(dnd5ePool, db => actionModel.listAfter(run, 0, db));
  expect(history.map(a => a.pcAuthority)).toEqual([[release], [claim]]);
});

test("a stale rewind target rolls back earlier links and an undo/redo cycle invalidates an old undo", async () => {
  const { actorUserId, encounter } = await setup();
  const run = await start(await encounter("Ambush"));
  const hit1 = hit(run, actorUserId, 1);
  const hit2 = hit(run, actorUserId, 2);
  await save(hit1);
  await save(hit2);
  const first = { operationId: hit1.operationId, expectedLastReversalId: null };
  const second = { operationId: hit2.operationId, expectedLastReversalId: null };
  const undo: NewAction = {
    ...hit(run, actorUserId, 3), kind: "undo", appliedEvents: [], changes: [],
    reversal: { kind: "undo", targets: [second] },
  };
  await save(undo);
  expect(await actionModel.findAction(run, hit2.operationId, dnd5ePool))
    .toEqual({ ...hit2, isEffective: false, lastReversalId: undo.operationId });
  const redo: NewAction = {
    ...undo, version: 4, kind: "redo", operationId: randomUUID(),
    reversal: { kind: "redo", targets: [{ ...second, expectedLastReversalId: undo.operationId }] },
  };
  await save(redo);
  await expect(save({ ...undo, version: 5, operationId: randomUUID(), kind: "rewind",
    reversal: { kind: "rewind", targets: [first, second] } })).rejects.toThrow("Stale");
  const history = await actionModel.listAfter(run, 0, dnd5ePool);
  expect(history).toEqual([
    { ...hit1, isEffective: true, lastReversalId: null },
    { ...hit2, isEffective: true, lastReversalId: redo.operationId },
    { ...undo, isEffective: true, lastReversalId: null },
    { ...redo, isEffective: true, lastReversalId: null },
  ]);
});
