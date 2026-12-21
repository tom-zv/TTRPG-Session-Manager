import { confirmation } from "../../fixtures/lifecycle.js";
import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import type { EncounterHistoryResponse } from "shared/DTO/campaigns/types.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import encounterService from "src/api/encounters/encounterService.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { corePool, dnd5ePool, withTransaction } from "src/db.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { addEntity, damage, encounterRequest } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

afterEach(() => vi.restoreAllMocks());

const start: DnD5eEncounterEvent = { type: "startCombat", values: {} };
const end: DnD5eEncounterEvent = { type: "endCombat", values: {} };
const reset: DnD5eEncounterEvent = { type: "resetEncounter", values: {} };

async function setup() {
  const agent = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [player.user] });
  const { entity } = (await asToken(agent.post("/api/dnd5e/entities"), gm.token)
    .send({ data: { name: "Guard", role: "creature", hp: 30 }, placement: { campaignIds: null, hidden: false } })
    .expect(201)).body as { entity: DnD5eEntityDetails };

  /** Sends all events in one request and returns the recorded operation. */
  async function act(encounterId: number, ...events: DnD5eEncounterEvent[]) {
    const engine = await loadEncounterEngine(encounterId);
    return engine.dispatch(encounterRequest(events, { encounterId }), gm.user);
  }
  async function prep(name = "Bridge Patrol", campaignId = campaign.id) {
    const id = await encounterService.insertEncounter("dnd5e", {
      system_id: await encounterService.getSystemId("dnd5e"), campaign_id: campaignId, name, gm_notes: [],
    }, gm.user);
    await act(id, addEntity(entity.templateId));
    return id;
  }
  async function fight(name?: string, campaignId?: number) {
    const id = await prep(name, campaignId);
    await act(id, start);
    const { createdAt } = await act(id, end);
    return { id, endedAt: createdAt, runId: await runOf(id) };
  }
  const read = (token = player.token, campaignId = campaign.id) =>
    asToken(agent.get(`/api/campaigns/${campaignId}/encounter-history`), token);
  const list = async (token?: string) => ((await read(token).expect(200)).body as EncounterHistoryResponse).encounters;
  const runs = async () => (await list()).map(({ id, runId, endedAt }) => ({ id, runId, endedAt }));
  return { gm, player, campaign, act, prep, fight, read, list, runs };
}

const runOf = async (encounterId: number) => (await actionModel.currentRun(encounterId, dnd5ePool))!.runId;

/** Rewrites the recorded time of a fight's End. Null removes it, as in a record without one. */
async function recordEnd(encounterId: number, createdAt: string | null) {
  const [change, values] = createdAt === null
    ? ["JSON_REMOVE(payload, '$.createdAt')", []] : ["JSON_SET(payload, '$.createdAt', ?)", [createdAt]];
  await dnd5ePool.execute(
    `UPDATE dnd5e.encounter_actions SET payload = ${change}
     WHERE encounter_id = ? AND JSON_CONTAINS(payload, '{"type":"endCombat"}', '$.appliedEvents')`,
    [...values, encounterId],
  );
}

/** Runs `during` while the next history read has its snapshot open, before it reads the runs. */
function interruptRead(during: () => Promise<unknown>) {
  const listCompletions = actionModel.listCompletions;
  vi.spyOn(actionModel, "listCompletions").mockImplementationOnce(async (...args) => {
    await during();
    return listCompletions(...args);
  });
}

test("Fights with the same name are told apart by run and End, latest End first, whatever changed since", async () => {
  const { gm, fight, act, prep, list, runs } = await setup();
  const early = await fight();
  const late = await fight();
  await recordEnd(early.id, "2026-12-05T20:00:00.000Z");
  await recordEnd(late.id, "2026-12-12T20:00:00.000Z");
  // The older fight has the newest snapshot, and a record after its End as older versions could write.
  await dnd5ePool.execute("UPDATE dnd5e.encounter_snapshots SET snapshot_at = '2030-01-01' WHERE encounter_id = ?", [early.id]);
  await dnd5ePool.execute("UPDATE dnd5e.encounter_snapshots SET snapshot_at = '2020-01-01' WHERE encounter_id = ?", [late.id]);
  const [last] = await actionModel.listPage({ encounterId: early.id, runId: early.runId }, 1, dnd5ePool);
  await withTransaction(corePool, db => actionModel.append({
    ...last, version: last.version + 1, operationId: randomUUID(), kind: "damage",
    createdAt: "2026-12-20T20:00:00.000Z", appliedEvents: [damage(0, 1)],
  }, db));
  await act(await prep(), start);

  const expected = [
    { id: late.id, runId: late.runId, endedAt: "2026-12-12T20:00:00.000Z" },
    { id: early.id, runId: early.runId, endedAt: "2026-12-05T20:00:00.000Z" },
  ];
  expect(await runs()).toEqual(expected);
  const [entry] = await list();
  expect(entry.name).toBe("Bridge Patrol");
  expect(Object.keys(entry).sort()).toEqual([
    "campaignId", "createdAt", "description", "difficulty", "endedAt", "id", "location", "name", "runId", "status", "system",
  ]);
  expect(await list(gm.token)).toEqual(await list());

  // Equal End times fall back to the newest encounter.
  await recordEnd(late.id, "2026-12-05T20:00:00.000Z");
  expect((await runs()).map(({ id }) => id)).toEqual([late.id, early.id]);
});

