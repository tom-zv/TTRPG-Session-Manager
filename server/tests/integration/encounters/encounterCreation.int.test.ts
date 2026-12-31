import type { RowDataPacket } from "mysql2";
import type { Response } from "supertest";
import { expect, test, vi } from "vitest";
import type { EncounterDuplicateReview } from "shared/DTO/encounterDuplicate.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { scheduleOf, type ReminderPlan } from "shared/domain/encounters/dnd5e/combat/encounterSchedule.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { RosterRequest } from "shared/domain/encounters/dnd5e/combat/rosterRequest.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { initialPcPlayState } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { archiveCampaign } from "src/api/campaigns/campaignModel.js";
import campaignService from "src/api/campaigns/campaignService.js";
import currentEncounterModel from "src/api/campaigns/currentEncounterModel.js";
import snapshots from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { corePool, dnd5ePool, type SqlExecutor, withTransaction } from "src/db.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { damage, encounterRequest } from "../../fixtures/encounters.js";
import { createCompendium } from "../../support/compendium.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { scriptedEncounterClient } from "../../support/scriptedEncounterClient.js";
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

/** Every row of the game schemas, by table. Sign-ins only note when they were last used. */
async function everything() {
  const [tables] = await corePool.execute<RowDataPacket[]>(
    `SELECT TABLE_SCHEMA AS s, TABLE_NAME AS t FROM information_schema.TABLES
     WHERE TABLE_SCHEMA IN ('core', 'dnd5e') AND TABLE_TYPE = 'BASE TABLE' AND TABLE_NAME NOT IN ('users', 'user_sessions') ORDER BY 1, 2`);
  const rows: Record<string, RowDataPacket[]> = {};
  for (const { s, t } of tables) rows[`${s}.${t}`] = (await corePool.query<RowDataPacket[]>(`SELECT * FROM \`${s}\`.\`${t}\``))[0];
  return rows;
}
/** Without the rows of these encounters, and of the ones that were never saved. */
const except = (rows: Awaited<ReturnType<typeof everything>>, ...ids: number[]) =>
  Object.fromEntries(Object.entries(rows).map(([table, list]) =>
    [table, list.filter(row => !ids.includes((table === "core.encounters" ? row.id : row.encounter_id) as number))]));

const act = async (id: number, user: Parameters<Awaited<ReturnType<typeof loadEncounterEngine>>["dispatch"]>[1], ...events: DnD5eEncounterEvent[]) =>
  (await loadEncounterEngine(id)).dispatch(
    encounterRequest(events, { encounterId: id, baseVersion: (await snapshots.getSnapshot(id))!.version }), user);
const start: DnD5eEncounterEvent = { type: "startCombat", values: {} };
const end: DnD5eEncounterEvent = { type: "endCombat", values: {} };
const SECRET = "ZZ-private";

/**
 * "The Ford" has ended: Mira was hit from 20 to 13, one of two guards fell, and two archers still wait in reserve. It has
 * private text in both note stores, a reminder that came up and one linked to the archers. Players see another fight, where Mira is.
 */
