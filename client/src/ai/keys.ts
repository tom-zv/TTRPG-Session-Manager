/** Keyed by account: another GM in the same tab never reads the previous one's lock. */
export const AI_KEYS = {
  all: (userId: number) => ["ai", userId] as const,
  lock: (userId: number) => [...AI_KEYS.all(userId), "lock"] as const,
  devices: (userId: number) => [...AI_KEYS.all(userId), "devices"] as const,
};
