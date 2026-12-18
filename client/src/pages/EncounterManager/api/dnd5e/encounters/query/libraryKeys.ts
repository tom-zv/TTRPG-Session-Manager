export const LIBRARY_KEYS = {
  all: ["encounterLibrary"] as const,
  list: (userId: number, campaignId: number | null) => [...LIBRARY_KEYS.all, userId, campaignId] as const,
  pending: (userId: number, campaignId: number) => ["pendingComposition", userId, campaignId] as const,
};