async function endedFight() {
  const compendium = await createCompendium();
  const { gm, campaign, send, createEntity } = compendium;
  const mira = (await createEntity("Mira", { role: "pc", hp: 24 })).templateId;
  const guard = (await createEntity("Guard", { hp: 11 })).templateId;
  const archer = (await createEntity("Archer", { hp: 9 })).templateId;
  const setHp = async (hp: number) => {
    const { revisions } = (await send("get", `/entities/${mira}/pc-sheet?campaignId=${campaign.id}`).expect(200)).body as PcSheet;
    await send("post", `/entities/${mira}/pc-sheet/commands?campaignId=${campaign.id}`, { kind: "setHp", hp, expected: revisions }).expect(200);
  };
  const create = async (name: string, more: object = {}) =>
    (await send("post", "/encounters", { campaignId: campaign.id, data: { name, ...more } }).expect(201)).body.insertId as number;
  const roster = async (id: number, ...commands: RosterRequest[]) => {
    const { version } = (await snapshots.getSnapshot(id))!;
    await act(id, gm.user, ...commands.map((command): DnD5eEncounterEvent => ({ type: "roster", values: { expectedVersion: version, command } })));
  };
  await setHp(20);
  const source = await create("The Ford", { description: "At dawn", location: "River", difficulty: "Hard",
    gmNotes: { text: `${SECRET} metadata`, timestamp: "2026-12-21T00:00:00.000Z" } });
  await send("put", `/encounters/library/notes/${source}?campaignId=${campaign.id}`, { revision: 0, text: `${SECRET} notebook` }).expect(200);
  await roster(source, { type: "add", templateId: mira, affiliation: "party" }, { type: "add", templateId: guard, quantity: 2, hp: 30, hidden: true },
    { type: "add", templateId: archer, quantity: 2, inReserve: true, group: { kind: "new", name: "Ambush", rollerIndex: 1 } });
  const { roster: { groups: [{ id: groupId }] } } = rosterState((await snapshots.getSnapshot(source))!);
  const plans: ReminderPlan[] = [
    { text: `${SECRET} horn`, round: 1, repeat: true, count: null, side: "start" },
    { text: `${SECRET} archers`, round: 3, repeat: false, count: 12, side: "end", link: { entry: `group:${groupId}`, name: "Ambush", memberIds: [3, 4] } },
  ];
  for (const [index, plan] of plans.entries()) await act(source, gm.user, { type: "schedule", values: { type: "create", id: index + 1, plan } });
  await act(source, gm.user, start);
  await act(source, gm.user, damage(0, 7), damage(1, 30), { type: "moveToGrave", values: { targetId: 1 } });
  await act(source, gm.user, end);

  const current = await create("The Mill");
  await roster(current, { type: "add", templateId: mira, affiliation: "party" });
  await act(current, gm.user, start, damage(0, 2));

  const url = `/encounters/${source}/duplicate`;
  const review = async () => (await send("get", `${url}?campaignId=${campaign.id}`).expect(200)).body as EncounterDuplicateReview;
  const post = (body: object, token = gm.token) => send("post", url, { campaignId: campaign.id, name: "Copy of The Ford", includeReminders: false, ...body }, token);
  const duplicate = async (body: object = {}) =>
    (await post({ review: (await review()).review, ...body }).expect(201)).body.insertId as number;
  const board = async (id: number) => rosterState((await snapshots.getSnapshot(id))!);
  return { ...compendium, mira, guard, archer, setHp, create, roster, source, current, url, review, post, duplicate, board };
}

