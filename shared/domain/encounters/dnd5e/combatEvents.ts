import type { AttributionSummary, CombatantStatsRow, CombatEventRecord } from "shared/DTO/combatStats.js";
import type { DnD5eEncounterState } from "./encounter.js";
import type { DnD5eEntityDetails, DnD5eEntityState } from "./entity.js";
import { isEntityEvent, type DnD5eEncounterEvent, type EntityEvent } from "./events/types.js";
import { usesDeathSaves } from "./settings.js";
import { controlsEntity, type EncounterViewer, isInPlay } from "./view.js";

type CombatEventProfile = Pick<DnD5eEntityDetails, "name" | "role" | "settings" | "controllerUserIds">;

interface CombatEventContext {
  campaignId: number;
  operationVersion: number;
  recordedBy: EncounterViewer;
  profilesByTemplateId: ReadonlyMap<number, CombatEventProfile>;
}

export type DerivedCombatEvent = Omit<CombatEventRecord, "id" | "isVoided" | "createdAt">;

type CombatEffect = Pick<DerivedCombatEvent, "eventType"> & Partial<Pick<DerivedCombatEvent,
  "rawAmount" | "effectiveAmount" | "tempHpAbsorbed" | "overkillAmount" | "causedDown" | "causedKill" | "deathSaveOutcome"
>>;

function deriveEffects(
  event: EntityEvent,
  before: DnD5eEntityState,
  after: DnD5eEntityState,
  profile: CombatEventProfile | undefined,
): CombatEffect[] {
  const reachedZero = before.currentHp > 0 && after.currentHp === 0;
  const recoveredHp = before.currentHp === 0 && after.currentHp > 0;

  switch (event.type) {
    case "damage": {
      const { amount: rawAmount } = event.values;
      const tempHpAbsorbed = before.tempHp - after.tempHp;
      const effectiveAmount = before.currentHp - after.currentHp;
      const downed = reachedZero && profile !== undefined && usesDeathSaves(profile);
      return [{
        eventType: "damage",
        rawAmount,
        tempHpAbsorbed,
        effectiveAmount,
        overkillAmount: Math.max(0, rawAmount - tempHpAbsorbed - effectiveAmount),
        causedDown: downed,
        causedKill: reachedZero && !downed,
      }];
    }
    case "heal": {
      const { amount: rawAmount } = event.values;
      const effectiveAmount = after.currentHp - before.currentHp;
      const effects: CombatEffect[] = [{
        eventType: "heal",
        rawAmount,
        effectiveAmount,
        overkillAmount: Math.max(0, rawAmount - effectiveAmount),
      }];
      if (recoveredHp) effects.push({ eventType: "revived" });
      return effects;
    }
    case "setTempHp":
      return after.tempHp > before.tempHp
        ? [{ eventType: "temp_hp", rawAmount: after.tempHp, effectiveAmount: after.tempHp - before.tempHp }]
        : [];
    case "setHp":
    case "setCurrentHp":
      if (reachedZero) {
        return [{ eventType: profile && usesDeathSaves(profile) ? "downed" : "killed" }];
      }
      return recoveredHp ? [{ eventType: "revived" }] : [];
    case "setDeathSaves": {
      const effects: CombatEffect[] = [];
      for (let count = before.deathSaveSuccesses; count < after.deathSaveSuccesses; count++) {
        effects.push({ eventType: "death_save", deathSaveOutcome: "success" });
      }
      for (let count = before.deathSaveFailures; count < after.deathSaveFailures; count++) {
        effects.push({ eventType: "death_save", deathSaveOutcome: "failure" });
      }
      if (before.deathSaveFailures < 3 && after.deathSaveFailures === 3) {
        effects.push({ eventType: "killed" });
      }
      return effects;
    }
    case "restoreFromGrave":
      return before.inGrave && !after.inGrave && after.currentHp > 0 ? [{ eventType: "revived" }] : [];
    default:
      return [];
  }
}

