import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import type { EncounterCombatStats, CampaignCombatStats } from "shared/DTO/combatStats.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import { restoreCombat } from "shared/domain/encounters/dnd5e/combat/restore.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterOperation } from "shared/sockets/encounters/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { corePool, dnd5ePool, withTransaction } from "src/db.js";
import { prepareReversal } from "src/services/encounters/dnd5e/history/commitReversal.js";
import type { ReversalPreview } from "src/services/encounters/dnd5e/history/planReversal.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { addEntity, damage, encounterRequest, removeEntity, turnRequest } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const start: DnD5eEncounterEvent = { type: "startCombat", values: {} };

async function setup() {
  const http = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const systemId = await encounterService.getSystemId("dnd5e");
  const board = (name: string) => encounterService.insertEncounter("dnd5e", {
    system_id: systemId, campaign_id: campaign.id, name, gm_notes: [],
  }, gm.user);
  const id = await board("Ambush");
  async function combatant(role: "pc" | "creature") {
    const response = await asToken(http.post("/api/dnd5e/entities"), gm.token)
      .send({ data: { name: role === "pc" ? "Aria" : "Wolf", role, hp: 10 }, placement: { campaignIds: null, hidden: false } })
      .expect(201);
    return (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  }
  async function apply(...events: DnD5eEncounterEvent[]) {
    const engine = await loadEncounterEngine(id);
    return engine.dispatch(encounterRequest(events, { encounterId: id, baseVersion: engine.snapshot().version }), gm.user);
  }
  const stored = async () => (await snapshots.getSnapshot(id))!;
  const history = async () => actionModel.listAfter((await actionModel.currentRun(id, dnd5ePool))!, 0, dnd5ePool);

  async function preview(kind: ReversalPreview["kind"], ...operations: EncounterOperation[]): Promise<ReversalPreview> {
    const rows = await history();
    return {
      encounterId: id, runId: rows[0].runId, version: (await stored()).version, kind,
      anchorOperationId: operations[0].operationId,
      targets: operations.map(({ operationId }) => ({
        operationId, expectedLastReversalId: rows.find(row => row.operationId === operationId)!.lastReversalId,
      })),
    };
  }

  // Exercise the transaction hooks before a socket intention exists. Only the engine will
  // supply the canonical replay event. Reload between operations to check durable outcomes.
  function reverse(expected: ReversalPreview, user = gm.user, failAfterAppend = false) {
    return withTransaction(corePool, async db => {
      const state = (await snapshots.getSnapshot(id, db))!;
      const result = await prepareReversal(db, state, user, expected);
      if (!result.ok) throw new Error(result.reason);
      const next = restoreCombat(state, result.restore)!;
      next.version++;
      await snapshots.saveSnapshot(id, next, db);
      const copies = new Map<number, number>();
      for (const { templateId } of next.entityStates) copies.set(templateId, (copies.get(templateId) ?? 0) + 1);
      await encounterModel.replaceEncounterEntities(id, copies, db);
      const operationId = randomUUID();
      await result.append({
        encounterId: id, operationId, version: next.version, createdAt: new Date().toISOString(), appliedEvents: [],
      });
      await result.pcAuthority.persist(db, next);
      if (failAfterAppend) throw new Error("late failure");
      return operationId;
    }, "READ COMMITTED");
  }
  const review = async (command: DamageRequest, user = gm.user) =>
    (await loadEncounterEngine(id)).dispatch(encounterRequest([{ type: "reviewDamage", values: command }], { encounterId: id }), user);
  /** The live request path. A preview only names the correction, the engine plans it again under its locks. */
  const correct = async (expected: ReversalPreview, user = gm.user) =>
    (await loadEncounterEngine(id)).dispatch(encounterRequest([{ type: "history", values: expected }], { encounterId: id }), user);
  /** The correction Activity offers the GM. */
  async function offered({ operationId }: EncounterOperation) {
    const page = (await asToken(http.get(`/api/dnd5e/encounters/${id}/history`), gm.token).expect(200)).body as EncounterHistory;
    const correction = page.entries.find(entry => entry.operationId === operationId)?.correction;
    if (!correction?.ok) throw new Error(`Not offered: ${correction?.reason}`);
    return correction.preview;
  }
  return { http, gm, player, campaign, board, id, combatant, apply, stored, history, preview, reverse, review, correct, offered };
}

test("Rewind and redo use the complete ordered suffix and roll back membership and history together", async () => {
  const f = await setup();
  const wolf = await f.combatant("creature");
  await f.apply(addEntity(wolf), start);
  const hit = await f.apply(damage(0, 4));
  const removal = await f.apply(removeEntity(0));
  const expected = await f.preview("rewind", hit, removal);
  const before = await f.stored();
  const original = await f.history();
  await expect(f.reverse(await f.preview("rewind", hit))).rejects.toThrow("stale");
  await expect(f.reverse(expected, f.gm.user, true)).rejects.toThrow("late failure");
  expect(await f.history()).toEqual(original);
  expect(await f.stored()).toEqual(before);
  expect(await encounterModel.getEncounterIdsUsingEntity(wolf)).toEqual([]);

  const undo = await f.reverse(expected);
  expect((await f.stored()).entityStates).toMatchObject([{ currentHp: 10 }]);
  expect(await encounterModel.getEncounterIdsUsingEntity(wolf)).toEqual([f.id]);
  expect((await f.history()).at(-1)).toMatchObject({ operationId: undo, reversal: { kind: "rewind", targets: expected.targets } });
  await expect(f.reverse(expected)).rejects.toThrow("stale");
  const redo = await f.preview("redo", hit, removal);
  await expect(f.reverse({ ...redo, targets: expected.targets })).rejects.toThrow("stale");
  await f.reverse(redo);
  expect((await f.stored()).entityStates).toEqual([]);
  await asToken(f.http.delete(`/api/dnd5e/entities/${wolf}`), f.gm.token).expect(200);
  await expect(f.reverse(await f.preview("undo", removal))).rejects.toThrow("mismatch");
  expect((await f.stored()).entityStates).toEqual([]);
});

test("Release ends undo before and after a sheet edit and re-adding reads the current sheet", async () => {
  const f = await setup();
  const pc = await f.combatant("pc");
  await f.apply(addEntity(pc), start);
  const hit = await f.apply(damage(0, 3));
  const removal = await f.apply(removeEntity(0));
  const undo = await f.preview("undo", removal);
  const rewind = await f.preview("rewind", hit, removal);
  await expect(f.reverse(undo)).rejects.toThrow("handoff");
  await expect(f.reverse(rewind)).rejects.toThrow("handoff");
  const path = `/api/dnd5e/entities/${pc}/pc-sheet`;
  const query = `?campaignId=${f.campaign.id}`;
  const sheet = (await asToken(f.http.get(path + query), f.gm.token).expect(200)).body as PcSheet;
  expect(sheet.vitals.currentHp).toBe(7);
  await asToken(f.http.post(path + "/commands" + query), f.gm.token)
    .send({ kind: "setHp", hp: 4, expected: sheet.revisions }).expect(200);
  await expect(f.reverse(undo)).rejects.toThrow("handoff");
  await expect(f.reverse(rewind)).rejects.toThrow("handoff");
  await f.apply(addEntity(pc));
  expect((await f.stored()).entityStates).toMatchObject([{ instanceId: 1, currentHp: 4 }]);
  await expect(f.reverse(await f.preview("undo", hit))).rejects.toThrow("handoff");
});

test("A replacement on another board blocks undo even with the same instance ID and snapshot version", async () => {
  const f = await setup();
  const pc = await f.combatant("pc");
  await f.apply(addEntity(pc), start);
  const hit = await f.apply(damage(0, 2));
  const undo = await f.preview("undo", hit);
  const other = await f.board("Replacement");
  await (await loadEncounterEngine(other)).dispatch(encounterRequest([addEntity(pc), start], { encounterId: other }), f.gm.user);
  await expect(f.reverse(undo)).rejects.toThrow("handoff");
  expect(await f.stored()).toMatchObject({ version: hit.version, entityStates: [{ currentHp: 8 }] });
  expect((await readPcSheetRow(dnd5ePool, pc)).binding).toEqual({ encounterId: other, instanceId: 0 });
});

test("A player needs current membership and control even with a matching preview", async () => {
  const f = await setup();
  const pc = await f.combatant("pc");
  const control = (userIds: number[]) => asToken(f.http.put(`/api/dnd5e/entities/${pc}/controllers`), f.gm.token)
    .send({ userIds }).expect(200);
  await control([f.player.user.id]);
  await f.apply(addEntity(pc), start);
  const hit = await (await loadEncounterEngine(f.id)).dispatch(encounterRequest([damage(0, 2)], { encounterId: f.id }), f.player.user);
  const undo = await f.preview("undo", hit);
  await control([]);
  await expect(f.reverse(undo, f.player.user)).rejects.toThrow("forbidden");
  await control([f.player.user.id]);
  await f.reverse(undo, f.player.user);
  const redo = await f.preview("redo", hit);
  await campaignService.removeMember(f.campaign.id, f.player.user.id);
  await expect(f.reverse(redo, f.player.user)).rejects.toThrow("forbidden");
  expect((await f.stored()).entityStates).toMatchObject([{ currentHp: 10 }]);
});

test("An unchanged re-add cannot reopen the previous binding", async () => {
  const f = await setup();
  const pc = await f.combatant("pc");
  await f.apply(addEntity(pc), start);
  const hit = await f.apply(damage(0, 3));
  const removal = await f.apply(removeEntity(0));
  const released = await readPcSheetRow(dnd5ePool, pc);
  const added = await f.apply(addEntity(pc));
  expect((await readPcSheetRow(dnd5ePool, pc)).carryRevision).toBe(released.carryRevision);
  await expect(f.reverse(await f.preview("rewind", hit, removal, added))).rejects.toThrow("handoff");
  await expect(f.reverse(await f.preview("undo", added))).rejects.toThrow("handoff");
  expect((await f.stored()).entityStates).toMatchObject([{ instanceId: 1, currentHp: 7 }]);
});

test("Undo suppresses all hit rows and stale edits, redo preserves each GM correction and manual void", async () => {
  const f = await setup();
  const path = `/api/dnd5e/encounters/${f.id}`;
  const stats = async (account = f.gm) =>
    (await asToken(f.http.get(path + "/stats"), account.token).expect(200)).body as EncounterCombatStats;
  const campaign = async (account = f.gm) =>
    (await asToken(f.http.get(`/api/campaigns/${f.campaign.id}/stats${account === f.gm ? "?includeRunning=true" : ""}`),
      account.token).expect(200)).body as CampaignCombatStats;
  const edit = (id: number, patch: object) =>
    asToken(f.http.patch(`${path}/combat-events/${id}`), f.gm.token).send(patch);

  const wolf = await f.combatant("creature");
  await f.apply(addEntity(await f.combatant("pc")), addEntity(wolf), addEntity(wolf),
    { type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } },
    { type: "setTempHp", values: { targetId: 2, tempHp: 2 } }, start);
  const source = { kind: "combatant", instanceId: 0 } as const;
  await f.apply({ type: "damage", values: { source, targetId: 1, amount: 1 } });
  const hits = await f.apply(damage(1, 3), damage(2, 14));
  const [kept, typo, lethal] = (await stats()).events;
  await edit(typo.id, { source, isVoided: true }).expect(200);
  await edit(lethal.id, { source }).expect(200);
  const credited = await stats();
  expect(credited.sideTotals.party.damageDealt).toBe(11);
  expect(credited.sideTotals.enemy.deaths).toBe(1);

  const undo = await f.preview("undo", hits);
  await expect(f.reverse(undo, f.gm.user, true)).rejects.toThrow("late failure");
  expect(await stats()).toEqual(credited);
  await f.reverse(undo);
  expect((await f.stored()).entityStates[2]).toMatchObject({ currentHp: 10, tempHp: 2, inGrave: false });
  await edit(typo.id, { isVoided: false }).expect(404);
  await edit(lethal.id, { source: { kind: "environment" } }).expect(404);
  expect(await stats()).toMatchObject({ events: [kept], sideTotals: { party: { damageDealt: 1 }, enemy: { deaths: 0 } } });
  expect(await campaign()).toMatchObject({ partyStats: [{ damageDealt: 1 }], enemySummary: { totalKilled: 0 } });

  await f.reverse(await f.preview("redo", hits));
  expect(await stats()).toEqual(credited);
  expect(await campaign()).toMatchObject({ partyStats: [{ damageDealt: 11 }], enemySummary: { totalKilled: 1 } });
  await edit(typo.id, { isVoided: false }).expect(200);
  expect((await stats()).sideTotals.party.damageDealt).toBe(14);
  await f.reverse(await f.preview("undo", hits));
  await f.apply({ type: "endCombat", values: {} });
  for (const account of [f.gm, f.player]) {
    // Only the GM is told who was named when the hit was sent.
    const event = account === f.gm ? kept : { ...kept, actor: null };
    expect(await stats(account)).toMatchObject({ events: [event], sideTotals: { party: { damageDealt: 1 } } });
    expect(await campaign(account)).toMatchObject({
      partyStats: [{ damageDealt: 1 }], encounterTimeline: [{ partyDamageDealt: 1 }],
      enemySummary: { totalDamageTaken: 1, totalKilled: 0 }, attribution: { totalDamageEvents: 1 },
    });
  }
});

