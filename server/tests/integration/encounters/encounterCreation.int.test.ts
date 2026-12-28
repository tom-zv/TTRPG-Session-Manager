import type { RowDataPacket } from "mysql2";
import type { Response } from "supertest";
import { expect, test, vi } from "vitest";
import { archiveCampaign } from "src/api/campaigns/campaignModel.js";
import campaignService from "src/api/campaigns/campaignService.js";
import currentEncounterModel from "src/api/campaigns/currentEncounterModel.js";
import { corePool, dnd5ePool, type SqlExecutor, withTransaction } from "src/db.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { startSocketServer } from "../../support/socket.js";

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

async function expectBoards(...ids: number[]) {
  expect((await corePool.execute("SELECT id FROM core.encounters ORDER BY id"))[0])
    .toEqual(ids.map(id => ({ id })));
  expect((await dnd5ePool.execute("SELECT encounter_id FROM dnd5e.encounter_snapshots ORDER BY encounter_id"))[0])
    .toEqual(ids.map(encounter_id => ({ encounter_id })));
}

test("A failed board write leaves no encounter and the GM can retry, open and delete it", async () => {
  const { agent, gm, campaignId, post, create, details, current } = await setup();
  await startSocketServer(); // Deletion broadcasts the change.
  const selected = await create({ name: "Ford" });
  await currentEncounterModel.setCurrentEncounter(corePool, selected);
  const data = { name: "Bridge" };
  await dnd5ePool.query(`CREATE TRIGGER fail_board BEFORE INSERT ON dnd5e.encounter_snapshots
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Board write failed'`);
  try {
    await post(data).expect(500);
  } finally {
    await dnd5ePool.query("DROP TRIGGER dnd5e.fail_board");
  }
  await expectBoards(selected);
  const list = await asToken(agent.get(`${base}/summaries?campaignId=${campaignId}`), gm.token).expect(200);
  expect(list.body.encounters).toMatchObject([{ id: selected }]);
  expect(await current()).toBe(selected);

  const id = await create(data);
  await expectBoards(selected, id);
  expect(await details(id)).toMatchObject({ id, ...data });
  const review = await asToken(agent.get(`${base}/${id}/lifecycle`), gm.token)
    .query({ campaignId, action: "deleteEncounter" }).expect(200);
  await asToken(agent.delete(`${base}/${id}`), gm.token).send({ campaignId, review: review.body.review }).expect(200);
  await expectBoards(selected);
  expect(await current()).toBe(selected);
});

async function waitOnRow(schema: string, table: string) {
  await vi.waitFor(async () => {
    const [waits] = await corePool.execute<RowDataPacket[]>(
      `SELECT 1 FROM performance_schema.data_lock_waits w
       JOIN performance_schema.data_locks l ON l.ENGINE_LOCK_ID = w.REQUESTING_ENGINE_LOCK_ID
       WHERE l.OBJECT_SCHEMA = ? AND l.OBJECT_NAME = ?`, [schema, table],
    );
    expect(waits).not.toHaveLength(0);
  }, { timeout: 3000 });
}

/** Start each request only once the previous one is blocked on its row. */
async function sendWhileLocked(
  hold: (db: SqlExecutor) => Promise<unknown>,
  ...steps: [request: PromiseLike<Response>, schema: string, table: string][]
) {
  const requests: Promise<Response>[] = [];
  try {
    await withTransaction(corePool, async db => {
      await hold(db);
      for (const [request, schema, table] of steps) {
        requests.push(Promise.resolve(request));
        await waitOnRow(schema, table);
      }
    }, "READ COMMITTED");
  } finally {
    // Drain requests after releasing the locks even if a wait timed out.
    await Promise.allSettled(requests);
  }
  return Promise.all(requests);
}

test("An archive that commits after the GM's access check prevents creation", async () => {
  const { campaignId, post } = await setup();
  // The first read still sees an active campaign. The locked read must see the archive.
  const [created] = await sendWhileLocked(
    db => archiveCampaign(campaignId, db),
    [post({ name: "Bridge" }), "core", "campaigns"],
  );
  expect(created.status).toBe(404);
  await expectBoards();
});

test("An archive waits for creation to save the whole board with the locked defaults", async () => {
  const { agent, gm, campaignId, post } = await setup();
  await startSocketServer();
  await campaignService.updateAutomation({ campaignId, expectedRevision: 0, automation: { expiry: false } });
  // Hold the settings row so creation pauses after locking the campaign.
  const [created, archived] = await sendWhileLocked(
    db => db.execute("UPDATE dnd5e.encounter_automation SET automation = ? WHERE campaign_id = ?",
      [JSON.stringify({ expiry: false, monsterHp: "hidden" }), campaignId]),
    [post({ name: "Bridge" }), "dnd5e", "encounter_automation"],
    [asToken(agent.post(`/api/campaigns/${campaignId}/archive`), gm.token), "core", "campaigns"],
  );
  expect(created.status).toBe(201);
  expect(archived.status).toBe(200);
  expect(archived.body.campaign).toMatchObject({ id: campaignId, archived: true });
  const id = created.body.insertId;
  await expectBoards(id);
  const [rows] = await dnd5ePool.execute("SELECT snapshot FROM dnd5e.encounter_snapshots WHERE encounter_id = ?", [id]);
  expect(rows).toMatchObject([{ snapshot: {
    id, phase: "setup", version: 0, settings: { automation: { expiry: false }, visibility: { monsterHp: "hidden" } },
  } }]);
});

