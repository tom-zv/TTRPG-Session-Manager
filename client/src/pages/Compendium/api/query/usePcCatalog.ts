import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  PcCatalogCreateInput, PcCatalogDuplicateInput, PcCatalogOptionInput, PcCatalogQuery, PcCatalogVisibilityInput,
} from "shared/DTO/pcCatalog/types.js";
import type { CompendiumCampaigns } from "shared/domain/compendiumScope.js";
import { PcCatalogApi } from "../pcCatalogApi.js";
import type { ItemMutationScope } from "./itemCache.js";
import { canReadItems, ITEM_KEYS, type ItemViewer } from "./itemKeys.js";
import { PC_CATALOG_KEYS, PC_SHEET_KEYS } from "./pcSheetKeys.js";
import { refreshAfterRename, refreshUsage, USAGE_KEYS } from "./referenceRefresh.js";
import { refreshSources } from "./useLibrary.js";

type CatalogFilters = Omit<PcCatalogQuery, "campaignId">;
const readable = (viewer: ItemViewer | null): viewer is ItemViewer => viewer !== null && canReadItems(viewer);

export function usePcCatalogList(viewer: ItemViewer | null, filters: CatalogFilters = {}, enabled = true) {
  return useQuery({
    queryKey: readable(viewer) ? PC_CATALOG_KEYS.list(viewer, filters) : PC_CATALOG_KEYS.none(),
    queryFn: ({ signal }) => PcCatalogApi.list({
      ...filters, ...(viewer?.campaignId == null ? {} : { campaignId: viewer.campaignId }),
    }, signal),
    enabled: readable(viewer) && enabled,
    staleTime: Infinity,
  });
}

export function usePcCatalogDetail(viewer: ItemViewer | null, id: number | null, enabled = true) {
  return useQuery({
    queryKey: readable(viewer) && id !== null ? PC_CATALOG_KEYS.detail(viewer, id) : PC_CATALOG_KEYS.none(),
    queryFn: ({ signal }) => PcCatalogApi.detail(id ?? 0, viewer?.campaignId ?? null, signal),
    enabled: readable(viewer) && id !== null && enabled,
    staleTime: Infinity,
  });
}

/**
 * Several options' details. Each is read again when this hook first asks for it (`staleTime: 0`), so a
 * preview never works from a copy older than the dialog, but a re-render does not read again.
 */
export function usePcCatalogDetails(viewer: ItemViewer | null, ids: readonly number[]) {
  return useQueries({
    queries: ids.map(id => ({
      queryKey: readable(viewer) ? PC_CATALOG_KEYS.detail(viewer, id) : PC_CATALOG_KEYS.none(),
      queryFn: ({ signal }: { signal: AbortSignal }) => PcCatalogApi.detail(id, viewer?.campaignId ?? null, signal),
      enabled: readable(viewer),
      staleTime: 0,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      retry: false,
    })),
  });
}

/** GM only: what uses the option. Read again each time its page opens, since writes elsewhere change it. */
export function usePcCatalogUsage(viewer: ItemViewer | null, id: number) {
  return useQuery({
    queryKey: viewer ? USAGE_KEYS.record(viewer, "option", id) : PC_CATALOG_KEYS.none(),
    queryFn: ({ signal }) => PcCatalogApi.usage(viewer?.campaignId ?? null, id, signal),
    enabled: viewer?.isGm === true,
    staleTime: 0,
  });
}

export function forgetOtherPcCatalogScopes(queryClient: QueryClient, viewer: ItemViewer): void {
  const segment = ITEM_KEYS.scopeSegment(viewer);
  queryClient.removeQueries({
    queryKey: PC_CATALOG_KEYS.all,
    predicate: query => query.queryKey[PC_CATALOG_KEYS.all.length] !== segment,
  });
}