test("1587 · Undo and Redo of a correction, a grant and an exact 0 HP restore each balance, also after the turn moved, and only the grant is ever counted", async () => {
  const f = await setup();
  const wolf = await f.combatant("creature");
  await f.apply(addEntity(await f.combatant("pc")), addEntity(wolf),
    { type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } }, start);
  const row = async (id: number) => {
    const { currentHp, tempHp, inGrave } = (await f.stored()).entityStates[id];
    return [currentHp, tempHp, !!inGrave];
  };
  const events = async () => ((await asToken(f.http.get(`/api/dnd5e/encounters/${f.id}/stats`), f.gm.token).expect(200)).body as EncounterCombatStats)
    .events.map(event => [event.eventType, event.effectiveAmount]);
  const temp = (tempHp: number, correction?: true): DnD5eEncounterEvent =>
    ({ type: "setTempHp", values: { targetId: 0, tempHp, ...(correction && { correction }) } });

  const grant = await f.apply(temp(4));
  const correction = await f.apply(temp(10, true));
  expect(await row(0)).toEqual([10, 10, false]);
  expect(await events()).toEqual([["temp_hp", 4]]);
  await f.correct(await f.preview("undo", correction));
  expect(await row(0)).toEqual([10, 4, false]);
  // Another action and a turn pass before the correction comes back.
  await f.apply(damage(1, 1));
  const board = await f.stored();
  await f.apply(turnRequest(board, (await f.history())[0].runId));
  await f.correct(await f.preview("redo", correction));
  expect(await row(0)).toEqual([10, 10, false]);
  expect(await events()).toEqual([["temp_hp", 4], ["damage", 1]]);
  await f.correct(await f.preview("undo", correction));
  await f.correct(await f.preview("undo", grant));
  expect(await row(0)).toEqual([10, 0, false]);
  expect(await events()).toEqual([["damage", 1]]);
  await f.correct(await f.preview("redo", grant));
  expect(await events()).toEqual([["temp_hp", 4], ["damage", 1]]);

  // An exact 0 is no hit, but it still counts the fall and buries as a hit does.
  const zero = await f.apply({ type: "setCurrentHp", values: { targetId: 1, hp: 0 } });
  expect(await row(1)).toEqual([0, 0, true]);
  const fallen = await events();
  expect(fallen).toHaveLength(3);
  expect(fallen[2][0]).toBe("killed");
  await f.correct(await f.preview("undo", zero));
  expect(await row(1)).toEqual([9, 0, false]);
  expect(await events()).toHaveLength(2);
  await f.correct(await f.preview("redo", zero));
  expect(await row(1)).toEqual([0, 0, true]);
  expect(await events()).toEqual(fallen);
});

