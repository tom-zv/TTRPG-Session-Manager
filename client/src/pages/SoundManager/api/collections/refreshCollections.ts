import type { QueryClient, QueryFilters, QueryKey } from "@tanstack/react-query";

/**
 * Cancel obsolete in-flight reads for matching collection queries, then invalidate them so enabled
 * observers refetch post-write state and inactive copies stay stale for their next read.
 *
 * Matching queries are captured before cancellation so predicates that inspect pending first reads
 * (where `fetchStatus === "fetching"` and `data === undefined`) still invalidate those queries
 * after cancellation returns them to `"idle"`.
 */
export async function refreshCollectionQueries(
  queryClient: QueryClient,
  filters: QueryFilters
): Promise<void> {
  const matched = new Set(queryClient.getQueryCache().findAll(filters));
  if (matched.size === 0) return;

  const targetFilters: QueryFilters = {
    ...filters,
    predicate: (query) =>
      matched.has(query) || (filters.predicate ? filters.predicate(query) : true),
  };

  await queryClient.cancelQueries(targetFilters);
  await queryClient.invalidateQueries(targetFilters);
}

/**
 * Roll back an optimistic cache entry only if the key still exists in the cache and still holds
 * the exact optimistic value written by this mutation. Prevents recreating keys cleared by
 * session teardown (`endGmAudioSession`) or overwriting newer entries.
 */
export function rollbackOptimisticEntry<T>(
  queryClient: QueryClient,
  queryKey: QueryKey,
  optimisticEntry: T | undefined,
  previousEntry: T | undefined
): void {
  if (optimisticEntry === undefined) return;
  if (queryClient.getQueryState(queryKey) === undefined) return;
  if (queryClient.getQueryData<T>(queryKey) !== optimisticEntry) return;
  queryClient.setQueryData<T | undefined>(queryKey, (current) =>
    current === optimisticEntry ? previousEntry : current
  );
}
