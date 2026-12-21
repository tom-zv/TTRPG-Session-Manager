import { reviewed } from "../../fixtures/lifecycle.js";
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import type { Socket } from "socket.io-client";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterJoinAck } from "shared/sockets/encounters/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { CampaignSocketEvents } from "shared/sockets/campaigns/types.js";
import encounterService from "src/api/encounters/encounterService.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { emitWithAck, startSocketServer, waitForEvent } from "../../support/socket.js";

type Agent = ReturnType<typeof createHttpAgent>;
type Account = Awaited<ReturnType<typeof createGm>>;

const DRIVE = "https://drive.google.com/drive/folders/1SyntheticAshes?usp=sharing";

async function createEncounter(gm: Account, campaignId: number, name: string): Promise<number> {
  return encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"),
    campaign_id: campaignId,
    name,
    gm_notes: [],
  }, gm.user);
}

async function createEntity(agent: Agent, gm: Account, data: Record<string, unknown>, campaignIds: number[] | null) {
  const scope = campaignIds ? `?campaignId=${campaignIds[0]}` : "";
  const response = await asToken(agent.post(`/api/dnd5e/entities${scope}`), gm.token)
    .send({ data: { hp: 7, ...data }, placement: { campaignIds, hidden: false } })
    .expect(201);
  return (response.body as { entity: DnD5eEntityDetails }).entity;
}

const send = (socket: Socket, encounterId: number, event: DnD5eEncounterEvent) =>
  emitWithAck(socket, "encounter:request", { encounterId, requestId: randomUUID(), requestedEvents: [event] }) as
    Promise<{ success: boolean; error?: string }>;

const join = (socket: Socket, encounterId: number) =>
  emitWithAck(socket, "encounter:join", { encounterId }) as Promise<EncounterJoinAck>;

async function prepareAndStart(gmSocket: Socket, encounterId: number, entity: DnD5eEntityDetails) {
  expect(await join(gmSocket, encounterId)).toMatchObject({ success: true });
  expect(await send(gmSocket, encounterId, {
    type: "addEntity", values: { templateId: entity.templateId, name: entity.name, hp: entity.hp },
  })).toEqual({ success: true });
  expect(await send(gmSocket, encounterId, { type: "startCombat", values: {} })).toEqual({ success: true });
}

const ids = (body: { campaigns: { id: number }[] }) => body.campaigns.map((campaign) => campaign.id);

