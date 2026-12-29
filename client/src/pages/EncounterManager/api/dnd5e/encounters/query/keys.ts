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
  /** Prefix of every read of the HP a Start would open on, for a board in preparation. */
  openingHp: () => [...ENCOUNTER_KEYS.all, 'openingHp'] as const,
  /** `pcs` names the PCs and vitals on the board it was read for, so any change of them reads again. */
  openingHpFor: (campaignId: number, encounterId: number, pcs: string) =>
    [...ENCOUNTER_KEYS.openingHp(), campaignId, encounterId, pcs] as const,
  stats: (encounterId: number, system: SystemType = 'dnd5e') => [ENCOUNTER_KEYS.all[0], system, 'stats', encounterId] as const,
  // Live commits, resyncs and GM log edits all cancel and invalidate the stats prefix.
  history: (userId: number, campaignId: number, encounterId: number) =>
    [...ENCOUNTER_KEYS.stats(encounterId), "activity", userId, campaignId] as const,
  /** Any read below `history`, whichever fight and account it is of. */
  isActivity: (key: readonly unknown[]) => key[4] === "activity",
  /** The GM's lists, with and without what was undone. */
  historyRows: (userId: number, campaignId: number, encounterId: number, undone: "hide" | "show") =>
    [...ENCOUNTER_KEYS.history(userId, campaignId, encounterId), undone] as const,
  /** A player's list of originals. `losses`: see `useComposedDnD5eEncounter`. */
  originals: (userId: number, campaignId: number, encounterId: number, whose: "all" | "mine", losses: number) =>
    [...ENCOUNTER_KEYS.history(userId, campaignId, encounterId), "originals", whose, losses] as const,
  /** One of them, read by its place. */
  original: (userId: number, campaignId: number, encounterId: number, place: { operationId: string; version: number; runId: string } | undefined, losses: number) =>
    [...ENCOUNTER_KEYS.history(userId, campaignId, encounterId), "original", place, losses] as const,
  action: (userId: number, campaignId: number, encounterId: number, operationId: string) =>
    [...ENCOUNTER_KEYS.history(userId, campaignId, encounterId), "action", operationId] as const,
  /** Prefix of every read of named reactions, whoever read them. */
  reactions: () => [...ENCOUNTER_KEYS.all, 'reactions'] as const,
  /** Prefix of every read of pending actions, whoever read them. */
  proposals: () => [...ENCOUNTER_KEYS.all, 'proposals'] as const,
  proposalsForSession: (session: number, userId: number, campaignId: number, encounterId: number, runId: string) =>
    [...ENCOUNTER_KEYS.proposals(), session, userId, campaignId, encounterId, runId] as const,
  rosterArmor: () => [...ENCOUNTER_KEYS.all, 'rosterArmor'] as const,
  armorForSession: (session: number, campaignId: number, encounterId: number, copies: string) =>
    [...ENCOUNTER_KEYS.rosterArmor(), session, campaignId, encounterId, copies] as const,
  /** The named reactions of one fight as one sign-in may read them. */
  reactionsForSession: (session: number, userId: number, campaignId: number, encounterId: number) =>
    [...ENCOUNTER_KEYS.reactions(), session, userId, campaignId, encounterId] as const,
  statsForUser: (encounterId: number, userId: number, system?: SystemType) => [...ENCOUNTER_KEYS.stats(encounterId, system), userId] as const,
};
