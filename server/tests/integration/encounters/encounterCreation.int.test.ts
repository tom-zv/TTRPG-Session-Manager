import { expect, test } from "vitest";
import campaignService from "src/api/campaigns/campaignService.js";
import currentEncounterModel from "src/api/campaigns/currentEncounterModel.js";
import { corePool, dnd5ePool } from "src/db.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

const base = "/api/dnd5e/encounters";

async function setup() {
  const agent = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const { id: campaignId } = await createCampaign(gm.user, { members: [player.user] });
  const post = (data: unknown, token = gm.token) =>
    asToken(agent.post(base), token).send({ campaignId, data });
  const create = async (data: unknown): Promise<number> => (await post(data).expect(201)).body.insertId;
  const details = async (id: number) =>
    (await asToken(agent.get(`${base}/${id}/details?campaignId=${campaignId}`), gm.token).expect(200)).body.encounterDetails;
  const current = async () =>
    (await asToken(agent.get(`/api/campaigns/${campaignId}/current-encounter`), player.token).expect(200)).body.encounter.id;
  return { agent, gm, player, campaignId, post, create, details, current };
}

test("Invalid names leave the encounters, snapshots and players' selection alone", async () => {
  const { post, create, current } = await setup();
  const selected = await create({ name: "Ford" });
  await currentEncounterModel.setCurrentEncounter(corePool, selected);
  expect(await current()).toBe(selected);

  for (const name of ["x".repeat(129), "🐉".repeat(129), " \t\n", undefined, 42, ["Ford"], {}, "\ud800"]) {
    const response = await post({ name }).expect(400);
    expect(response.body.message).toMatch(/name/i);
  }
  expect((await corePool.execute("SELECT id FROM core.encounters"))[0]).toEqual([{ id: selected }]);
  expect((await dnd5ePool.execute("SELECT encounter_id FROM dnd5e.encounter_snapshots"))[0])
    .toEqual([{ encounter_id: selected }]);
  expect(await current()).toBe(selected);
});

test("Only a GM can create an encounter in an available campaign", async () => {
  const { campaignId, post, player } = await setup();
  await post({ name: "Ford" }, player.token).expect(403);
  await campaignService.archiveCampaign(campaignId);
  await post({ name: "Ford" }).expect(404);
  expect((await corePool.execute("SELECT id FROM core.encounters"))[0]).toEqual([]);
  expect((await dnd5ePool.execute("SELECT encounter_id FROM dnd5e.encounter_snapshots"))[0]).toEqual([]);
});

test("Ordinary and Library creation accept 128 characters after trimming without a difficulty", async () => {
  const { create, details, campaignId, current } = await setup();
  const selected = await create({ name: "Ford" });
  await currentEncounterModel.setCurrentEncounter(corePool, selected);
  for (const name of ["A".repeat(128), "🐉".repeat(128)]) {
    const id = await create({
      name: `  ${name} \t`, system: "dnd5e", status: "planned", description: "", location: "",
      gmNotes: { text: "", timestamp: new Date().toISOString() },
    });
    expect(await details(id)).toMatchObject({ id, campaignId, name, difficulty: "", status: "planned" });
    expect(await current()).toBe(selected);
  }
});

test("Renaming alone preserves the original difficulty and metadata", async () => {
  const { agent, gm, player, create, details } = await setup();
  const metadata = {
    difficulty: "Moderate", description: "Ambush", location: "Bridge",
    gmNotes: { text: "Hidden guards", timestamp: "2026-12-21T00:00:00.000Z" },
  };
  const id = await create({ name: "Ford", ...metadata });
  await asToken(agent.put(`${base}/${id}`), player.token).send({ data: { name: "Crossing" } }).expect(403);
  expect(await details(id)).toMatchObject({ name: "Ford", ...metadata });
  await asToken(agent.put(`${base}/${id}`), gm.token).send({ data: { name: "Crossing" } }).expect(200);
  expect(await details(id)).toMatchObject({ name: "Crossing", ...metadata });
});

test.each([
  { reason: "blank", name: " \t\n" },
  { reason: "overlong", name: "🐉".repeat(129) },
  { reason: "malformed", name: "\ud800" },
  { reason: "null", name: null },
  { reason: "numeric", name: 42 },
  { reason: "array", name: ["Ford"] },
])("Invalid rename ($reason) rejects the entire edit", async ({ name }) => {
  const { agent, gm, create, details } = await setup();
  const id = await create({ name: "Ford", location: "Bridge" });
  const before = await details(id);
  const response = await asToken(agent.put(`${base}/${id}`), gm.token).send({ data: { name, location: "Tower" } });
  expect.soft(response.status).toBe(400);
  expect(await details(id)).toEqual(before);
});

test("A trimmed 128-character rename survives a later location-only edit", async () => {
  const { agent, gm, create, details } = await setup();
  const id = await create({ name: "Ford", location: "Bridge" });
  const name = "🐉".repeat(128);
  await asToken(agent.put(`${base}/${id}`), gm.token).send({ data: { name: `  ${name} \t` } }).expect(200);
  expect(await details(id)).toMatchObject({ name, location: "Bridge" });
  await asToken(agent.put(`${base}/${id}`), gm.token).send({ data: { location: "Tower" } }).expect(200);
  expect(await details(id)).toMatchObject({ name, location: "Tower" });
});
