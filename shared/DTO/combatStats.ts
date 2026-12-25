import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import type { Affiliation } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";

type CombatantRole = DnD5eEntityDetails["role"];

/** A member of a group with pooled credit still credits its group, and stays known as the member. Send
 * `group` only when nobody knows which member acted. Groups with individual credit have no such choice. */
export type CombatEventSource =
  | { kind: "combatant"; instanceId: number }
  | { kind: "group"; groupId: number }
  | { kind: "environment" }
  | { kind: "unknown" };

export type CombatEventType = "damage" | "heal" | "temp_hp" | "downed" | "killed" | "revived" | "death_save";

/** A group as it stood at the event. */
export interface CombatEventGroup {
  id: number;
  /** The GM's name for it. Players get `publicName` here. */
  name: string;
  /** What the table calls every member. Null when members differ or one has a name of its own. */
  publicName: string | null;
  /** The template its counted members share. */
  templateId: number | null;
  /** Without PCs when pooled, since a PC always has its own credit. Empty for players. */
  memberIds: number[];
  pooled: boolean;
}

/** Who acted, when named. Not the same as credit, which a player only gets for combatants they control. */
export interface CombatEventActor {
  instanceId: number;
  entityId: number;
  name: string;
  role: CombatantRole;
  side: Affiliation | null;
}

/** Statistical credit. With kind `group`, `instanceId` is the member when known. */
export interface CombatEventCredit {
  kind: CombatEventSource["kind"];
  instanceId: number | null;
  entityId: number | null;
  name: string | null;
  /** Null for a group whose members differ in role, and for a correction when no record tells the role at the event. */
  role: CombatantRole | null;
  /** Null when not recorded or only a default, or when a group's members were on different sides. */
  side: Affiliation | null;
  /** Also set for individual credit when the source belonged to a group. */
  group: CombatEventGroup | null;
}

/**
 * One recipient's result. `id` addresses it in Activity, the log and `UpdateCombatEventRequest`, and
 * survives Undo, Redo and corrections. A replacement after Undo is a new action with new IDs. Start it
 * from the action's original source: `correctedFrom` is null on an uncorrected result, otherwise the
 * credit it was recorded with.
 */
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
  /** Null for players when the target is disguised, like `targetEntityId`. Always recorded for the GM. */
  targetRole: CombatantRole | null;
  /** Null on records from before sides were kept, and for a PC the board calls an enemy only by default. */
  targetSide: Affiliation | null;
  targetGroup: CombatEventGroup | null;
  sourceKind: CombatEventSource["kind"];
  sourceInstanceId: number | null;
  sourceEntityId: number | null;
  sourceName: string | null;
  sourceRole: CombatantRole | null;
  sourceSide: Affiliation | null;
  sourceGroup: CombatEventGroup | null;
  /** GM only. */
  actor: CombatEventActor | null;
  /** GM only. */
  correctedFrom: CombatEventCredit | null;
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

/** The recorded side. Without one a PC counts as party and anyone else as `unknown`. */
export type CombatSide = Affiliation | "unknown";

export interface CombatantStatsRow {
  key: string;
  side: CombatSide;
  /** One encounter only: the group behind this row, which already includes `members`. */
  groupId?: number;
  /** Known contributions, then "Member unknown". Never add them to the group's own figures. */
  members?: CombatantStatsRow[];
  instanceId: number | null;
  entityId: number | null;
  name: string;
  /** Null for a pooled group whose members differ in role, or when no record tells it. */
  role: CombatantRole | null;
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

export type CombatSideTotals = Pick<CombatantStatsRow, "damageDealt" | "damageTaken" | "healingDone" | "timesDowned" | "deaths">;

export interface EncounterCombatStats {
  runId: string | null;
  encounterId: number;
  campaignId: number;
  encounterName: string;
  phase: EncounterPhase;
  totalRounds: number;
  /** By the side recorded with each contribution. */
  sideTotals: Record<CombatSide, CombatSideTotals>;
  combatants: CombatantStatsRow[];
  attribution: AttributionSummary;
  events: CombatEventRecord[];
  /** For a player's board of a fight that ended before identities were kept: who in sight its records say was a PC. */
  recordedPcs?: number[];
  /** GM only, once the fight has ended: the instances players could not see at the End, or when they left before it. */
  hiddenAtEnd?: number[];
}

export interface CampaignCombatStats {
  campaignId: number;
  campaignName: string;
  encountersCompleted: number;
  totalRounds: number;
  includesRunning: boolean;
  partyStats: CombatantStatsRow[];
  /** Every side. `enemySummary` leaves out allies, neutrals and older records without a side. */
  combatants: CombatantStatsRow[];
  enemySummary: {
    totalDamageDealt: number;
    totalDamageTaken: number;
    totalKilled: number;
    topThreats: CombatantStatsRow[];
  };
  encounterTimeline: Array<{
    runId: string | null;
    endedAt: string | null;
    phase: "running" | "ended";
    /** This fight alone, keyed like the campaign comparison after viewer filtering. */
    combatants: CombatantStatsRow[];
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