test("a turn that skipped expiry blocks selective undo, but its suffix rewinds without spending the clock", async () => {
  const f = await setup();
  const wolf = await f.combatant("creature");
  await f.apply(addEntity(wolf), addEntity(wolf));
  await f.apply({ type: "effect", values: { type: "apply", source: "manual",
    targets: [{ instanceId: 0 }], preset: { name: "Ward",
      duration: { kind: "nextTurn", anchor: "target", boundary: "end" } } } });
  await f.apply(start);
  const before = await f.stored();
  expect(before.effects?.applications[0].recipients[0].clock).toMatchObject({ waitingForStart: false, remaining: 1 });
  const disable = await f.apply({ type: "updateEncounterSettings", values: { patch: { automation: { expiry: false } } } });
  const advance = await f.apply(turnRequest(await f.stored(), (await f.history())[0].runId));
  const after = await f.stored();
  expect(after.currentTurn).not.toBe(before.currentTurn);
  expect(after.effects).toEqual(before.effects);
  await expect(f.reverse(await f.preview("undo", disable))).rejects.toThrow("dependency");
  expect(await f.stored()).toEqual(after);

  await f.reverse(await f.preview("rewind", disable, advance));
  const restored = await f.stored();
  expect(restored).toEqual({ ...before, version: after.version + 1, turnGeneration: restored.turnGeneration });
  expect(restored.turnGeneration).toBeGreaterThan(after.turnGeneration!);
  await f.apply(turnRequest(restored, (await f.history())[0].runId));
  expect((await f.stored()).effects?.applications).toEqual([]);
});

