import { useCallback, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ActionProposal, ProposalCommand } from "shared/DTO/actionProposals.js";
import { EncounterSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { preferenceSession } from "src/api/userPreferencesApi.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { getSocket } from "src/services/SocketService/socket.js";
import { EncounterApiError } from "../../../encounterApi.js";
import { getUseReceipt } from "../historyApi.js";
import { getProposals, postProposal } from "../proposalsApi.js";
import { ENCOUNTER_KEYS } from "./keys.js";

/** `runId` is undefined outside a running fight, and nothing is asked. */
export type ProposalBoard = { campaignId: number; encounterId: number; runId: string | null | undefined };

const NONE: ActionProposal[] = [];

function useProposalKey({ campaignId, encounterId, runId }: ProposalBoard) {
  const { currentUser, sessionToken } = useAuth();
  const session = currentUser && sessionToken ? preferenceSession(currentUser, sessionToken).scope : 0;
  return { session, key: ENCOUNTER_KEYS.proposalsForSession(session, currentUser?.id ?? 0, campaignId, encounterId, runId ?? "") };
}

export function useProposals(board: ProposalBoard) {
  const { session, key } = useProposalKey(board);
  const { encounterId, runId } = board;
  const queryFn = ({ signal }: { signal: AbortSignal }) => getProposals(encounterId, runId!, signal);
  const query = useQuery({
    queryKey: key,
    queryFn,
    enabled: session !== 0 && !!runId,
    // Private rulings leave the cache with the board.
    gcTime: 0,
  });
  return {
    proposals: runId ? query.data?.proposals ?? NONE : NONE,
    /** The list was read since it was last known to have changed. */
    fresh: !!runId && query.isSuccess && !query.isFetching && !query.isStale,
    failed: query.isError,
    retry: () => { void query.refetch(); },
  };
}

export type ProposalAnswer = { ok: true } | { ok: false; message: string };

/** One change of a request. A lost reply is settled by reading the list again, never by sending twice. */
export function useSendProposal(board: ProposalBoard) {
  const client = useQueryClient();
  const { key } = useProposalKey(board);
  const { encounterId, runId } = board;
  return useCallback(async (command: ProposalCommand): Promise<ProposalAnswer> => {
    if (!runId) return { ok: false, message: "The fight is not running." };
    try {
      await postProposal(encounterId, runId, command);
      // Another seat can change the revision before this reply arrives. Read its latest state.
      await client.invalidateQueries({ queryKey: key });
      return { ok: true };
    } catch (error) {
      // A refusal is final. A newer revision may already belong to a different decision.
      if (error instanceof EncounterApiError && error.status >= 400 && error.status < 500) {
        await client.invalidateQueries({ queryKey: key });
        return { ok: false, message: error.message };
      }
      try {
        const queryFn = ({ signal }: { signal: AbortSignal }) => getProposals(encounterId, runId, signal);
        const list = await client.fetchQuery({ queryKey: key, queryFn, staleTime: 0 });
        const now = list.proposals.find(row => row.useId === command.useId);
        // Both Apply and Withdraw remove the request. Only Apply leaves a receipt.
        const landed = command.kind === "withdraw" ? !now && !(await getUseReceipt(encounterId, runId, command.useId)).saved
          : !!now && now.revision > command.revision && now.status === (command.kind === "send" ? "pending" : "returned");
        if (landed) return { ok: true };
      } catch { /* The first failure is what is said. */ }
      return { ok: false, message: error instanceof Error ? error.message : "The request was not saved." };
    }
  }, [client, key, encounterId, runId]);
}

/** Keeps the mounted board's requests read: on the server's notice and after a rejoin. */
export function ProposalUpdates({ syncs }: { syncs: number }) {
  const client = useQueryClient();
  useEffect(() => {
    void client.invalidateQueries({ queryKey: ENCOUNTER_KEYS.proposals() });
  }, [client, syncs]);
  useEffect(() => {
    const socket = getSocket("/encounter");
    const queryKey = ENCOUNTER_KEYS.proposals();
    const changed = () => { void client.invalidateQueries({ queryKey }); };
    const lost = () => {
      void client.cancelQueries({ queryKey });
      void client.invalidateQueries({ queryKey, refetchType: "none" });
    };
    socket.on(EncounterSocketEvents.PROPOSALS_CHANGED, changed);
    socket.on("disconnect", lost);
    return () => {
      socket.off(EncounterSocketEvents.PROPOSALS_CHANGED, changed);
      socket.off("disconnect", lost);
    };
  }, [client]);
  return null;
}
