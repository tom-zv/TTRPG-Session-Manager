import type { EffectsState } from "./combat/effectsState.js";
import type { EncounterSchedule } from "./combat/encounterSchedule.js";
import type { Spends } from "./combat/turnSpends.js";
import type { Roster } from "./combat/rosterTypes.js";
import type { BaseEncounterState, CoreEncounter, EncounterPhase } from "../coreEncounter.js";
import type { EncounterSettings } from "./settings.js";
import type { RecordedIdentity } from "./publicIdentity.js";
import { DnD5eEntitySummary, DnD5eEntity, DnD5eEntityState } from "./entity.js";

/**
 * DnD5e Encounter Details 
 */
export interface DnD5eEncounterDetails extends CoreEncounter {
  system: "dnd5e";
}

/**
 * DnD5e Encounter Summary 
 * Encounter metadata with lightweight entity summaries
 */
export interface DnD5eEncounterSummary extends DnD5eEncounterDetails {
  /** Stored snapshot phase. Null or absent on older responses means unknown, even with a status label. */
  phase?: EncounterPhase | null;
  encounterEntitySummaries?: DnD5eEntitySummary[]; //TODO; entity summaries arent implemented yet
}

/**
 * DnD5e Encounter State 
 */
export interface DnD5eEncounterState extends BaseEncounterState {
  settings: EncounterSettings;
  system: "dnd5e";
  currentRound: number;
  currentTurn: number;
  /** Absent on legacy snapshots. Restoring a turn advances its generation. */
  turnGeneration?: number;
  roster?: Roster;
  effects?: EffectsState;
  /** The GM's private reminders. Absent until the first one. Nothing a player sees may show or count them. */
  schedule?: EncounterSchedule;
  /** Actions, bonus actions and reactions spent in this fight. Absent until the first one. */
  spends?: Spends;
  initiativeOrder: number[]; // Array of entity IDs in initiative order
  /** Instance ID for the next added entity. Only ever grows, so a removed entity's ID is never reused. */
  nextInstanceId: number;
  entityStates: DnD5eEntityState[];
  /** The real names of those who left the board. An effect of theirs can stay or come back, and its texts say them, and a player's must not (`view.ts`). Only ever grows. */
  formerNames?: Record<number, string>;
  /** PCs that started this fight with authority in another encounter. */
  secondaryPcIds?: number[];
  /** What players knew everyone in sight as when combat ended, so later template edits cannot change a past
   * fight. Read only while `phase` is ended. Absent on fights that ended before it was kept. */
  finalIdentities?: Record<number, RecordedIdentity>;
}

/**
 * DnD5e Encounter 
 * Complete encounter - combines details + state + full entities 
 */
export type DnD5eEncounter = DnD5eEncounterDetails & Omit<DnD5eEncounterState, "entityStates"> & {
  entities: DnD5eEntity[];
}