test("A player cannot redo a hit the GM undid or rewound, and the refusal changes neither board nor statistics", async () => {
  const f = await setup();
  const pc = await f.combatant("pc");
  await asToken(f.http.put(`/api/dnd5e/entities/${pc}/controllers`), f.gm.token)
    .send({ userIds: [f.player.user.id] }).expect(200);
  await f.apply(addEntity(pc), addEntity(await f.combatant("creature")), start);
  const stats = async () => (await asToken(f.http.get(`/api/dnd5e/encounters/${f.id}/stats`), f.gm.token).expect(200)).body;
  const hit = await (await loadEncounterEngine(f.id)).dispatch(
    encounterRequest([damage(1, 4)], { encounterId: f.id }), f.player.user);
  // The player's own reversal stays theirs to redo.
  await f.reverse(await f.preview("undo", hit), f.player.user);
  await f.reverse(await f.preview("redo", hit), f.player.user);
  for (const kind of ["undo", "rewind"] as const) {
    await f.reverse(await f.preview(kind, hit));
    const before = [await f.stored(), await f.history(), await stats()];
    const redo = await f.preview("redo", hit);
    await expect(f.reverse(redo, f.player.user)).rejects.toThrow("forbidden");
    expect([await f.stored(), await f.history(), await stats()]).toEqual(before);
    expect(before[2]).toMatchObject({ events: [] });
    await f.reverse(redo);
    expect((await f.stored()).entityStates[1].currentHp).toBe(6);
    expect(await stats()).toMatchObject({ events: [{ effectiveAmount: 4 }] });
  }
});

