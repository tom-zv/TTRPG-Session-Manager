import { expect, test } from "vitest";
import type { CampaignAutomationDTO, UpdateCampaignAutomationDTO } from "shared/DTO/campaigns/types.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { getAutomation, saveAutomation } from "src/api/campaigns/campaignModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import userModel from "src/api/users/userModel.js";
import { corePool } from "src/db.js";
import { addEntity, damage } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
import { startSocketServer } from "../../support/socket.js";

const preferences = "/api/users/me/preferences";
const path = (id: number) => `/api/campaigns/${id}/automation`;
const defaults = { dnd5e: { automation: { zeroHpTransfer: "auto" }, visibility: { monsterHp: "hidden" } } };
const initial = (campaignId: number): CampaignAutomationDTO => ({
  campaignId, revision: 0, automation: {
    expiry: true, recurringSaves: true, concentrationChecks: true, concentrationLoss: true,
    impliedConditions: true, immunityWarnings: true, zeroHpTransfer: "manual",
  },
  visibility: { monsterHp: "status" },
});

test("only the signed-in player's feedback changes, and a mixed GM patch is refused in full", async () => {
  const http = createHttpAgent();
  const player = await createPlayer();
  const gm = await createGm();
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const edit = { feedback: { vibration: true } };
  await http.patch(preferences).send(edit).expect(401);
  await asToken(http.get(preferences), player.token).expect(200, { preferences: {} });
  await asToken(http.patch(preferences), gm.token).send({ encounterDefaults: defaults }).expect(200);
  // A former GM may still have personal defaults and unrelated JSON.
  const legacy = { encounterDefaults: defaults, audio: { volume: 0.25 }, feedback: { future: [1], sound: true } };
  await corePool.execute("UPDATE core.users SET preferences = ? WHERE id = ?", [JSON.stringify(legacy), player.user.id]);
  const saved = await asToken(http.patch(preferences), player.token).send(edit).expect(200);
  const feedback = { ...legacy.feedback, vibration: true };
  expect(saved.body).toEqual({ preferences: { audio: legacy.audio, feedback } });
  const forbidden = { feedback: { sound: false }, encounterDefaults: { dnd5e: { visibility: { monsterHp: "exact" } } } };
  await asToken(http.patch(preferences), player.token).send(forbidden).expect(403);
  await asToken(http.patch(preferences), player.token).send({ encounterDefaults: {} }).expect(403);
  await asToken(http.patch(preferences), player.token).send({ userId: gm.user.id, feedback: { sound: false } }).expect(400);
  await asToken(http.get(preferences), player.token).expect(200, saved.body);
  expect(await userModel.getPreferences(player.user.id)).toEqual({ ...legacy, feedback });
  await asToken(http.get(preferences), gm.token).expect(200, { preferences: { encounterDefaults: defaults } });
  await asToken(http.get(path(campaign.id)), gm.token).expect(200, initial(campaign.id));
});

test("concurrent feedback and GM writes merge only the submitted leaves", async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  const patch = (body: object) => asToken(http.patch(preferences), gm.token).send(body).expect(200);
  await patch({ encounterDefaults: defaults, feedback: { sound: true } });
  await Promise.all([
    patch({ feedback: { vibration: true } }),
    patch({ feedback: { sound: false, keepAwake: true } }),
    patch({ encounterDefaults: { dnd5e: { automation: { zeroHpTransfer: "manual" } } } }),
  ]);
  const saved = await asToken(http.get(preferences), gm.token).expect(200);
  expect(saved.body).toEqual({ preferences: {
    feedback: { sound: false, vibration: true, keepAwake: true },
    encounterDefaults: { dnd5e: { ...defaults.dnd5e, automation: { zeroHpTransfer: "manual" } } },
  } });
});

test("campaign defaults require a GM, an active campaign and a valid patch bound to the opening campaign", async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const { id } = await createCampaign(gm.user, { members: [player.user] });
  const other = await createCampaign(gm.user);
  const edit = { campaignId: id, expectedRevision: 0, automation: { expiry: false } };
  await http.get(path(id)).expect(401);
  await asToken(http.get(path(id)), player.token).expect(403);
  await asToken(http.patch(path(id)), player.token).send(edit).expect(403);
  await asToken(http.patch(path(other.id)), gm.token).send(edit).expect(400);
  for (const invalid of [{ expectedRevision: -1 }, { expectedRevision: "0" }, { expectedRevision: 1.5 },
    { campaignId: undefined }, { feedback: {} }, { automation: {} }, { automation: { expiry: 0 } },
    { automation: { zeroHpTransfer: true } }, { automation: { monsterHp: "exact" } },
    { visibility: { monsterHp: "full" } }, { visibility: { zeroHpTransfer: "auto" } }, { revision: 1 }]) {
    await asToken(http.patch(path(id)), gm.token).send({ ...edit, ...invalid }).expect(400);
  }
  await asToken(http.get(path(other.id)), gm.token).expect(200, initial(other.id));
  await startSocketServer(); // Archive broadcasts a selection change.
  await asToken(http.post(`/api/campaigns/${id}/archive`), gm.token).expect(200);
  await asToken(http.get(path(id)), gm.token).expect(404);
  await asToken(http.patch(path(id)), gm.token).send(edit).expect(409);
  await asToken(http.post(`/api/campaigns/${id}/restore`), gm.token).expect(200);
  const restored = await asToken(http.get(path(id)), gm.token).expect(200);
  expect(restored.body).toEqual(initial(id));
});

