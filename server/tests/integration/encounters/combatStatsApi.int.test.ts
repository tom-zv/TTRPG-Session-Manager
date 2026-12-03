import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { CampaignCombatStats, CombatEventRecord, EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eEntityDetails, DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import campaignService from "src/api/campaigns/campaignService.js";
import encounterService from "src/api/encounter/encounters/encounterService.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounter/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import combatEventsModel, { type InsertCombatEventRow } from "src/api/encounter/stats/combatEventsModel.js";
import encounterRequestQueue from "src/services/encounters/encounterRequestQueue.js";
import { encounterEntity } from "../../fixtures/encounters.js";
import { createCampaign, createGm, createPlayer } from "../../support/factories.js";
import { asToken, createHttpAgent } from "../../support/http.js";

type Agent = ReturnType<typeof createHttpAgent>;
type Account = Awaited<ReturnType<typeof createGm>>;

afterEach(() => vi.restoreAllMocks());

async function createEntity(agent: Agent, gm: Account, name: string, role: "pc" | "creature"): Promise<DnD5eEntityDetails> {
  const response = await asToken(agent.post("/api/dnd5e/entities"), gm.token)
    .send({ data: { name, role, hp: 20 }, placement: { campaignIds: null, hidden: false } })
    .expect(201);
  return (response.body as { entity: DnD5eEntityDetails }).entity;
}

async function createEncounter(gm: Account, campaignId: number, name: string): Promise<number> {
  return encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"),
    campaign_id: campaignId,
    name,
    gm_notes: [],
  }, gm.user);
}

/** Stores the encounter's phase (and combatants), as a committed engine operation would. */
async function setPhase(encounterId: number, phase: EncounterPhase, currentRound = 3, entityStates?: DnD5eEntityState[]) {
  const snapshot = await dnd5eEncounterSnapshotsModel.getSnapshot(encounterId);
  if (!snapshot) throw new Error("encounter has no snapshot");
  await dnd5eEncounterSnapshotsModel.saveSnapshot(encounterId, {
    ...snapshot, phase, currentRound, entityStates: entityStates ?? snapshot.entityStates,
  });
}

/** Aria (PC, instance 0) hits the goblin (instance 1); overrides adjust the row. */
function hit(encounterId: number, campaignId: number, overrides: Partial<InsertCombatEventRow> = {}): InsertCombatEventRow {
  return {
    encounter_id: encounterId,
    campaign_id: campaignId,
    operation_version: 1,
    round_num: 1,
    turn_index: 0,
    event_type: "damage",
    target_instance_id: 1,
    target_entity_id: null,
    target_name: "Goblin",
    target_role: "creature",
    source_kind: "combatant",
    source_instance_id: 0,
    source_entity_id: null,
    source_name: "Aria",
    source_role: "pc",
    recorded_by_user_id: null,
    raw_amount: 7,
    effective_amount: 7,
    temp_hp_absorbed: 0,
    overkill_amount: 0,
    caused_down: false,
    caused_kill: false,
    death_save_outcome: null,
    ...overrides,
  };
}

/** The goblin hits Aria. */
const goblinHit = (encounterId: number, campaignId: number, amount: number, overrides: Partial<InsertCombatEventRow> = {}) =>
  hit(encounterId, campaignId, {
    target_instance_id: 0, target_name: "Aria", target_role: "pc",
    source_instance_id: 1, source_name: "Goblin", source_role: "creature",
    raw_amount: amount, effective_amount: amount,
    ...overrides,
  });

async function insertAndList(rows: InsertCombatEventRow[]) {
  await combatEventsModel.insertEvents(rows);
  return combatEventsModel.listByEncounterId(rows[0].encounter_id, { includeVoided: true });
}

const statsOf = (agent: Agent, account: Account, encounterId: number) =>
  asToken(agent.get(`/api/dnd5e/encounters/${encounterId}/stats`), account.token);

const patchEvent = (agent: Agent, account: Account, encounterId: number, eventId: number, body: object) =>
  asToken(agent.patch(`/api/dnd5e/encounters/${encounterId}/combat-events/${eventId}`), account.token).send(body);

