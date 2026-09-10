import type {
  CampaignCombatStats,
  CombatantStatsRow,
  CombatEventRecord,
  EncounterCombatStats,
  UpdateCombatEventRequest,
} from "shared/DTO/combatStats.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import { aggregateCombatEvents, computeAttributionSummary } from "shared/domain/encounters/dnd5e/combatEvents.js";
import { HttpError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import campaignModel from "src/api/campaigns/campaignModel.js";
import campaignService from "src/api/campaigns/campaignService.js";
import encounterModel from "src/api/encounter/encounters/encounterModel.js";
import { ENCOUNTER_NOT_FOUND } from "src/api/encounter/encounters/encounterService.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounter/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { getCombatProfiles } from "src/api/encounter/entities/dnd5e/dnd5eEntityModel.js";
import type { EncounterDB } from "src/api/encounter/encounters/types.js";
import type { UserDB } from "src/api/users/types.js";
import encounterRequestQueue from "src/services/encounters/encounterRequestQueue.js";
import combatEventsModel, { type CombatEventDbRow, type CombatEventSourceColumns } from "./combatEventsModel.js";

type StatsUser = Pick<UserDB, "id" | "is_gm">;

export const STATS_AFTER_COMBAT = "Encounter statistics are available after combat ends";
const COMBAT_EVENT_NOT_FOUND = "Combat event not found";
const TOP_THREATS = 5;

function toCombatEventRecord(row: CombatEventDbRow): CombatEventRecord {
  return {
    id: row.id,
    encounterId: row.encounter_id,
    campaignId: row.campaign_id,
    operationVersion: row.operation_version,
    roundNum: row.round_num,
    turnIndex: row.turn_index,
    eventType: row.event_type,
    targetInstanceId: row.target_instance_id,
    targetEntityId: row.target_entity_id,
    targetName: row.target_name,
    targetRole: row.target_role,
    sourceKind: row.source_kind,
    sourceInstanceId: row.source_instance_id,
    sourceEntityId: row.source_entity_id,
    sourceName: row.source_name,
    sourceRole: row.source_role,
    recordedByUserId: row.recorded_by_user_id,
    rawAmount: row.raw_amount,
    effectiveAmount: row.effective_amount,
    tempHpAbsorbed: row.temp_hp_absorbed,
    overkillAmount: row.overkill_amount,
    causedDown: row.caused_down,
    causedKill: row.caused_kill,
    deathSaveOutcome: row.death_save_outcome,
    isVoided: row.is_voided,
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * Party is the player characters; every other combatant counts on the enemy side. Each contribution
 * goes to the side of the role recorded with it, so a character whose role changed is split.
 */
const isPartyRole = (role: CombatantStatsRow["role"]) => role === "pc";
const isEnemyRole = (role: CombatantStatsRow["role"]) => !isPartyRole(role);
const PARTY = { includeRole: isPartyRole };
const ENEMIES = { includeRole: isEnemyRole };

function sideTotals(rows: CombatantStatsRow[]): EncounterCombatStats["partyTotals"] {
  const totals = { damageDealt: 0, damageTaken: 0, healingDone: 0, timesDowned: 0, deaths: 0 };
  for (const row of rows) {
    totals.damageDealt += row.damageDealt;
    totals.damageTaken += row.damageTaken;
    totals.healingDone += row.healingDone;
    totals.timesDowned += row.timesDowned;
    totals.deaths += row.deaths;
  }
  return totals;
}

/**
 * The encounter of this system that the user's campaign access reaches. A missing encounter, one
 * of another system, and one in a campaign the user cannot reach all answer the same 404. Called
 * inside the encounter's queued task, so an archive or membership change made while the request
 * waited applies to it.
 */
async function requireEncounter(user: StatsUser, system: SystemType, encounterId: number): Promise<EncounterDB> {
  const encounter = await encounterModel.getEncounterDetailsById(encounterId);
  if (!encounter || encounter.system !== system) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
  try {
    await campaignService.assertCampaignAccess(user, encounter.campaign_id);
  } catch (error) {
    if (error instanceof NotFoundError) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
    throw error;
  }
  return encounter;
}

const hiddenKey = (encounterId: number, instanceId: number) => `${encounterId}:${instanceId}`;

/**
 * A player's events, with the combatants still hidden in their encounter kept secret: a hit from
 * one reads as unattributed (`unknown`), and an event that targets one is left out, so a visible
 * combatant's damage taken stays whole. A combatant the GM removed before the end has no hidden
 * flag left, so it keeps its name. `hidden` holds `hiddenKey` values.
 */
function withoutHiddenCombatants(events: CombatEventRecord[], hidden: ReadonlySet<string>): CombatEventRecord[] {
  if (hidden.size === 0) return events;
  return events
    .filter((event) => !hidden.has(hiddenKey(event.encounterId, event.targetInstanceId)))
    .map((event): CombatEventRecord => event.sourceKind === "combatant" && event.sourceInstanceId !== null &&
      hidden.has(hiddenKey(event.encounterId, event.sourceInstanceId))
      ? { ...event, sourceKind: "unknown", sourceInstanceId: null, sourceEntityId: null, sourceName: null, sourceRole: null }
      : event);
}

/**
 * An encounter's statistics and log. GMs read them in any phase, voided events included so they can
 * be restored. Players read them only once combat has ended, without voided events and without
 * naming a combatant that is still hidden (`withoutHiddenCombatants`). The access check, the phase
 * check and the event read run in the encounter's request queue, so a reset and restart cannot slip
 * running events past a player's ended check.
 */
async function getEncounterStats(user: StatsUser, system: SystemType, encounterId: number): Promise<EncounterCombatStats> {
  return encounterRequestQueue.enqueue(encounterId, async () => {
    const encounter = await requireEncounter(user, system, encounterId);
    const snapshot = await dnd5eEncounterSnapshotsModel.getSnapshot(encounterId);
    if (!snapshot) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
    if (!user.is_gm && snapshot.phase !== "ended") throw new HttpError(403, STATS_AFTER_COMBAT);

    const recorded = (await combatEventsModel.listByEncounterId(encounterId, { includeVoided: Boolean(user.is_gm) }))
      .map(toCombatEventRecord);
    const events = user.is_gm ? recorded : withoutHiddenCombatants(recorded, new Set(
      snapshot.entityStates.filter((state) => state.hidden).map((state) => hiddenKey(encounterId, state.instanceId)),
    ));
    const combatants = aggregateCombatEvents(events, "encounter");

    return {
      encounterId,
      campaignId: encounter.campaign_id,
      encounterName: encounter.name,
      phase: snapshot.phase,
      totalRounds: snapshot.currentRound,
      partyTotals: sideTotals(aggregateCombatEvents(events, "encounter", PARTY)),
      enemyTotals: sideTotals(aggregateCombatEvents(events, "encounter", ENEMIES)),
      combatants,
      attribution: computeAttributionSummary(events),
      events,
    };
  });
}

const CLEARED_SOURCE = { source_instance_id: null, source_entity_id: null, source_name: null, source_role: null };

/**
 * Re-attributes, voids or restores one of the encounter's events and returns it. A combatant source
 * must be in the encounter now; its template, name and role are recorded as derivation records them.
 * Runs in the encounter's request queue, so the access check, the lookup and the write cannot
 * straddle an archive, a reset or another correction.
 */
async function updateCombatEvent(
  user: StatsUser,
  system: SystemType,
  encounterId: number,
  eventId: number,
  patch: UpdateCombatEventRequest,
): Promise<CombatEventRecord> {
  return encounterRequestQueue.enqueue(encounterId, async () => {
    await requireEncounter(user, system, encounterId);
    if (!(await combatEventsModel.findByIdInEncounter(encounterId, eventId))) {
      throw new NotFoundError(COMBAT_EVENT_NOT_FOUND);
    }

    let source: CombatEventSourceColumns | undefined;
    if (patch.source?.kind === "combatant") {
      const { instanceId } = patch.source;
      const snapshot = await dnd5eEncounterSnapshotsModel.getSnapshot(encounterId);
      const entity = snapshot?.entityStates.find((state) => state.instanceId === instanceId);
      if (!entity) throw new ValidationError("The source is not a combatant in this encounter");
      const [profile] = await getCombatProfiles([entity.templateId]);
      if (!profile) throw new ValidationError("The source combatant's entity no longer exists");
      source = {
        source_kind: "combatant",
        source_instance_id: entity.instanceId,
        source_entity_id: entity.templateId,
        source_name: entity.displayName ?? profile.name,
        source_role: profile.role,
      };
    } else if (patch.source) {
      source = { source_kind: patch.source.kind, ...CLEARED_SOURCE };
    }

    const updated = await combatEventsModel.updateEvent(encounterId, eventId, { source, is_voided: patch.isVoided });
    if (!updated) throw new NotFoundError(COMBAT_EVENT_NOT_FOUND);
    return toCombatEventRecord(updated);
  });
}

/**
 * Campaign-wide statistics from encounters whose combat has ended. A GM may add running encounters;
 * a player asking for them is refused. Encounters, events and, for a player, the combatants still
 * hidden are read from one consistent view.
 */
async function getCampaignStats(
  user: StatsUser,
  campaignId: number,
  options: { includeRunning?: boolean } = {},
): Promise<CampaignCombatStats> {
  await campaignService.assertCampaignAccess(user, campaignId);
  if (options.includeRunning && !user.is_gm) {
    throw new HttpError(403, "Only a GM can include running encounters");
  }
  const includeRunning = Boolean(options.includeRunning);
  const campaign = await campaignModel.getCampaignById(campaignId);
  if (!campaign) throw new NotFoundError("Campaign not found");

  const { encounters, rows, hiddenRows } = await combatEventsModel.withConsistentRead(async (executor) => ({
    encounters: await combatEventsModel.listCampaignStatsEncounters(campaignId, { includeRunning }, executor),
    rows: await combatEventsModel.listByCampaignId(campaignId, { includeRunning }, executor),
    hiddenRows: user.is_gm ? [] : await combatEventsModel.listHiddenInstances(campaignId, { includeRunning }, executor),
  }));

  const events = withoutHiddenCombatants(
    rows.map(toCombatEventRecord),
    new Set(hiddenRows.map((row) => hiddenKey(row.encounter_id, row.instance_id))),
  );
  const party = aggregateCombatEvents(events, "campaign", PARTY);
  const enemies = aggregateCombatEvents(events, "campaign", ENEMIES);
  const enemyTotals = sideTotals(enemies);

  const eventsByEncounter = new Map<number, CombatEventRecord[]>();
  for (const event of events) {
    const list = eventsByEncounter.get(event.encounterId) ?? [];
    list.push(event);
    eventsByEncounter.set(event.encounterId, list);
  }

  return {
    campaignId,
    campaignName: campaign.name,
    encountersCompleted: encounters.filter((encounter) => encounter.encounter_phase === "ended").length,
    totalRounds: encounters.reduce((sum, encounter) => sum + encounter.total_rounds, 0),
    includesRunning: includeRunning,
    partyStats: party,
    enemySummary: {
      totalDamageDealt: enemyTotals.damageDealt,
      totalDamageTaken: enemyTotals.damageTaken,
      totalKilled: enemyTotals.deaths,
      topThreats: enemies
        .filter((row) => row.damageDealt > 0)
        .sort((a, b) => b.damageDealt - a.damageDealt)
        .slice(0, TOP_THREATS),
    },
    encounterTimeline: encounters.map((encounter) => {
      const partyTotals = sideTotals(aggregateCombatEvents(eventsByEncounter.get(encounter.encounter_id) ?? [], "encounter", PARTY));
      return {
        encounterId: encounter.encounter_id,
        encounterName: encounter.encounter_name,
        totalRounds: encounter.total_rounds,
        partyDamageDealt: partyTotals.damageDealt,
        partyDamageTaken: partyTotals.damageTaken,
        partyDowns: partyTotals.timesDowned,
        createdAt: encounter.encounter_created_at.toISOString(),
      };
    }),
    attribution: computeAttributionSummary(events),
  };
}

export default {
  getEncounterStats,
  updateCombatEvent,
  getCampaignStats,
};
