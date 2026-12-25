import type {
  CampaignCombatStats,
  CombatEventCredit,
  CombatEventRecord,
  CombatEventSource,
  EncounterCombatStats,
  UpdateCombatEventRequest,
} from "shared/DTO/combatStats.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import { aggregateCombatEvents, computeAttributionSummary, countFightsStoodIn, creditOf, pcRowsAtEnd, sumBySide } from "shared/domain/encounters/dnd5e/combatEvents.js";
import { creditAt, type CreditBoard, explicitName, uncredited } from "shared/domain/encounters/dnd5e/combat/credit.js";
import { hasPublicName } from "shared/domain/encounters/dnd5e/publicIdentity.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { HttpError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import campaignModel from "src/api/campaigns/campaignModel.js";
import campaignService from "src/api/campaigns/campaignService.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import { ENCOUNTER_NOT_FOUND } from "src/api/encounters/encounterService.js";
import dnd5eEncounterSnapshotsModel from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { getCombatProfiles } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import type { EncounterDB } from "src/api/encounters/types.js";
import type { UserDB } from "src/api/users/types.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import { dnd5ePool, type SqlExecutor } from "src/db.js";
import { boardAt } from "src/services/encounters/dnd5e/history/boardAt.js";
import { membersOutOfSight, runMembers } from "src/services/encounters/dnd5e/history/publicNames.js";
import { templatesAt } from "src/services/encounters/dnd5e/history/templatesAt.js";
import encounterRequestQueue from "src/services/encounters/encounterRequestQueue.js";
import { eventsForPlayer, recordedRoles, toCombatEventRecord } from "./combatEventRecords.js";
import combatEventsModel, { type CombatEventSourceColumns } from "./combatEventsModel.js";

type StatsUser = Pick<UserDB, "id" | "is_gm">;

const STATS_AFTER_COMBAT = "Encounter statistics are available after combat ends";
const COMBAT_EVENT_NOT_FOUND = "Combat event not found";
const TOP_THREATS = 5;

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

function byEncounter(events: readonly CombatEventRecord[]) {
  const lists = new Map<number, CombatEventRecord[]>();
  for (const event of events) {
    const list = lists.get(event.encounterId) ?? [];
    list.push(event);
    lists.set(event.encounterId, list);
  }
  return lists;
}

/** One encounter's events as a player may read them, named as on their board. Pass all of them, and any voided
 * ones in `evidence`: those still tell who was a PC. */
async function forPlayer(state: DnD5eEncounterState, events: readonly CombatEventRecord[], db: SqlExecutor, evidence = events) {
  const ids = new Set(state.entityStates.map((row) => row.templateId));
  for (const { targetEntityId, sourceEntityId } of events) {
    for (const id of [targetEntityId, sourceEntityId]) if (id !== null) ids.add(id);
  }
  const profiles = new Map((await getCombatProfiles([...ids], db)).map((profile) => [profile.id, profile]));
  const roleInEvents = recordedRoles(evidence);
  let known = runMembers(state, [], profiles, roleInEvents);
  // Only the fight's history still knows someone who has left, whether they are named or only part of a group,
  // and who was a PC in a fight that ended before its identities were kept.
  const mentioned = events.flatMap(({ targetInstanceId, sourceInstanceId, targetGroup, sourceGroup }) =>
    [targetInstanceId, sourceInstanceId, ...targetGroup?.memberIds ?? [], ...sourceGroup?.memberIds ?? []]);
  const legacy = state.phase === "ended" && !state.finalIdentities;
  if (legacy || mentioned.some((id) => id !== null && known.identity(id) === undefined)) {
    const run = await actionModel.currentRun(state.id, db);
    if (run) known = runMembers(state, await actionModel.listAfter(run, 0, db), profiles, roleInEvents);
  }
  const namedAsCreature = new Set([...known.members.values()]
    .filter((member) => known.identity(member.instanceId) && !hasPublicName(member)).map((member) => member.instanceId));
  return {
    /** The name players know someone by, without the number of an automatic one. */
    unnumbered(instanceId: number) {
      const member = known.members.get(instanceId);
      const name = known.identity(instanceId)?.name;
      const template = member && profiles.get(member.templateId)?.name;
      // Without a saved name, or under the plain template name, it was never numbered.
      if (member?.displayName === undefined || name === template || explicitName(member, template) !== undefined) return name;
      return name?.replace(/ \d+$/, "");
    },
    events: eventsForPlayer(events, known.outOfSight, known.identity, { evidence, namedAsCreature }),
    ...(legacy && { recordedPcs: state.entityStates.map((row) => row.instanceId)
      .filter((id) => !known.outOfSight.has(id) && known.roleThen(id) === "pc") }),
  };
}

