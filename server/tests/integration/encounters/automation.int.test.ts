import { reviewed } from "../../fixtures/lifecycle.js";
import { expect, test } from "vitest";
import type { EncounterSettingsPatch } from "shared/domain/encounters/dnd5e/settings.js";
import type { EncounterComposition } from "shared/DTO/encounterLibrary.js";
import type { EffectSave } from "shared/DTO/effects/types.js";
import { pendingForTurn } from "shared/domain/encounters/dnd5e/combat/triggers.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { dnd5ePool } from "src/db.js";
import { addEntity, damage, encounterRequest, turnRequest } from "../../fixtures/encounters.js";
import { createCompendium } from "../../support/compendium.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { emitWithAck, startSocketServer } from "../../support/socket.js";

const off = { expiry: false, recurringSaves: false, concentrationChecks: false,
  concentrationLoss: false, impliedConditions: false, immunityWarnings: false };
const change = (automation: NonNullable<EncounterSettingsPatch["automation"]>): DnD5eEncounterEvent =>
  ({ type: "updateEncounterSettings", values: { patch: { automation } } });
const save: EffectSave = { ability: "wis", dc: { kind: "fixed", value: 14 },
  boundary: "end", anchor: "target", onSuccess: "endRecipient", onFailure: "continue" };

async function table() {
  const host = await createGm();
  const player = await createPlayer();
  const { id: campaignId } = await createCampaign(host.user, { members: [player.user] });
  const http = createHttpAgent();
  const defaults = (expectedRevision: number, patch: EncounterSettingsPatch) =>
    asToken(http.patch(`/api/campaigns/${campaignId}/automation`), host.token)
      .send({ campaignId, expectedRevision, ...patch }).expect(200);
  const create = async () => encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaignId, name: "Road", gm_notes: [],
  }, host.user);
  const preferences = (body: object) => asToken(http.patch("/api/users/me/preferences"), host.token).send(body);
  await defaults(0, { automation: off });
  await preferences({ encounterDefaults: { dnd5e: { automation: { zeroHpTransfer: "auto" },
    visibility: { monsterHp: "hidden" } } } }).expect(200);
  const id = await create();
  const response = await asToken(http.post("/api/dnd5e/entities"), host.token)
    .send({ data: { name: "Scout", role: "creature", hp: 10,
      conditionImmunities: [{ conditionName: "stunned", conditionNote: "while submerged" }] },
      placement: { campaignIds: null, hidden: false } }).expect(201);
  const template = (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  await asToken(http.put(`/api/dnd5e/entities/${template}/controllers`), host.token)
    .send({ userIds: [player.user.id] }).expect(200);
  const server = await startSocketServer();
  const join = async (token: string) => scriptedEncounterClient(await server.connect("/encounter", token), id, "Road");
  const gm = await join(host.token);
  await gm.send([addEntity(template), addEntity(template)]);
  const start = () => gm.send({ type: "startCombat", values: {} });
  const stored = async () => (await snapshots.getSnapshot(id))!;
  async function turn() {
    const run = await actionModel.currentRun(id, dnd5ePool);
    return turnRequest(gm.state, run!.runId, [{ controllerUserIds: [player.user.id], controllerRevision: 1 }]);
  }
  const submit = (client: typeof gm, event: DnD5eEncounterEvent) =>
    emitWithAck(client.socket, "encounter:request", encounterRequest([event], { encounterId: id, baseVersion: gm.state.version }));
  return { gm, start, stored, turn, submit, create, defaults, preferences, player: () => join(player.token) };
}

