import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { describe, expect, test } from "vitest";
import { corePool, withTransaction } from "src/db.js";
import encounterService from "src/api/encounters/encounterService.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import combatEventsModel, { type InsertCombatEventRow } from "src/api/encounters/stats/combatEventsModel.js";
import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import { createCampaign, createGm } from "../../support/factories.js";

type Gm = Awaited<ReturnType<typeof createGm>>;

/** An encounter created through the service (so its snapshot exists), moved to `phase`. */
async function createEncounter(gm: Gm, campaignId: number, name: string, phase: EncounterPhase = "ended", currentRound = 3) {
  const id = await encounterService.insertEncounter("dnd5e", {
    system_id: await encounterService.getSystemId("dnd5e"),
    campaign_id: campaignId,
    name,
    gm_notes: [],
  }, gm.user);
  const snapshot = await dnd5eEncounterSnapshotsModel.getSnapshot(id);
  if (!snapshot) throw new Error("encounter has no snapshot");
  await dnd5eEncounterSnapshotsModel.saveSnapshot(id, { ...snapshot, phase, currentRound });
  return id;
}

async function createCoreEntity(name: string): Promise<number> {
  const [result] = await corePool.execute<ResultSetHeader>("INSERT INTO core.entities (name) VALUES (?)", [name]);
  return result.insertId;
}

function damageEvent(encounterId: number, campaignId: number, overrides: Partial<InsertCombatEventRow> = {}): InsertCombatEventRow {
  return {
    encounter_id: encounterId,
    campaign_id: campaignId,
    operation_version: 1,
    round_num: 1,
    turn_index: 0,
    event_type: "damage",
    target_instance_id: 2,
    target_entity_id: null,
    target_name: "Goblin",
    target_role: "creature",
    target_side: null,
    target_group: null,
    source_kind: "combatant",
    source_instance_id: 1,
    source_entity_id: null,
    source_name: "Aria",
    source_role: "pc",
    source_side: null,
    source_group: null,
    actor: null,
    recorded_by_user_id: null,
    raw_amount: 9,
    effective_amount: 7,
    temp_hp_absorbed: 0,
    overkill_amount: 2,
    caused_down: true,
    caused_kill: true,
    death_save_outcome: null,
    ...overrides,
  };
}

async function setup() {
  const gm = await createGm();
  const campaign = await createCampaign(gm.user);
  return { gm, campaignId: campaign.id };
}

describe("recording combat events", () => {
  test("recorded events read back with every column, in recorded order", async () => {
    const { gm, campaignId } = await setup();
    const encounterId = await createEncounter(gm, campaignId, "Ambush", "running");
    const target = await createCoreEntity("Goblin");
    const source = await createCoreEntity("Aria");
    const hit = damageEvent(encounterId, campaignId, {
      target_entity_id: target, source_entity_id: source, recorded_by_user_id: gm.user.id,
    });
    const save = damageEvent(encounterId, campaignId, {
      operation_version: 2, round_num: 2, turn_index: 1, event_type: "death_save",
      target_name: "Aria", target_role: "pc", source_kind: "unknown", source_instance_id: null,
      source_name: null, source_role: null, raw_amount: 0, effective_amount: 0, overkill_amount: 0,
      caused_down: false, caused_kill: false, death_save_outcome: "failure",
    });

    await combatEventsModel.insertEvents([hit, save]);
    await combatEventsModel.insertEvents([]);

    const events = await combatEventsModel.listByEncounterId(encounterId);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ ...hit, is_voided: false });
    expect(events[1]).toMatchObject({ ...save, is_voided: false });
    expect(events[0].id).toBeLessThan(events[1].id);
    expect(events[0].created_at).toBeInstanceOf(Date);
  });

  test("events inserted in a transaction that fails are rolled back", async () => {
    const { gm, campaignId } = await setup();
    const encounterId = await createEncounter(gm, campaignId, "Ambush", "running");

    await expect(withTransaction(corePool, async (connection) => {
      await combatEventsModel.insertEvents([damageEvent(encounterId, campaignId)], connection);
      throw new Error("snapshot write failed");
    })).rejects.toThrow("snapshot write failed");
    expect(await combatEventsModel.listByEncounterId(encounterId)).toEqual([]);

    await withTransaction(corePool, (connection) =>
      combatEventsModel.insertEvents([damageEvent(encounterId, campaignId)], connection));
    expect(await combatEventsModel.listByEncounterId(encounterId)).toHaveLength(1);
  });

  test("resetting an encounter clears only its own events", async () => {
    const { gm, campaignId } = await setup();
    const reset = await createEncounter(gm, campaignId, "Reset", "running");
    const kept = await createEncounter(gm, campaignId, "Kept", "running");
    await combatEventsModel.insertEvents([damageEvent(reset, campaignId), damageEvent(kept, campaignId)]);

    await withTransaction(corePool, (connection) => combatEventsModel.deleteByEncounterId(reset, connection));

    expect(await combatEventsModel.listByEncounterId(reset)).toEqual([]);
    expect(await combatEventsModel.listByEncounterId(kept)).toHaveLength(1);
  });

  test("deleting an encounter deletes its events", async () => {
    const { gm, campaignId } = await setup();
    const encounterId = await createEncounter(gm, campaignId, "Doomed");
    await combatEventsModel.insertEvents([damageEvent(encounterId, campaignId)]);

    await corePool.execute("DELETE FROM core.encounters WHERE id = ?", [encounterId]);

    const [rows] = await corePool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS count FROM dnd5e.combat_events WHERE encounter_id = ?", [encounterId]);
    expect(Number(rows[0].count)).toBe(0);
  });

  test("deleting an entity keeps its events with the recorded names", async () => {
    const { gm, campaignId } = await setup();
    const encounterId = await createEncounter(gm, campaignId, "Ambush");
    const target = await createCoreEntity("Goblin");
    const source = await createCoreEntity("Aria");
    await combatEventsModel.insertEvents([damageEvent(encounterId, campaignId, { target_entity_id: target, source_entity_id: source })]);

    await corePool.execute("DELETE FROM core.entities WHERE id IN (?, ?)", [target, source]);

    const [event] = await combatEventsModel.listByEncounterId(encounterId);
    expect(event).toMatchObject({
      target_entity_id: null, target_name: "Goblin", source_entity_id: null, source_name: "Aria", source_instance_id: 1,
    });
  });
});