/** Derive rows for one applied event using the two snapshots around that reducer step. */
export function deriveCombatEventsFromStep(
  beforeState: DnD5eEncounterState,
  afterState: DnD5eEncounterState,
  event: DnD5eEncounterEvent,
  context: CombatEventContext,
): DerivedCombatEvent[] {
  if (beforeState.phase !== "running" || !isEntityEvent(event)) return [];

  const before = beforeState.entityStates.find(entity => entity.instanceId === event.values.targetId);
  const after = afterState.entityStates.find(entity => entity.instanceId === event.values.targetId);
  if (!before || !after) return [];

  const targetProfile = context.profilesByTemplateId.get(before.templateId);
  const effects = deriveEffects(event, before, after, targetProfile);
  if (effects.length === 0) return [];
  if (!targetProfile) throw new Error(`Missing combat profile for target template ${before.templateId}`);

  const source = event.type === "damage" || event.type === "heal" || event.type === "setTempHp"
    ? event.values.source
    : undefined;
  const sourceEntity = source?.kind === "combatant"
    ? beforeState.entityStates.find(entity => entity.instanceId === source.instanceId)
    : undefined;
  const sourceProfile = sourceEntity && context.profilesByTemplateId.get(sourceEntity.templateId);
  // A stale selection loses credit without affecting the already authorized HP change.
  const canCredit = sourceEntity && sourceProfile &&
    (context.recordedBy.isGm || (isInPlay(sourceEntity) && controlsEntity(context.recordedBy, sourceProfile)));
  const attributedSource = canCredit ? {
    sourceInstanceId: sourceEntity.instanceId,
    sourceEntityId: sourceEntity.templateId,
    sourceName: sourceEntity.displayName ?? sourceProfile.name,
    sourceRole: sourceProfile.role,
  } : null;

  return effects.map(effect => ({
    encounterId: beforeState.id,
    campaignId: context.campaignId,
    operationVersion: context.operationVersion,
    roundNum: beforeState.currentRound,
    turnIndex: beforeState.currentTurn,
    recordedByUserId: context.recordedBy.userId ?? null,
    targetInstanceId: before.instanceId,
    targetEntityId: before.templateId,
    targetName: before.displayName ?? targetProfile.name,
    targetRole: targetProfile.role,
    sourceKind: attributedSource ? "combatant" : source?.kind === "environment" ? "environment" : "unknown",
    sourceInstanceId: attributedSource?.sourceInstanceId ?? null,
    sourceEntityId: attributedSource?.sourceEntityId ?? null,
    sourceName: attributedSource?.sourceName ?? null,
    sourceRole: attributedSource?.sourceRole ?? null,
    rawAmount: 0,
    effectiveAmount: 0,
    tempHpAbsorbed: 0,
    overkillAmount: 0,
    causedDown: false,
    causedKill: false,
    deathSaveOutcome: null,
    ...effect,
  }));
}

type CombatantIdentity = Pick<CombatantStatsRow, "instanceId" | "entityId" | "name" | "role">;

export interface AggregateCombatEventsOptions {
  /**
   * Credits only the source and target contributions whose recorded role passes, for one side of a
   * fight. A character whose role changed between events keeps each contribution on the side it was
   * recorded on, and participation counts only that side's encounters.
   */
  includeRole?: (role: CombatantStatsRow["role"]) => boolean;
}

