import { expect, test } from "vitest";
import type { EncounterPrep } from "shared/DTO/encounterPrep.js";
import type { PcClassId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { classRecords } from "shared/domain/encounters/dnd5e/testSupport.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const path = "/api/dnd5e/encounters/prep";

async function setup() {
  const http = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const here = await createCampaign(gm.user, { members: [player.user] });
  const other = await createCampaign(gm.user);
  const get = (campaignId = here.id, token = gm.token) => asToken(http.get(`${path}?campaignId=${campaignId}`), token);
  const read = async (campaignId = here.id) => (await get(campaignId).expect(200)).body as EncounterPrep;
  const create = async (name: string, campaignId: number, role: "pc" | "npc") => {
    const response = await asToken(http.post(`/api/dnd5e/entities?campaignId=${campaignId}`), gm.token)
      .send({ data: { name, role, hp: 10 }, placement: { campaignIds: [campaignId], hidden: true } }).expect(201);
    return (response.body as { entity: DnD5eEntityDetails }).entity.templateId;
  };
  return { http, gm, player, here, other, get, read, create };
}

test("Prep includes global imports and hidden local templates, excluding deleted and other campaigns' templates", async () => {
  const { http, gm, here, other, read, create } = await setup();
  const imported = await import5eToolsEntities([{
    name: "Marsh Scout", source: "MM", size: ["S"], type: "humanoid", cr: "1/4", dex: 15, hp: { average: 9, formula: "2d6 + 2" },
  }], {});
  const id = imported.results[0].entityId;
  expect(id).toBeDefined();
  const local = await create("Guide", here.id, "npc");
  const foreign = await create("Stranger", other.id, "npc");
  const prep = await read();
  expect(prep.campaignId).toBe(here.id);
  expect(prep.templates.map(row => row.templateId)).toEqual([local, id]);
  expect(prep.templates[1]).toMatchObject({
    role: "creature", cr: "1/4", dexterity: 15, hp: 9, hpFormula: "2d6 + 2", source: "MM", partyMember: false,
    creatureType: "humanoid", size: "small", featuredNpc: false, imported: true, locallyEdited: false,
  });
  expect(prep.templates[0]).toMatchObject({ featuredNpc: false, imported: false });
  await asToken(http.put(`/api/dnd5e/entities/${local}?campaignId=${here.id}`), gm.token)
    .send({ data: { settings: { compendium: { featured: true } } } }).expect(200);
  expect((await read()).templates[0]).toMatchObject({ templateId: local, featuredNpc: true });
  expect((await read(other.id)).templates.map(row => row.templateId)).toEqual([id, foreign]);
  await asToken(http.delete(`/api/dnd5e/entities/${local}?campaignId=${here.id}`), gm.token).expect(200);
  expect((await read()).templates.map(row => row.templateId)).toEqual([id]);
});

test("Only the GM sees earned levels, and enrollment elsewhere never widens sheet access", async () => {
  const { http, gm, player, here, other, get, read, create } = await setup();
  const id = await create("Arin", here.id, "pc");
  const party = (campaignId: number) => `/api/campaigns/${campaignId}/party/${id}`;
  await asToken(http.put(party(here.id)), gm.token).expect(200);
  expect((await read()).templates).toMatchObject([{ templateId: id, partyMember: true, pcLevel: null }]);
  const sheetUrl = `/api/dnd5e/entities/${id}/pc-sheet`;
  const query = `?campaignId=${here.id}`;
  const sheet = (await asToken(http.get(sheetUrl + query), gm.token).expect(200)).body as PcSheet;
  const classes = [
    { id: "wiz" as PcClassId, origin: { name: "Wizard" }, level: 2, hitDie: 6 },
    { id: "rog" as PcClassId, origin: { name: "Rogue" }, level: 1, hitDie: 8 },
  ];
  await asToken(http.put(sheetUrl + "/build" + query), gm.token).send({
    expectedRevision: sheet.revisions.build,
    build: { ...sheet.build, startingClassId: classes[0].id, classes, levels: classRecords(...classes) },
  }).expect(200);
  await asToken(http.post("/api/dnd5e/party-levels" + query), gm.token)
    .send({ grants: [{ entityId: id, toLevel: 5 }] }).expect(200);
  const prep = await read();
  expect(prep.templates).toMatchObject([{ templateId: id, role: "pc", partyMember: true, pcLevel: 3 }]);
  expect(prep.templates[0]).not.toHaveProperty("build");
  expect(prep.templates[0]).not.toHaveProperty("play");
  await get(here.id, player.token).expect(403);
  expect(await read()).toEqual(prep);

  expect((await read(other.id)).templates).toEqual([]);
  await asToken(http.put(party(other.id)), gm.token).expect(200);
  expect((await read(other.id)).templates).toMatchObject([{ templateId: id, partyMember: true, pcLevel: null }]);
  await asToken(http.delete(party(other.id)), gm.token).expect(204);
  expect((await read(other.id)).templates).toEqual([]);
  await asToken(http.put(`/api/dnd5e/entities/${id}${query}`), gm.token).send({ data: { role: "npc" } }).expect(200);
  expect((await read()).templates).toMatchObject([{ templateId: id, role: "npc", partyMember: false, pcLevel: null }]);
});

test("Prep requires a session and an explicit active campaign", async () => {
  const { http, gm, here, get } = await setup();
  await http.get(`${path}?campaignId=${here.id}`).expect(401);
  await asToken(http.get(path), gm.token).expect(400);
  const missing = await get(here.id + 100_000).expect(404);
  await campaignService.archiveCampaign(here.id);
  const archived = await get().expect(404);
  expect(archived.body).toEqual(missing.body);
});

test("GM prep shows both roles in order and only accepts changes in the template's campaign", async () => {
  const { http, gm, here, other, read, create } = await setup();
  const id = await create("Guide", here.id, "npc");
  const update = (campaign: number) => asToken(http.patch(`/api/dnd5e/entities/${id}/catalog?campaignId=${campaign}`), gm.token)
    .send({ expectedRevision: 0, icon: { kind: "manual", value: "GiChest" }, roles: { kind: "manual", value: [
      { role: "Ambusher", evidence: "Surprise" }, { role: "Controller", evidence: "Adhesive" },
    ] } });
  await update(other.id).expect(404);
  await update(here.id).expect(200);
  expect((await read()).templates).toMatchObject([{ role: "npc", iconKey: "GiChest", tacticalRoles: ["Ambusher", "Controller"] }]);
});