test("Invalid names leave the encounters, snapshots and players' selection alone", async () => {
  const { post, create, current } = await setup();
  const selected = await create({ name: "Ford" });
  await currentEncounterModel.setCurrentEncounter(corePool, selected);
  expect(await current()).toBe(selected);

  for (const name of ["x".repeat(129), "🐉".repeat(129), " \t\n", undefined, 42, ["Ford"], {}, "\ud800"]) {
    const response = await post({ name }).expect(400);
    expect(response.body.message).toMatch(/name/i);
  }
  await expectBoards(selected);
  expect(await current()).toBe(selected);
});

test("Only a GM can create an encounter in an available campaign", async () => {
  const { agent, gm, campaignId, post, player } = await setup();
  await post({ name: "Ford" }, player.token).expect(403);
  const missing = await asToken(agent.post(base), gm.token)
    .send({ campaignId: campaignId + 1, data: { name: "Ford" } }).expect(404);
  await campaignService.archiveCampaign(campaignId);
  const archived = await post({ name: "Ford" }).expect(404);
  expect(archived.body).toEqual(missing.body);
  await expectBoards();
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

test("Renaming alone preserves the original difficulty and private GM notes", async () => {
  const { agent, gm, player, campaignId, create, details } = await setup();
  const metadata = {
    difficulty: "Moderate", description: "Ambush", location: "Bridge",
    gmNotes: { text: "Hidden guards", timestamp: "2026-12-21T00:00:00.000Z" },
  };
  const id = await create({ name: "Ford", ...metadata });
  await asToken(agent.get(`${base}/${id}/details?campaignId=${campaignId}`), player.token).expect(403);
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

test("Malformed edits are refused whole and leave the encounter as it was", async () => {
  const { agent, gm, create, details } = await setup();
  const id = await create({
    name: "Ford", description: "Ambush", location: "Bridge", difficulty: "Moderate",
    gmNotes: { text: "Hidden guards", timestamp: "2026-12-21T00:00:00.000Z" },
  });
  const before = await details(id);
  const put = (body: object | undefined, target: number | string = id) =>
    asToken(agent.put(`${base}/${target}`), gm.token).send(body);
  const bodies: (object | undefined)[] = [
    undefined, {}, ...[null, "Crossing", ["Crossing"], {}, { phase: "ended" }, { campaignId: 2, id: 3 }].map(data => ({ data })),
    // A good name beside a bad field is not saved either.
    ...[
      { description: 42 }, { description: null }, { description: "x".repeat(65_536) },
      { location: ["Tower"] }, { location: "🐉".repeat(129) }, { difficulty: { level: "hard" } }, { difficulty: "x".repeat(65) },
      { status: null }, { status: "" }, { status: "ended" }, { status: ["active"] },
      { gmNotes: null }, { gmNotes: "Nobody" }, { gmNotes: [] }, { gmNotes: { text: 42, timestamp: "" } }, { gmNotes: { text: "Nobody" } },
    ].map(field => ({ data: { name: "Crossing", ...field } })),
  ];
  for (const body of bodies) {
    const response = await put(body);
    expect.soft(response.status, JSON.stringify(body)?.slice(0, 80)).toBe(400);
    expect.soft(await details(id)).toEqual(before);
  }
  for (const target of ["0", "-1", "1.5", "ford", `${id}x`]) {
    expect.soft((await put({ data: { name: "Crossing" } }, target)).status, target).toBe(400);
  }
  expect(await details(id)).toEqual(before);
});

test("A rename after another GM deleted the encounter answers not found, unlike saving the same name", async () => {
  const { agent, gm, player, campaignId, create, details, current } = await setup();
  await startSocketServer();
  const selected = await create({ name: "Ford" });
  await currentEncounterModel.setCurrentEncounter(corePool, selected);
  const id = await create({ name: "Bridge" });
  const rename = (name: string, token = gm.token) => asToken(agent.put(`${base}/${id}`), token).send({ data: { name } });
  const before = await details(id);
  await rename("Bridge").expect(200);
  expect(await details(id)).toEqual(before);

  const otherGm = await createGm();
  const review = await asToken(agent.get(`${base}/${id}/lifecycle`), otherGm.token)
    .query({ campaignId, action: "deleteEncounter" }).expect(200);
  await asToken(agent.delete(`${base}/${id}`), otherGm.token).send({ campaignId, review: review.body.review }).expect(200);
  await rename("Crossing").expect(404, { message: "Encounter not found" });
  await rename("Crossing", player.token).expect(403);
  await expectBoards(selected);
  expect(await details(selected)).toMatchObject({ name: "Ford" });
  expect(await current()).toBe(selected);
});
