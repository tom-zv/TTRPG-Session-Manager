import { useMutation, useQuery, useQueryClient, type QueryClient, type QueryFilters } from "@tanstack/react-query";
import type { DnD5eInventory, DnD5eInventoryAppend, DnD5eInventoryReplacement } from "shared/domain/encounters/dnd5e/inventory.js";
import { isCampaignPartyKey } from "src/api/query/keys.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import { ENTITY_KEYS } from "src/pages/EncounterManager/api/dnd5e/entities/query/keys.js";
import { InventoryApi, InventoryConflictError } from "../inventoryApi.js";
import type { ItemMutationScope } from "./itemCache.js";
import { refreshUsage } from "./referenceRefresh.js";
import { INVENTORY_KEYS } from "./inventoryKeys.js";
import type { ItemViewer } from "./itemKeys.js";
import { MY_CHARACTER_KEYS } from "./myCharacterKeys.js";
import { invalidatePcSheetsForEntity } from "./usePcSheet.js";

type CachedInventory = DnD5eInventory | null;

/**
 * Answers for one inventory can arrive out of order: a read that started before a save or give may
 * finish after it, and two writes may answer in either order. A lower revision never replaces a
 * higher one. At the same revision the later answer wins: the list is the same, and the later
 * answer carries the fresher view of its catalog items (a hide does not move the revision).
 */
const newer = (cached: CachedInventory | undefined, incoming: DnD5eInventory): DnD5eInventory =>
  cached && cached.revision > incoming.revision ? cached : incoming;

/**
 * null data means this viewer has no inventory for the entity (ineligible, missing or unassigned).
 * The selected campaign also determines catalog visibility for the inventory's links.
 */
export function useInventory(viewer: ItemViewer, entityId: number, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: INVENTORY_KEYS.projection(viewer, entityId),
    queryFn: async ({ signal, client, queryKey }) => {
      const fetched = await InventoryApi.getInventory(entityId, signal, viewer.campaignId);
      // Losing access always wins; otherwise keep whichever list is newer.
      return fetched === null ? null : newer(client.getQueryData<CachedInventory>(queryKey), fetched);
    },
    staleTime: Infinity,
    enabled: options.enabled ?? true,
  });
}

// Writes act for the viewer who made them, and only while that viewer is still signed in.
async function cancelReads(queryClient: QueryClient, { viewer, isCurrent }: ItemMutationScope, entityId: number) {
  if (isCurrent()) await queryClient.cancelQueries({ queryKey: INVENTORY_KEYS.projection(viewer, entityId), exact: true });
}

/**
 * An inventory write also changes a character's AC, skills, saves and passive Perception on the stat
 * block, and its maximum HP when an item changes Constitution (syncPcStatBlock on the server). A cached copy
 * left behind would show the old numbers on the board, and the stat-block editor would send them back as
 * manual values. Summaries and party lists hold the maximum HP.
 */
function refreshStatBlock(queryClient: QueryClient, entityId: number) {
  const copies: QueryFilters[] = [
    // The template first: the encounters' maps are built from it.
    { queryKey: ENTITY_KEYS.template(entityId) },
    {
      queryKey: [...ENCOUNTER_KEYS.all, "entityTemplates"],
      predicate: ({ queryKey }) => Array.isArray(queryKey[4]) && queryKey[4].includes(entityId),
    },
    { queryKey: MY_CHARACTER_KEYS.all, predicate: ({ queryKey }) => queryKey.at(-1) === "list" || (queryKey.at(-2) === "detail" && queryKey.at(-1) === entityId) },
    { queryKey: ENTITY_KEYS.summaryLists() },
    { predicate: ({ queryKey }) => isCampaignPartyKey(queryKey) },
  ];
  for (const filter of copies) {
    // A read that started before the write must not land after it.
    void queryClient.cancelQueries(filter);
    void queryClient.invalidateQueries(filter);
  }
}

async function storeAnswer(queryClient: QueryClient, scope: ItemMutationScope, entityId: number, answer: DnD5eInventory) {
  // The board and other readers still need the commit after the saving browser closes.
  refreshStatBlock(queryClient, entityId);
  const { viewer } = scope;
  const copies = { queryKey: INVENTORY_KEYS.detail(viewer, entityId) };
  await queryClient.cancelQueries(copies);
  const install = scope.isCurrent() && scope.isCampaignCurrent?.() !== false;
  if (install) {
    queryClient.setQueryData<CachedInventory>(INVENTORY_KEYS.projection(viewer, entityId), cached => newer(cached, answer));
  }
  void queryClient.invalidateQueries({
    ...copies,
    predicate: ({ queryKey }) => !install || INVENTORY_KEYS.campaignOf(queryKey) !== viewer.campaignId,
  });
  invalidatePcSheetsForEntity(queryClient, entityId);
  refreshUsage(queryClient);
}

/**
 * Replace an inventory (GM); the server's answer becomes this viewer's cached copy. A stale save
 * fails with InventoryConflictError, and the stored inventory it carries replaces the cached copy,
 * so the list behind the editor is current while the editor keeps its draft.
 */
export function useSaveInventory(entityId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ replacement, scope }: { replacement: DnD5eInventoryReplacement; scope: ItemMutationScope }) => {
      await cancelReads(queryClient, scope, entityId);
      return InventoryApi.saveInventory(entityId, replacement, scope.viewer.campaignId);
    },
    onSuccess: (saved, { scope }) => storeAnswer(queryClient, scope, entityId, saved),
    onError: (error, { scope }) => {
      if (error instanceof InventoryConflictError) return storeAnswer(queryClient, scope, entityId, error.current);
    },
  });
}

/** Give a catalog item to a character (GM); the server's answer becomes that character's cached inventory. */
export function useAppendInventoryItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ entityId, append, scope }: { entityId: number; append: DnD5eInventoryAppend; scope: ItemMutationScope }) => {
      await cancelReads(queryClient, scope, entityId);
      return InventoryApi.appendItem(entityId, append, scope.viewer.campaignId);
    },
    onSuccess: (saved, { entityId, scope }) => storeAnswer(queryClient, scope, entityId, saved),
  });
}