test("an archived campaign is gone for its players on their next request or join, and restore brings it back intact", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const ann = await createPlayer();
  const ben = await createPlayer();
  const ashes = await createCampaign(gm.user, { name: `Ashes ${randomUUID().slice(0, 6)}`, members: [ann.user] });
  const brine = await createCampaign(gm.user, { name: `Brine ${randomUUID().slice(0, 6)}`, members: [ann.user, ben.user] });
  await asToken(agent.patch(`/api/campaigns/${ashes.id}`), gm.token).send({ driveUrl: DRIVE }).expect(200);

  // Ashes: a party PC, a creature listed only here, one ended fight and a current board.
  const wren = await createEntity(agent, gm, { name: `Wren ${randomUUID().slice(0, 6)}`, role: "pc" }, null);
  await asToken(agent.put(`/api/campaigns/${ashes.id}/party/${wren.templateId}`), gm.token).expect(200);
  const kraken = await createEntity(agent, gm, { name: `Ash wyrm ${randomUUID().slice(0, 6)}`, role: "creature" }, [ashes.id]);
  const ended = await createEncounter(gm, ashes.id, "Ford");
  const current = await createEncounter(gm, ashes.id, "Town square");
  const prepped = await createEncounter(gm, ashes.id, "Later");
  const eel = await createEntity(agent, gm, { name: `Reef eel ${randomUUID().slice(0, 6)}`, role: "creature" }, [brine.id]);
  const inBrine = await createEncounter(gm, brine.id, "Wreck");
  const server = await startSocketServer();
  const gmSocket = await server.connect("/encounter", gm.token);
  const brineGm = await server.connect("/encounter", gm.token);
  const prepSocket = await server.connect("/encounter", gm.token);
  const annSocket = await server.connect("/encounter", ann.token);
  await prepareAndStart(gmSocket, ended, kraken);
  expect(await send(gmSocket, ended, await reviewed(ended, "endCombat"))).toEqual({ success: true });
  await prepareAndStart(gmSocket, current, kraken);
  await prepareAndStart(brineGm, inBrine, eel);
  // A GM board opened before the archive.
  expect(await join(prepSocket, prepped)).toMatchObject({ success: true });
  expect(await send(prepSocket, prepped, {
    type: "addEntity", values: { templateId: kraken.templateId, name: kraken.name, hp: kraken.hp },
  })).toEqual({ success: true });

  expect(await emitWithAck(annSocket, CampaignSocketEvents.WATCH, { campaignId: ashes.id })).toEqual({ success: true });
  expect(await join(annSocket, current)).toMatchObject({ success: true });

  // Archive while Ann is watching: the watcher is told, and the current encounter is cleared.
  const signal = waitForEvent(annSocket, CampaignSocketEvents.CURRENT_ENCOUNTER_CHANGED);
  const archived = await asToken(agent.post(`/api/campaigns/${ashes.id}/archive`), gm.token).expect(200);
  expect(archived.body.campaign).toMatchObject({ id: ashes.id, archived: true, driveUrl: DRIVE });
  expect(await signal).toEqual([{ campaignId: ashes.id }]);
  await asToken(agent.post(`/api/campaigns/${ashes.id}/archive`), gm.token).expect(200);
  await asToken(agent.post(`/api/campaigns/${ashes.id}/archive`), ann.token).expect(403);

  // Ann's next requests and joins find no Ashes; Brine is untouched.
  expect(ids((await asToken(agent.get("/api/campaigns"), ann.token).expect(200)).body)).toEqual([brine.id]);
  for (const path of ["current-encounter", "encounter-history"]) {
    await asToken(agent.get(`/api/campaigns/${ashes.id}/${path}`), ann.token).expect(404);
  }
  await asToken(agent.get(`/api/dnd5e/entities/summary?campaignId=${ashes.id}`), ann.token).expect(404);
  await asToken(agent.get(`/api/dnd5e/items?campaignId=${ashes.id}`), ann.token).expect(404);
  expect(await join(annSocket, current)).toMatchObject({ success: false, error: "Encounter not found" });
  expect(await join(annSocket, ended)).toMatchObject({ success: false, error: "Encounter not found" });
  expect(await emitWithAck(annSocket, CampaignSocketEvents.WATCH, { campaignId: ashes.id })).toMatchObject({ success: false });
  expect((await asToken(agent.get(`/api/campaigns/${brine.id}/current-encounter`), ann.token).expect(200)).body.encounter)
    .toMatchObject({ id: inBrine });
  expect(await join(annSocket, inBrine)).toMatchObject({ success: true });

  // Ben can neither list nor join it.
  expect(ids((await asToken(agent.get("/api/campaigns/joinable"), ben.token).expect(200)).body)).not.toContain(ashes.id);
  await asToken(agent.put(`/api/campaigns/${ashes.id}/membership`), ben.token).expect(404);

  // GMs still list it, read its roster and party, and can only restore it.
  const gmList = (await asToken(agent.get("/api/campaigns"), gm.token).expect(200)).body.campaigns as { id: number; archived: boolean }[];
  expect(gmList.find((campaign) => campaign.id === ashes.id)).toMatchObject({ archived: true, memberCount: 1 });
  expect(gmList.find((campaign) => campaign.id === brine.id)).toMatchObject({ archived: false });
  await asToken(agent.get(`/api/campaigns/${ashes.id}/members`), gm.token).expect(200);
  await asToken(agent.get(`/api/campaigns/${ashes.id}/party`), gm.token).expect(200);
  await asToken(agent.patch(`/api/campaigns/${ashes.id}`), gm.token).send({ name: "Renamed" }).expect(409);
  await asToken(agent.put(`/api/campaigns/${ashes.id}/members/${ben.user.id}`), gm.token).expect(409);
  await asToken(agent.delete(`/api/campaigns/${ashes.id}/members/${ann.user.id}`), gm.token).expect(409);
  await asToken(agent.delete(`/api/campaigns/${ashes.id}/party/${wren.templateId}`), gm.token).expect(409);
  await asToken(agent.post("/api/dnd5e/encounters"), gm.token)
    .send({ campaignId: ashes.id, data: { name: "x", description: "", location: "", difficulty: "", status: "planned" } })
    .expect(404);
  await asToken(agent.get(`/api/campaigns/${ashes.id}/current-encounter`), gm.token).expect(404);

  // A Start on the board opened before the archive selects nothing.
  expect(await send(prepSocket, prepped, { type: "startCombat", values: {} })).toEqual({ success: true });

  // Restore: roster, party, content, history and link are back, and the board waits.
  const restored = await asToken(agent.post(`/api/campaigns/${ashes.id}/restore`), gm.token).expect(200);
  expect(restored.body.campaign).toMatchObject({ id: ashes.id, archived: false, driveUrl: DRIVE, memberCount: 1 });
  expect(ids((await asToken(agent.get("/api/campaigns"), ann.token).expect(200)).body)).toEqual([ashes.id, brine.id]);
  expect((await asToken(agent.get(`/api/campaigns/${ashes.id}/current-encounter`), ann.token).expect(200)).body.encounter).toBeNull();
  const history = (await asToken(agent.get(`/api/campaigns/${ashes.id}/encounter-history`), ann.token).expect(200)).body.encounters;
  expect(history.map((encounter: { id: number }) => encounter.id)).toEqual([ended]);
  const members = (await asToken(agent.get(`/api/campaigns/${ashes.id}/members`), gm.token).expect(200)).body.members;
  expect(members.map((member: { userId: number }) => member.userId)).toEqual([ann.user.id]);
  const party = (await asToken(agent.get(`/api/campaigns/${ashes.id}/party`), gm.token).expect(200)).body.party;
  expect(party.map((member: { entityId: number }) => member.entityId)).toEqual([wren.templateId]);
  const browse = (await asToken(agent.get(`/api/dnd5e/entities/summary?campaignId=${ashes.id}`), ann.token).expect(200)).body;
  expect(JSON.stringify(browse)).toContain(kraken.name);
  expect(await join(annSocket, ended)).toMatchObject({ success: true });
  expect(await join(annSocket, current)).toMatchObject({ success: false, error: "Encounter not found" });
});

