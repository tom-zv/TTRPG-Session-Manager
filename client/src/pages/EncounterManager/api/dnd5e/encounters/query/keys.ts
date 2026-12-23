import type { SystemType } from "shared/domain/encounters/coreEncounter.js";

// Query keys
export const ENCOUNTER_KEYS = {
  all: ['encounters', 'dnd5e'] as const,
  /** Prefix of every campaign's summaries; invalidate it after any encounter change. */
  summaries: () => [...ENCOUNTER_KEYS.all, 'summaries'] as const,
  /** One campaign's summaries as one account reads them. */
  campaignSummaries: (userId: number, campaignId: number) => [...ENCOUNTER_KEYS.summaries(), userId, campaignId] as const,
  /** A direct read of one encounter within the campaign it was opened from. */
  details: (userId: number, campaignId: number, encounterId: number) =>
    [...ENCOUNTER_KEYS.all, 'details', userId, campaignId, encounterId] as const,
  state: (id: number) => [...ENCOUNTER_KEYS.all, 'state', id] as const,
  entityTemplates: (encounterId: number) => [...ENCOUNTER_KEYS.all, 'entityTemplates', encounterId] as const,
  stats: (encounterId: number, system: SystemType = 'dnd5e') => [ENCOUNTER_KEYS.all[0], system, 'stats', encounterId] as const,
  // Live commits, resyncs and GM log edits all cancel and invalidate the stats prefix.
  history: (userId: number, campaignId: number, encounterId: number) =>
    [...ENCOUNTER_KEYS.stats(encounterId), "activity", userId, campaignId] as const,
  /** The GM's lists, with and without what was undone. */
  historyRows: (userId: number, campaignId: number, encounterId: number, undone: "hide" | "show") =>
    [...ENCOUNTER_KEYS.history(userId, campaignId, encounterId), undone] as const,
  action: (userId: number, campaignId: number, encounterId: number, operationId: string) =>
    [...ENCOUNTER_KEYS.history(userId, campaignId, encounterId), "action", operationId] as const,
  statsForUser: (encounterId: number, userId: number, system?: SystemType) => [...ENCOUNTER_KEYS.stats(encounterId, system), userId] as const,
};
