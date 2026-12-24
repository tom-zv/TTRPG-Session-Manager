import { useEffect, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EncounterHistory, HistoryCursor } from "shared/DTO/encounterHistory.js";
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
    queryFn: ({ pageParam, signal }) => getHistory(encounterId, pageParam, signal, { undone }),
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

const REFUSED = [401, 403, 404];
const statusOf = (error: unknown) => error instanceof EncounterApiError ? error.status : undefined;

/**
 * A player's list of originals. Its rows stay while they are read again, while disconnected and after a failed read:
 * `current` says whether they are the newest there are. Another count of `losses` is another list, which starts empty.
 * `shown` is the version of the board on screen.
 */
export function useOriginals({ userId, campaignId, encounterId }: HistoryScope, { mine, losses, enabled, shown }: {
  mine: boolean; losses: number; enabled: boolean; shown: number | undefined;
}) {
  const client = useQueryClient();
  const queryKey = ENCOUNTER_KEYS.originals(userId, campaignId, encounterId, mine ? "mine" : "all", losses);
  const history = useInfiniteQuery({
    queryKey,
    enabled,
    initialPageParam: null as HistoryCursor | null,
    queryFn: ({ pageParam, signal }) => getHistory(encounterId, pageParam, signal, { mine }),
    getNextPageParam: page => page.nextCursor,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    meta: { keepsRows: true },
  });
  const pages = history.data?.pages, first = pages?.[0];
  const mixed = pages?.some(page => page.runId !== first?.runId || page.version !== first?.version) || statusOf(history.error) === 409;
  const denied = REFUSED.includes(statusOf(history.error) ?? 0);
  const key = JSON.stringify(queryKey);
  // Two pages of different versions start the list over. What was read before stands until then.
  const [kept, setKept] = useState<{ key: string; pages: EncounterHistory[] }>();
  if (denied) {
    if (kept) setKept(undefined);
  } else if (pages && first && !mixed && (kept?.key !== key || kept.pages !== pages)) setKept({ key, pages });
  useEffect(() => {
    if (mixed) void client.resetQueries({ queryKey: JSON.parse(key) as unknown[], exact: true });
  }, [mixed, client, key]);
  const read = !denied && kept?.key === key ? kept.pages : undefined;
  return {
    first: read?.[0],
    rows: read?.flatMap(page => page.entries.filter(row => shown === undefined || row.version <= shown)),
    /** Read for the board on screen, with nothing newer on its way. */
    current: enabled && !!read && !mixed && !history.isFetching && !history.isError && read[0].version === shown,
    failed: history.isError && !mixed && !history.isFetching,
    retry: () => void history.refetch(),
    hasOlder: !!read?.at(-1)?.nextCursor,
    loadingOlder: history.isFetchingNextPage,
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
