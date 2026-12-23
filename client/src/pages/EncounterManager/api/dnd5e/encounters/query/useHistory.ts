import { useEffect } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { HistoryCursor } from "shared/DTO/encounterHistory.js";
import { EncounterApiError } from "../../../encounterApi.js";
import { getAction, getHistory, type UndoneRows } from "../historyApi.js";
import { ENCOUNTER_KEYS } from "./keys.js";

export type HistoryScope = { userId: number; campaignId: number; encounterId: number };

const keyOf = ({ userId, campaignId, encounterId }: HistoryScope, undone: UndoneRows | undefined) =>
  undone ? ENCOUNTER_KEYS.historyRows(userId, campaignId, encounterId, undone) : ENCOUNTER_KEYS.history(userId, campaignId, encounterId);

/**
 * `shown` is the version of the board on screen. Rows of a newer one wait for it: they can name a creature still loading.
 * `undone` chooses whether undone actions are listed. A player's read leaves it out and lists them as ever.
 */
export function useHistory({ userId, campaignId, encounterId }: HistoryScope, enabled = true, shown?: number, undone?: UndoneRows) {
  const client = useQueryClient();
  const queryKey = keyOf({ userId, campaignId, encounterId }, undone);
  const history = useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam: null as HistoryCursor | null,
    queryFn: ({ pageParam, signal }) => getHistory(encounterId, pageParam, signal, undone),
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
    const key = keyOf({ userId, campaignId, encounterId }, undone);
    if (changed) void client.resetQueries({ queryKey: key, exact: true });
    else if (denied && hasPages) {
      // Refetch errors normally retain every page. Drop the old viewer's rows and cursors
      // without retrying a refused request. A successful read always has a first page.
      client.setQueryData(key, { pages: [], pageParams: [] });
    }
  }, [changed, denied, hasPages, client, userId, campaignId, encounterId, undone]);

  // No rows during a refetch can also mean that a rejoin dropped them.
  const dropped = history.isRefetching && !first?.entries.length;

  return {
    first,
    denied,
    refreshing: history.isRefetching,
    refresh: history.refetch,
    entries: changed || dropped || history.isError ? undefined : pages?.flatMap(page => page.entries.filter(row => shown === undefined || row.version <= shown)),
    failed: (history.isError || pages?.length === 0) && !changed,
    retry: () => void client.resetQueries({ queryKey, exact: true }),
    hasOlder: history.hasNextPage,
    busy: history.isFetching,
    loadOlder: () => void history.fetchNextPage(),
  };
}

/** One action as it stands now, wherever it is listed. Read again with every change, like the rows. */
export function useHistoryAction({ userId, campaignId, encounterId }: HistoryScope, operationId: string | undefined) {
  return useQuery({
    queryKey: ENCOUNTER_KEYS.action(userId, campaignId, encounterId, operationId ?? ""),
    enabled: operationId !== undefined,
    queryFn: ({ signal }) => getAction(encounterId, operationId!, signal),
    gcTime: 0,
    retry: false,
  });
}
