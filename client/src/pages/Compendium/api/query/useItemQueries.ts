import { useMemo } from "react";
import {
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { CompendiumCampaigns, CompendiumPlacement } from "shared/domain/compendiumScope.js";
import {
  ITEM_LIMITS,
  ITEM_LIST_LIMITS,
  ITEM_RESOLVE_LIMIT,
  type Item,
  type ItemDuplicateInput,
  type ItemInput,
  type ItemListParams,
  type ItemRef,
  type ItemResolveResult,
  type ItemSummary,
  type ItemVisibilityInput,
  type ItemWriteResult,
} from "shared/domain/dnd5e/item.js";
import type { ReferenceVisitKey } from "../../hooks/ReferenceVisit.js";
import { ItemApi } from "../itemApi.js";
import { reachesOtherCampaigns, reconcileItemWrite, type ItemMutationScope } from "./itemCache.js";
import { ITEM_KEYS, canReadItems, type ItemViewer } from "./itemKeys.js";
import { refreshAfterRename, refreshUsage, USAGE_KEYS } from "./referenceRefresh.js";
import { refreshSources } from "./useLibrary.js";

// Like the rest of the Compendium, item reads never refresh on a timer or on focus. Mutations
// update the cache from the server's answers (see itemCache.ts). Every read is in the viewer's
// campaign, and a player without one reads nothing.

const PAGE_SIZE = ITEM_LIST_LIMITS.defaultLimit;

export type ItemIndexFilters = Omit<ItemListParams, "offset" | "limit" | "campaignId">;

/**
 * placeholderData that keeps the previous answer while a filter change loads, but only within one
 * viewer and campaign: after a campaign switch the old campaign's list is never shown as the new one's.
 */
const keepScopedPrevious = (viewer: ItemViewer) =>
  <T,>(previous: T | undefined, previousQuery: { queryKey: readonly unknown[] } | undefined): T | undefined =>
    previousQuery?.queryKey[ITEM_KEYS.all.length] === ITEM_KEYS.scopeSegment(viewer) ? previous : undefined;

/** The browser's list: every match in one read. A filter change keeps the previous list until the new one arrives. */
export function useItemIndex(viewer: ItemViewer, filters: ItemIndexFilters, options: { enabled?: boolean } = {}) {
  return useQuery({
    placeholderData: keepScopedPrevious(viewer),
    queryKey: ITEM_KEYS.index(viewer, filters),
    queryFn: ({ signal }) => ItemApi.list(filters, viewer.campaignId, signal),
    staleTime: Infinity,
    enabled: canReadItems(viewer) && (options.enabled ?? true),
  });
}

/** One item's page; null data: the item is not available to this viewer. */
export const itemDetailQuery = (viewer: ItemViewer, id: number) => queryOptions({
  queryKey: ITEM_KEYS.detail(viewer, id),
  queryFn: ({ signal }) => ItemApi.get(id, viewer.campaignId, signal),
  staleTime: Infinity,
});

/**
 * An item's page for a link preview in a text, read for the current visit (see ITEM_KEYS.preview),
 * apart from the Items page's own reads. null data: the item is not available to this viewer.
 */
export const itemPreviewQuery = (viewer: ItemViewer, visit: ReferenceVisitKey, id: number) => queryOptions({
  queryKey: ITEM_KEYS.preview(viewer, visit, id),
  queryFn: ({ signal }) => ItemApi.get(id, viewer.campaignId, signal),
  staleTime: Infinity,
});

/** null data: the item is not available to this viewer. */
export function useItem(viewer: ItemViewer, id: number | null) {
  return useQuery({ ...itemDetailQuery(viewer, id ?? 0), enabled: id !== null && canReadItems(viewer) });
}

/** GM only: what uses the item. Read again each time its page opens, since writes elsewhere change it. */
export function useItemUsage(viewer: ItemViewer, id: number) {
  return useQuery({
    queryKey: USAGE_KEYS.record(viewer, "item", id),
    queryFn: ({ signal }) => ItemApi.usage(id, viewer.campaignId, signal),
    staleTime: 0,
    enabled: viewer.isGm,
  });
}

/** One key per reference the server answers alike: it trims both parts and ignores the name's case. */
export const itemRefKey = (ref: ItemRef): string =>
  `${ref.name.trim().toLowerCase()}|${ref.source?.trim().toLowerCase() ?? ""}`;

type ResolveBatch = { keys: string[]; refs: ItemRef[] };

const fitsResolveLimits = (ref: ItemRef) =>
  ref.name.trim() !== "" && ref.name.trim().length <= ITEM_LIMITS.name && (ref.source?.trim().length ?? 0) <= ITEM_LIMITS.source;

const resolvedData = (results: UseQueryResult<ItemResolveResult>[]) => results.map(result => result.data);

/**
 * The catalog items that a document's {@item} references name, as this viewer may see them, keyed
 * by itemRefKey. Distinct references go to the server in batches of at most ITEM_RESOLVE_LIMIT.
 * A reference that is hidden, missing, ambiguous or still loading is absent from the map.
 *
 * Batches are read per visit: a new visit (a player's return to the tab showing the document) asks
 * again, and its first render shows no links until the answer arrives, so a link to an item hidden
 * meanwhile is never shown. A batch is dropped as soon as no document shows it (gcTime 0), so a
 * document opened again also asks again.
 */
export function useItemReferences(
  viewer: ItemViewer | null,
  visit: ReferenceVisitKey,
  refs: readonly ItemRef[]
): ReadonlyMap<string, ItemSummary> {
  const batches = useMemo(() => {
    const unique = new Map<string, ItemRef>();
    for (const ref of refs) {
      const key = itemRefKey(ref);
      if (unique.has(key) || !fitsResolveLimits(ref)) continue;
      const source = ref.source?.trim();
      unique.set(key, { name: ref.name.trim(), ...(source ? { source } : {}) });
    }
    const keys = [...unique.keys()].sort();
    const result: ResolveBatch[] = [];
    for (let start = 0; start < keys.length; start += ITEM_RESOLVE_LIMIT) {
      const batchKeys = keys.slice(start, start + ITEM_RESOLVE_LIMIT);
      result.push({ keys: batchKeys, refs: batchKeys.map(key => unique.get(key)!) });
    }
    return result;
  }, [refs]);

  const answers = useQueries({
    queries: viewer && canReadItems(viewer)
      ? batches.map(batch => ({
        queryKey: ITEM_KEYS.resolve(viewer, visit, batch.keys),
        queryFn: ({ signal }: { signal: AbortSignal }) => ItemApi.resolve(batch.refs, viewer.campaignId, signal),
        staleTime: Infinity,
        gcTime: 0,
      }))
      : [],
    combine: resolvedData,
  });

  return useMemo(() => {
    const resolved = new Map<string, ItemSummary>();
    answers.forEach((answer, index) => {
      const batch = batches[index];
      answer?.results.forEach((result, position) => {
        const key = batch?.keys[position];
        if (key !== undefined && result.item) resolved.set(key, result.item);
      });
    });
    return resolved;
  }, [answers, batches]);
}

/** A family's specifics, a group's members or a pack's contents. */
export function useItemMembers(viewer: ItemViewer, id: number, options: { enabled?: boolean } = {}) {
  return useInfiniteQuery({
    queryKey: ITEM_KEYS.members(viewer, id),
    queryFn: ({ pageParam, signal }) => ItemApi.members(id, { offset: pageParam, limit: PAGE_SIZE }, viewer.campaignId, signal),
    initialPageParam: 0,
    getNextPageParam: last => {
      if (!last) return undefined;
      const next = last.offset + last.members.length;
      return last.members.length > 0 && next < last.total ? next : undefined;
    },
    staleTime: Infinity,
    enabled: (options.enabled ?? true) && canReadItems(viewer),
  });
}

// The submission owns its request scope. A mounted observer can receive new options while a write is pending.

export function useCreateItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ input, placement, scope, derivedFromId }: {
      input: ItemInput; placement: CompendiumPlacement; scope: ItemMutationScope;
      /** The item a "Duplicate as homebrew" draft was copied from; see ItemApi.create. */
      derivedFromId?: number;
    }) => ItemApi.create(input, placement, scope.viewer.campaignId, derivedFromId),
    onSuccess: (item, { placement, scope }) => {
      void refreshSources(queryClient);
      return reconcileItemWrite(queryClient, scope, {
        id: item.id, item, shared: reachesOtherCampaigns(placement.campaignIds),
      });
    },
  });
}