test("A duplicate is a fresh setup of the whole lineup, and nothing else in the database moves", async () => {
  const f = await endedFight();
  await campaignService.updateAutomation({ campaignId: f.campaign.id, expectedRevision: 0, automation: { expiry: false }, visibility: { monsterHp: "hidden" } });
  const before = await everything();
  const review = await f.review();
  expect(review).toEqual({
    encounterId: f.source, campaignId: f.campaign.id, name: "The Ford", description: "At dawn", location: "River",
    field: [{ name: "Mira", count: 1 }, { name: "Guard", count: 2 }], reserve: [{ name: "Archer", count: 2 }],
    reminders: [
      { text: `${SECRET} horn`, round: 1, repeat: true, count: null, side: "start" },
      { text: `${SECRET} archers`, round: 3, repeat: false, count: 12, side: "end" },
    ], review: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(JSON.stringify(review)).not.toMatch(/metadata|notebook/);
  expect(await everything()).toEqual(before);

  const id = await f.duplicate({ name: "  Ford again " });
  const after = await everything();
  expect(except(after, id)).toEqual(before);
  const own = Object.entries(after).filter(([table, rows]) => rows.some(row => (table === "core.encounters" ? row.id : row.encounter_id) === id));
  expect(own.map(([table]) => table)).toEqual(["core.encounter_entities", "core.encounters", "dnd5e.encounter_snapshots"]);
  expect(after["core.encounters"].find(row => row.id === id)).toMatchObject(
    { name: "Ford again", description: "At dawn", location: "River", difficulty: null, status: "planned", gm_notes: [], campaign_id: f.campaign.id });
  expect(after["core.encounter_entities"].filter(row => row.encounter_id === id)).toEqual([
    { encounter_id: id, entity_id: f.mira, copies: 1 }, { encounter_id: id, entity_id: f.guard, copies: 2 }, { encounter_id: id, entity_id: f.archer, copies: 2 },
  ]);
  expect((await f.send("get", `/encounters/library/notes/${id}?campaignId=${f.campaign.id}`).expect(200)).body).toEqual({ revision: 0, text: "" });

  const { snapshot } = after["dnd5e.encounter_snapshots"].find(row => row.encounter_id === id)!;
  expect(snapshot).toEqual(JSON.parse(JSON.stringify(await f.board(id))));
  expect(snapshot).toMatchObject({ id, version: 0, phase: "setup", currentRound: 0, currentTurn: 0, turnGeneration: 0,
    settings: { automation: { expiry: false }, visibility: { monsterHp: "hidden" } }, roster: { groups: [{ name: "Ambush", rollerId: 4, memberIds: [3, 4], initiativeEntered: false }] } });
  for (const key of ["schedule", "finalIdentities", "secondaryPcIds"]) expect(snapshot).not.toHaveProperty(key);
  const common = { inGrave: false, tempHp: 0, initiativeEntered: false, conditions: [], isConcentrating: false };
  // Mira's sheet still says 13. The 11 she has in the fight players see stays there. The typed 30 HP of the guards is gone.
  expect(snapshot.entityStates).toMatchObject([
    { ...common, templateId: f.mira, currentHp: 13, maxHp: 24, affiliation: "party", hidden: false, inReserve: false },
    ...[1, 2].map(() => ({ ...common, templateId: f.guard, currentHp: 11, maxHp: 11, hidden: true, inReserve: false, affiliation: "enemy" })),
    ...[3, 4].map(() => ({ ...common, templateId: f.archer, currentHp: 9, inReserve: true })),
  ]);
  // The copy protects its templates as any encounter does.
  await f.send("delete", `/entities/${f.archer}?campaignId=${f.campaign.id}`).expect(409);
});

test("Reminders come along only when asked for, planned afresh and linked to the copies", async () => {
  const f = await endedFight();
  expect(scheduleOf(await f.board(f.source)).due).toHaveLength(1);
  const { schedule, roster } = await f.board(await f.duplicate({ includeReminders: true }));
  expect(schedule).toMatchObject({ nextId: 3, edits: 0, due: [], done: [], reminders: [
    { id: 1, revision: 1, text: `${SECRET} horn`, round: 1, repeat: true },
    { id: 2, revision: 1, text: `${SECRET} archers`, link: { entry: `group:${roster.groups[0].id}`, name: "Ambush", memberIds: [3, 4] } },
  ] });
  expect(schedule!.reminders[0]).not.toHaveProperty("link");
});

test("The copy joins, starts and deploys its reserve in play, and the first fight keeps its result", async () => {
  const f = await endedFight();
  await act(f.current, f.gm.user, end);
  // Mira ended both fights at 11 and has healed since.
  await f.setHp(22);
  const id = await f.duplicate();
  const stored = async () => except(await everything(), id);
  const before = await stored();
  const sockets = await startSocketServer();
  const gm = await scriptedEncounterClient(await sockets.connect("/encounter", f.gm.token), id, "GM");
  expect(gm.state.entityStates[0]).toMatchObject({ currentHp: 22, pcCarryRevision: (await readPcSheetRow(dnd5ePool, f.mira)).carryRevision });
  await gm.send({ type: "roster", values: { expectedVersion: gm.state.version, command: { type: "initiative", instanceId: 0, initiative: 15 } } });
  expect(await stored()).toEqual(before);

  await gm.send(start);
  await gm.send({ type: "roster", values: { expectedVersion: gm.state.version, command: { type: "deploy", memberIds: [3, 4], timing: "normal" } } });
  const board = await f.board(id);
  expect(board).toMatchObject({ phase: "running", currentRound: 1 });
  expect(board.entityStates.map(member => [member.currentHp, member.inReserve])).toEqual([[22, false], [11, false], [11, false], [9, false], [9, false]]);
  expect((await readPcSheetRow(dnd5ePool, f.mira)).binding).toEqual({ encounterId: id, instanceId: 0 });
  const after = await stored();
  const results = (rows: typeof before) => ["core.encounters", "dnd5e.encounter_snapshots", "dnd5e.encounter_action_runs", "dnd5e.encounter_actions", "dnd5e.combat_events",
    "dnd5e.encounter_notes"].map(table => ({ table, rows: rows[table] }));
  expect(results(after)).toEqual(results(before));
});

test("A stale binding is repaired once, with the revision the copy was seeded from", async () => {
  const f = await endedFight();
  await act(f.current, f.gm.user, end);
  // Bound to a fight that is over, with temporary HP a Wizard form had when that fight opened.
  await dnd5ePool.execute("UPDATE dnd5e.pc_sheets SET bound_encounter_id = ?, bound_instance_id = 0, play = ? WHERE entity_id = ?",
    [f.source, JSON.stringify({ ...initialPcPlayState(), tempHp: 5, wizards: [{ classId: "w", openingFormAt: 1 }] }), f.mira]);
  const stale = await readPcSheetRow(dnd5ePool, f.mira);
  const id = await f.duplicate();
  const repaired = await readPcSheetRow(dnd5ePool, f.mira);
  expect(repaired).toMatchObject({ binding: null, carryRevision: stale.carryRevision + 1, play: { tempHp: 0 } });
  expect((await f.board(id)).entityStates[0]).toMatchObject({ tempHp: 0, pcCarryRevision: repaired.carryRevision });
  await f.duplicate();
  expect(await readPcSheetRow(dnd5ePool, f.mira)).toEqual(repaired);
});

test("A party character listed only in another campaign can be copied, and one that left cannot", async () => {
  const f = await endedFight();
  const other = await createCampaign(f.gm.user);
  await corePool.execute("UPDATE core.entities SET availability = 'listed' WHERE id = ?", [f.mira]);
  await corePool.execute("INSERT INTO core.entity_campaigns (entity_id, campaign_id, is_hidden) VALUES (?, ?, 0)", [f.mira, other.id]);
  const gone = await f.review();
  expect(gone).toMatchObject({ blocked: "No longer available in this campaign: Mira.", field: [{ name: "Mira", count: 1 }, { name: "Guard", count: 2 }] });
  expect((await f.post({ review: gone.review }).expect(400)).body.message).toBe(gone.blocked);
  await f.joinParty(f.mira);
  expect((await f.board(await f.duplicate())).entityStates[0]).toMatchObject({ templateId: f.mira, currentHp: 13 });
});

test("A side the GM chose stays a choice in the copy, and a default stays a default, whoever is in the party by then", async () => {
  const f = await endedFight();
  await act(f.current, f.gm.user, end);
  const fought = async (...commands: RosterRequest[]) => {
    const id = await f.create("Turncoat");
    for (const command of commands) await f.roster(id, command);
    await act(id, f.gm.user, start);
    await act(id, f.gm.user, end);
    return id;
  };
  const copied = async (id: number) => {
    const { review } = (await f.send("get", `/encounters/${id}/duplicate?campaignId=${f.campaign.id}`).expect(200)).body as EncounterDuplicateReview;
    const { insertId } = (await f.send("post", `/encounters/${id}/duplicate`,
      { campaignId: f.campaign.id, name: "Copy", review, includeReminders: false }).expect(201)).body as { insertId: number };
    return (await f.board(insertId)).entityStates[0];
  };
  const byDefault = await fought({ type: "add", templateId: f.mira });
  await f.joinParty(f.mira);
  const chosen = await fought({ type: "add", templateId: f.mira }, { type: "edit", instanceId: 0, affiliation: "enemy" });
  expect((await f.board(chosen)).entityStates[0]).toMatchObject({ affiliation: "enemy", affiliationSource: "explicit" });

  const open = await copied(byDefault);
  expect(open.affiliation).toBe("enemy");
  expect(open).not.toHaveProperty("affiliationSource");
  await campaignService.removePartyMember(f.campaign.id, f.mira);
  expect(await copied(chosen)).toMatchObject({ affiliation: "enemy", affiliationSource: "explicit" });
});

test("Every refusal answers with its reason and leaves nothing behind", async () => {
  const f = await endedFight();
  const other = await createCampaign(f.gm.user);
  const { review } = await f.review();
  const before = await everything();
  const boardOf = (id: number) => snapshots.getSnapshot(id);
  await f.send("get", `${f.url}?campaignId=${f.campaign.id}`, undefined, f.player.token).expect(403);
  await f.post({ review }, f.player.token).expect(403);
  await f.send("get", `${f.url}?campaignId=${other.id}`).expect(404);
  await f.post({ review, campaignId: other.id }).expect(404);
  for (const body of [{}, { review: "x" }, { review, name: " " }, { review, name: "🐉".repeat(129) }, { review, includeReminders: undefined }, { review, campaignId: "x" }]) {
    await f.post(body).expect(400);
  }
  expect((await f.post({ review: "0".repeat(64) }).expect(409)).body.message).toBe("The fight changed. Check the lineup again.");
  // Running, in setup, and an old board that only looks finished.
  const setup = await f.create("Prep");
  const old = await f.create("Old");
  await dnd5ePool.execute("UPDATE dnd5e.encounter_snapshots SET snapshot = JSON_REMOVE(snapshot, '$.phase') WHERE encounter_id = ?", [old]);
  const bare = await f.create("Bare");
  await dnd5ePool.execute("DELETE FROM dnd5e.encounter_snapshots WHERE encounter_id = ?", [bare]);
  for (const [id, status] of [[f.current, 409], [setup, 409], [old, 409], [bare, 404], [bare + 1000, 404]] as const) {
    await f.send("get", `/encounters/${id}/duplicate?campaignId=${f.campaign.id}`).expect(status);
    await f.send("post", `/encounters/${id}/duplicate`, { campaignId: f.campaign.id, name: "Copy", review, includeReminders: false }).expect(status);
  }
  expect(except(await everything(), setup, old, bare)).toEqual(before);

  // Boards the expansion would refuse with a plain error. Each is said before the GM tries.
  const stored = (await boardOf(f.source))!;
  const [mira, guard] = stored.entityStates;
  const copies = (entity: typeof guard, count: number) => Array.from({ length: count }, (_, index) => ({ ...entity, instanceId: 10 + index }));
  for (const [entityStates, reason] of [
    [[], /no combatants/], [copies(guard, 101), /101 combatants.*up to 100/], [copies(mira, 2), /more than once: Mira/],
    [[{ ...guard, displayName: "x".repeat(600), displayNameSource: "explicit" }], /cannot be set up again/],
  ] as const) {
    await dnd5ePool.execute("UPDATE dnd5e.encounter_snapshots SET snapshot = ? WHERE encounter_id = ?",
      [JSON.stringify({ ...stored, entityStates, roster: undefined, schedule: undefined }), f.source]);
    const blocked = await f.review();
    expect(blocked.blocked).toMatch(reason);
    expect((await f.post({ review: blocked.review }).expect(400)).body.message).toBe(blocked.blocked);
  }
  // A reminder that lost its reserves holds back the reminders alone.
  await dnd5ePool.execute("UPDATE dnd5e.encounter_snapshots SET snapshot = ? WHERE encounter_id = ?",
    [JSON.stringify({ ...stored, entityStates: stored.entityStates.map(member => ({ ...member, inReserve: false })) }), f.source]);
  const broken = await f.review();
  expect(broken).toMatchObject({ remindersBlocked: expect.stringContaining("Ambush"), reserve: [] });
  expect(broken).not.toHaveProperty("blocked");
  expect((await f.post({ review: broken.review, includeReminders: true }).expect(400)).body.message).toBe(broken.remindersBlocked);
  expect(await f.board(await f.duplicate())).not.toHaveProperty("schedule");
});

test("A review stops counting once the fight, its details or a template changed", async () => {
  const f = await endedFight();
  const refused = async (change: () => PromiseLike<unknown>) => {
    const { review } = await f.review();
    await change();
    await f.post({ review }).expect(409);
  };
  await refused(() => f.send("put", `/encounters/${f.source}`, { data: { location: "Bridge" } }));
  await refused(() => corePool.execute("UPDATE core.entities SET name = 'Sentry' WHERE id = ?", [f.guard]));
  // HP is not part of the review. It is read when the copy is made.
  const { review } = await f.review();
  await act(f.current, f.gm.user, end);
  await f.setHp(6);
  expect((await f.board((await f.post({ review }).expect(201)).body.insertId as number)).entityStates[0].currentHp).toBe(6);
  await refused(() => dnd5ePool.execute("UPDATE dnd5e.entities SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?", [f.archer]));
  expect((await f.review()).blocked).toMatch(/Archer/);
  await refused(() => act(f.source, f.gm.user, { type: "resetEncounter", values: {} }));
});

test.each([
  ["dnd5e.encounter_snapshots", "board"], ["core.encounter_entities", "membership"],
])("A failed write to %s leaves no part of the copy, and one retry makes it", async table => {
  const f = await endedFight();
  const { review } = await f.review();
  const before = await everything();
  const [schema] = table.split(".");
  await corePool.query(`CREATE TRIGGER ${schema}.fail_copy BEFORE INSERT ON ${table}
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Copy failed'`);
  try {
    await f.post({ review }).expect(500);
  } finally {
    await corePool.query(`DROP TRIGGER ${schema}.fail_copy`);
  }
  expect(await everything()).toEqual(before);
  const id = (await f.post({ review }).expect(201)).body.insertId as number;
  expect((await f.board(id)).entityStates).toHaveLength(5);
  expect(except(await everything(), id)).toEqual(before);
});

test("An archive that commits first leaves no copy", async () => {
  const f = await endedFight();
  const { review } = await f.review();
  const [created] = await sendWhileLocked(db => archiveCampaign(f.campaign.id, db), [f.post({ review }), "core", "campaigns"]);
  expect(created.status).toBe(404);
  const [rows] = await corePool.execute("SELECT id FROM core.encounters");
  expect(rows).toHaveLength(2);
});
