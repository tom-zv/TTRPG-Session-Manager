import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  PcCatalogCreateInput, PcCatalogOptionInput, PcCatalogQuery, PcCatalogVisibilityInput,
} from "shared/DTO/pcCatalog/types.js";
import { PcCatalogApi } from "../pcCatalogApi.js";
import type { ItemMutationScope } from "./itemCache.js";
import { canReadItems, ITEM_KEYS, type ItemViewer } from "./itemKeys.js";
import { PC_CATALOG_KEYS, PC_SHEET_KEYS } from "./pcSheetKeys.js";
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

export function forgetOtherPcCatalogScopes(queryClient: QueryClient, viewer: ItemViewer): void {
  const segment = ITEM_KEYS.scopeSegment(viewer);
  queryClient.removeQueries({
    queryKey: PC_CATALOG_KEYS.all,
    predicate: query => query.queryKey[PC_CATALOG_KEYS.all.length] !== segment,
  });
}

async function refreshCatalog(queryClient: QueryClient, scope: ItemMutationScope) {
  void refreshSources(queryClient);
  if (!scope.isCurrent()) return;
  await Promise.all([
    queryClient.cancelQueries({ queryKey: PC_CATALOG_KEYS.all }),
    queryClient.cancelQueries({ queryKey: PC_SHEET_KEYS.all }),
  ]);
  if (!scope.isCurrent()) return;
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: PC_CATALOG_KEYS.all }),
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
    onSuccess: (_answer, { scope }) => refreshCatalog(queryClient, scope),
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
