import type { PcCatalogSuggestion, PcSpellAllowance } from "./types.js";

/** One shared daily list within an option. The owning instance scopes its pool separately. */
export function pcSharedDailyListKey({ spellGrant, mode, level }: Pick<PcCatalogSuggestion, "spellGrant" | "mode" | "level">): string | undefined {
  if (spellGrant?.daily?.per !== "group" || !mode) return undefined;
  return JSON.stringify([spellGrant.groupId, mode, spellGrant.levelBasis ?? null, level ?? null]);
}

/** Compare the formula itself, independent of the order of fields in submitted JSON. */
export function pcSpellAllowanceKey({ capacity, recovery }: PcSpellAllowance): string {
  const value = capacity.kind === "fixed" ? capacity.uses : capacity.kind === "ability" ? capacity.ability : null;
  return JSON.stringify([capacity.kind, value, recovery]);
}
