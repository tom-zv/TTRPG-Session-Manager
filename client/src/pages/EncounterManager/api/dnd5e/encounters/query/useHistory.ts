import { useEffect } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { HistoryCursor } from "shared/DTO/encounterHistory.js";
import { EncounterApiError } from "../../../encounterApi.js";
import { getHistory } from "../historyApi.js";
import { ENCOUNTER_KEYS } from "./keys.js";

export type HistoryScope = { userId: number; campaignId: number; encounterId: number };

export function useHistory({ userId, campaignId, encounterId }: HistoryScope) {
  const client = useQueryClient();
  const queryKey = ENCOUNTER_KEYS.history(userId, campaignId, encounterId);
  const history = useInfiniteQuery({
    queryKey,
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
  useEffect(() => {
    if (changed) void client.resetQueries({ queryKey: ENCOUNTER_KEYS.history(userId, campaignId, encounterId) });
  }, [changed, client, userId, campaignId, encounterId]);

  return {
    entries: changed || history.isError ? undefined : pages?.flatMap(page => page.entries),
    failed: history.isError && !changed,
    retry: () => void client.resetQueries({ queryKey }),
    hasOlder: history.hasNextPage,
    busy: history.isFetching,
    loadOlder: () => void history.fetchNextPage(),
  };
}
