import { randomUUID } from "node:crypto";
import type { Response } from "supertest";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { CampaignCombatStats, CombatEventRecord, EncounterCombatStats } from "shared/DTO/combatStats.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eEntityDetails, DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import { aggregateCombatEvents } from "shared/domain/encounters/dnd5e/combatEvents.js";
import { finalIdentities, type IdentityProfile } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import campaignService from "src/api/campaigns/campaignService.js";
import type { RowDataPacket } from "mysql2";
import { corePool, dnd5ePool } from "src/db.js";
import encounterService from "src/api/encounters/encounterService.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import combatEventsModel, { type InsertCombatEventRow } from "src/api/encounters/stats/combatEventsModel.js";
import encounterRequestQueue from "src/services/encounters/encounterRequestQueue.js";
import { loadEncounterEngine } from "src/services/encounters/encounterSystems.js";
import { damage, encounterEntity, encounterRequest, removeEntity } from "../../fixtures/encounters.js";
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

/** Ends the fight as End does, with the identities players know everyone by. */
async function endFight(encounterId: number, entityStates: DnD5eEntityState[], profiles: ReadonlyMap<number, IdentityProfile>) {
  await setPhase(encounterId, "ended", 1, entityStates);
  const snapshot = (await dnd5eEncounterSnapshotsModel.getSnapshot(encounterId))!;
  await dnd5eEncounterSnapshotsModel.saveSnapshot(encounterId, { ...snapshot, finalIdentities: finalIdentities(entityStates, profiles) });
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
    target_side: "enemy",
    target_group: null,
    source_kind: "combatant",
    source_instance_id: 0,
    source_entity_id: null,
    source_name: "Aria",
    source_role: "pc",
    source_side: "party",
    source_group: null,
    actor: null,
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
    target_instance_id: 0, target_name: "Aria", target_role: "pc", target_side: "party",
    source_instance_id: 1, source_name: "Goblin", source_role: "creature", source_side: "enemy",
    raw_amount: amount, effective_amount: amount,
    ...overrides,
  });

async function insertAndList(rows: InsertCombatEventRow[]) {
  await combatEventsModel.insertEvents(rows);
  return combatEventsModel.listByEncounterId(rows[0].encounter_id, { includeVoided: true });
}

/**
 * Sends `request` while `change` holds the encounter's queue, as an encounter request in progress
 * would, and lets `change` run only once the request is waiting behind it.
 */
async function behindQueuedChange(encounterId: number, change: () => Promise<void>, request: () => PromiseLike<Response>) {
  const enqueue = vi.spyOn(encounterRequestQueue, "enqueue");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const held = encounterRequestQueue.enqueue(encounterId, async () => {
    await gate;
    await change();
  });
  const response = Promise.resolve(request());
  try {
    await vi.waitFor(() => expect(enqueue.mock.calls.filter(([id]) => id === encounterId)).toHaveLength(2));
  } finally {
    // Never leave the queue held for later tests, which reuse encounter IDs after the reset.
    release();
    await held;
  }
  return response;
}

/** The stored row, read without the model's ownership filter. */
async function storedRow(eventId: number) {
  const [rows] = await dnd5ePool.query<RowDataPacket[]>("SELECT * FROM dnd5e.combat_events WHERE id = ?", [eventId]);
  return rows[0];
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
    expect(running.sideTotals.party).toMatchObject({ damageDealt: 7, damageTaken: 4 });
    expect(running.sideTotals.enemy).toMatchObject({ damageDealt: 4, damageTaken: 7 });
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

    // A reset and restart that records new events, in progress when the read arrives.
    const read = await behindQueuedChange(encounterId, async () => {
      await setPhase(encounterId, "running", 1);
      await combatEventsModel.insertEvents([hit(encounterId, campaignId)]);
    }, () => statsOf(agent, player, encounterId));
    expect(read.status).toBe(403);
  });

  test("a player removed from the campaign while their read waited is refused", async () => {
    const { agent, gm, player, campaignId } = await setup();
    const encounterId = await createEncounter(gm, campaignId, "Bridge of bones");
    await setPhase(encounterId, "ended");
    await statsOf(agent, player, encounterId).expect(200);

    const read = await behindQueuedChange(encounterId, () => campaignService.removeMember(campaignId, player.user.id),
      () => statsOf(agent, player, encounterId));
    expect(read.status).toBe(404);
  });

  test("an event whose stored campaign does not own its encounter is in no view and cannot be corrected", async () => {
    const { agent, gm, campaignId } = await setup();
    const other = await createCampaign(gm.user);
    const encounterId = await createEncounter(gm, other.id, "Elsewhere");
    await setPhase(encounterId, "ended");
    // The encounter belongs to `other`; the row claims `campaignId`.
    await combatEventsModel.insertEvents([hit(encounterId, campaignId, { raw_amount: 9, effective_amount: 9 })]);
    const [{ id: eventId }] = (await dnd5ePool.query<RowDataPacket[]>(
      "SELECT id FROM dnd5e.combat_events WHERE encounter_id = ?", [encounterId]))[0];
    const before = await storedRow(eventId as number);

    const stats = (await statsOf(agent, gm, encounterId).expect(200)).body as EncounterCombatStats;
    expect(stats.events).toEqual([]);
    expect(stats.combatants).toEqual([]);
    for (const id of [campaignId, other.id]) {
      const campaign = (await campaignStatsOf(agent, gm, id).expect(200)).body as CampaignCombatStats;
      expect(campaign.partyStats).toEqual([]);
      expect(campaign.attribution.totalDamageEvents).toBe(0);
    }
    await patchEvent(agent, gm, encounterId, eventId as number, { isVoided: true }).expect(404);
    expect(await storedRow(eventId as number)).toEqual(before);
  });
});