test("A player cannot correct a fight that is no longer the campaign's current one", async () => {
  const f = await setup();
  const pc = await f.combatant("pc");
  await asToken(f.http.put(`/api/dnd5e/entities/${pc}/controllers`), f.gm.token)
    .send({ userIds: [f.player.user.id] }).expect(200);
  const wolf = await f.combatant("creature");
  await f.apply(addEntity(pc), addEntity(wolf), start);
  const hit = await (await loadEncounterEngine(f.id)).dispatch(
    encounterRequest([damage(1, 4)], { encounterId: f.id }), f.player.user);
  const undo = await f.preview("undo", hit);
  const other = await f.board("Bridge");
  await (await loadEncounterEngine(other)).dispatch(encounterRequest([addEntity(wolf), start], { encounterId: other }), f.gm.user);
  await expect(f.reverse(undo, f.player.user)).rejects.toThrow("forbidden");
  // The GM is past that check. Only the released character stops them.
  await expect(f.reverse(undo)).rejects.toThrow("handoff");
  expect((await f.stored()).entityStates[1].currentHp).toBe(6);
});

test("A fully prevented hit leaves an earlier hit correctable, and is itself undone, redone and rewound without HP or statistics", async () => {
  const f = await setup();
  const [pc, wolf] = [await f.combatant("pc"), await f.combatant("creature")];
  await f.apply(addEntity(pc), addEntity(wolf), addEntity(wolf), start);
  const stats = async () => (await asToken(f.http.get(`/api/dnd5e/encounters/${f.id}/stats`), f.gm.token).expect(200)).body as EncounterCombatStats;
  const hp = async () => (await f.stored()).entityStates.map(row => row.currentHp);
  const effective = async (...operations: EncounterOperation[]) => {
    const rows = await f.history();
    return operations.map(({ operationId }) => rows.find(row => row.operationId === operationId)!.isEffective);
  };
  const source = { instanceId: 0, templateId: pc };
  const base = {
    encounterId: f.id, runId: (await f.history())[0].runId, source, actionSource: { kind: "combatant" as const, instanceId: 0 },
  };
  const target = (instanceId: number, share: "full" | "half" | "zero") => ({
    recipient: { instanceId, templateId: instanceId ? wolf : pc }, share, facts: { targetId: instanceId, status: "known" as const, defenses: [] } });

  const earlier = await f.apply(damage(1, 3));
  const prevented = await f.review({ ...base, mode: "resolved", expression: "14", amount: 14, recipients: [target(0, "zero"), target(1, "zero")] });
  const board = await f.stored();
  const recorded = await stats();
  expect(recorded.events).toMatchObject([{ effectiveAmount: 3 }]);

  await f.correct(await f.offered(earlier));
  expect(await hp()).toEqual([10, 10, 10]);
  await f.correct(await f.offered(earlier));
  const undo = await f.offered(prevented);
  await f.correct(undo);
  expect(await effective(earlier, prevented)).toEqual([true, false]);
  expect(await f.stored()).toEqual({ ...board, version: board.version + 3 });
  expect(await stats()).toEqual(recorded);
  await expect(f.correct(undo)).rejects.toThrow("unavailable");
  await f.correct(await f.offered(prevented));
  expect(await effective(prevented)).toEqual([true]);

  // Half of 14, beside one recipient the GM settles at 6, and one skipped.
  const mixed = await f.review({ ...base, mode: "rolled", expression: "14", portions: [{ amount: 14, damageType: null }], recipients: [
    target(1, "half"),
    { ...target(2, "half"), finalAmount: 6 },
    target(0, "zero"),
  ] });
  expect(await hp()).toEqual([10, 0, 4]);
  const complete = await stats();
  expect(complete.events.map(event => event.effectiveAmount)).toEqual([3, 7, 6]);
  await f.correct(await f.offered(mixed));
  expect(await hp()).toEqual([10, 7, 10]);
  expect(await stats()).toEqual(recorded);
  await f.correct(await f.offered(mixed));
  expect(await hp()).toEqual([10, 0, 4]);

  await f.correct(await f.preview("rewind", earlier, prevented, mixed));
  expect(await effective(earlier, prevented, mixed)).toEqual([false, false, false]);
  expect(await hp()).toEqual([10, 10, 10]);
  expect((await stats()).events).toEqual([]);
  // Redoing the prevented hit alone would split the rewound group.
  await expect(f.correct(await f.preview("redo", prevented))).rejects.toThrow("unavailable");
  await f.correct(await f.offered(prevented));
  expect(await effective(earlier, prevented, mixed)).toEqual([true, true, true]);
  expect(await hp()).toEqual([10, 0, 4]);
  expect(await stats()).toEqual(complete);
  const reviewed = (await f.history()).filter(row => row.reviewedDamage).map(row => row.reviewedDamage!.outcomes);
  expect(reviewed).toEqual([
    [{ targetId: 0, status: "zero" }, { targetId: 1, status: "zero" }],
    [{ targetId: 1, status: "damage", amount: 7 }, { targetId: 2, status: "damage", amount: 6 }, { targetId: 0, status: "zero" }],
  ]);
});

