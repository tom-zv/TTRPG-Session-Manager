import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { normalizeDnD5eEncounterState } from "shared/domain/encounters/dnd5e/normalizeEncounterState.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { corePool, dnd5ePool, withReadSnapshot, withTransaction } from "src/db.js";
import type { ActionRun, NewAction } from "src/services/encounters/dnd5e/history/actionRecord.js";
import { prepareDamageRequest } from "src/services/encounters/dnd5e/damageRequest.js";
import { deriveAction } from "src/services/encounters/dnd5e/history/deriveAction.js";
import { combatProfile, damage, encounterEntity, encounterState } from "../../fixtures/encounters.js";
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

test("reviewed hits survive a fresh read beside a legacy one, prevented recipients included, outside the public operation", async () => {
  const { actorUserId, encounter } = await setup();
  const run = await start(await encounter("Ambush"));
  const legacy = hit(run, actorUserId, 1);
  await save(legacy);

  const state = normalizeDnD5eEncounterState(encounterState(
    [encounterEntity(0), encounterEntity(1), encounterEntity(2, { hidden: true })], { id: run.encounterId }));
  const source = { instanceId: 0, templateId: 100 };
  const base = { ...run, source, actionSource: { kind: "combatant" as const, instanceId: 0 } };
  const fire = { damageType: "fire", kind: "immunity", conditionNote: "While in lava" } as const;
  const pc = { recipient: source, facts: { targetId: 0, status: "known" as const, defenses: [] } };
  const guard = { recipient: { instanceId: 1, templateId: 101 }, facts: { targetId: 1, status: "settled" as const },
    share: "half" as const, expression: "3 * 2", settledAmount: 6 };
  const demon = { recipient: { instanceId: 2, templateId: 102 }, facts: { targetId: 2, status: "known" as const, defenses: [fire] },
    share: "full" as const };
  const rulings = [{ damageType: "fire", outcome: "immunity" as const }];
  const commands: { command: DamageRequest; amounts: (number | null)[] }[] = [
    // Half floors each portion, and the agreed 6 already allows for its share.
    { command: { ...base, mode: "rolled", expression: "5 + 9", portions: [{ amount: 5, damageType: "fire" }, { amount: 9, damageType: null }],
      recipients: [{ ...pc, share: "half" }, guard, { ...demon, finalAmount: 0 }] }, amounts: [6, 6, null] },
    { command: { ...base, mode: "resolved", expression: "14", amount: 14, recipients: [{ ...pc, share: "half" }, guard] }, amounts: [7, 6] },
    { command: { ...base, mode: "rolled", expression: "2 * 4", portions: [{ amount: 8, damageType: "fire" }],
      recipients: [{ ...demon, rulings }, { ...pc, share: "zero" }] }, amounts: [null, null] },
  ];
  const saved: NewAction[] = [];
  for (const [index, { command }] of commands.entries()) {
    const prepared = prepareDamageRequest(JSON.parse(JSON.stringify(command)), {
      ...run, source, recipients: command.recipients.map(({ recipient, facts }) => ({ recipient, facts })),
    });
    if (!prepared) throw new Error("Refused");
    const operation = {
      encounterId: run.encounterId, version: index + 2, operationId: randomUUID(), createdAt: "2026-12-21T12:00:00.000Z",
      appliedEvents: prepared.hits.map(({ targetId, amount }) => damage(targetId, amount)),
    };
    const sent = JSON.stringify(operation);
    const { action, combatEvents } = deriveAction(state, operation, {
      campaignId: 1, recordedBy: { userId: actorUserId, isGm: true }, damage: prepared,
      profilesByTemplateId: new Map([100, 101, 102].map(id => [id, combatProfile(id)])),
    });
    expect(combatEvents).toHaveLength(prepared.hits.length);
    // The room gets this operation. The roll, the defenses and the prevented recipient stay out of it.
    expect(JSON.stringify(operation)).toBe(sent);
    expect(JSON.stringify({ ...action, reviewedDamage: undefined })).not.toMatch(/lava|settled|expression|outcomes/);
    saved.push({ ...action, ...run, pcAuthority: [] });
    await save(saved[index]);
  }

  const [first, ...reviewed] = await withReadSnapshot(dnd5ePool, db => actionModel.listAfter(run, 0, db));
  expect(first).toStrictEqual({ ...legacy, isEffective: true, lastReversalId: null });
  expect(reviewed).toStrictEqual(saved.map(action => ({ ...action, isEffective: true, lastReversalId: null })));
  expect(reviewed.map(action => action.reviewedDamage)).toStrictEqual(commands.map(({ command, amounts }) => ({
    command, outcomes: amounts.map((amount, i) => {
      const targetId = command.recipients[i].recipient.instanceId;
      return amount === null ? { targetId, status: "zero" } : { targetId, status: "damage", amount };
    }),
  })));
  expect(reviewed[2]).toMatchObject({ kind: "damage", appliedEvents: [], changes: [] });
  expect(reviewed[2].participants).toContainEqual(expect.objectContaining({ instanceId: 2, hidden: true }));
});