test("two GMs with opposite preferences get the same campaign settings on plain and Library creation", async () => {
  const { gm, campaign: { id: campaignId }, createEntity, send } = await createCompendium();
  const other = await createGm();
  const http = createHttpAgent();
  const personal = (token: string, zeroHpTransfer: string, monsterHp: string) =>
    asToken(http.patch("/api/users/me/preferences"), token).send({
      encounterDefaults: { dnd5e: { automation: { zeroHpTransfer }, visibility: { monsterHp } } },
    }).expect(200);
  await personal(gm.token, "manual", "exact");
  await personal(other.token, "auto", "hidden");
  const { templateId } = await createEntity("Scout");
  const { id, revision } = (await send("post", `/encounters/library?campaignId=${campaignId}`, {
    kind: "template", name: "Patrol",
    members: [{ key: "a", templateId, templateName: "Scout", role: "creature" }],
  }).expect(201)).body as EncounterComposition;
  const server = await startSocketServer();
  async function create(token: string, name: string) {
    const response = await send("post", "/encounters", { campaignId, data: { name } }, token).expect(201);
    return (response.body as { insertId: number }).insertId;
  }
  async function applyPatrol(token: string, encounterId: number) {
    const board = await scriptedEncounterClient(await server.connect("/encounter", token), encounterId, "Patrol");
    await board.send({ type: "roster", values: {
      expectedVersion: 0, command: { type: "applyComposition", id, revision },
    } });
    const saved = await snapshots.getSnapshot(encounterId);
    expect(saved?.entityStates).toHaveLength(1);
    return saved?.settings;
  }

  // Library creation can resume after another GM changes defaults. The POST owns the snapshot.
  const pending = await create(other.token, "Pending patrol");
  const settings = { automation: { ...off, zeroHpTransfer: "auto" }, visibility: { monsterHp: "exact" } };
  await asToken(http.patch(`/api/campaigns/${campaignId}/automation`), gm.token)
    .send({ campaignId, expectedRevision: 0, ...settings }).expect(200);
  expect(await applyPatrol(other.token, pending)).toEqual({
    automation: { expiry: true, recurringSaves: true, concentrationChecks: true, concentrationLoss: true,
      impliedConditions: true, immunityWarnings: true, zeroHpTransfer: "manual" },
    visibility: { monsterHp: "status" },
  });
  for (const token of [gm.token, other.token]) {
    const plain = await create(token, "Plain");
    expect((await snapshots.getSnapshot(plain))?.settings).toEqual(settings);
    const patrol = await create(token, "Patrol");
    expect(await applyPatrol(token, patrol)).toEqual(settings);
  }
});

test("six saved rules get Manual and Status, live overrides survive reset and a player cannot replace them", async () => {
  const { gm, defaults, preferences, create, stored, start, player, submit } = await table();
  const settings = { automation: { ...off, zeroHpTransfer: "manual" }, visibility: { monsterHp: "status" } };
  expect((await stored()).settings).toEqual(settings);
  await defaults(1, { automation: { expiry: true, zeroHpTransfer: "auto" }, visibility: { monsterHp: "hidden" } });
  await preferences({ feedback: { sound: true }, encounterDefaults: { dnd5e: { visibility: { monsterHp: "exact" } } } }).expect(200);
  await preferences({ encounterDefaults: { dnd5e: { automation: { expiry: true } } } }).expect(400);
  expect((await snapshots.getSnapshot(await create()))?.settings).toEqual({
    automation: { ...off, expiry: true, zeroHpTransfer: "auto" }, visibility: { monsterHp: "hidden" },
  });
  expect((await stored()).settings).toEqual(settings);
  await gm.send(change({ immunityWarnings: true }));
  await start();
  const before = await stored();
  expect(await submit(await player(), change(off))).toMatchObject({ success: false });
  expect(await stored()).toEqual(before);
  await gm.send(await reviewed(gm.state.id, "resetEncounter"));
  await start();
  expect((await stored()).settings).toEqual({ ...settings, automation: { ...settings.automation, immunityWarnings: true } });
});

test("a direct failure uses the new loss policy and records the dependency even when the link survives", async () => {
  const { gm, start, stored } = await table();
  await start();
  await gm.send(change({ concentrationLoss: true, concentrationChecks: true }));
  await gm.send({ type: "effect", values: { type: "apply", source: 0, targets: [{ instanceId: 1 }],
    preset: { name: "Ward", concentration: true } } });
  await gm.send(damage(0, 1));
  const [check] = gm.state.effects!.pending;
  await gm.send(change({ concentrationLoss: false }));
  await gm.send({ type: "effect", values: { type: "resolve", resolutions: [
    { pendingId: check.id, revision: check.revision, outcome: "failure" },
  ] } });
  const result = await stored();
  expect(result.effects!.pending).toEqual([]);
  expect(result.entityStates[0].isConcentrating).toBe(true);
  const run = await actionModel.currentRun(result.id, dnd5ePool);
  const actions = await actionModel.listAfter(run!, 0, dnd5ePool);
  const effects = actions.filter(a => a.appliedEvents[0].type === "effectChange");
  expect(effects).toHaveLength(2);
  for (const action of effects) expect(action.readKeys).toContain("settings:automation");
});

