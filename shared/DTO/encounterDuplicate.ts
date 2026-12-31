import type { ReminderPlan } from "../domain/encounters/dnd5e/combat/encounterSchedule.js";

/** Combatants the GM reads under one name, in one placement. */
export interface DuplicateLine {
  name: string;
  count: number;
}

/** What a duplicate of an ended fight would bring, before anything is written. */
export interface EncounterDuplicateReview {
  encounterId: number;
  campaignId: number;
  name: string;
  description: string;
  location: string;
  field: DuplicateLine[];
  reserve: DuplicateLine[];
  /** The planned reminders, never what came up or was settled. */
  reminders: Omit<ReminderPlan, "link">[];
  /** Why the reminders cannot come along. The rest still can. */
  remindersBlocked?: string;
  /** Why no copy can be made at all. */
  blocked?: string;
  /** Opaque. Creation compares it with the fight as it stands then. */
  review: string;
}

export interface DuplicateEncounterRequest {
  campaignId: number;
  name: string;
  review: string;
  includeReminders: boolean;
}