type ItemWrite = { id: number; scope: ItemMutationScope };
type PendingWrites = { count: number; overlapped: boolean };
const pendingItemWrites = new WeakMap<QueryClient, Map<number, PendingWrites>>();

const itemOf = (answer: Item | ItemWriteResult | null | void): Item | null =>
  answer && "item" in answer ? answer.item : answer ?? null;

function useExistingItemWrite<Variables extends ItemWrite, Answer extends Item | ItemWriteResult | null | void>(
  mutationFn: (variables: Variables) => Promise<Answer>,
  affectsOtherCampaigns: (answer: Answer, variables: Variables) => boolean,
  afterWrite?: (queryClient: QueryClient, answer: Answer) => unknown,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onMutate: ({ id }) => {
      const writes = pendingItemWrites.get(queryClient) ?? new Map<number, PendingWrites>();
      pendingItemWrites.set(queryClient, writes);
      const pending = writes.get(id) ?? { count: 0, overlapped: false };
      pending.count += 1;
      if (pending.count > 1) pending.overlapped = true;
      writes.set(id, pending);
      return {
        hasOverlap: () => pending.overlapped,
        finish: () => {
          pending.count -= 1;
          if (pending.count === 0) writes.delete(id);
        },
      };
    },
    // Overlapping requests can commit or deliver in either order. Keep all of them marked
    // until they settle so the last response also re-reads the campaign's current projection.
    onSuccess: async (answer, variables, write) => {
      await reconcileItemWrite(queryClient, variables.scope, {
        id: variables.id, item: itemOf(answer), shared: affectsOtherCampaigns(answer, variables),
      }, write.hasOverlap);
      refreshUsage(queryClient);
      await afterWrite?.(queryClient, answer);
    },
    onSettled: (_answer, _error, _variables, write) => write?.finish(),
  });
}