/** The same across encounters, keeping their order. Pass the voided events too: only the rest are returned. */
async function allForPlayer(recorded: readonly CombatEventRecord[], db: SqlExecutor) {
  const permitted: CombatEventRecord[] = [];
  const names = new Map<number, (instanceId: number) => string | undefined>();
  for (const [encounterId, own] of byEncounter(recorded)) {
    const effective = own.filter((event) => !event.isVoided);
    const state = effective.length ? await dnd5eEncounterSnapshotsModel.getSnapshot(encounterId, db) : null;
    if (!state) continue;
    const { events, unnumbered } = await forPlayer(state, effective, db, own);
    permitted.push(...events);
    names.set(encounterId, unnumbered);
  }
  return { events: permitted, unnumbered: (encounterId: number, instanceId: number) => names.get(encounterId)?.(instanceId) };
}

/**
 * An encounter's statistics and log. GMs read them in any phase, voided events included so they can
 * be restored. Players read them only once combat has ended, without voided events and without
 * naming a combatant that is still hidden (`eventsForPlayer`). The access check, the phase
 * check and the event read run in the encounter's request queue, so a reset and restart cannot slip
 * running events past a player's ended check.
 */
async function getEncounterStats(user: StatsUser, system: SystemType, encounterId: number): Promise<EncounterCombatStats> {
  return encounterRequestQueue.enqueue(encounterId, async () => {
    const encounter = await requireEncounter(user, system, encounterId);
    const snapshot = await dnd5eEncounterSnapshotsModel.getSnapshot(encounterId);
    if (!snapshot) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
    if (!user.is_gm && snapshot.phase !== "ended") throw new HttpError(403, STATS_AFTER_COMBAT);

    const recorded = (await combatEventsModel.listByEncounterId(encounterId, { includeVoided: true }))
      .map(toCombatEventRecord);
    const { events, recordedPcs } = user.is_gm ? { events: recorded, recordedPcs: undefined }
      : await forPlayer(snapshot, recorded.filter((event) => !event.isVoided), dnd5ePool, recorded);
    const combatants = aggregateCombatEvents(events, "encounter");
    const run = await actionModel.currentRun(encounterId, dnd5ePool);
    const hiddenAtEnd = user.is_gm && snapshot.phase === "ended"
      ? [...membersOutOfSight(snapshot, run ? await actionModel.listAfter(run, 0, dnd5ePool) : [])] : undefined;

    return {
      encounterId,
      runId: run?.runId ?? null,
      campaignId: encounter.campaign_id,
      encounterName: encounter.name,
      phase: snapshot.phase,
      totalRounds: snapshot.currentRound,
      sideTotals: sumBySide(combatants),
      combatants,
      attribution: computeAttributionSummary(events),
      events,
      ...(recordedPcs && { recordedPcs }),
      ...(hiddenAtEnd && { hiddenAtEnd }),
    };
  });
}

const toSourceColumns = (credit: CombatEventCredit): CombatEventSourceColumns => ({
  source_kind: credit.kind, source_instance_id: credit.instanceId, source_entity_id: credit.entityId,
  source_name: credit.name, source_role: credit.role, source_side: credit.side, source_group: credit.group,
});

const isChoice = (source: CombatEventSource, credit: CombatEventCredit) => {
  switch (source.kind) {
    case "combatant": return credit.instanceId === source.instanceId;
    case "group": return credit.kind === "group" && credit.group?.id === source.groupId;
    default: return credit.kind === source.kind;
  }
};

/**
 * The credit a GM's choice stands for, using names, sides and groups as they were when the event
 * happened. Editing a template or making it a PC changes none of them. A group since split, renamed or gone can therefore still be chosen, and one made later
 * cannot. A combatant the fight only gained later, or one in an event from before actions were
 * recorded, gets individual credit without a side.
 */
async function resolveCredit(source: CombatEventSource, event: CombatEventRecord): Promise<CombatEventCredit> {
  if (source.kind === "environment" || source.kind === "unknown") return uncredited(source.kind);
  const { encounterId, operationVersion, actor } = event;
  const snapshot = await dnd5eEncounterSnapshotsModel.getSnapshot(encounterId);
  if (!snapshot) throw new NotFoundError(ENCOUNTER_NOT_FOUND);
  const run = await actionModel.currentRun(encounterId, dnd5ePool);
  const history = run ? await actionModel.listAfter(run, 0, dnd5ePool) : [];
  const then = boardAt(snapshot, history, operationVersion);
  const now: CreditBoard = { members: rosterState(snapshot).entityStates, groups: [] };
  // An event can name a combatant or group its own operation added.
  const boards = then ? [then.before, then.after, now] : [now];
  const current = new Map((await getCombatProfiles([...new Set(boards.flatMap((board) => board.members.map((row) => row.templateId)))]))
    .map((profile) => [profile.id, profile]));
  const profiles = templatesAt(event, then?.before, history.find(({ version }) => version === operationVersion), current);
  for (const board of boards) {
    const credit = creditAt(board, source, profiles);
    if (!credit) continue;
    if (board === now) return { ...credit, side: null };
    // Choosing a group never names an attacker, but one already named stays known.
    const named = source.kind === "group" && actor && credit.group!.memberIds.includes(actor.instanceId);
    return (named && creditAt(board, { kind: "combatant", instanceId: actor.instanceId }, profiles)) || credit;
  }
  if (source.kind === "group") throw new ValidationError("The source is not a group with shared credit at that point in the fight");
  const known = boards.some((board) => board.members.some((row) => row.instanceId === source.instanceId));
  throw new ValidationError(known ? "The source combatant's entity no longer exists" : "The source is not a combatant in this encounter");
}