describe("reading a campaign's events", () => {
  test("only ended encounters count, unless running ones are asked for; setup and voided events never count", async () => {
    const { gm, campaignId } = await setup();
    const ended = await createEncounter(gm, campaignId, "Ended fight", "ended", 4);
    const running = await createEncounter(gm, campaignId, "Running fight", "running", 2);
    const setupEncounter = await createEncounter(gm, campaignId, "Planned fight", "setup", 0);
    const other = await setup();
    const otherCampaign = await createEncounter(other.gm, other.campaignId, "Elsewhere", "ended");
    await combatEventsModel.insertEvents([
      damageEvent(ended, campaignId, { raw_amount: 5 }),
      damageEvent(ended, campaignId, { raw_amount: 99 }),
      damageEvent(running, campaignId, { raw_amount: 6 }),
      damageEvent(setupEncounter, campaignId, { raw_amount: 7 }),
      damageEvent(otherCampaign, other.campaignId, { raw_amount: 8 }),
      damageEvent(otherCampaign, campaignId, { raw_amount: 9 }),
    ]);
    const [, typo] = await combatEventsModel.listByEncounterId(ended);
    await combatEventsModel.updateEvent(ended, typo.id, { is_voided: true });

    const endedOnly = await combatEventsModel.listByCampaignId(campaignId);
    expect(endedOnly.map((event) => event.raw_amount)).toEqual([5]);
    expect(endedOnly[0]).toMatchObject({
      encounter_id: ended, encounter_name: "Ended fight", encounter_phase: "ended", total_rounds: 4,
    });
    expect(endedOnly[0].encounter_created_at).toBeInstanceOf(Date);

    const withRunning = await combatEventsModel.listByCampaignId(campaignId, { includeRunning: true });
    expect(withRunning.map((event) => [event.raw_amount, event.encounter_phase, event.total_rounds]))
      .toEqual([[5, "ended", 4], [6, "running", 2]]);
  });
});

describe("GM corrections", () => {
  test("re-attributing and voiding an event persist, and voided events show only when asked for", async () => {
    const { gm, campaignId } = await setup();
    const encounterId = await createEncounter(gm, campaignId, "Ambush", "running");
    const ogre = await createCoreEntity("Ogre");
    await combatEventsModel.insertEvents([damageEvent(encounterId, campaignId)]);
    const [event] = await combatEventsModel.listByEncounterId(encounterId);

    const reattributed = await combatEventsModel.updateEvent(encounterId, event.id, {
      source: { source_kind: "combatant", source_instance_id: 5, source_entity_id: ogre, source_name: "Ogre", source_role: "creature", source_side: "enemy", source_group: null },
    });
    expect(reattributed).toMatchObject({
      id: event.id, source_kind: "combatant", source_instance_id: 5, source_entity_id: ogre,
      source_name: "Ogre", source_role: "creature", is_voided: false, raw_amount: 9,
    });

    const environment = await combatEventsModel.updateEvent(encounterId, event.id, {
      source: { source_kind: "environment", source_instance_id: null, source_entity_id: null, source_name: null, source_role: null, source_side: null, source_group: null },
      is_voided: true,
    });
    expect(environment).toMatchObject({ source_kind: "environment", source_entity_id: null, source_name: null, is_voided: true });
    expect(await combatEventsModel.listByEncounterId(encounterId)).toEqual([]);
    expect(await combatEventsModel.listByEncounterId(encounterId, { includeVoided: true })).toEqual([environment]);

    const restored = await combatEventsModel.updateEvent(encounterId, event.id, { is_voided: false });
    expect(restored).toMatchObject({ is_voided: false, source_kind: "environment" });
    expect(await combatEventsModel.findByIdInEncounter(encounterId, event.id)).toEqual(restored);
  });

  test("an event addressed through another encounter is neither found nor changed", async () => {
    const { gm, campaignId } = await setup();
    const owner = await createEncounter(gm, campaignId, "Owner", "running");
    const stranger = await createEncounter(gm, campaignId, "Stranger", "running");
    await combatEventsModel.insertEvents([damageEvent(owner, campaignId)]);
    const [event] = await combatEventsModel.listByEncounterId(owner);

    expect(await combatEventsModel.findByIdInEncounter(stranger, event.id)).toBeNull();
    expect(await combatEventsModel.updateEvent(stranger, event.id, { is_voided: true })).toBeNull();
    expect(await combatEventsModel.findByIdInEncounter(owner, event.id)).toEqual(event);
  });
});