describe("case 1571: one fight, read by the GM and by a player", () => {
  test("totals and log come from one filtered list: nothing names, counts or sides a combatant the player may not know", async () => {
    const { agent, gm, player, campaignId } = await setup();
    const id = await createEncounter(gm, campaignId, "Greywatch");
    const pc = (await createEntity(agent, gm, "Mira", "pc")).templateId;
    const npc = async (name: string) => (await createEntity(agent, gm, name, "creature")).templateId;
    const [captain, lookout, mimic] = [await npc("Captain"), await npc("Lookout"), await npc("Mimic")];
    const [hale, courier] = [await npc("Hale"), await npc("Courier")];
    const numbered = { displayNameSource: "automatic" } as const;
    const board = [
      encounterEntity(0, { templateId: pc, displayName: "Mira" }),
      encounterEntity(1, { templateId: pc, displayName: "Orin" }),
      encounterEntity(2, { templateId: pc, displayName: "Seren" }),
      encounterEntity(3, { templateId: captain, ...numbered, displayName: "Captain" }),
      encounterEntity(4, { templateId: lookout, ...numbered, displayName: "Lookout", hidden: true }),
      encounterEntity(5, { templateId: mimic, displayName: "Chest" }),
      encounterEntity(6, { templateId: hale, ...numbered, displayName: "Hale" }),
      encounterEntity(7, { templateId: courier, ...numbered, displayName: "Courier" }),
    ];
    await setPhase(id, "ended", 3, board);
    const by = (instance: number, name: string, role: "pc" | "npc" | "creature", side: "party" | "ally" | "enemy" | null) =>
      ({ source_instance_id: instance, source_name: name, source_role: role, source_side: side });
    const to = (instance: number, name: string, role: "pc" | "npc" | "creature", side: "party" | "ally" | "enemy" | null) =>
      ({ target_instance_id: instance, target_name: name, target_role: role, target_side: side });
    const mira = by(0, "Mira", "pc", "party"), orin = by(1, "Orin", "pc", "party"), seren = by(2, "Seren", "pc", "party");
    const atCaptain = to(3, "Captain", "creature", "enemy"), atOrin = to(1, "Orin", "pc", "party");
    const hp = (effective: number, extra: Partial<InsertCombatEventRow> = {}) => ({ raw_amount: effective, effective_amount: effective, ...extra });
    const rows = await insertAndList([
      // Mira's three hits come to 8 + 7 + 10: two more went into temporary HP and two were overkill.
      hit(id, campaignId, { ...mira, ...atCaptain, ...hp(8) }),
      hit(id, campaignId, { ...mira, ...atCaptain, ...hp(7) }),
      hit(id, campaignId, { ...mira, ...atCaptain, ...hp(10, { raw_amount: 14, temp_hp_absorbed: 2, overkill_amount: 2, caused_kill: true }) }),
      // Fully absorbed, and it still landed.
      hit(id, campaignId, { ...orin, ...atCaptain, ...hp(0, { raw_amount: 4, temp_hp_absorbed: 4 }) }),
      // A capped heal and the revival with it. Seren deals no damage.
      hit(id, campaignId, { ...seren, ...atOrin, event_type: "heal", ...hp(5, { raw_amount: 7, overkill_amount: 2 }) }),
      hit(id, campaignId, { ...seren, ...atOrin, event_type: "revived", ...hp(0) }),
      // An allied NPC who changed sides, and someone from before sides were recorded.
      hit(id, campaignId, { ...by(6, "Hale", "npc", "ally"), ...atCaptain, ...hp(3) }),
      hit(id, campaignId, { ...by(6, "Hale", "npc", "enemy"), ...to(0, "Mira", "pc", "party"), ...hp(2) }),
      hit(id, campaignId, { ...mira, ...to(7, "Courier", "npc", null), ...hp(1) }),
      // Hidden as source and as target.
      goblinHit(id, campaignId, 4, { ...by(4, "Lookout", "creature", "enemy"), target_name: "Mira" }),
      hit(id, campaignId, { ...orin, ...to(4, "Lookout", "creature", "enemy"), ...hp(5) }),
      // Disguised.
      goblinHit(id, campaignId, 6, { ...by(5, "Chest", "creature", "enemy"), ...atOrin }),
      // Nobody credited, and a hit the GM voids.
      goblinHit(id, campaignId, 3, { source_kind: "unknown", source_instance_id: null, source_name: null, source_role: null, source_side: null, target_name: "Mira" }),
      hit(id, campaignId, { ...orin, ...atCaptain, ...hp(9) }),
    ]);
    await patchEvent(agent, gm, id, rows.at(-1)!.id, { isVoided: true }).expect(200);

    const read = async (account: Account) => (await statsOf(agent, account, id).expect(200)).body as EncounterCombatStats;
    const line = (stats: EncounterCombatStats) => stats.combatants.map(row =>
      [row.side, row.name, row.role, row.damageDealt, row.damageTaken, row.healingDone]).sort((a, b) => `${a}`.localeCompare(`${b}`));
    const gmSeen = await read(gm);
    expect(line(gmSeen)).toEqual([
      ["ally", "Hale", "npc", 3, 0, 0],
      ["enemy", "Captain", "creature", 0, 28, 0],
      ["enemy", "Chest", "creature", 6, 0, 0],
      ["enemy", "Hale", "npc", 2, 0, 0],
      ["enemy", "Lookout", "creature", 4, 5, 0],
      ["party", "Mira", "pc", 26, 9, 0],
      ["party", "Orin", "pc", 5, 6, 0],
      ["party", "Seren", "pc", 0, 0, 5],
      ["unknown", "Courier", "npc", 0, 1, 0],
    ]);
    expect(combatant(gmSeen, "Mira")).toMatchObject({ overkillDamage: 2, hitsLanded: 4, biggestHit: 10, finishingBlows: 1 });
    expect(combatant(gmSeen, "Orin")).toMatchObject({ hitsLanded: 2, healingReceived: 5 });
    expect(combatant(gmSeen, "Seren")).toMatchObject({ overhealing: 2, revivesGiven: 1 });
    expect(gmSeen.events.filter(event => event.isVoided)).toHaveLength(1);

    const seen = await read(player);
    // The hit on the Lookout drops out. Its own hit stays on Mira, from nobody.
    expect(line(seen)).toEqual([
      ["ally", "Hale", "npc", 3, 0, 0],
      ["enemy", "Captain", "creature", 0, 28, 0],
      ["enemy", "Chest", null, 6, 0, 0],
      ["enemy", "Hale", "npc", 2, 0, 0],
      ["party", "Mira", "pc", 26, 9, 0],
      ["party", "Orin", "pc", 0, 6, 0],
      ["party", "Seren", "pc", 0, 0, 5],
      ["unknown", "Courier", "npc", 0, 1, 0],
    ]);
    expect(combatant(seen, "Chest")).toMatchObject({ entityId: null });
    expect(seen.events).toHaveLength(12);
    expect(seen.events.some(event => event.isVoided)).toBe(false);
    expect(seen.events.map(event => event.id).every(eventId => gmSeen.events.some(event => event.id === eventId))).toBe(true);
    expect(seen.attribution).toMatchObject({ totalDamageEvents: 10, attributedDamageEvents: 8, unattributedDamageEvents: 2 });
    expect(JSON.stringify(seen)).not.toMatch(/Lookout|Mimic/);
    expect(seen.events.flatMap(event => [event.sourceInstanceId, event.targetInstanceId])).not.toContain(4);

    // Revealed, it reads as anyone else.
    await setPhase(id, "ended", 3, board.map(entity => ({ ...entity, hidden: false })));
    expect(combatant(await read(player), "Lookout")).toMatchObject({ damageDealt: 4, damageTaken: 5 });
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
    Object.fromEntries(((await statsOf(agent, gm, encounterId).expect(200)).body as EncounterCombatStats).combatants
      .filter((row) => row.name === name && row.damageDealt).map((row) => [row.side, row.damageDealt]));

  test("a GM re-attributes an unknown hit and voids and restores a typo, and the totals follow", async () => {
    const { agent, gm, aria, encounterId, unattributed, typo } = await setupFight();
    expect(await ariaDamage(agent, gm, encounterId, aria.name)).toEqual({ party: 50 });

    const reattributed = (await patchEvent(agent, gm, encounterId, unattributed.id, {
      source: { kind: "combatant", instanceId: 0 },
    }).expect(200)).body as CombatEventRecord;
    // Only the other hit recorded her as a PC, which does not say what she was at this one.
    expect(reattributed).toMatchObject({
      id: unattributed.id, sourceKind: "combatant", sourceInstanceId: 0,
      sourceEntityId: aria.templateId, sourceName: aria.name, sourceRole: null, isVoided: false,
    });
    expect(await ariaDamage(agent, gm, encounterId, aria.name)).toEqual({ party: 50, unknown: 5 });

    expect((await patchEvent(agent, gm, encounterId, typo.id, { isVoided: true }).expect(200)).body)
      .toMatchObject({ id: typo.id, isVoided: true });
    expect(await ariaDamage(agent, gm, encounterId, aria.name)).toEqual({ unknown: 5 });
    await patchEvent(agent, gm, encounterId, typo.id, { isVoided: false }).expect(200);
    expect(await ariaDamage(agent, gm, encounterId, aria.name)).toEqual({ party: 50, unknown: 5 });

    const environment = (await patchEvent(agent, gm, encounterId, typo.id, { source: { kind: "environment" } })
      .expect(200)).body as CombatEventRecord;
    expect(environment).toMatchObject({
      sourceKind: "environment", sourceInstanceId: null, sourceEntityId: null, sourceName: null, sourceRole: null,
    });
    expect(await ariaDamage(agent, gm, encounterId, aria.name)).toEqual({ unknown: 5 });
  });

  test("a correction waiting while the campaign is archived is refused and changes nothing", async () => {
    const { agent, gm, campaignId, encounterId, unattributed } = await setupFight();
    const before = await storedRow(unattributed.id);

    const patched = await behindQueuedChange(encounterId, async () => { await campaignService.archiveCampaign(campaignId); },
      () => patchEvent(agent, gm, encounterId, unattributed.id, { isVoided: true }));
    expect(patched.status).toBe(404);
    expect(await storedRow(unattributed.id)).toEqual(before);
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
      key: `party:ent:${aria.templateId}`, damageDealt: 15, finishingBlows: 1, damageTaken: 3, timesDowned: 1, encountersParticipated: 2,
    });
    expect(stats.encounterTimeline.map(fight => [fight.phase, fight.endedAt, fight.runId,
      fight.combatants.find(row => row.key === stats.partyStats[0].key)?.damageDealt]))
      .toEqual([["ended", null, null, 6], ["ended", null, null, 9], ["ended", null, null, undefined]]);
    expect(stats.enemySummary).toMatchObject({ totalDamageDealt: 3, totalDamageTaken: 15, totalKilled: 1 });
    // Only the combat rows know this goblin, and their names are the GM's.
    expect(stats.enemySummary.topThreats.map((row) => row.name)).toEqual(["Unknown combatant"]);
    expect(stats.encounterTimeline.map((row) => [row.encounterId, row.partyDamageDealt, row.partyDamageTaken, row.partyDowns]))
      .toEqual([[first, 6, 3, 1], [second, 9, 0, 0], [quiet, 0, 0, 0]]);

    await campaignStatsOf(agent, player, campaignId, "?includeRunning=true").expect(403);
    await campaignStatsOf(agent, gm, campaignId, "?includeRunning=maybe").expect(400);
    const withRunning = (await campaignStatsOf(agent, gm, campaignId, "?includeRunning=true").expect(200)).body as CampaignCombatStats;
    expect(withRunning).toMatchObject({ encountersCompleted: 3, totalRounds: 11, includesRunning: true });
    expect(withRunning.partyStats[0]).toMatchObject({ damageDealt: 115, encountersParticipated: 3 });
    expect(withRunning.encounterTimeline.at(-1)).toMatchObject({ phase: "running", endedAt: null });
    expect(withRunning.encounterTimeline.map((row) => row.encounterId)).toEqual([first, second, quiet, running]);
    expect((await campaignStatsOf(agent, gm, campaignId).expect(200)).body).toMatchObject({ includesRunning: false, totalRounds: 9 });

    await campaignStatsOf(agent, outsider, campaignId).expect(404);
    await campaignService.archiveCampaign(campaignId);
    await campaignStatsOf(agent, player, campaignId).expect(404);
    await campaignStatsOf(agent, gm, campaignId).expect(404);
  });
  test("a combatant still hidden when combat ended stays secret from players, not from the GM", async () => {
    const { agent, gm, player, campaignId } = await setup();
    const ambush = await createEncounter(gm, campaignId, "Ambush");
    const later = await createEncounter(gm, campaignId, "Later");
    // Aria (0) fights the Lurker (1, added hidden and never revealed) and a goblin (2). In the later
    // fight instance 1 is a visible wolf: hiding is per encounter.
    const { templateId } = await createEntity(agent, gm, "Aria", "pc");
    const aria = encounterEntity(0, { templateId, displayName: undefined });
    await setPhase(ambush, "ended", 2, [aria, encounterEntity(1, { hidden: true, displayName: "Lurker" }), encounterEntity(2, { displayName: "Goblin" })]);
    await setPhase(later, "ended", 1, [aria, encounterEntity(1, { displayName: "Wolf" })]);
    await combatEventsModel.insertEvents([
      goblinHit(ambush, campaignId, 5, { source_name: "Lurker", target_entity_id: templateId }),
      hit(ambush, campaignId, { target_name: "Lurker", source_entity_id: templateId }),
      goblinHit(ambush, campaignId, 2, { source_instance_id: 2, target_entity_id: templateId }),
      goblinHit(later, campaignId, 3, { source_name: "Wolf", target_entity_id: templateId }),
    ]);

    const seen = (await statsOf(agent, player, ambush).expect(200)).body as EncounterCombatStats;
    expect(JSON.stringify(seen)).not.toContain("Lurker");
    expect(seen.events).toHaveLength(2);
    expect(combatant(seen, "Aria")).toMatchObject({ damageTaken: 7, damageDealt: 0 });
    expect(combatant(seen, "Goblin")).toMatchObject({ damageDealt: 2 });
    expect(seen.attribution).toMatchObject({ totalDamageEvents: 2, attributedDamageEvents: 1 });

    const gmSeen = (await statsOf(agent, gm, ambush).expect(200)).body as EncounterCombatStats;
    expect(gmSeen.events).toHaveLength(3);
    expect(combatant(gmSeen, "Lurker")).toMatchObject({ damageDealt: 5, damageTaken: 7 });
    expect(combatant(gmSeen, "Aria")).toMatchObject({ damageTaken: 7, damageDealt: 7 });

    const campaign = (await campaignStatsOf(agent, player, campaignId).expect(200)).body as CampaignCombatStats;
    expect(JSON.stringify(campaign)).not.toContain("Lurker");
    expect(campaign.partyStats).toMatchObject([{ name: "Aria", damageTaken: 10, damageDealt: 0 }]);
    expect(campaign.enemySummary.topThreats.map((row) => row.name)).toEqual(["Wolf", "Goblin"]);
    expect(campaign.attribution).toMatchObject({ totalDamageEvents: 3, attributedDamageEvents: 2 });

    const gmCampaign = (await campaignStatsOf(agent, gm, campaignId).expect(200)).body as CampaignCombatStats;
    expect(gmCampaign.enemySummary.topThreats.map((row) => row.name)).toEqual(["Lurker", "Wolf", "Goblin"]);
  });

  test("the GM's read tells who was out of the players' sight at the End, and a player's read has no such field", async () => {
    const { agent, gm, player, campaignId } = await setup();
    const id = await createEncounter(gm, campaignId, "Ambush");
    const { templateId } = await createEntity(agent, gm, "Bandit", "creature");
    const bandit = (instanceId: number, displayName: string, hidden = false) => encounterEntity(instanceId, { templateId, displayName, hidden });
    await setPhase(id, "running", 1, [
      bandit(0, "Seen"), bandit(1, "Stays hidden", true), bandit(2, "Revealed", true), bandit(3, "Left hidden", true), bandit(4, "Left in sight"),
    ]);
    const apply = async (event: DnD5eEncounterEvent) => {
      const engine = await loadEncounterEngine(id);
      await engine.dispatch(encounterRequest([event], { encounterId: id, baseVersion: engine.snapshot().version }), gm.user);
    };
    await apply(damage(1, 2));
    await apply(damage(3, 2));
    await apply({ type: "setHidden", values: { targetId: 2, hidden: false } });
    await apply(removeEntity(3));
    await apply(removeEntity(4));
    expect((await statsOf(agent, gm, id).expect(200)).body).not.toHaveProperty("hiddenAtEnd");
    await apply({ type: "endCombat", values: {} });

    const gmSeen = (await statsOf(agent, gm, id).expect(200)).body as EncounterCombatStats;
    expect([...gmSeen.hiddenAtEnd!].sort()).toEqual([1, 3]);
    const seen = (await statsOf(agent, player, id).expect(200)).body as EncounterCombatStats;
    expect(Object.keys(seen)).toEqual([
      "encounterId", "runId", "campaignId", "encounterName", "phase", "totalRounds", "sideTotals", "combatants", "attribution", "events",
    ]);
    expect(JSON.stringify(seen)).not.toMatch(/hidden/i);
  });

  test("a character counts every finished fight they stood in, also one where nothing of theirs was recorded", async () => {
    const { agent, gm, player, campaignId } = await setup();
    const [aria, bram, cora] = [await createEntity(agent, gm, "Aria", "pc"), await createEntity(agent, gm, "Bram", "pc"), await createEntity(agent, gm, "Cora", "pc")];
    const profiles = new Map<number, IdentityProfile>([aria, bram, cora].map(pc => [pc.templateId, { name: pc.name, role: "pc" }]));
    const pc = (instanceId: number, { templateId }: DnD5eEntityDetails, overrides: Partial<DnD5eEntityState> = {}) =>
      encounterEntity(instanceId, { templateId, displayName: undefined, ...overrides });
    const [ferry, tower, crypt, old, later] = [await createEncounter(gm, campaignId, "Ferry"), await createEncounter(gm, campaignId, "Tower"),
      await createEncounter(gm, campaignId, "Crypt"), await createEncounter(gm, campaignId, "Old"), await createEncounter(gm, campaignId, "Later")];
    await combatEventsModel.insertEvents([
      hit(ferry, campaignId, { source_entity_id: aria.templateId }),
      hit(ferry, campaignId, { source_instance_id: 2, source_entity_id: bram.templateId, source_name: "Bram", effective_amount: 2 }),
    ]);
    // Cora never has anything recorded, so she gets no row.
    await endFight(ferry, [pc(0, aria), pc(2, bram), pc(3, cora)], profiles);
    // Aria only casts here, with a second copy of her beside her. Bram falls and lies in the grave.
    await endFight(tower, [pc(0, aria), pc(1, aria), pc(2, bram, { inGrave: true }), pc(3, cora)], profiles);
    // Bram waits in reserve and Aria is hidden: neither was on the board players saw.
    await endFight(crypt, [pc(0, aria, { hidden: true }), pc(2, bram, { inReserve: true })], profiles);
    // Ended before the final board was kept, and a fight still running.
    await setPhase(old, "ended", 1, [pc(0, aria), pc(2, bram)]);
    await setPhase(later, "running", 1, [pc(0, aria), pc(2, bram)]);

    for (const [account, query] of [[player, ""], [gm, ""], [gm, "?includeRunning=true"]] as const) {
      const stats = (await campaignStatsOf(agent, account, campaignId, query).expect(200)).body as CampaignCombatStats;
      expect(stats.partyStats.map(row => [row.name, row.damageDealt, row.encountersParticipated])).toEqual([["Aria", 7, 2], ["Bram", 2, 2]]);
      expect(stats.encounterTimeline.map(fight => fight.combatants.filter(row => row.role === "pc").map(row => [row.name, row.damageDealt])).slice(0, 4))
        .toEqual([[["Aria", 7], ["Bram", 2]], [["Aria", 0], ["Bram", 0]], [], []]);
    }
  });

  test("a character whose role changed counts on the side recorded for each contribution", async () => {
    const { agent, gm, player, campaignId } = await setup();
    const aria = await createEntity(agent, gm, `Aria ${randomUUID().slice(0, 6)}`, "pc");
    const asAria = { source_entity_id: aria.templateId, source_name: aria.name };
    const asNpc = await createEncounter(gm, campaignId, "Before joining");
    const asPc = await createEncounter(gm, campaignId, "After joining");
    await combatEventsModel.insertEvents([
      hit(asNpc, campaignId, { ...asAria, source_role: "npc", source_side: "enemy" }),
      hit(asPc, campaignId, { ...asAria }),
    ]);
    const board = [encounterEntity(0, { templateId: aria.templateId, displayName: undefined })];
    await setPhase(asNpc, "ended", 3, board);
    await setPhase(asPc, "ended", 3, board);

    const stats = (await campaignStatsOf(agent, player, campaignId).expect(200)).body as CampaignCombatStats;
    expect(stats.partyStats).toMatchObject([{ key: `party:ent:${aria.templateId}`, role: "pc", damageDealt: 7, encountersParticipated: 1 }]);
    expect(stats.encounterTimeline.map((row) => row.partyDamageDealt)).toEqual([0, 7]);
    const partyDamage = stats.partyStats.reduce((sum, row) => sum + row.damageDealt, 0);
    expect(partyDamage).toBe(stats.encounterTimeline.reduce((sum, row) => sum + row.partyDamageDealt, 0));
    expect(stats.enemySummary).toMatchObject({ totalDamageDealt: 7, totalDamageTaken: 14 });
    expect(stats.enemySummary.topThreats).toMatchObject([{ key: `enemy:ent:${aria.templateId}`, role: "npc", damageDealt: 7 }]);
  });

  test("a combatant nothing but its rows remembers has no name for players, whatever those rows say", async () => {
    const { agent, gm, player, campaignId } = await setup();
    const mimic = await createEntity(agent, gm, "Mimic", "creature");
    const known = await createEncounter(gm, campaignId, "Known");
    const lost = await createEncounter(gm, campaignId, "Lost");
    await setPhase(known, "ended", 1, [encounterEntity(1, { templateId: mimic.templateId, displayName: undefined })]);
    await setPhase(lost, "ended", 1, []);
    const from = { source_entity_id: mimic.templateId };
    await combatEventsModel.insertEvents([
      goblinHit(known, campaignId, 12, { ...from, source_name: "Mimic" }), goblinHit(lost, campaignId, 4, { ...from, source_name: "Mimic 2" }),
      goblinHit(lost, campaignId, 2, { ...from, source_name: "Chest" }),
      hit(lost, campaignId, { target_instance_id: 1, target_entity_id: mimic.templateId, target_name: "Mimic 2", target_role: "creature",
        source_instance_id: 0, source_name: "Aria", source_role: "pc", source_side: "party" }),
    ]);
    const read = async (account: Account) => ((await campaignStatsOf(agent, account, campaignId).expect(200)).body as CampaignCombatStats)
      .enemySummary.topThreats.map(({ name, damageDealt, entityId, role }) => ({ name, damageDealt, entityId, role }));
    expect(await read(player)).toEqual([
      { name: "Mimic", damageDealt: 12, entityId: mimic.templateId, role: "creature" },
      { name: "Unknown combatant", damageDealt: 6, entityId: null, role: null },
    ]);
    const log = (await statsOf(agent, player, lost).expect(200)).body as EncounterCombatStats;
    expect(log.events.map(event => [event.sourceName, event.targetName]))
      .toEqual([["Unknown combatant", "Aria"], ["Unknown combatant", "Aria"], ["Aria", "Unknown combatant"]]);
    expect(JSON.stringify(log)).not.toMatch(/Mimic|Chest/);
    expect(await read(gm)).toMatchObject([{ damageDealt: 18, entityId: mimic.templateId }]);
  });

  test("a nicknamed PC in an older fight stays with the party by the role its rows record, and a creature made a PC since does not", async () => {
    const { agent, gm, player, campaignId } = await setup();
    const aria = await createEntity(agent, gm, "Aria", "pc");
    const mimic = await createEntity(agent, gm, "Mimic", "creature");
    const id = await createEncounter(gm, campaignId, "Old fight");
    await setPhase(id, "ended", 1, [
      encounterEntity(0, { templateId: aria.templateId, displayName: "Stormcaller" }),
      encounterEntity(1, { templateId: mimic.templateId, displayName: "Chest" }),
      encounterEntity(2, { templateId: mimic.templateId, displayName: "Crate" }),
    ]);
    const pc = { source_entity_id: aria.templateId, source_name: "Stormcaller", source_side: null } as const;
    const chest = { target_entity_id: mimic.templateId, target_name: "Chest", target_side: null } as const;
    await combatEventsModel.insertEvents([
      hit(id, campaignId, { ...pc, ...chest, effective_amount: 9 }),
      // The second copy was recorded as both, which proves nothing.
      hit(id, campaignId, { ...pc, ...chest, target_instance_id: 2, effective_amount: 2 }),
      hit(id, campaignId, { ...pc, ...chest, target_instance_id: 2, target_role: "pc", effective_amount: 3 }),
    ]);
    await corePool.execute("UPDATE dnd5e.entities SET role = 'pc' WHERE id = ?", [mimic.templateId]);
    const log = (await statsOf(agent, player, id).expect(200)).body as EncounterCombatStats;
    expect(log.recordedPcs).toEqual([0]);
    expect(combatant(log, "Stormcaller")).toMatchObject({ side: "party", role: "pc", entityId: aria.templateId, damageDealt: 14 });
    for (const name of ["Chest", "Crate"]) expect(combatant(log, name)).toMatchObject({ role: null, entityId: null });
    const master = (await statsOf(agent, gm, id).expect(200)).body as EncounterCombatStats;
    expect(log.sideTotals.party.damageDealt).toBe(14);
    expect(master.sideTotals.party.damageDealt).toBe(14);
    expect(master.recordedPcs).toBeUndefined();
    const campaign = (await campaignStatsOf(agent, player, campaignId).expect(200)).body as CampaignCombatStats;
    expect(campaign.partyStats).toMatchObject([{ entityId: aria.templateId, damageDealt: 14 }]);
  });

  test("the role someone had before a credit correction still counts as evidence for both a PC and a disguised creature", async () => {
    const { agent, gm, player, campaignId } = await setup();
    const aria = await createEntity(agent, gm, "Aria", "pc");
    const mimic = await createEntity(agent, gm, "Mimic", "creature");
    const id = await createEncounter(gm, campaignId, "Old fight");
    await setPhase(id, "ended", 1, [
      encounterEntity(0, { templateId: aria.templateId, displayName: "Stormcaller" }),
      encounterEntity(1, { templateId: mimic.templateId, displayName: "Crate" }),
      encounterEntity(2, { templateId: mimic.templateId, displayName: "Barrel" }),
    ]);
    const crate = { target_entity_id: mimic.templateId, target_name: "Crate", target_side: null } as const;
    const rows = await insertAndList([
      hit(id, campaignId, { source_entity_id: aria.templateId, source_name: "Stormcaller", source_side: null, ...crate, target_role: "pc", effective_amount: 9 }),
      // Only this credit tells that the crate was a creature, and that Stormcaller was not one.
      hit(id, campaignId, { ...crate, target_role: "pc", source_instance_id: 1, source_entity_id: mimic.templateId, source_name: "Crate",
        source_role: "creature", source_side: null, effective_amount: 4 }),
      // And this one only by who acted, whose credit went to nobody.
      hit(id, campaignId, { ...crate, target_instance_id: 2, target_name: "Barrel", target_role: "pc", effective_amount: 2, source_kind: "environment",
        source_instance_id: null, source_entity_id: null, source_name: null, source_role: null, source_side: null,
        actor: { instanceId: 2, entityId: mimic.templateId, name: "Barrel", role: "creature", side: null } }),
    ]);
    await corePool.execute("UPDATE dnd5e.entities SET role = 'pc' WHERE id = ?", [mimic.templateId]);
    for (const row of rows.slice(0, 2)) await patchEvent(agent, gm, id, row.id, { source: { kind: "environment" } }).expect(200);
    const log = (await statsOf(agent, player, id).expect(200)).body as EncounterCombatStats;
    expect(log.recordedPcs).toEqual([0]);
    expect(combatant(log, "Crate")).toMatchObject({ role: null, entityId: null, damageTaken: 13 });
    expect(combatant(log, "Barrel")).toMatchObject({ role: null, entityId: null });
    expect(log.events.map(event => event.sourceKind)).toEqual(["environment", "environment", "environment"]);
    expect(JSON.stringify(log)).not.toContain("Mimic");
  });

  test("a snapshot from before phases existed counts as running when a round was played", async () => {
    const { agent, gm, player, campaignId } = await setup();
    const legacy = await createEncounter(gm, campaignId, "Legacy fight");
    const untouched = await createEncounter(gm, campaignId, "Legacy prep");
    await setPhase(legacy, "running", 3);
    await setPhase(untouched, "setup", 0);
    await combatEventsModel.insertEvents([hit(legacy, campaignId), hit(untouched, campaignId)]);
    // saveSnapshot normalizes, so the old shape is written directly.
    await dnd5ePool.execute("UPDATE dnd5e.encounter_snapshots SET snapshot = JSON_REMOVE(snapshot, '$.phase') WHERE encounter_id IN (?, ?)", [legacy, untouched]);

    expect((await statsOf(agent, gm, legacy).expect(200)).body).toMatchObject({ phase: "running", totalRounds: 3 });
    await statsOf(agent, player, legacy).expect(403);
    const withRunning = (await campaignStatsOf(agent, gm, campaignId, "?includeRunning=true").expect(200)).body as CampaignCombatStats;
    expect(withRunning).toMatchObject({ encountersCompleted: 0, totalRounds: 3 });
    expect(withRunning.encounterTimeline).toMatchObject([{ encounterId: legacy, totalRounds: 3, partyDamageDealt: 7 }]);
    const endedOnly = (await campaignStatsOf(agent, player, campaignId).expect(200)).body as CampaignCombatStats;
    expect(endedOnly).toMatchObject({ encountersCompleted: 0, totalRounds: 0, partyStats: [], encounterTimeline: [] });
  });
});