test("A player's prevented hit follows their current control, its recipients and its PC's sheet binding", async () => {
  const f = await setup();
  const [pc, wolf] = [await f.combatant("pc"), await f.combatant("creature")];
  const control = (userIds: number[]) => asToken(f.http.put(`/api/dnd5e/entities/${pc}/controllers`), f.gm.token)
    .send({ userIds }).expect(200);
  await control([f.player.user.id]);
  await f.apply(addEntity(pc), addEntity(wolf), start);
  const hit = (instanceId: number, templateId: number, runId: string) => f.review({
    encounterId: f.id, runId, source: null, actionSource: { kind: "unknown" }, mode: "settled",
    recipients: [{ recipient: { instanceId, templateId }, facts: { targetId: instanceId, status: "settled" }, share: "full", settledAmount: 0 }],
  }, f.player.user);
  const { runId } = (await f.history())[0];
  const onWolf = await hit(1, wolf, runId);
  const onSelf = await hit(0, pc, runId);
  const refused = async (kind: "undo" | "redo", operation: EncounterOperation, reason: string, user = f.player.user) => {
    const before = [await f.stored(), await f.history()];
    await expect(f.reverse(await f.preview(kind, operation), user)).rejects.toThrow(reason);
    expect([await f.stored(), await f.history()]).toEqual(before);
  };

  await control([]);
  await refused("undo", onWolf, "forbidden");
  await control([f.player.user.id]);
  await f.correct(await f.preview("undo", onWolf), f.player.user);
  await control([]);
  await refused("redo", onWolf, "forbidden");
  await control([f.player.user.id]);
  await f.correct(await f.preview("redo", onWolf), f.player.user);

  await f.apply({ type: "setHidden", values: { targetId: 1, hidden: true } });
  await refused("undo", onWolf, "forbidden");
  await f.apply(removeEntity(1));
  await refused("undo", onWolf, "forbidden");
  await f.correct(await f.preview("undo", onWolf));
  // Coming back would depend on a recipient the removal took away.
  await refused("redo", onWolf, "dependency", f.gm.user);

  await f.apply(removeEntity(0), addEntity(pc));
  await refused("undo", onSelf, "handoff");
  await refused("undo", onSelf, "handoff", f.gm.user);
});

