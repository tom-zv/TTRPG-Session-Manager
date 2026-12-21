import { confirmation } from "../../fixtures/lifecycle.js";
import { afterEach, expect, test, vi } from "vitest";
import type { DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import currentEncounterModel from "src/api/campaigns/currentEncounterModel.js";
import encounterService from "src/api/encounters/encounterService.js";
import { corePool, dnd5ePool } from "src/db.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { addEntity, encounterRequest } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";
import { startSocketServer } from "../../support/socket.js";

afterEach(() => vi.restoreAllMocks());

const start: DnD5eEncounterEvent = { type: "startCombat", values: {} };
const end: DnD5eEncounterEvent = { type: "endCombat", values: {} };
const reset: DnD5eEncounterEvent = { type: "resetEncounter", values: {} };

async function setup() {
  const agent = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const { id: campaignId } = await createCampaign(gm.user, { members: [player.user] });
  const base = "/api/dnd5e/encounters";
  const summaries = `${base}/summaries?campaignId=${campaignId}`;
  const current = (token = gm.token) => asToken(agent.get(`/api/campaigns/${campaignId}/current-encounter`), token);
  const list = async () => (await asToken(agent.get(summaries), gm.token).expect(200)).body.encounters as DnD5eEncounterSummary[];
  const prep = async (name: string) => encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaignId, name,
    gm_notes: [{ text: "Hidden guards", timestamp: "" }],
  }, gm.user);

  async function act(encounterId: number, ...events: DnD5eEncounterEvent[]) {
    const engine = await loadEncounterEngine(encounterId);
    await engine.dispatch(encounterRequest(events, { encounterId }), gm.user);
  }
  async function addGuards(encounterId: number) {
    const { entity } = (await asToken(agent.post("/api/dnd5e/entities"), gm.token)
      .send({ data: { name: `Guard ${encounterId}`, role: "creature", hp: 10 }, placement: { campaignIds: null, hidden: false } })
      .expect(201)).body as { entity: DnD5eEntityDetails };
    await act(encounterId, addEntity(entity.templateId), addEntity(entity.templateId));
  }
  return { agent, gm, player, campaignId, base, summaries, current, list, prep, act, addGuards };
}

test("Two running fights can trade selection while the GM stays in prep, then End keeps it and Reset clears it", async () => {
  const { agent, gm, player, campaignId, base, summaries, current, list, prep, act, addGuards } = await setup();
  const ford = await prep("Ford");
  const mine = await prep("Mine");
  const bridge = await prep("Bridge");
  // Force creation order to differ from ID order, and two creation times to tie.
  await corePool.execute("UPDATE core.encounters SET created_at = IF(id = ?, '2026-01-02', '2026-01-01') WHERE campaign_id = ?",
    [ford, campaignId]);
  const open = () => asToken(agent.get(`${base}/${bridge}/details?campaignId=${campaignId}`), gm.token).expect(200);
  const before = (await open()).body;
  await addGuards(ford);
  await addGuards(mine);
  await act(ford, start);
  await act(mine, start);
  const running = await list();
  expect(running).toMatchObject([
    { id: ford, phase: "running", entityCount: 2 },
    { id: bridge, phase: "setup", entityCount: 0 },
    { id: mine, phase: "running", entityCount: 2 },
  ]);
  expect((await current().expect(200)).body.encounter.id).toBe(mine);
  await asToken(agent.get(summaries), player.token).expect(403);

  await act(ford, reset, start);
  expect(await list()).toEqual(running);
  expect((await current().expect(200)).body.encounter.id).toBe(ford);
  await act(ford, end);
  await asToken(agent.put(`${base}/${ford}`), gm.token).send({ data: { status: "planned" } }).expect(200);
  expect((await list())[0]).toMatchObject({ id: ford, phase: "ended", status: "planned" });
  const selected = (await current(player.token).expect(200)).body.encounter;
  expect(selected).toMatchObject({ id: ford, campaignId });
  expect(selected).not.toHaveProperty("gmNotes");
  expect((await current().expect(200)).body.encounter).toEqual(selected);

  await act(ford, reset);
  await current().expect(200, { encounter: null });
  expect((await list()).map(row => row.phase)).toEqual(["setup", "setup", "running"]);
  expect((await open()).body).toEqual(before);
});

test("Missing snapshots and unrecognized phases keep their rows with an explicit unknown phase", async () => {
  const { prep, list } = await setup();
  const missing = await prep("Missing");
  const invalid = await prep("Invalid");
  await dnd5ePool.execute("DELETE FROM dnd5e.encounter_snapshots WHERE encounter_id = ?", [missing]);
  await dnd5ePool.execute("UPDATE dnd5e.encounter_snapshots SET snapshot = JSON_SET(snapshot, '$.phase', 'active') WHERE encounter_id = ?", [invalid]);
  expect(await list()).toMatchObject([
    { id: invalid, phase: null, entityCount: 0 },
    { id: missing, phase: null, entityCount: 0 },
  ]);
});

/** Change committed data between the HTTP read's selection and details queries. */
function duringRead(change: () => Promise<unknown>) {
  const read = currentEncounterModel.getCurrentEncounterId;
  vi.spyOn(currentEncounterModel, "getCurrentEncounterId").mockImplementationOnce(async (...args) => {
    const id = await read(...args);
    await change();
    return id;
  });
}

test("Replacing and deleting the selected fight during a read never reports waiting, and lost membership refuses the read", async () => {
  const { agent, campaignId, gm, player, prep, act, addGuards, current, list } = await setup();
  const old = await prep("Old");
  const next = await prep("New");
  await addGuards(old);
  await addGuards(next);
  await act(old, start);
  duringRead(async () => {
    await act(next, start);
    await encounterService.deleteEncounter(old, await confirmation(old, "deleteEncounter"));
  });
  expect((await current().expect(200)).body.encounter).toMatchObject({ id: old, name: "Old" });
  expect(await list()).toMatchObject([{ id: next, phase: "running" }]);
  expect((await current(player.token).expect(200)).body.encounter.id).toBe(next);

  await startSocketServer();
  duringRead(() => asToken(agent.delete(`/api/campaigns/${campaignId}/members/${player.user.id}`), gm.token).expect(204));
  await current(player.token).expect(404);
  await current(player.token).expect(404);
});
