import { afterEach, expect, test, vi } from "vitest";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import currentEncounterModel from "src/api/campaigns/currentEncounterModel.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import combatEventsModel from "src/api/encounters/stats/combatEventsModel.js";
import { readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { dnd5ePool } from "src/db.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { addEntity, damage, encounterRequest, encounterState, encounterEntity, removeEntity, turnRequest } from "../../fixtures/encounters.js";
import { createCampaign, createGm } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

afterEach(() => vi.restoreAllMocks());

const start: DnD5eEncounterEvent = { type: "startCombat", values: {} };
const end: DnD5eEncounterEvent = { type: "endCombat", values: {} };
const reset: DnD5eEncounterEvent = { type: "resetEncounter", values: {} };

async function setup() {
  const gm = await createGm();
  const campaign = await createCampaign(gm.user);
  const systemId = await encounterService.getSystemId("dnd5e");
  const board = (name: string) => encounterService.insertEncounter("dnd5e", {
    system_id: systemId, campaign_id: campaign.id, name, gm_notes: [],
  }, gm.user);
  async function combatant(role: "pc" | "creature") {
    const response = await asToken(createHttpAgent().post("/api/dnd5e/entities"), gm.token)
      .send({ data: { name: "Scout", role, hp: 10 }, placement: { campaignIds: null, hidden: false } })
      .expect(201);
    return (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  }
  // Reload every time, including after releases and replacements by another board.
  async function apply(encounterId: number, ...events: DnD5eEncounterEvent[]) {
    const engine = await loadEncounterEngine(encounterId);
    return engine.dispatch(encounterRequest(events, { encounterId, baseVersion: engine.snapshot().version }), gm.user);
  }
  return { board, combatant, apply, gm, campaign };
}

async function history(id: number) {
  const run = await actionModel.currentRun(id, dnd5ePool);
  return actionModel.listAfter(run!, 0, dnd5ePool);
}

test("Legacy first touch starts at the saved version and End freezes activity until Reset", async () => {
  const { board, apply, combatant, gm } = await setup();
  const id = await board("Old fight");
  const legacy = encounterState([encounterEntity(0, { templateId: await combatant("creature") })], { id, version: 41 });
  await snapshots.saveSnapshot(id, legacy);
  expect(await actionModel.currentRun(id, dnd5ePool)).toBeNull();
  // Without a journal nothing shows who was next on an older board.
  const saved = await loadEncounterEngine(id);
  await expect(saved.dispatch(encounterRequest([turnRequest(legacy)], { encounterId: id, baseVersion: 40 }), gm.user))
    .rejects.toThrow(/next turn changed/);
  expect(await snapshots.getSnapshot(id)).toMatchObject({ version: 41 });
  const turn = await apply(id, turnRequest(legacy));
  await expect(apply(id, turnRequest((await snapshots.getSnapshot(id))!))).rejects.toThrow(/Turn changed/);
  // The first recorded turn was not a Start. A delta from the saved board is still in this fight.
  const engine = await loadEncounterEngine(id);
  await engine.dispatch(encounterRequest([damage(0, 2)], { encounterId: id, baseVersion: 41 }), gm.user);
  await apply(id, end);
  const final = await snapshots.getSnapshot(id);
  const settings: DnD5eEncounterEvent = { type: "updateEncounterSettings", values: { patch: { visibility: { monsterHp: "hidden" } } } };
  await expect(apply(id, settings)).rejects.toThrow(/Combat has ended/);
  await expect(apply(id, reset, start, end, settings)).rejects.toThrow(/Combat has ended/);
  expect((await loadEncounterEngine(id)).snapshot()).toEqual(final);
  expect(await snapshots.getSnapshot(id)).toEqual(final);
  expect(await history(id)).toMatchObject([
    { ...turn, kind: "nextTurn", version: 42 }, { version: 43, kind: "damage" }, { version: 44, kind: "endCombat" },
  ]);
  await apply(id, reset);
  expect(await history(id)).toEqual([]);
  await apply(id, settings, start);
  expect(await snapshots.getSnapshot(id)).toMatchObject({ phase: "running", settings: { visibility: { monsterHp: "hidden" } } });
  expect(await history(id)).toMatchObject([{ kind: "startCombat" }]);
});

test("After a combined Reset and Start, a reloaded engine rejects old batches but accepts deltas from Start", async () => {
  const { board, apply, combatant, gm } = await setup();
  const id = await board("Rematch");
  const scout = await combatant("creature");
  const first = await apply(id, addEntity(scout), addEntity(scout), start);
  const restart = await apply(id, reset, start, damage(0, 3));
  await apply(id, damage(1, 1));

  const engine = await loadEncounterEngine(id);
  const before = engine.snapshot();
  const send = (baseVersion: number, ...events: DnD5eEncounterEvent[]) =>
    engine.dispatch(encounterRequest(events, { encounterId: id, baseVersion }), gm.user);
  const initiative: DnD5eEncounterEvent = { type: "setInitiative", values: { targetId: 1, initiative: 15 } };
  const heal: DnD5eEncounterEvent = { type: "heal", values: { targetId: 0, amount: 2 } };
  await expect(send(first.version, damage(0, 2), damage(1, 2))).rejects.toThrow();
  await expect(send(first.version, initiative, heal)).rejects.toThrow();
  expect(engine.snapshot()).toEqual(before);
  expect(await snapshots.getSnapshot(id)).toEqual(before);
  expect(await history(id)).toMatchObject([{ version: restart.version, kind: "startCombat" }, { kind: "damage" }]);
  expect(await combatEventsModel.listByEncounterId(id)).toHaveLength(2);

  await send(restart.version, initiative, heal);
  expect(await snapshots.getSnapshot(id)).toMatchObject({
    version: 4, entityStates: [{ currentHp: 9 }, { currentHp: 9, initiative: 15 }],
  });
});

test("A hit, its automatic burial and its combat credit survive reload under one operation", async () => {
  const { board, apply, combatant, gm } = await setup();
  const id = await board("Ambush");
  await apply(id, addEntity(await combatant("creature")),
    { type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } },
    { type: "setTempHp", values: { targetId: 0, tempHp: 2 } });
  expect(await actionModel.currentRun(id, dnd5ePool)).toBeNull();
  await apply(id, start);
  const hit = await apply(id, damage(0, 14));
  expect(hit.appliedEvents).toEqual([damage(0, 14), { type: "moveToGrave", values: { targetId: 0 } }]);
  expect(await history(id)).toMatchObject([{ kind: "startCombat" }, {
    ...hit, kind: "damage", source: "gm", actorUserId: gm.user.id, round: 1, turnIndex: 0,
    changes: [
      { scope: "board", before: { initiativeOrder: [0] }, after: { initiativeOrder: [] } },
      { scope: "entity", instanceId: 0, before: { currentHp: 10, tempHp: 2, inGrave: false },
        after: { currentHp: 0, tempHp: 0, inGrave: true } },
    ],
  }]);
  expect(await combatEventsModel.listByEncounterId(id)).toMatchObject([{
    operation_version: hit.version, effective_amount: 10, temp_hp_absorbed: 2, overkill_amount: 2, caused_kill: true,
  }]);
  expect((await loadEncounterEngine(id)).snapshot()).toMatchObject({
    version: hit.version, entityStates: [{ inGrave: true, currentHp: 0, tempHp: 0 }],
  });
});

test("Failed Start rolls back the claim and action, then remove, re-add and replacement preserve distinct bindings", async () => {
  const { board, apply, combatant, campaign } = await setup();
  const id = await board("Ambush");
  const other = await board("Siege");
  const pc = await combatant("pc");
  const sheet = () => readPcSheetRow(dnd5ePool, pc);
  await apply(id, addEntity(pc));
  const before = await sheet();
  vi.spyOn(currentEncounterModel, "setCurrentEncounter").mockRejectedValueOnce(new Error("Selection failed"));
  await expect(apply(id, start)).rejects.toThrow("Selection failed");
  expect(await actionModel.currentRun(id, dnd5ePool)).toBeNull();
  expect(await sheet()).toEqual(before);
  expect(await currentEncounterModel.getCurrentEncounterId(campaign.id)).toBeNull();
  expect(await snapshots.getSnapshot(id)).toMatchObject({ version: 1, phase: "setup" });

  await apply(id, start);
  await apply(id, damage(0, 3));
  await apply(id, removeEntity(0));
  const carried = await sheet();
  await apply(id, addEntity(pc));
  expect((await sheet()).carryRevision).toBe(carried.carryRevision);
  expect(await snapshots.getSnapshot(id)).toMatchObject({ entityStates: [{ instanceId: 1, currentHp: 7 }] });
  const [started, hit, removed, added] = await history(id);
  const claim = started.pcAuthority[0];
  expect(claim).toMatchObject({ kind: "claim", entityId: pc, encounterId: id, instanceId: 0 });
  expect(hit.pcAuthority).toEqual([{ ...claim, kind: "bound" }]);
  expect(removed.pcAuthority).toEqual([{ ...claim, kind: "release" }]);
  const fresh = added.pcAuthority[0];
  expect(fresh).toMatchObject({ kind: "claim", entityId: pc, encounterId: id, instanceId: 1 });
  expect(fresh.bindingGeneration).not.toBe(claim.bindingGeneration);

  await apply(other, addEntity(pc), start);
  const [replacement] = await history(other);
  expect(replacement.pcAuthority).toMatchObject([
    { ...fresh, kind: "replacement" }, { kind: "claim", encounterId: other, instanceId: 0 },
  ]);
  expect((await sheet()).binding).toEqual({ encounterId: other, instanceId: 0 });
  await apply(other, damage(0, 1), reset, start, damage(0, 2));
  const [restart] = await history(other);
  expect(restart.runId).not.toBe(replacement.runId);
  expect(restart.pcAuthority).toMatchObject([{ kind: "claim", encounterId: other, instanceId: 0 }]);
  expect(restart.pcAuthority[0].bindingGeneration).not.toBe(replacement.pcAuthority[1].bindingGeneration);
  expect(await combatEventsModel.listByEncounterId(other)).toMatchObject([{ effective_amount: 2 }]);
  await apply(other, end);
  expect((await history(other))[1].pcAuthority).toEqual([{ ...restart.pcAuthority[0], kind: "release" }]);
});