const campaignStatsOf = (agent: Agent, account: Account, campaignId: number, query = "") =>
  asToken(agent.get(`/api/campaigns/${campaignId}/stats${query}`), account.token);

const combatant = (stats: { combatants?: EncounterCombatStats["combatants"]; partyStats?: CampaignCombatStats["partyStats"] }, name: string) =>
  (stats.combatants ?? stats.partyStats ?? []).find((row) => row.name === name);

async function setup() {
  const agent = createHttpAgent();
  const gm = await createGm();
  const player = await createPlayer();
  const outsider = await createPlayer();
  const campaign = await createCampaign(gm.user, { name: `Ashes ${randomUUID().slice(0, 6)}`, members: [player.user] });
  return { agent, gm, player, outsider, campaignId: campaign.id };
}

describe("encounter statistics", () => {
  test("a GM reads them in every phase with voided events; a player only after combat ends, without them", async () => {
    const { agent, gm, player, outsider, campaignId } = await setup();
    const encounterId = await createEncounter(gm, campaignId, "Ambush at the ford");

    await statsOf(agent, player, encounterId).expect(403);
    const setupStats = (await statsOf(agent, gm, encounterId).expect(200)).body as EncounterCombatStats;
    expect(setupStats).toMatchObject({ encounterId, campaignId, encounterName: "Ambush at the ford", phase: "setup", events: [] });
    expect(setupStats.attribution.coveragePercent).toBe(100);

    await setPhase(encounterId, "running", 2);
    const [, typo] = await insertAndList([
      hit(encounterId, campaignId),
      hit(encounterId, campaignId, { raw_amount: 70, effective_amount: 70 }),
      goblinHit(encounterId, campaignId, 4),
    ]);
    await combatEventsModel.updateEvent(encounterId, typo.id, { is_voided: true });

    // Running: the GM sees the voided typo but it counts for nothing; a player is refused.
    const running = (await statsOf(agent, gm, encounterId).expect(200)).body as EncounterCombatStats;
    expect(running).toMatchObject({ phase: "running", totalRounds: 2 });
    expect(running.events.map((event) => [event.id, event.isVoided])).toEqual(
      expect.arrayContaining([[typo.id, true]]));
    expect(running.events).toHaveLength(3);
    expect(combatant(running, "Aria")).toMatchObject({ damageDealt: 7, damageTaken: 4, hitsLanded: 1 });
    expect(running.partyTotals).toMatchObject({ damageDealt: 7, damageTaken: 4 });
    expect(running.enemyTotals).toMatchObject({ damageDealt: 4, damageTaken: 7 });
    await statsOf(agent, player, encounterId).expect(403);
    await statsOf(agent, outsider, encounterId).expect(404);

    await setPhase(encounterId, "ended", 4);
    const ended = (await statsOf(agent, player, encounterId).expect(200)).body as EncounterCombatStats;
    expect(ended).toMatchObject({ phase: "ended", totalRounds: 4 });
    expect(ended.events).toHaveLength(2);
    expect(ended.events.every((event) => !event.isVoided)).toBe(true);
    expect(combatant(ended, "Aria")).toMatchObject({ damageDealt: 7 });
    expect(ended.attribution).toMatchObject({ totalDamageEvents: 2, attributedDamageEvents: 2, coveragePercent: 100 });
    await statsOf(agent, outsider, encounterId).expect(404);

    await asToken(agent.get(`/api/pf2e/encounters/${encounterId}/stats`), gm.token).expect(400);
    await statsOf(agent, gm, encounterId + 100_000).expect(404);
  });

  test("a player read queued behind a restart sees the running phase, not the earlier ended one", async () => {
    const { agent, gm, player, campaignId } = await setup();
    const encounterId = await createEncounter(gm, campaignId, "Bridge of bones");
    await setPhase(encounterId, "ended");
    const enqueue = vi.spyOn(encounterRequestQueue, "enqueue");

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    // Stands in for an encounter request in progress: a reset and restart that records new events.
    const restart = encounterRequestQueue.enqueue(encounterId, async () => {
      await gate;
      await setPhase(encounterId, "running", 1);
      await combatEventsModel.insertEvents([hit(encounterId, campaignId)]);
    });

    const read = statsOf(agent, player, encounterId).then((response) => response);
    try {
      await vi.waitFor(() => expect(enqueue.mock.calls.filter(([id]) => id === encounterId)).toHaveLength(2));
    } finally {
      // Never leave the queue held for later tests, which reuse encounter IDs after the reset.
      release();
      await restart;
    }
    expect((await read).status).toBe(403);
  });
});