/** `deletedId`: the option the write deleted. Its open detail is not read again, which could only answer 404. */
async function refreshCatalog(queryClient: QueryClient, scope: ItemMutationScope, deletedId?: number) {
  void refreshSources(queryClient);
  refreshUsage(queryClient, deletedId);
  if (!scope.isCurrent()) {
    // The section closed before the answer came. Nothing refetches now, but the next visit reads again.
    await queryClient.invalidateQueries({ queryKey: PC_CATALOG_KEYS.all, refetchType: "none" });
    return;
  }
  await Promise.all([
    queryClient.cancelQueries({ queryKey: PC_CATALOG_KEYS.all }),
    queryClient.cancelQueries({ queryKey: PC_SHEET_KEYS.all }),
  ]);
  if (!scope.isCurrent()) return;
  const isDeleted = ({ queryKey }: { queryKey: readonly unknown[] }) =>
    deletedId !== undefined && queryKey.at(-2) === "detail" && queryKey.at(-1) === deletedId;
  // The reader still shows the deleted option until it closes, so its query is only marked stale:
  // a removed query with an observer would be fetched again on the next render.
  queryClient.removeQueries({ queryKey: PC_CATALOG_KEYS.all, type: "inactive", predicate: isDeleted });
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: PC_CATALOG_KEYS.all, predicate: isDeleted, refetchType: "none" }),
    queryClient.invalidateQueries({ queryKey: PC_CATALOG_KEYS.all, predicate: query => !isDeleted(query) }),
    queryClient.invalidateQueries({ queryKey: PC_SHEET_KEYS.all }),
  ]);
}

export function useCreatePcCatalogOption() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ scope, input }: { scope: ItemMutationScope; input: PcCatalogCreateInput }) =>
      PcCatalogApi.create(scope.viewer.campaignId, input),
    onSuccess: (_answer, { scope }) => refreshCatalog(queryClient, scope),
  });
}

export function useUpdatePcCatalogOption() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ scope, id, input }: { scope: ItemMutationScope; id: number; input: PcCatalogOptionInput }) =>
      PcCatalogApi.update(scope.viewer.campaignId, id, input),
    onSuccess: async ({ renamed }, { scope }) => {
      await refreshCatalog(queryClient, scope);
      await refreshAfterRename(queryClient, renamed);
    },
  });
}

export function useSetPcCatalogVisibility() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ scope, id, input }: { scope: ItemMutationScope; id: number; input: PcCatalogVisibilityInput }) =>
      PcCatalogApi.setVisibility(scope.viewer.campaignId, id, input),
    onSuccess: (_answer, { scope }) => refreshCatalog(queryClient, scope),
  });
}

/** Restores the official version of an edited option; links, campaigns and visibility stay. */
export function useResetPcCatalogOption() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ scope, id }: { scope: ItemMutationScope; id: number }) => PcCatalogApi.reset(scope.viewer.campaignId, id),
    onSuccess: async ({ renamed }, { scope }) => {
      await refreshCatalog(queryClient, scope);
      await refreshAfterRename(queryClient, renamed);
    },
  });
}

/** A homebrew copy of the option, under the same parent. */
export function useDuplicatePcCatalogOption() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ scope, id, input }: { scope: ItemMutationScope; id: number; input: PcCatalogDuplicateInput }) =>
      PcCatalogApi.duplicate(scope.viewer.campaignId, id, input),
    onSuccess: (_answer, { scope }) => refreshCatalog(queryClient, scope),
  });
}

/**
 * A soft delete. Without `cascade` the server refuses while live options belong to the option and
 * the call rejects with `PcCatalogDependantsError`; sheets drop the deleted options from their lookups.
 */
export function useDeletePcCatalogOption() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ scope, id, cascade, expected }: { scope: ItemMutationScope; id: number; cascade: boolean; expected?: number }) =>
      PcCatalogApi.remove(scope.viewer.campaignId, id, cascade, expected),
    onSuccess: (_answer, { scope, id }) => refreshCatalog(queryClient, scope, id),
  });
}

/** Every campaign (null) or only the listed ones; the answer's option is null once this campaign no longer has it. */
export function useSetPcCatalogCampaigns() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ scope, id, campaignIds }: { scope: ItemMutationScope; id: number; campaignIds: CompendiumCampaigns }) =>
      PcCatalogApi.setCampaigns(scope.viewer.campaignId, id, campaignIds),
    onSuccess: (_answer, { scope }) => refreshCatalog(queryClient, scope),
  });
}