test("one GM wins the first save, a stale edit cannot overwrite it, and the next revision preserves siblings", async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  const other = await createGm();
  const { id } = await createCampaign(gm.user);
  const patch = (token: string, expectedRevision: number, automation: UpdateCampaignAutomationDTO["automation"]) =>
    asToken(http.patch(path(id)), token).send({ campaignId: id, expectedRevision, automation });
  const edits = [{ recurringSaves: false }, { impliedConditions: false }];
  const race = await Promise.all([patch(gm.token, 0, edits[0]), patch(other.token, 0, edits[1])]);
  expect(race.map(r => r.status).sort()).toEqual([200, 409]);
  const winner = race.findIndex(r => r.status === 200);
  const first = { ...initial(id).automation, ...edits[winner] };
  expect(race[winner].body).toEqual({ ...initial(id), revision: 1, automation: first });
  await asToken(http.get(path(id)), other.token).expect(200, race[winner].body);
  const saved = await patch(other.token, 1, { immunityWarnings: false, concentrationLoss: false }).expect(200);
  expect(saved.body).toEqual({ ...initial(id), revision: 2, automation: { ...first, immunityWarnings: false, concentrationLoss: false } });
  await patch(gm.token, 1, { expiry: false }).expect(409);
  await asToken(http.get(path(id)), gm.token).expect(200, saved.body);
});

test("sparse and full campaign saves preserve legacy rules and unknown stored fields across revisions", async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  const { id } = await createCampaign(gm.user);
  const stored = { expiry: false, recurringSaves: true, concentrationChecks: false, concentrationLoss: true,
    impliedConditions: false, immunityWarnings: true, future: { enabled: false } };
  await saveAutomation(corePool, id, 3, stored);
  const automation = { ...initial(id).automation, expiry: false, concentrationChecks: false, impliedConditions: false };
  await asToken(http.get(path(id)), gm.token).expect(200, { ...initial(id), revision: 3, automation });
  const patch = (expectedRevision: number, settings: object) => asToken(http.patch(path(id)), gm.token)
    .send({ campaignId: id, expectedRevision, ...settings });
  const visibility = { monsterHp: "hidden" };
  await patch(3, { visibility }).expect(200, { campaignId: id, revision: 4, automation, visibility });
  await patch(3, { visibility: { monsterHp: "exact" } }).expect(409);
  const rules = { automation: { ...automation, zeroHpTransfer: "auto" }, visibility };
  await patch(4, { automation: { zeroHpTransfer: "auto" } }).expect(200, { campaignId: id, revision: 5, ...rules });
  await patch(5, rules).expect(200, { campaignId: id, revision: 6, ...rules });
  const latest = { ...rules.automation, recurringSaves: false };
  await patch(6, { automation: { recurringSaves: false } }).expect(200);
  await asToken(http.get(path(id)), gm.token).expect(200, { campaignId: id, revision: 7, automation: latest, visibility });
  expect((await getAutomation(corePool, id))?.automation).toEqual({ ...stored, ...latest, ...visibility });
});

test("changing campaign automation keeps an existing hit and replays its original concentration check on redo", async () => {
  const http = createHttpAgent();
  const gm = await createGm();
  const campaign = await createCampaign(gm.user);
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaign.id, name: "Keep", gm_notes: [],
  }, gm.user);
  const created = await asToken(http.post("/api/dnd5e/entities"), gm.token)
    .send({ data: { name: "Mage", role: "creature", hp: 10 }, placement: { campaignIds: null, hidden: false } }).expect(201);
  const template = (created.body as { entity: DnD5eEntityDetails }).entity.templateId;
  const server = await startSocketServer();
  const join = async () => scriptedEncounterClient(await server.connect("/encounter", gm.token), id, "Keep");
  const board = await join();
  await board.send([addEntity(template), addEntity(template)]);
  await board.send({ type: "startCombat", values: {} });
  await board.send({ type: "effect", values: {
    type: "apply", source: 0, targets: [{ instanceId: 1 }], preset: { name: "Ward", concentration: true },
  } });
  await board.send(damage(0, 3));
  const hit = board.state;
  expect(hit.effects?.pending).toHaveLength(1);
  const history = async () => (await asToken(http.get(`/api/dnd5e/encounters/${id}/history`), gm.token).expect(200)).body as EncounterHistory;
  const before = await history();
  const saved = await asToken(http.patch(path(campaign.id)), gm.token)
    .send({ campaignId: campaign.id, expectedRevision: 0, automation: { concentrationChecks: false } }).expect(200);
  await asToken(http.get(path(campaign.id)), gm.token).expect(200, saved.body);
  expect(await history()).toEqual(before);
  expect(await snapshots.getSnapshot(id)).toEqual(hit);
  const fresh = await join();
  expect(fresh.state).toEqual(hit);
  async function correct(kind: "undo" | "redo") {
    const correction = (await history()).entries.find(entry => entry.version === hit.version)?.correction;
    if (!correction?.ok) throw new Error(`Unavailable ${kind}`);
    expect(correction.preview.kind).toBe(kind);
    await fresh.send({ type: "history", values: correction.preview });
  }
  await correct("undo");
  expect(fresh.state.effects?.pending).toEqual([]);
  await correct("redo");
  expect(fresh.state.effects).toEqual(hit.effects);
  expect(await snapshots.getSnapshot(id)).toEqual(fresh.state);
});