describe("correcting combat events", () => {
  async function setupFight() {
    const context = await setup();
    const { agent, gm, campaignId } = context;
    const aria = await createEntity(agent, gm, `Aria ${randomUUID().slice(0, 6)}`, "pc");
    const goblin = await createEntity(agent, gm, `Goblin ${randomUUID().slice(0, 6)}`, "creature");
    const encounterId = await createEncounter(gm, campaignId, "Ambush");
    await setPhase(encounterId, "running", 1, [
      encounterEntity(0, { templateId: aria.templateId, displayName: undefined }),
      encounterEntity(1, { templateId: goblin.templateId, displayName: "Goblin boss" }),
    ]);
    const [unattributed, typo] = await insertAndList([
      hit(encounterId, campaignId, {
        source_kind: "unknown", source_instance_id: null, source_name: null, source_role: null, raw_amount: 5, effective_amount: 5,
      }),
      hit(encounterId, campaignId, { raw_amount: 50, effective_amount: 50, source_name: aria.name, source_entity_id: aria.templateId }),
    ]);
    return { ...context, aria, encounterId, unattributed, typo };
  }

  const ariaDamage = async (agent: Agent, gm: Account, encounterId: number, name: string) =>
    combatant((await statsOf(agent, gm, encounterId).expect(200)).body as EncounterCombatStats, name)?.damageDealt;

  test("a GM re-attributes an unknown hit and voids and restores a typo, and the totals follow", async () => {
    const { agent, gm, aria, encounterId, unattributed, typo } = await setupFight();
    expect(await ariaDamage(agent, gm, encounterId, aria.name)).toBe(50);

    const reattributed = (await patchEvent(agent, gm, encounterId, unattributed.id, {
      source: { kind: "combatant", instanceId: 0 },
    }).expect(200)).body as CombatEventRecord;
    expect(reattributed).toMatchObject({
      id: unattributed.id, sourceKind: "combatant", sourceInstanceId: 0,
      sourceEntityId: aria.templateId, sourceName: aria.name, sourceRole: "pc", isVoided: false,
    });
    expect(await ariaDamage(agent, gm, encounterId, aria.name)).toBe(55);

    expect((await patchEvent(agent, gm, encounterId, typo.id, { isVoided: true }).expect(200)).body)
      .toMatchObject({ id: typo.id, isVoided: true });
    expect(await ariaDamage(agent, gm, encounterId, aria.name)).toBe(5);
    await patchEvent(agent, gm, encounterId, typo.id, { isVoided: false }).expect(200);
    expect(await ariaDamage(agent, gm, encounterId, aria.name)).toBe(55);

    const environment = (await patchEvent(agent, gm, encounterId, typo.id, { source: { kind: "environment" } })
      .expect(200)).body as CombatEventRecord;
    expect(environment).toMatchObject({
      sourceKind: "environment", sourceInstanceId: null, sourceEntityId: null, sourceName: null, sourceRole: null,
    });
    expect(await ariaDamage(agent, gm, encounterId, aria.name)).toBe(5);
  });

  test("a player, an absent combatant, another encounter or a bad body change nothing", async () => {
    const { agent, gm, player, campaignId, encounterId, unattributed } = await setupFight();
    const otherEncounterId = await createEncounter(gm, campaignId, "Elsewhere");
    const unchanged = () => combatEventsModel.findByIdInEncounter(encounterId, unattributed.id);
    const before = await unchanged();

    await patchEvent(agent, player, encounterId, unattributed.id, { isVoided: true }).expect(403);
    await patchEvent(agent, gm, encounterId, unattributed.id, { source: { kind: "combatant", instanceId: 42 } }).expect(400);
    await patchEvent(agent, gm, otherEncounterId, unattributed.id, { isVoided: true }).expect(404);
    await patchEvent(agent, gm, encounterId, unattributed.id, {}).expect(400);
    await patchEvent(agent, gm, encounterId, unattributed.id, { isVoided: "yes" }).expect(400);
    await patchEvent(agent, gm, encounterId, unattributed.id, { source: { kind: "ally" } }).expect(400);

    expect(await unchanged()).toEqual(before);
  });
});