test("the GM sets, changes and clears a campaign's Drive folder link, and players see only their own campaigns' links", async () => {
  const agent = createHttpAgent();
  const gm = await createGm();
  const ann = await createPlayer();
  const ben = await createPlayer();
  const created = await asToken(agent.post("/api/campaigns"), gm.token)
    .send({ name: `Cinders ${randomUUID().slice(0, 6)}`, driveUrl: DRIVE })
    .expect(201);
  const cinders = created.body.campaign.id as number;
  expect(created.body.campaign).toMatchObject({ driveUrl: DRIVE, archived: false });
  const other = await createCampaign(gm.user, { members: [ben.user] });
  await asToken(agent.put(`/api/campaigns/${cinders}/membership`), ann.token).expect(200);

  const annLink = async () => ((await asToken(agent.get("/api/campaigns"), ann.token).expect(200)).body
    .campaigns as { id: number; driveUrl: string | null }[]).find((campaign) => campaign.id === cinders)?.driveUrl;
  expect(await annLink()).toBe(DRIVE);

  // Refused links leave the setting as it was.
  for (const driveUrl of [
    "http://drive.google.com/drive/folders/1Abc",
    "https://drive.google.com.evil.test/drive/folders/1Abc",
    "https://drive.google.com/file/d/1Abc/view",
    "javascript:alert(1)",
    42,
  ]) {
    await asToken(agent.patch(`/api/campaigns/${cinders}`), gm.token).send({ driveUrl }).expect(400);
  }
  await asToken(agent.patch(`/api/campaigns/${cinders}`), ann.token).send({ driveUrl: null }).expect(403);
  expect(await annLink()).toBe(DRIVE);

  // Parameters are kept as entered.
  const changed = "https://drive.google.com/drive/u/1/folders/1Changed?resourcekey=0-abc&usp=drive_link";
  await asToken(agent.patch(`/api/campaigns/${cinders}`), gm.token).send({ driveUrl: changed }).expect(200);
  expect(await annLink()).toBe(changed);

  // Ben is not in Cinders: neither his list nor the campaigns he can join carry its link.
  const benList = JSON.stringify((await asToken(agent.get("/api/campaigns"), ben.token).expect(200)).body);
  expect(benList).not.toContain("1Changed");
  expect(benList).toContain(`"id":${other.id}`);
  const joinable = (await asToken(agent.get("/api/campaigns/joinable"), ben.token).expect(200)).body.campaigns as { id: number; driveUrl: string | null }[];
  expect(joinable.find((campaign) => campaign.id === cinders)).toMatchObject({ driveUrl: null });

  const cleared = await asToken(agent.patch(`/api/campaigns/${cinders}`), gm.token).send({ driveUrl: "" }).expect(200);
  expect(cleared.body.campaign.driveUrl).toBeNull();
  expect(await annLink()).toBeNull();
});
