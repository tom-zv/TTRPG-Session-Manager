/** The last five different templates this GM added in this campaign. */
const LIMIT = 5;
const keyOf = (userId: number, campaignId: number) => `encounter.recent.${userId}.${campaignId}`;

export function readRecents(userId: number, campaignId: number): number[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(keyOf(userId, campaignId)) ?? "[]");
    return Array.isArray(saved) ? [...new Set(saved.filter((id): id is number => Number.isSafeInteger(id)))].slice(0, LIMIT) : [];
  } catch { return []; }
}

/** Only for an addition the board accepted. */
export function rememberRecents(userId: number, campaignId: number, added: readonly number[]) {
  const ids = [...new Set([...added.toReversed(), ...readRecents(userId, campaignId)])];
  try { localStorage.setItem(keyOf(userId, campaignId), JSON.stringify(ids.slice(0, LIMIT))); } catch { /* Optional shortcut. */ }
}
