import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { CurrentEncounterDTO } from "shared/DTO/campaigns/types.js";
import type { EncounterPhase } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eEncounterSummary } from "shared/domain/encounters/dnd5e/encounter.js";
import { SessionChangedError } from "src/api/campaignsApi.js";
import { encounterListFilters, isFreshRead, refreshEncounterLists, useCurrentEncounter } from "src/api/query/useCampaignQueries.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useDnD5eEncounterSummaries } from "./useDnD5eEncounterQueries.js";

/** `error` can be retried. `unavailable` cannot: the campaign, the GM role or the session is gone. */
type ReadFailure =
  | { status: "error"; error: Error }
  | { status: "unavailable"; reason: "access" | "session"; error: Error };

/**
 * The campaign's encounters. `encounters` holds the last list this account read for this campaign,
 * also while it is read again or a new read failed. A row's `phase` is unknown when null or absent,
 * and an absent `entityCount` is not zero.
 */
export type EncounterSummariesState =
  | { status: "ready"; encounters: DnD5eEncounterSummary[] }
  | { status: "pending"; encounters?: DnD5eEncounterSummary[] }
  | (Extract<ReadFailure, { status: "error" }> & { encounters?: DnD5eEncounterSummary[] })
  | Extract<ReadFailure, { status: "unavailable" }>;

/** What the campaign's players see. Only `waiting` says that nothing is selected. */
export type PlayerSelectionState =
  | { status: "pending" }
  | ReadFailure
  | { status: "waiting" }
  | {
      status: "selected";
      encounter: CurrentEncounterDTO;
      /** Its row in the list. Absent when the list could not be read. */
      summary?: DnD5eEncounterSummary;
      /** Null when unknown. Never taken from the status label. */
      phase: EncounterPhase | null;
    };

const LOST_ACCESS = [401, 403, 404];

/** The read's own state. Cached data never counts while it is read again, which every mount does. */
function readState(query: UseQueryResult<unknown>): { status: "pending" } | { status: "fresh" } | ReadFailure {
  if (query.fetchStatus !== "idle") return { status: "pending" };
  if (query.isError) {
    const { error } = query;
    if (error instanceof SessionChangedError) return { status: "unavailable", reason: "session", error };
    if ("status" in error && LOST_ACCESS.includes(error.status as number)) return { status: "unavailable", reason: "access", error };
    return { status: "error", error };
  }
  return { status: isFreshRead(query) ? "fresh" : "pending" };
}

/**
 * The GM's encounter list and what the campaign's players see, as two independent answers. The two
 * reads can straddle a change, so a selected encounter that is missing from the list, or still in
 * setup there, is never named: both are read again once, and a lasting disagreement is an `error`.
 *
 * Mount `useCurrentEncounterWatch` for the same campaign to follow changes made elsewhere.
 */
export function useEncounterListState(campaignId: number): {
  summaries: EncounterSummariesState;
  selection: PlayerSelectionState;
  /** Reads both again. */
  retry: () => Promise<void>;
} {
  const queryClient = useQueryClient();
  const { currentUser, sessionToken } = useAuth();
  const current = useCurrentEncounter(campaignId);
  const list = useDnD5eEncounterSummaries(campaignId);
  const retry = useCallback(() => refreshEncounterLists(queryClient, campaignId), [campaignId, queryClient]);

  // The keys hold no session, and a view that stays mounted does not re-read a cached campaign it
  // returns to. So answers from before a change of either are read again before they count.
  const scope = `${currentUser?.id}/${campaignId}/${sessionToken}`;
  const [readScope, setReadScope] = useState<string | null>(scope);
  const opened = useRef(scope);
  useEffect(() => {
    if (opened.current === scope) return;
    opened.current = scope;
    setReadScope(null);
    const filters = encounterListFilters(campaignId);
    void queryClient.cancelQueries(filters).then(() => {
      void queryClient.invalidateQueries(filters);
      // Both reads have started, so each counts as soon as it answers, without waiting for the other.
      if (opened.current === scope) setReadScope(scope);
    });
  }, [campaignId, queryClient, scope]);

  const pending = { status: "pending" } as const;
  const listRead = readScope === scope ? readState(list) : pending;
  const currentRead = readScope === scope ? readState(current) : pending;

  const selected = currentRead.status === "fresh" ? current.data ?? null : null;
  const summary = selected && list.data?.find(row =>
    row.id === selected.id && row.system === selected.system
    && row.campaignId === campaignId && selected.campaignId === campaignId);
  const disagrees = selected !== null && listRead.status === "fresh" && (!summary || summary.phase === "setup");

  // The one automatic re-read of a disagreement. `done` separates it from the answer it brings.
  const disagreement = disagrees ? `${scope}/${selected.id}` : null;
  const [recheck, setRecheck] = useState<{ of: string; done: boolean } | null>(null);
  const agrees = currentRead.status === "fresh" && !disagrees && (selected === null || listRead.status === "fresh");
  if (agrees && recheck) setRecheck(null);
  useEffect(() => {
    if (disagreement === null || recheck?.of === disagreement) return;
    setRecheck({ of: disagreement, done: false });
    void retry().then(() => setRecheck(last => (last?.of === disagreement ? { of: disagreement, done: true } : last)));
  }, [disagreement, recheck, retry]);

  const summaries = ((): EncounterSummariesState => {
    if (listRead.status === "unavailable") return listRead;
    if (listRead.status === "fresh" && list.data) return { status: "ready", encounters: list.data };
    return listRead.status === "error" ? { ...listRead, encounters: list.data } : { ...pending, encounters: list.data };
  })();

  const selection = ((): PlayerSelectionState => {
    if (currentRead.status !== "fresh") return currentRead;
    if (selected === null) return { status: "waiting" };
    if (listRead.status === "pending") return pending;
    // The list failed on its own: the selection still stands, its phase is unknown.
    if (listRead.status !== "fresh") return { status: "selected", encounter: selected, phase: null };
    if (disagrees || !summary) {
      return recheck?.of === disagreement && recheck.done
        ? { status: "error", error: new Error("The encounter players see does not match the encounter list.") }
        : pending;
    }
    return { status: "selected", encounter: selected, summary, phase: summary.phase ?? null };
  })();

  return { summaries, selection, retry };
}
