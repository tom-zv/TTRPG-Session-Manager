import { EFFECT_KEYS } from "./useEffectQueries.js";
import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import { ENTITY_KEYS } from "src/pages/EncounterManager/api/dnd5e/entities/query/keys.js";
import { ITEM_KEYS, type ItemViewer } from "./itemKeys.js";
import { SPELL_KEYS } from "./keys.js";
import { PC_CATALOG_KEYS, PC_SHEET_KEYS } from "./pcSheetKeys.js";

/** What uses an item or option (GM). A spell's usage has its own keys (SPELL_KEYS.usage). */
export const USAGE_KEYS = {
  all: ["compendium", "dnd5e", "usage"] as const,
  record: (viewer: ItemViewer, family: "item" | "option", id: number) =>
    [...USAGE_KEYS.all, ITEM_KEYS.scopeSegment(viewer), family, id] as const,
};

/**
 * Any record write can add or drop a reference, so it changes what "Used by" lists elsewhere.
 * `deletedOptionId`: the option the write deleted. Its open page does not ask again, which could only answer 404.
 */
export function refreshUsage(queryClient: QueryClient, deletedOptionId?: number): void {
  const filters: QueryFilters[] = [
    { queryKey: EFFECT_KEYS.all },
    { queryKey: SPELL_KEYS.usageLists() },
    {
      queryKey: USAGE_KEYS.all,
      predicate: deletedOptionId === undefined ? undefined
        : ({ queryKey }) => queryKey.at(-2) !== "option" || queryKey.at(-1) !== deletedOptionId,
    },
  ];
  for (const filter of filters) {
    void queryClient.cancelQueries(filter);
    void queryClient.invalidateQueries(filter);
  }
}

/** A rename rewrote references in other records of every family, and nothing refetches by itself. */
export async function refreshAfterRename(queryClient: QueryClient, renamed: RenameResult | undefined): Promise<void> {
  if (!renamed || renamed.total === 0) return;
  // A board rebuilds its map from the template cache. Mark those details stale first.
  const families = [
    ENTITY_KEYS.all, [...ENCOUNTER_KEYS.all, "entityTemplates"],
    ITEM_KEYS.all, PC_CATALOG_KEYS.all, PC_SHEET_KEYS.all, SPELL_KEYS.all, USAGE_KEYS.all,
  ];
  await Promise.all(families.map(queryKey => queryClient.cancelQueries({ queryKey })));
  await Promise.all(families.map(queryKey => queryClient.invalidateQueries({ queryKey })));
}