/**
 * Re-attributes, voids or restores one of the encounter's events and returns it. Only this result's
 * statistics change, never the named attacker, HP or another recipient. The first correction keeps the
 * recorded credit, and choosing that again restores it exactly.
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
    const row = await combatEventsModel.findByIdInEncounter(encounterId, eventId);
    if (!row) throw new NotFoundError(COMBAT_EVENT_NOT_FOUND);

    let correction: { source: CombatEventSourceColumns; corrected_from: CombatEventCredit | null } | undefined;
    if (patch.source) {
      const event = toCombatEventRecord(row);
      const recorded = event.correctedFrom ?? creditOf(event);
      const same = isChoice(patch.source, recorded);
      correction = {
        source: toSourceColumns(same ? recorded : await resolveCredit(patch.source, event)),
        corrected_from: same ? null : recorded,
      };
    }

    const updated = await combatEventsModel.updateEvent(encounterId, eventId, { ...correction, is_voided: patch.isVoided });
    if (!updated) throw new NotFoundError(COMBAT_EVENT_NOT_FOUND);
    return toCombatEventRecord(updated);
  });
}

/**
 * Campaign-wide statistics from encounters whose combat has ended. A GM may add running encounters;
 * a player asking for them is refused. Encounters, events and, for a player, the boards that hide and
 * name combatants are read from one consistent view.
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

  const { encounters, events, unnumbered, completions, pcsAtEnd } = await combatEventsModel.withConsistentRead(async (executor) => {
    const encounters = await combatEventsModel.listCampaignStatsEncounters(campaignId, { includeRunning }, executor);
    const recorded = (await combatEventsModel.listByCampaignId(campaignId, { includeRunning, includeVoided: !user.is_gm }, executor)).map(toCombatEventRecord);
    const runs = await actionModel.listCompletions(encounters.map(row => row.encounter_id), executor);
    const completions = new Map(runs.map(run => [run.encounterId, run]));
    const boards = await dnd5eEncounterSnapshotsModel.listFinalBoards(encounters.map(row => row.encounter_id), executor);
    const pcsAtEnd = new Map(boards.map(board => [board.encounterId, pcRowsAtEnd(board)]));
    return { encounters, completions, pcsAtEnd, ...(user.is_gm ? { events: recorded, unnumbered: undefined } : await allForPlayer(recorded, executor)) };
  });
  await campaignService.assertCampaignAccess(user, campaignId);
  const combatants = aggregateCombatEvents(events, "campaign", unnumbered);
  const eventsByEncounter = byEncounter(events);
  const fights = new Map(encounters.map(({ encounter_id: id }) => [id, {
    combatants: aggregateCombatEvents(eventsByEncounter.get(id) ?? [], "campaign", unnumbered), pcsAtEnd: pcsAtEnd.get(id) ?? [],
  }]));
  countFightsStoodIn(combatants, [...fights.values()]);
  const enemies = combatants.filter((row) => row.side === "enemy");
  const enemyTotals = sumBySide(enemies).enemy;

  return {
    campaignId,
    campaignName: campaign.name,
    encountersCompleted: encounters.filter((encounter) => encounter.encounter_phase === "ended").length,
    totalRounds: encounters.reduce((sum, encounter) => sum + encounter.total_rounds, 0),
    includesRunning: includeRunning,
    partyStats: combatants.filter((row) => row.side === "party"),
    combatants,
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
      const run = completions.get(encounter.encounter_id);
      const fight = fights.get(encounter.encounter_id)?.combatants ?? [];
      const partyTotals = sumBySide(fight).party;
      return {
        encounterId: encounter.encounter_id,
        encounterName: encounter.encounter_name,
        runId: run?.runId ?? null,
        endedAt: encounter.encounter_phase === "ended" ? run?.endedAt ?? null : null,
        phase: encounter.encounter_phase,
        combatants: fight,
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
