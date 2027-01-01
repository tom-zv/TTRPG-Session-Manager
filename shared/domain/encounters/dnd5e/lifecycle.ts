import type { EncounterPhase } from "../coreEncounter.js";
import type { PcCondition } from "../../../DTO/pcSheets/types.js";

export type LifecycleAction = "endCombat" | "resetEncounter" | "deleteEncounter";

export interface LifecycleVitals {
  currentHp: number;
  /** The own maximum. */
  maxHp: number;
  tempHp: number;
  exhaustion: number;
  conditions: PcCondition[];
}

export interface LifecycleReview {
  action: LifecycleAction;
  encounterId: number;
  campaignId: number;
  name: string;
  phase: EncounterPhase;
  runId: string | null;
  selected: { id: number; name: string } | null;
  sheets: {
    entityId: number;
    instanceId: number;
    name: string;
    stored: LifecycleVitals;
    /** What goes home: without the effects of the fight. */
    live: LifecycleVitals;
    /** What the board shows, where an effect has moved the maximum. */
    board?: { currentHp: number; fullHp: number };
  }[];
  /** Delete only: the saved revision of the Notes tab, which goes with the encounter. */
  notesRevision?: number;
  /** Echo only on confirmation. Never part of a recorded operation. */
  review: string;
}
