import type { EncounterPhase } from "../coreEncounter.js";
import type { PcCondition } from "../../../DTO/pcSheets/types.js";

export type LifecycleAction = "endCombat" | "resetEncounter" | "deleteEncounter";

export interface LifecycleVitals {
  currentHp: number;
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
    live: LifecycleVitals;
  }[];
  /** Echo only on confirmation. Never part of a recorded operation. */
  review: string;
}
