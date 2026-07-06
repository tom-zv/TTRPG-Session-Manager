import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";

type CombatantRole = DnD5eEntityDetails["role"];

export type CombatEventSource =
  | { kind: "combatant"; instanceId: number }
  | { kind: "environment" }
  | { kind: "unknown" };

export type CombatEventType = "damage" | "heal" | "temp_hp" | "downed" | "killed" | "revived" | "death_save";

export interface CombatEventRecord {
  id: number;
  encounterId: number;
  campaignId: number;
  operationVersion: number;
  roundNum: number;
  turnIndex: number;
  eventType: CombatEventType;
  targetInstanceId: number;
  targetEntityId: number | null;
  targetName: string;
  targetRole: CombatantRole;
  sourceKind: CombatEventSource["kind"];
  sourceInstanceId: number | null;
  sourceEntityId: number | null;
  sourceName: string | null;
  sourceRole: CombatantRole | null;
  recordedByUserId: number | null;
  rawAmount: number;
  effectiveAmount: number;
  tempHpAbsorbed: number;
  overkillAmount: number;
  causedDown: boolean;
  causedKill: boolean;
  deathSaveOutcome: "success" | "failure" | null;
  isVoided: boolean;
  createdAt: string;
}

export interface CombatantStatsRow {
  key: string;
  instanceId: number | null;
  entityId: number | null;
  name: string;
  role: CombatantRole;
  damageDealt: number;
  overkillDamage: number;
  biggestHit: number;
  hitsLanded: number;
  finishingBlows: number;
  damageTaken: number;
  tempHpAbsorbed: number;
  hitsTaken: number;
  healingDone: number;
  overhealing: number;
  healingReceived: number;
  tempHpGranted: number;
  revivesGiven: number;
  timesDowned: number;
  deathSavesPassed: number;
  deathSavesFailed: number;
  deaths: number;
  encountersParticipated?: number;
}

export interface AttributionSummary {
  totalDamageEvents: number;
  attributedDamageEvents: number;
  environmentDamageEvents: number;
  unattributedDamageEvents: number;
  coveragePercent: number;
}

type CombatSideTotals = Pick<CombatantStatsRow, "damageDealt" | "damageTaken" | "healingDone" | "timesDowned" | "deaths">;

export interface EncounterCombatStats {
  encounterId: number;
  campaignId: number;
  encounterName: string;
  phase: EncounterPhase;
  totalRounds: number;
  partyTotals: CombatSideTotals;
  enemyTotals: CombatSideTotals;
  combatants: CombatantStatsRow[];
  attribution: AttributionSummary;
  events: CombatEventRecord[];
}

export interface CampaignCombatStats {
  campaignId: number;
  campaignName: string;
  encountersCompleted: number;
  totalRounds: number;
  includesRunning: boolean;
  partyStats: CombatantStatsRow[];
  enemySummary: {
    totalDamageDealt: number;
    totalDamageTaken: number;
    totalKilled: number;
    topThreats: CombatantStatsRow[];
  };
  encounterTimeline: Array<{
    encounterId: number;
    encounterName: string;
    totalRounds: number;
    partyDamageDealt: number;
    partyDamageTaken: number;
    partyDowns: number;
    createdAt: string;
  }>;
  attribution: AttributionSummary;
}

export type UpdateCombatEventRequest =
  | { source: CombatEventSource; isVoided?: boolean }
  | { source?: CombatEventSource; isVoided: boolean };
