import { useContext } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import DnD5eEntityApi from "src/pages/EncounterManager/api/dnd5e/entities/dnd5eEntityApi.js";
import { ReferenceVisit } from "../../hooks/ReferenceVisit.js";
import { ITEM_KEYS, type ItemViewer } from "./itemKeys.js";
import { ENTITY_CATALOG_KEYS } from "./entityCatalogKeys.js";

// A player's entity catalog in their campaign. Like the rest of the Compendium these reads never
// refresh on their own; each visit to the tab has its own keys (see ReferenceVisit).

/** The entities visible to the player in the campaign. */
export function useEntityCatalog(viewer: ItemViewer & { campaignId: number }, options: { enabled?: boolean } = {}) {
  const visit = useContext(ReferenceVisit);
  return useQuery({
    queryKey: ENTITY_CATALOG_KEYS.index(viewer, visit),
    queryFn: ({ signal }) => DnD5eEntityApi.getEntitySummaries(viewer.campaignId, signal),
    staleTime: Infinity,
    enabled: options.enabled ?? true,
  });
}

/** One entity's reference sheet; null data: it is not visible to the player in the campaign. */
export function useEntityReference(viewer: ItemViewer & { campaignId: number }, id: number | null) {
  const visit = useContext(ReferenceVisit);
  return useQuery({
    queryKey: ENTITY_CATALOG_KEYS.reference(viewer, id ?? 0, visit),
    queryFn: ({ signal }) => DnD5eEntityApi.getEntityById(id ?? 0, viewer.campaignId, signal),
    staleTime: Infinity,
    enabled: id !== null,
  });
}

/** Drops every other viewer's and campaign's catalog reads, after an account, role or campaign change. */
export function forgetOtherEntityCatalogs(queryClient: QueryClient, viewer: ItemViewer): void {
  const segment = ITEM_KEYS.scopeSegment(viewer);
  queryClient.removeQueries({
    queryKey: ENTITY_CATALOG_KEYS.all,
    predicate: ({ queryKey }) => queryKey[ENTITY_CATALOG_KEYS.all.length] !== segment,
  });
}