test("Undo and Redo of an automatic burial and of a Restore put the original hit back with the member, also after the turn moved", async () => {
  const f = await setup();
  const wolf = await f.combatant("creature");
  await f.apply(addEntity(await f.combatant("pc")), addEntity(wolf), addEntity(wolf),
    { type: "updateEncounterSettings", values: { patch: { automation: { zeroHpTransfer: "auto" } } } }, start);
  const member = async () => {
    const { currentHp, inGrave, burial } = (await f.stored()).entityStates[1];
    return [currentHp, inGrave, burial ?? null];
  };
  const hit = await f.apply(damage(1, 14));
  const facts = { version: hit.version, round: 1, automatic: true };
  expect(await member()).toEqual([0, true, facts]);
  // Its row in Activity is the one with that version.
  const page = (await asToken(f.http.get(`/api/dnd5e/encounters/${f.id}/history`), f.gm.token).expect(200)).body as EncounterHistory;
  expect(page.entries.find(entry => entry.version === facts.version)?.operationId).toBe(hit.operationId);

  await f.correct(await f.preview("undo", hit));
  expect(await member()).toEqual([10, false, null]);
  await f.apply(damage(0, 1));
  await f.correct(await f.preview("redo", hit));
  expect(await member()).toEqual([0, true, facts]);

  const back = await f.apply({ type: "restoreFromGrave", values: { targetId: 1, hp: 3 } });
  expect(await member()).toEqual([3, false, null]);
  await f.correct(await f.offered(back));
  expect(await member()).toEqual([0, true, facts]);
  await f.correct(await f.preview("redo", back));
  expect(await member()).toEqual([3, false, null]);

  // A turn passes first. Only the whole suffix can then go back, and it returns the same facts.
  const board = await f.stored();
  const turn = await f.apply(turnRequest(board, (await f.history())[0].runId));
  await f.correct(await f.preview("rewind", back, turn));
  expect(await member()).toEqual([0, true, facts]);
  await f.correct(await f.preview("redo", back, turn));
  expect(await member()).toEqual([3, false, null]);

  // A burial by hand says so, and a later one replaces what the first said.
  const moved = await f.apply({ type: "moveToGrave", values: { targetId: 1 } });
  expect(await member()).toEqual([3, true, { version: moved.version, round: 1, automatic: false }]);
});