const afterItemSave = (queryClient: QueryClient, { renamed }: ItemWriteResult) => {
  void refreshSources(queryClient);
  return refreshAfterRename(queryClient, renamed);
};

export function useUpdateItem() {
  return useExistingItemWrite(
    ({ id, input, scope }: ItemWrite & { input: ItemInput }) =>
      ItemApi.update(id, input, scope.viewer.campaignId),
    ({ item }) => reachesOtherCampaigns(item.gm?.campaignIds),
    afterItemSave,
  );
}

export function useSetItemVisibility() {
  return useExistingItemWrite(
    ({ id, change, scope }: ItemWrite & { change: ItemVisibilityInput }) =>
      ItemApi.setVisibility(id, change, scope.viewer.campaignId),
    (_item, { change }) => change.scope === "library",
  );
}

/**
 * Every campaign or only the listed ones. The answer is stored in the request's campaign, or the
 * item is forgotten there when that campaign no longer has it; other campaigns read again.
 */
export function useSetItemCampaigns() {
  return useExistingItemWrite(
    ({ id, campaignIds, scope }: ItemWrite & { campaignIds: CompendiumCampaigns }) =>
      ItemApi.setCampaigns(id, campaignIds, scope.viewer.campaignId),
    () => true,
  );
}

/** Restores the official version and clears the edited mark. */
export function useResetItem() {
  return useExistingItemWrite(
    ({ id, scope }: ItemWrite) => ItemApi.reset(id, scope.viewer.campaignId),
    ({ item }) => reachesOtherCampaigns(item.gm?.campaignIds),
    afterItemSave,
  );
}

/** A homebrew copy of any item: stored like a created one, in the campaign it was made in. */
export function useDuplicateItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input, scope }: { id: number; input: ItemDuplicateInput; scope: ItemMutationScope }) =>
      ItemApi.duplicate(id, input, scope.viewer.campaignId),
    onSuccess: (item, { scope }) => {
      void refreshSources(queryClient);
      return reconcileItemWrite(queryClient, scope, {
        id: item.id, item, shared: reachesOtherCampaigns(item.gm?.campaignIds),
      });
    },
  });
}

export function useDeleteItem() {
  return useExistingItemWrite(
    ({ id, scope }: ItemWrite & { shared: boolean }) =>
      ItemApi.remove(id, scope.viewer.campaignId),
    (_answer, { shared }) => shared,
    refreshSources,
  );
}

/** Results per page of the item picker; "Show more" loads the next page. */
export const ITEM_PICKER_LIMIT = 20;

/**
 * Concrete items whose name or alias matches the search, one page at a time, so every match can be
 * reached. `specifics: false` leaves out generated specifics (a base item cannot be one).
 */
export function useItemPicker(viewer: ItemViewer, query: string, options: { specifics?: false } = {}) {
  const params: ItemIndexFilters = { q: query, kinds: ["concrete"], specifics: options.specifics };
  return useInfiniteQuery({
    placeholderData: keepScopedPrevious(viewer),
    queryKey: ITEM_KEYS.picker(viewer, params),
    queryFn: ({ pageParam, signal }) => ItemApi.list(
      { ...params, offset: pageParam, limit: ITEM_PICKER_LIMIT }, viewer.campaignId, signal),
    initialPageParam: 0,
    getNextPageParam: last => {
      const next = last.offset + last.items.length;
      return last.items.length > 0 && next < last.total ? next : undefined;
    },
    staleTime: Infinity,
    enabled: query !== "" && canReadItems(viewer),
  });
}
