import { createContext, createElement, useCallback, useContext, useEffect, useRef, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { EncounterReactions, PcReaction } from "shared/DTO/pcSheets/reactions.js";
import { EncounterSocketEvents } from "shared/sockets/encounters/socketEvents.js";
import { USER_KEYS } from "src/api/query/keys.js";
import { inSession } from "src/api/campaignsApi.js";
import { doubtCurrentEncounter, isFreshRead, onCurrentEncounterAnswer, settledCurrentEncounter } from "src/api/query/useCampaignQueries.js";
import { requestJson } from "src/api/request.js";
import { preferenceSession } from "src/api/userPreferencesApi.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { getSocket } from "src/services/SocketService/socket.js";
import { EncounterApiError, encounterError } from "../../../encounterApi.js";
import { ENCOUNTER_KEYS } from "./keys.js";
import { refreshEncounterNumbers } from "./useEncounterNumbers.js";

export type ReactionBoard = { campaignId: number; encounterId: number };

const LOST_ACCESS = [401, 403, 404];

async function getReactions({ campaignId, encounterId }: ReactionBoard, sessionToken: string, signal: AbortSignal): Promise<EncounterReactions> {
  try {
    return await inSession(sessionToken, () => requestJson<EncounterReactions>(
      `/api/dnd5e/encounters/${encounterId}/reactions?campaignId=${campaignId}`, "Could not load the reactions", { signal },
      encounterError,
    ));
  } catch (error) {
    // A refusal takes back what was read before. Any other failure says nothing about access.
    if (error instanceof EncounterApiError && LOST_ACCESS.includes(error.status)) return { characters: [] };
    throw error;
  }
}

/**
 * The named reactions of one character, undefined until an answer for this sign-in names it. `current` is false
 * while they are read again or could not be: the names may stay, but nothing may be said about what is left.
 */
export function usePcReactions(board: ReactionBoard, entityId: number): { reactions: readonly PcReaction[] | undefined; current: boolean } {
  const { currentUser, sessionToken } = useAuth();
  const session = currentUser && sessionToken ? preferenceSession(currentUser, sessionToken).scope : 0;
  const queryFn = ({ signal }: { signal: AbortSignal }) => getReactions(board, sessionToken!, signal);
  const query = useQuery({
    queryKey: ENCOUNTER_KEYS.reactionsForSession(session, currentUser?.id ?? 0, board.campaignId, board.encounterId),
    queryFn,
    enabled: session !== 0,
    // Private names leave the cache with the board, and a board opened again asks again.
    gcTime: 0,
  });
  return {
    reactions: query.data?.characters.find(character => character.entityId === entityId)?.reactions,
    current: isFreshRead(query),
  };
}

/** Takes the reaction signals of a player's current board. Null on a GM's board and on a past fight. */
const PlayerBoardSignal = createContext<(() => void) | null>(null);

/**
 * Around a player's current board, which they may read only while the campaign selects it. A signal waits here while
 * the selection is in doubt and reads this board again once an answer still names it. It outlasts a change of layout,
 * and leaves with the board.
 */
export function PlayerCurrentBoard({ campaignId, encounterId, children }: ReactionBoard & { children: ReactNode }) {
  const client = useQueryClient();
  const { currentUser, sessionToken } = useAuth();
  const userId = currentUser?.id ?? 0;
  const session = currentUser && sessionToken ? preferenceSession(currentUser, sessionToken).scope : 0;
  const due = useRef(false);
  const flush = useCallback(() => {
    const selected = settledCurrentEncounter(client, campaignId);
    if (!due.current || selected === undefined) return;
    due.current = false;
    if (selected !== encounterId) return;
    void client.invalidateQueries({ queryKey: ENCOUNTER_KEYS.reactionsForSession(session, userId, campaignId, encounterId) });
    void client.invalidateQueries({ queryKey: ENCOUNTER_KEYS.history(userId, campaignId, encounterId) });
  }, [client, session, userId, campaignId, encounterId]);
  const signal = useCallback(() => { due.current = true; flush(); }, [flush]);
  useEffect(() => onCurrentEncounterAnswer(client, campaignId, flush), [client, campaignId, flush]);
  useEffect(() => {
    const socket = getSocket("/encounter");
    // A replacement may go unheard until the campaign watch answers again.
    const lost = () => doubtCurrentEncounter(client, campaignId);
    socket.on("disconnect", lost);
    return () => { socket.off("disconnect", lost); };
  }, [client, campaignId, session]);
  return createElement(PlayerBoardSignal.Provider, { value: signal }, children);
}

/**
 * Keeps the named reactions of the mounted board in step with its socket. The board's own join asks for them again,
 * and so does a session that was checked again, as a read refused before that check would otherwise stay empty.
 * A signal on a player's current board waits while the selection is being read, as the fight may have been replaced.
 */
export function ReactionUpdates() {
  const client = useQueryClient();
  const { currentUser } = useAuth();
  const playerSignal = useContext(PlayerBoardSignal);
  const checked = useRef(currentUser);
  useEffect(() => {
    if (checked.current === currentUser) return;
    const again = checked.current?.id === currentUser?.id;
    checked.current = currentUser;
    if (!again || !currentUser) return;
    void client.invalidateQueries({ queryKey: ENCOUNTER_KEYS.reactions() });
    void client.invalidateQueries({ queryKey: USER_KEYS.preferences(currentUser.id) });
  }, [client, currentUser]);
  useEffect(() => {
    const socket = getSocket("/encounter");
    const numbers = () => void refreshEncounterNumbers(client);
    const queryKey = ENCOUNTER_KEYS.reactions();
    const refresh = () => {
      void client.invalidateQueries({ queryKey });
      // Whether a paid use can be taken back depends on the sheet, which changes without a new version of the board.
      void client.invalidateQueries({ queryKey: ENCOUNTER_KEYS.all, predicate: query => ENCOUNTER_KEYS.isActivity(query.queryKey) });
    };
    const changed = playerSignal ?? refresh;
    const lost = () => {
      void client.cancelQueries({ queryKey });
      void client.invalidateQueries({ queryKey, refetchType: "none" });
    };
    socket.on(EncounterSocketEvents.REACTIONS_CHANGED, changed);
    socket.on(EncounterSocketEvents.NUMBERS_CHANGED, numbers);
    socket.on("disconnect", lost);
    return () => {
      socket.off(EncounterSocketEvents.REACTIONS_CHANGED, changed);
      socket.off(EncounterSocketEvents.NUMBERS_CHANGED, numbers);
      socket.off("disconnect", lost);
    };
  }, [client, playerSignal]);
  return null;
}