test("1556 · A player's hit on several targets and heal on several come back whole after Undo, another hit and Redo, also after a turn", async () => {
  const f = await setup();
  const [pc, wolf] = [await f.combatant("pc"), await f.combatant("creature")];
  await asToken(f.http.put(`/api/dnd5e/entities/${pc}/controllers`), f.gm.token).send({ userIds: [f.player.user.id] }).expect(200);
  await asToken(f.http.put(`/api/campaigns/${f.campaign.id}/party/${pc}`), f.gm.token).expect(200);
  await f.apply(addEntity(pc), addEntity(wolf), addEntity(wolf), addEntity(wolf), start);
  const controllers = async () => {
    const { entities } = (await asToken(f.http.post("/api/dnd5e/entities/batch"), f.gm.token).send({ entityIds: [pc] }).expect(200)).body as { entities: DnD5eEntityDetails[] };
    return [{ controllerUserIds: [f.player.user.id], controllerRevision: entities[0].controllerRevision ?? 0 }];
  };
  const hp = async () => (await f.stored()).entityStates.map(member => member.currentHp);
  const counted = async () => {
    const stats = (await asToken(f.http.get(`/api/dnd5e/encounters/${f.id}/stats`), f.gm.token).expect(200)).body as EncounterCombatStats;
    return { events: stats.events.map(event => [event.eventType, event.targetInstanceId, event.effectiveAmount, event.sourceKind, event.sourceInstanceId]),
      totals: stats.combatants.map(row => [row.name, row.damageDealt, row.damageTaken, row.healingDone]) };
  };
  /** Half on the character themselves, 6 agreed for one wolf and Zero for the other. */
  const hit = async (actionSource: DamageRequest["actionSource"], source: number | "none") => {
    const facts = (await asToken(f.http.get(`/api/dnd5e/encounters/${f.id}/damage-preview?campaignId=${f.campaign.id}&sourceId=${source}&targetIds=0,1,2`),
      f.player.token).expect(200)).body as DamagePreview;
    expect(facts.recipients.map(row => row.facts.status)).toEqual(["known", "settled", "settled"]);
    const answers = [{ share: "half" }, { share: "full", settledAmount: 6 }, { share: "zero", settledAmount: 0 }];
    return f.review({ encounterId: f.id, runId: facts.runId, source: facts.source, actionSource, mode: "rolled", expression: "6",
      portions: [{ amount: 6 }], recipients: facts.recipients.map((row, i) => ({ ...row, ...answers[i] })) } as DamageRequest, f.player.user);
  };
  const heal = async () => {
    const engine = await loadEncounterEngine(f.id);
    return engine.dispatch(encounterRequest([0, 1].map((targetId): DnD5eEncounterEvent =>
      ({ type: "heal", values: { targetId, amount: 2, source: { kind: "combatant", instanceId: 0 } } })),
    { encounterId: f.id, baseVersion: engine.snapshot().version }), f.player.user);
  };

  // Without a source nobody is credited. The third target took nothing and is counted nowhere.
  const blank = await hit({ kind: "unknown" }, "none");
  expect(await hp()).toEqual([7, 4, 10, 10]);
  expect((await counted()).events).toEqual([["damage", 0, 3, "unknown", null], ["damage", 1, 6, "unknown", null]]);
  /** An operation comes back after someone else acted, as it was. */
  const undoOtherRedo = async (operation: EncounterOperation) => {
    await f.correct(await f.preview("undo", operation), f.player.user);
    await f.apply(damage(3, 1));
    await f.correct(await f.preview("redo", operation), f.player.user);
  };
  const other = ["damage", 3, 1, "unknown", null];
  await undoOtherRedo(blank);
  expect(await hp()).toEqual([7, 4, 10, 9]);
  expect((await counted()).events).toEqual([["damage", 0, 3, "unknown", null], ["damage", 1, 6, "unknown", null], other]);
  // Chosen on purpose, the character is credited for the hit on themselves too.
  await hit({ kind: "combatant", instanceId: 0 }, 0);
  expect(await hp()).toEqual([4, 0, 10, 9]);
  const healed = await heal();
  expect(await hp()).toEqual([6, 2, 10, 9]);
  const whole = await counted();
  // The wolf had 4 left, and its heal from 0 is a revival too.
  expect(whole.events.slice(3)).toEqual([["damage", 0, 3, "combatant", 0], ["damage", 1, 4, "combatant", 0],
    ["heal", 0, 2, "combatant", 0], ["heal", 1, 2, "combatant", 0], ["revived", 1, 0, "combatant", 0]]);

  await undoOtherRedo(healed);
  expect(await hp()).toEqual([6, 2, 10, 8]);
  expect((await counted()).events).toEqual([...whole.events, other]);

  // After a turn both go back with it, and return with every balance and every credit.
  const before = [await hp(), await counted()];
  const again = [await hit({ kind: "combatant", instanceId: 0 }, 0), await heal()];
  const board = await f.stored();
  again.push(await f.apply(turnRequest(board, (await f.history())[0].runId, await controllers())));
  const after = [await hp(), await counted()];
  await f.correct(await f.preview("rewind", ...again));
  expect([await hp(), await counted()]).toEqual(before);
  await f.correct(await f.preview("redo", ...again));
  expect([await hp(), await counted()]).toEqual(after);
});