/** Encounter mode expects rows from one encounter. Campaign mode merges copies across encounters. */
export function aggregateCombatEvents(
  events: readonly CombatEventRecord[],
  mode: "encounter" | "campaign",
  options: AggregateCombatEventsOptions = {},
): CombatantStatsRow[] {
  const rows = new Map<string, CombatantStatsRow>();
  const encountersByKey = new Map<string, Set<number>>();

  function getRow(identity: CombatantIdentity, encounterId: number): CombatantStatsRow | undefined {
    if (options.includeRole && !options.includeRole(identity.role)) return undefined;
    const { instanceId, entityId, name } = identity;
    const key = mode === "encounter" ? `inst:${instanceId}` : entityId === null ? `name:${name}` : `ent:${entityId}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        ...identity,
        key,
        instanceId: mode === "encounter" ? instanceId : null,
        damageDealt: 0,
        overkillDamage: 0,
        biggestHit: 0,
        hitsLanded: 0,
        finishingBlows: 0,
        damageTaken: 0,
        tempHpAbsorbed: 0,
        hitsTaken: 0,
        healingDone: 0,
        overhealing: 0,
        healingReceived: 0,
        tempHpGranted: 0,
        revivesGiven: 0,
        timesDowned: 0,
        deathSavesPassed: 0,
        deathSavesFailed: 0,
        deaths: 0,
      };
      rows.set(key, row);
    }
    if (mode === "campaign") {
      const encounters = encountersByKey.get(key) ?? new Set<number>();
      encounters.add(encounterId);
      encountersByKey.set(key, encounters);
      row.encountersParticipated = encounters.size;
    }
    return row;
  }

  for (const event of events) {
    if (event.isVoided) continue;

    const target = getRow({
      instanceId: event.targetInstanceId,
      entityId: event.targetEntityId,
      name: event.targetName,
      role: event.targetRole,
    }, event.encounterId);
    const source = event.sourceKind === "combatant" && event.sourceInstanceId !== null &&
      event.sourceName !== null && event.sourceRole !== null
      ? getRow({
        instanceId: event.sourceInstanceId,
        entityId: event.sourceEntityId,
        name: event.sourceName,
        role: event.sourceRole,
      }, event.encounterId)
      : undefined;

    switch (event.eventType) {
      case "damage":
        if (target) {
          target.damageTaken += event.effectiveAmount;
          target.tempHpAbsorbed += event.tempHpAbsorbed;
          target.hitsTaken++;
          if (event.causedDown) target.timesDowned++;
          if (event.causedKill) target.deaths++;
        }
        if (source) {
          source.damageDealt += event.effectiveAmount;
          source.overkillDamage += event.overkillAmount;
          source.biggestHit = Math.max(source.biggestHit, event.effectiveAmount);
          source.hitsLanded++;
          if (event.causedKill) source.finishingBlows++;
        }
        break;
      case "heal":
        if (target) target.healingReceived += event.effectiveAmount;
        if (source) {
          source.healingDone += event.effectiveAmount;
          source.overhealing += event.overkillAmount;
        }
        break;
      case "temp_hp":
        if (source) source.tempHpGranted += event.effectiveAmount;
        break;
      case "revived":
        if (source) source.revivesGiven++;
        break;
      case "downed":
        if (target) target.timesDowned++;
        break;
      case "killed":
        if (target) target.deaths++;
        break;
      case "death_save":
        if (event.deathSaveOutcome === "success" && target) target.deathSavesPassed++;
        if (event.deathSaveOutcome === "failure" && target) target.deathSavesFailed++;
        break;
    }
  }

  return [...rows.values()];
}

export function computeAttributionSummary(events: readonly CombatEventRecord[]): AttributionSummary {
  let totalDamageEvents = 0;
  let attributedDamageEvents = 0;
  let environmentDamageEvents = 0;
  for (const event of events) {
    if (event.isVoided || event.eventType !== "damage") continue;
    totalDamageEvents++;
    if (event.sourceKind === "combatant") attributedDamageEvents++;
    if (event.sourceKind === "environment") environmentDamageEvents++;
  }
  const covered = attributedDamageEvents + environmentDamageEvents;
  return {
    totalDamageEvents,
    attributedDamageEvents,
    environmentDamageEvents,
    unattributedDamageEvents: totalDamageEvents - covered,
    coveragePercent: totalDamageEvents === 0 ? 100 : covered / totalDamageEvents * 100,
  };
}
