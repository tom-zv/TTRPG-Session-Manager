import { useEffect } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { HistoryCursor } from "shared/DTO/encounterHistory.js";
import { EncounterApiError } from "../../../encounterApi.js";
import { getHistory } from "../historyApi.js";
import { ENCOUNTER_KEYS } from "./keys.js";

export type HistoryScope = { userId: number; campaignId: number; encounterId: number };

/** `shown` is the version of the board on screen. Rows of a newer one wait for it: they can name a creature still loading. */
export function useHistory({ userId, campaignId, encounterId }: HistoryScope, enabled = true, shown?: number) {
  const client = useQueryClient();
  const queryKey = ENCOUNTER_KEYS.history(userId, campaignId, encounterId);
  const history = useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam: null as HistoryCursor | null,
    queryFn: ({ pageParam, signal }) => getHistory(encounterId, pageParam, signal),
    getNextPageParam: page => page.nextCursor,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
  });

  // An older page can beat the socket notification. Never mix runs or correction guards.
  const pages = history.data?.pages;
  const first = pages?.[0];
  const changed = pages?.some(page => page.runId !== first?.runId || page.version !== first?.version)
    || (history.error instanceof EncounterApiError && history.error.status === 409);
  const denied = history.error instanceof EncounterApiError && [401, 403, 404].includes(history.error.status);
  const hasPages = !!first;
  useEffect(() => {
    const key = ENCOUNTER_KEYS.history(userId, campaignId, encounterId);
    if (changed) void client.resetQueries({ queryKey: key });
    else if (denied && hasPages) {
      // Refetch errors normally retain every page. Drop the old viewer's rows and cursors
      // without retrying a refused request. A successful read always has a first page.
      client.setQueryData(key, { pages: [], pageParams: [] });
    }
  }, [changed, denied, hasPages, client, userId, campaignId, encounterId]);

  // No rows during a refetch can also mean that a rejoin dropped them.
  const dropped = history.isRefetching && !first?.entries.length;

  return {
    first,
    denied,
    refreshing: history.isRefetching,
    refresh: history.refetch,
    entries: changed || dropped || history.isError ? undefined : pages?.flatMap(page => page.entries.filter(row => shown === undefined || row.version <= shown)),
    failed: (history.isError || pages?.length === 0) && !changed,
    retry: () => void client.resetQueries({ queryKey }),
    hasOlder: history.hasNextPage,
    busy: history.isFetching,
    loadOlder: () => void history.fetchNextPage(),
  };
}