test("disabled boundaries pause clocks and recurring saves without losing overrides or already due checks", async () => {
  const { gm, start, stored, turn, submit } = await table();
  await gm.send({ type: "effect", values: { type: "apply", source: 0,
    preset: { name: "Ward", concentration: true, saves: [save, { ...save, boundary: "start" }],
      duration: { kind: "nextTurn", anchor: "target", boundary: "start" } },
    targets: [{ instanceId: 0 }, { instanceId: 1, overrides: { concentration: false, saves: [], duration: { kind: "manual" } } }],
  } });
  await start();
  await gm.send(damage(0, 2));
  const due = () => pendingForTurn(rosterState(gm.state));
  expect(due()).toEqual([]);
  expect((await stored()).effects?.applications[0].recipients).toHaveLength(2);
  const advance = await turn();
  await gm.send(change({ recurringSaves: true, concentrationChecks: true }));
  expect(due()).toMatchObject([{ instanceId: 0, reason: "repeat" }]);
  const before = await stored();
  expect(await submit(gm, advance)).toMatchObject({ success: false });
  expect(await stored()).toEqual(before);
  await gm.send(damage(0, 2));
  await gm.send(change({ recurringSaves: false, concentrationChecks: false, expiry: true }));
  expect(due()).toMatchObject([{ reason: "concentration" }]);
  const [check] = due();
  const { values } = await turn();
  await gm.send({ type: "advanceTurn", values: { ...values, pendingIds: [String(check.id)],
    resolutions: [{ pendingId: check.id, revision: check.revision, outcome: "failure" }] } });
  expect((await stored()).entityStates[0].isConcentrating).toBe(true);
  await gm.send(await turn());
  expect((await stored()).effects?.applications[0].recipients).toMatchObject([{ instanceId: 1, clock: null }]);
  expect(gm.state).toEqual(await stored());
});

test("an immune target stays eligible, implicit causes freeze on application and loss remains independently controllable", async () => {
  const { gm, start, stored, player, submit } = await table();
  await start();
  await gm.send(change({ immunityWarnings: true, zeroHpTransfer: "auto" }));
  await gm.send({ type: "effect", values: { type: "apply", source: 0, targets: [{ instanceId: 1 }],
    preset: { name: "Ward", concentration: true } } });
  const actor = await player();
  const stun: DnD5eEncounterEvent = { type: "effect", values: { type: "apply", source: "manual",
    targets: [{ instanceId: 0 }], preset: { name: "Stun", conditions: [{ name: "stunned" }] } } };
  const version = gm.state.version;
  expect(await submit(actor, stun)).toEqual({ success: true });
  await gm.waitForVersion(version + 1);
  await gm.send(change({ impliedConditions: true }));
  const caster = async () => (await stored()).entityStates[0];
  expect((await caster()).conditions?.map(c => c.name)).toEqual(["stunned"]);
  await gm.send(stun);
  expect((await caster()).conditions?.map(c => c.name)).toEqual(["stunned", "incapacitated"]);
  expect((await caster()).isConcentrating).toBe(true);
  await gm.send(change({ impliedConditions: false, concentrationLoss: true }));
  expect((await caster()).conditions?.map(c => c.name)).toContain("incapacitated");
  await gm.send(damage(0, 12));
  expect(await caster()).toMatchObject({ inGrave: true, isConcentrating: false });
  await actor.waitForVersion(gm.state.version);
  expect(actor.state).toEqual(await stored());
});

test("an End review survives a pending save appearing without settling it or ticking the turn", async () => {
  const { gm, start, stored } = await table();
  await gm.send({ type: "effect", values: { type: "apply", source: 0,
    preset: { name: "Ward", saves: [save] }, targets: [{ instanceId: 0 }] } });
  await start();
  const ending = await reviewed(gm.state.id, "endCombat");
  await gm.send(change({ recurringSaves: true }));
  const before = await stored();
  expect(pendingForTurn(rosterState(before))).toHaveLength(1);
  await gm.send(ending);
  expect(await stored()).toMatchObject({ phase: "ended", currentRound: before.currentRound,
    currentTurn: before.currentTurn, effects: before.effects });
});