describe("case 1604: disguised creatures in campaign totals", () => {
  const automatic = { displayNameSource: "automatic" } as const;

  /** Mira (instance 0) and the creatures she meets, with both campaign reads checked against each fight's own log. */
  async function table(...creatures: string[]) {
    const { agent, gm, player, campaignId } = await setup();
    const profiles = new Map<number, IdentityProfile>();
    const template = async (name: string, role: "pc" | "creature") => {
      const { templateId } = await createEntity(agent, gm, name, role);
      profiles.set(templateId, { name, role });
      return templateId;
    };
    const pc = await template("Mira", "pc");
    const ids: number[] = [];
    for (const name of creatures) ids.push(await template(name, "creature"));
    const mira = encounterEntity(0, { templateId: pc, displayName: "Mira" });
    const fight = (name: string) => createEncounter(gm, campaignId, name);
    const end = (id: number, members: DnD5eEntityState[]) => endFight(id, [mira, ...members], profiles);
    /** Someone hits Mira. */
    const by = (id: number, instanceId: number, templateId: number, name: string, amount: number, overrides: Partial<InsertCombatEventRow> = {}) =>
      goblinHit(id, campaignId, amount, { target_entity_id: pc, target_name: "Mira",
        source_instance_id: instanceId, source_entity_id: templateId, source_name: name, ...overrides });
    const read = async (account: Account) => {
      const stats = (await campaignStatsOf(agent, account, campaignId).expect(200)).body as CampaignCombatStats;
      for (const part of stats.encounterTimeline) {
        const { events } = (await statsOf(agent, account, part.encounterId).expect(200)).body as EncounterCombatStats;
        // A row opens its entries in the fight's log by its key. A PC who only stood there comes last, with none.
        const recorded = aggregateCombatEvents(events, "campaign");
        // A player's joined row drops a copy number, which the log keeps.
        const compared = (rows: typeof recorded) => account === gm ? rows : rows.map(row => ({ ...row, name: row.name.replace(/ \d+$/, "") }));
        expect(compared(part.combatants.slice(0, recorded.length))).toEqual(compared(recorded));
        for (const row of part.combatants.slice(recorded.length)) expect(row).toMatchObject({ role: "pc", damageDealt: 0, damageTaken: 0, healingDone: 0 });
      }
      return stats;
    };
    const line = (rows: CampaignCombatStats["combatants"]) => rows.filter(row => row.role !== "pc")
      .map(row => [row.name, row.entityId, row.damageDealt, row.encountersParticipated]);
    /** Everyone but Mira, in the totals and by fight. */
    const seenBy = async (account: Account) => {
      const stats = await read(account);
      return { totals: line(stats.combatants), fights: stats.encounterTimeline.map(part => line(part.combatants)) };
    };
    return { agent, gm, player, campaignId, pc, ids, mira, fight, end, by, read, seenBy };
  }

  test("a voided row still tells that a disguised creature was no PC, and is not counted", async () => {
    const { agent, gm, player, ids: [mimic], mira, fight, end, by, read, seenBy } = await table("Mimic");
    const open = await fight("Open");
    const old = await fight("Old");
    await end(open, [encounterEntity(1, { templateId: mimic, displayName: undefined })]);
    // From before identities were kept, so only the rows tell what the crate was.
    await setPhase(old, "ended", 1, [mira, encounterEntity(1, { templateId: mimic, displayName: "Crate" })]);
    await insertAndList([by(open, 1, mimic, "Mimic", 8)]);
    const [, creature] = await insertAndList([by(old, 1, mimic, "Crate", 3, { source_role: "pc" }), by(old, 1, mimic, "Crate", 5)]);
    await corePool.execute("UPDATE dnd5e.entities SET role = 'pc' WHERE id = ?", [mimic]);

    const apart = (crate: number) => {
      const rows = [["Mimic", mimic, 8, 1], ["Crate", null, crate, 1]];
      return { totals: rows, fights: rows.map(row => [row]) };
    };
    expect(await seenBy(player)).toEqual(apart(8));
    await patchEvent(agent, gm, old, creature.id, { isVoided: true }).expect(200);
    expect(await seenBy(player)).toEqual(apart(3));
    const stats = await read(player);
    expect(stats.enemySummary).toMatchObject({ totalDamageDealt: 11, topThreats: [{ name: "Mimic", damageDealt: 8 }, { name: "Crate", damageDealt: 3 }] });
    expect(stats.attribution).toMatchObject({ totalDamageEvents: 2 });
    expect((await read(gm)).enemySummary).toMatchObject({ totalDamageDealt: 11, topThreats: [{ entityId: mimic, damageDealt: 11, encountersParticipated: 2 }] });
    await patchEvent(agent, gm, old, creature.id, { isVoided: false }).expect(200);
    expect(await seenBy(player)).toEqual(apart(8));
  });

  test.each([
    ["the credit before a correction", { source_kind: "environment", source_instance_id: null, source_entity_id: null, source_name: null, source_role: null, source_side: null }, true],
    ["who acted", { source_kind: "unknown", source_instance_id: null, source_entity_id: null, source_name: null, source_role: null, source_side: null }, false],
  ] as const)("a voided row is evidence by %s too", async (_, nobody, corrected) => {
    const { agent, gm, player, ids: [mimic], mira, fight, by, seenBy } = await table("Mimic");
    const old = await fight("Old");
    await setPhase(old, "ended", 1, [mira, encounterEntity(1, { templateId: mimic, displayName: "Crate" })]);
    const [, creature] = await insertAndList([by(old, 1, mimic, "Crate", 3, { source_role: "pc" }), by(old, 1, mimic, "Crate", 5, corrected ? {}
      : { ...nobody, actor: { instanceId: 1, entityId: mimic, name: "Crate", role: "creature", side: "enemy" } })]);
    await corePool.execute("UPDATE dnd5e.entities SET role = 'pc' WHERE id = ?", [mimic]);
    await patchEvent(agent, gm, old, creature.id, { isVoided: true, ...(corrected && { source: { kind: "environment" } }) }).expect(200);
    expect(await seenBy(player)).toEqual({ totals: [["Crate", null, 3, 1]], fights: [[["Crate", null, 3, 1]]] });
  });

  test("the voided row counts as evidence for someone only the rows remember, in both reads", async () => {
    const { agent, gm, player, ids: [mimic], mira, fight, by, read, seenBy } = await table("Mimic");
    const lost = await fight("Lost");
    await setPhase(lost, "ended", 1, [mira]);
    const [, creature] = await insertAndList([by(lost, 1, mimic, "Crate", 3, { source_role: "pc" }), by(lost, 1, mimic, "Crate", 5)]);
    await patchEvent(agent, gm, lost, creature.id, { isVoided: true }).expect(200);
    const log = (await statsOf(agent, player, lost).expect(200)).body as EncounterCombatStats;
    expect(log.events.map(event => [event.sourceName, event.sourceEntityId, event.sourceRole, event.effectiveAmount]))
      .toEqual([["Unknown combatant", null, null, 3]]);
    expect((await seenBy(player)).totals).toEqual([["Unknown combatant", null, 3, 1]]);
    expect(JSON.stringify([log, await read(player)])).not.toMatch(/Mimic|Crate/);
  });

  test("the members a voided row names do not take a group's name from what is left of it", async () => {
    const { agent, gm, player, ids: [goblin], fight, end, by, seenBy } = await table("Goblin");
    const mill = await fight("Mill");
    await end(mill, [encounterEntity(1, { templateId: goblin, ...automatic, displayName: "Goblin 1" }),
      encounterEntity(2, { templateId: goblin, ...automatic, displayName: "Goblin 2", hidden: true })]);
    const raiders = (...memberIds: number[]): Partial<InsertCombatEventRow> => ({ source_kind: "group", source_instance_id: null,
      source_group: { id: 7, name: "Raiders", publicName: "Goblin", templateId: goblin, pooled: true, memberIds } });
    const [, joint] = await insertAndList([by(mill, 1, goblin, "Raiders", 3, raiders(1)), by(mill, 1, goblin, "Raiders", 5, raiders(1, 2))]);
    expect((await seenBy(player)).totals).toEqual([]);
    await patchEvent(agent, gm, mill, joint.id, { isVoided: true }).expect(200);
    expect((await seenBy(player)).totals).toEqual([["Goblin", goblin, 3, 1]]);
  });

  test("a disguised copy under its automatic name counts with its creature, one with a public name stays apart", async () => {
    const { gm, player, campaignId, ids: [goblin, mimic], fight, end, by, seenBy } = await table("Goblin", "Mimic");
    const disguised = { publicIdentity: { disguised: true } };
    const fights: number[] = [];
    for (const [index, members] of [[1, 2, 3], [1, 2, 3], [2]].entries()) {
      const id = await fight(`Fight ${index}`);
      fights.push(id);
      await end(id, [encounterEntity(1, { templateId: goblin, ...automatic, displayName: "Goblin 1" }),
        encounterEntity(2, { templateId: goblin, ...automatic, displayName: "Goblin 2", ...disguised }),
        encounterEntity(3, { templateId: mimic, displayName: "Chest" })].filter(member => members.includes(member.instanceId)));
    }
    const [one, two, three] = fights;
    // A pool with a disguised member is not named to players. Its members count one by one.
    const pool: Partial<InsertCombatEventRow> = { source_kind: "group", source_group: { id: 7, name: "Raiders", publicName: "Goblin", templateId: goblin, pooled: true, memberIds: [1, 2] } };
    await combatEventsModel.insertEvents([
      by(one, 1, goblin, "Goblin 1", 3), by(one, 2, goblin, "Goblin 2", 5), by(one, 3, mimic, "Mimic", 4),
      by(two, 1, goblin, "Goblin 1", 3, pool), by(two, 2, goblin, "Goblin 2", 5, pool), by(two, 3, mimic, "Mimic", 4),
      by(three, 2, goblin, "Goblin", 7), by(three, 2, goblin, "Goblin", 2, { source_side: "ally" }),
      hit(three, campaignId, { target_instance_id: 2, target_entity_id: goblin }),
    ]);
    expect(await seenBy(player)).toEqual({
      totals: [["Goblin", goblin, 23, 3], ["Chest", null, 4, 1], ["Chest", null, 4, 1], ["Goblin", goblin, 2, 1]],
      fights: [[["Goblin", goblin, 8, 1], ["Chest", null, 4, 1]], [["Goblin", goblin, 8, 1], ["Chest", null, 4, 1]],
        [["Goblin", goblin, 7, 1], ["Goblin", goblin, 2, 1]]],
    });
    expect((await seenBy(gm)).totals).toEqual([["Goblin 1", goblin, 23, 3], ["Mimic", mimic, 8, 2], ["Goblin", goblin, 2, 1]]);
  });

  test("a player's joined row drops an automatic copy number and nothing else", async () => {
    const { gm, player, ids: [goblin, mimic, golem], fight, end, by, seenBy } = await table("Goblin", "Mimic", "Golem 7");
    const revealed = { displayNameSource: "explicit", publicIdentity: { disguised: false } } as const;
    const [one, two] = [await fight("One"), await fight("Two")];
    await end(one, [encounterEntity(1, { templateId: goblin, ...automatic, displayName: "Goblin 1" }),
      encounterEntity(2, { templateId: goblin, ...automatic, displayName: "Goblin 2" }),
      encounterEntity(3, { templateId: mimic, ...revealed, displayName: "Crate 3" }), encounterEntity(4, { templateId: golem, displayName: undefined })]);
    await end(two, [encounterEntity(3, { templateId: mimic, displayName: undefined }), encounterEntity(4, { templateId: golem, displayName: undefined })]);
    await combatEventsModel.insertEvents([by(one, 1, goblin, "Goblin 1", 3), by(one, 1, goblin, "Goblin 1", 1),
      by(one, 3, mimic, "Crate 3", 4), by(one, 4, golem, "Golem 7", 2), by(two, 3, mimic, "Mimic", 5), by(two, 4, golem, "Golem 7", 2)]);
    const others = [["Crate 3", mimic, 9, 2], ["Golem 7", golem, 4, 2]];
    expect((await seenBy(player)).totals).toEqual([["Goblin 1", goblin, 4, 1], ...others]);
    await combatEventsModel.insertEvents([by(one, 2, goblin, "Goblin 2", 5)]);
    expect((await seenBy(player)).totals).toEqual([["Goblin", goblin, 9, 1], ...others]);
    expect((await seenBy(gm)).totals).toEqual([["Goblin 1", goblin, 9, 1], ...others]);
    // The number is part of its own name, also once the template has another.
    await corePool.execute("UPDATE core.entities SET name = 'Colossus' WHERE id = ?", [golem]);
    expect((await seenBy(player)).totals).toEqual([["Goblin", goblin, 9, 1], ...others]);
  });

  test("a disguised copy whose saved name may be a public one stays apart", async () => {
    const { player, ids: [goblin], mira, fight, by, seenBy } = await table("Goblin");
    const old = await fight("Old");
    await setPhase(old, "ended", 1, [mira, encounterEntity(1, { templateId: goblin, ...automatic, displayName: "Goblin 1" }),
      encounterEntity(2, { templateId: goblin, displayName: "Goblin 2" })]);
    await insertAndList([by(old, 1, goblin, "Goblin 1", 3), by(old, 2, goblin, "Goblin 2", 5)]);
    expect((await seenBy(player)).totals).toEqual([["Goblin 1", goblin, 3, 1], [expect.stringMatching(/^Goblin/), null, 5, 1]]);
  });

  test("Chest 6 and Mimic 12 stay apart until a reveal before End makes them 18 over two fights", async () => {
    const { gm, player, ids: [mimic], fight, end, by, seenBy } = await table("Mimic");
    const [one, two, three] = [await fight("One"), await fight("Two"), await fight("Three")];
    const chest = (disguised: boolean) => encounterEntity(1, { templateId: mimic, displayName: "Chest", displayNameSource: "explicit", publicIdentity: { disguised } });
    await end(one, [encounterEntity(1, { templateId: mimic, displayName: undefined })]);
    await end(two, [chest(true)]);
    await combatEventsModel.insertEvents([by(one, 1, mimic, "Mimic", 12), by(two, 1, mimic, "Chest", 6), by(three, 1, mimic, "Chest", 1)]);
    expect((await seenBy(player)).totals).toEqual([["Mimic", mimic, 12, 1], ["Chest", null, 6, 1]]);
    await end(two, [chest(false)]);
    expect((await seenBy(player)).totals).toEqual([["Mimic", mimic, 18, 2]]);
    // A reveal in a later fight leaves an ended one as its players knew it.
    await end(two, [chest(true)]);
    await end(three, [chest(false)]);
    expect((await seenBy(player)).totals).toEqual([["Mimic", mimic, 13, 2], ["Chest", null, 6, 1]]);
    expect((await seenBy(gm)).totals).toEqual([["Mimic", mimic, 19, 3]]);
  });

  test("a hidden target and attacker leave 36 of the party's 41 and 4 unattributed in the totals and by fight", async () => {
    const { gm, player, campaignId, pc, ids: [captain, lookout], fight, end, by, read, seenBy } = await table("Captain", "Lookout");
    const [pass, quiet] = [await fight("Greywatch Pass"), await fight("Watch")];
    const enemies = [encounterEntity(1, { templateId: captain, ...automatic, displayName: "Captain" }),
      encounterEntity(2, { templateId: lookout, ...automatic, displayName: "Lookout", hidden: true })];
    await end(pass, enemies);
    await end(quiet, enemies);
    const from = { source_entity_id: pc, source_name: "Mira" };
    await combatEventsModel.insertEvents([
      hit(pass, campaignId, { ...from, target_entity_id: captain, target_name: "Captain", effective_amount: 36 }),
      hit(pass, campaignId, { ...from, target_instance_id: 2, target_entity_id: lookout, target_name: "Lookout", effective_amount: 5 }),
      by(pass, 2, lookout, "Lookout", 4),
      hit(quiet, campaignId, { ...from, target_instance_id: 2, target_entity_id: lookout, target_name: "Lookout", effective_amount: 0 }),
    ]);
    const [seen, master] = [await read(player), await read(gm)];
    // Mira stood in both. All she did in the second fight is a secret, not that she was there.
    expect(seen.partyStats).toMatchObject([{ damageDealt: 36, damageTaken: 4, encountersParticipated: 2 }]);
    expect(master.partyStats).toMatchObject([{ damageDealt: 41, damageTaken: 4, encountersParticipated: 2 }]);
    expect(seen.encounterTimeline.map(part => part.partyDamageDealt)).toEqual([36, 0]);
    expect(master.encounterTimeline.map(part => part.partyDamageDealt)).toEqual([41, 0]);
    expect(seen.attribution).toMatchObject({ totalDamageEvents: 2, unattributedDamageEvents: 1 });
    expect(master.attribution).toMatchObject({ totalDamageEvents: 4, unattributedDamageEvents: 0 });
    expect(await seenBy(player)).toEqual({ totals: [["Captain", captain, 0, 1]], fights: [[["Captain", captain, 0, 1]], []] });
    expect(JSON.stringify(seen)).not.toContain("Lookout");
  });
});