test("A fight without a recorded End time stays listed last with no date", async () => {
  const { fight, runs } = await setup();
  // Created first, so an unknown date read as the epoch would outrank both.
  const beforeEpoch = await fight();
  const epoch = await fight();
  const untracked = await fight();
  const undated = await fight();
  const damaged = await fight();
  const dated = await fight();
  await dnd5ePool.execute("DELETE FROM dnd5e.encounter_action_runs WHERE encounter_id = ?", [untracked.id]);
  await recordEnd(beforeEpoch.id, "1969-12-31T23:59:59.999Z");
  await recordEnd(epoch.id, "1970-01-01T00:00:00.000Z");
  await recordEnd(undated.id, null);
  await recordEnd(damaged.id, "5");
  await recordEnd(dated.id, "2020-01-01T00:00:00.000Z");
  await dnd5ePool.execute("UPDATE dnd5e.encounter_snapshots SET snapshot_at = '2030-01-01' WHERE encounter_id = ?", [untracked.id]);

  expect(await runs()).toEqual([
    { id: dated.id, runId: dated.runId, endedAt: "2020-01-01T00:00:00.000Z" },
    { id: epoch.id, runId: epoch.runId, endedAt: "1970-01-01T00:00:00.000Z" },
    { id: beforeEpoch.id, runId: beforeEpoch.runId, endedAt: "1969-12-31T23:59:59.999Z" },
    { id: damaged.id, runId: damaged.runId, endedAt: null },
    { id: undated.id, runId: undated.runId, endedAt: null },
    { id: untracked.id, runId: null, endedAt: null },
  ]);
});

test("Reset and a second Start on the same encounter list only the replacement run, once it has ended", async () => {
  const { act, fight, runs } = await setup();
  const { id, ...first } = await fight();
  expect(await runs()).toEqual([{ id, ...first }]);
  await act(id, reset);
  expect(await runs()).toEqual([]);
  await act(id, start);
  expect(await runs()).toEqual([]);
  const second = await act(id, end);
  const secondRun = await runOf(id);
  expect(secondRun).not.toBe(first.runId);
  expect(await runs()).toEqual([{ id, runId: secondRun, endedAt: second.createdAt }]);

  // One request can replace and finish the run. Its record is labelled as a Start.
  const third = await act(id, reset, start, end);
  const thirdRun = await runOf(id);
  expect(thirdRun).not.toBe(secondRun);
  expect(await runs()).toEqual([{ id, runId: thirdRun, endedAt: third.createdAt }]);
});

test("A run replaced during the read is never paired with the other run's End", async () => {
  const { act, fight, runs } = await setup();
  const { id, ...first } = await fight();
  await recordEnd(id, "2026-12-05T20:00:00.000Z");
  interruptRead(() => act(id, reset, start));
  expect(await runs()).toEqual([{ id, runId: first.runId, endedAt: "2026-12-05T20:00:00.000Z" }]);
  expect(await runs()).toEqual([]);
});

test("Only the campaign's own remaining fights are listed, and only to those who can still open it", async () => {
  const { gm, player, campaign, fight, read, runs } = await setup();
  const kept = await fight();
  const removed = await fight();
  const elsewhere = await createCampaign(gm.user);
  const foreign = await fight("Bridge Patrol", elsewhere.id);
  await encounterService.deleteEncounter(removed.id, await confirmation(removed.id, "deleteEncounter"));
  expect(await runs()).toEqual([kept]);
  await read(player.token, elsewhere.id).expect(404);
  const other = (await read(gm.token, elsewhere.id).expect(200)).body as EncounterHistoryResponse;
  expect(other.encounters.map(({ id }) => id)).toEqual([foreign.id]);

  interruptRead(() => corePool.execute(
    "DELETE FROM core.campaign_members WHERE campaign_id = ? AND user_id = ?", [campaign.id, player.user.id]));
  await read().expect(404);
  await read().expect(404);
});
