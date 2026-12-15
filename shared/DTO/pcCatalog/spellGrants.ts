import type { PcCatalogSuggestion } from "./types.js";

/** One shared daily list within an option. The owning instance scopes its pool separately. */
export function pcSharedDailyListKey({ spellGrant, mode, level }: Pick<PcCatalogSuggestion, "spellGrant" | "mode" | "level">): string | undefined {
  if (spellGrant?.daily?.per !== "group" || !mode) return undefined;
  return JSON.stringify([spellGrant.groupId, mode, spellGrant.levelBasis ?? null, level ?? null]);
}