describe("campaign statistics", () => {
  test("players see ended encounters rolled up by character; only a GM may add running ones", async () => {
    const { agent, gm, player, outsider, campaignId } = await setup();
    const aria = await createEntity(agent, gm, `Aria ${randomUUID().slice(0, 6)}`, "pc");
    const asAria = { source_entity_id: aria.templateId, source_name: aria.name };
    const first = await createEncounter(gm, campaignId, "First");
    const second = await createEncounter(gm, campaignId, "Second");
    const quiet = await createEncounter(gm, campaignId, "Quiet");
    const running = await createEncounter(gm, campaignId, "Running");
    const prep = await createEncounter(gm, campaignId, "Prep");
    await combatEventsModel.insertEvents([
      hit(first, campaignId, { ...asAria, raw_amount: 6, effective_amount: 6, caused_kill: true }),
      goblinHit(first, campaignId, 3, { target_entity_id: aria.templateId, target_name: aria.name, caused_down: true }),
      // Another copy of Aria in another encounter, under another instance ID.
      hit(second, campaignId, { ...asAria, source_instance_id: 4, raw_amount: 9, effective_amount: 9 }),
      hit(running, campaignId, { ...asAria, raw_amount: 100, effective_amount: 100 }),
      hit(prep, campaignId, { ...asAria, raw_amount: 1000, effective_amount: 1000 }),
    ]);
    await setPhase(first, "ended", 3);
    await setPhase(second, "ended", 5);
    await setPhase(quiet, "ended", 1);
    await setPhase(running, "running", 2);

    const stats = (await campaignStatsOf(agent, player, campaignId).expect(200)).body as CampaignCombatStats;
    expect(stats).toMatchObject({ campaignId, encountersCompleted: 3, totalRounds: 9, includesRunning: false });
    expect(stats.partyStats).toHaveLength(1);
    expect(stats.partyStats[0]).toMatchObject({
      key: `ent:${aria.templateId}`, damageDealt: 15, finishingBlows: 1, damageTaken: 3, timesDowned: 1, encountersParticipated: 2,
    });
    expect(stats.enemySummary).toMatchObject({ totalDamageDealt: 3, totalDamageTaken: 15, totalKilled: 1 });
    expect(stats.enemySummary.topThreats.map((row) => row.name)).toEqual(["Goblin"]);
    expect(stats.encounterTimeline.map((row) => [row.encounterId, row.partyDamageDealt, row.partyDamageTaken, row.partyDowns]))
      .toEqual([[first, 6, 3, 1], [second, 9, 0, 0], [quiet, 0, 0, 0]]);

    await campaignStatsOf(agent, player, campaignId, "?includeRunning=true").expect(403);
    await campaignStatsOf(agent, gm, campaignId, "?includeRunning=maybe").expect(400);
    const withRunning = (await campaignStatsOf(agent, gm, campaignId, "?includeRunning=true").expect(200)).body as CampaignCombatStats;
    expect(withRunning).toMatchObject({ encountersCompleted: 3, totalRounds: 11, includesRunning: true });
    expect(withRunning.partyStats[0]).toMatchObject({ damageDealt: 115, encountersParticipated: 3 });
    expect(withRunning.encounterTimeline.map((row) => row.encounterId)).toEqual([first, second, quiet, running]);
    expect((await campaignStatsOf(agent, gm, campaignId).expect(200)).body).toMatchObject({ includesRunning: false, totalRounds: 9 });

    await campaignStatsOf(agent, outsider, campaignId).expect(404);
    await campaignService.archiveCampaign(campaignId);
    await campaignStatsOf(agent, player, campaignId).expect(404);
    await campaignStatsOf(agent, gm, campaignId).expect(404);
  });
});
