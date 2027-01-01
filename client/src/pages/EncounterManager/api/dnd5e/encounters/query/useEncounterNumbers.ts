import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { EncounterNumbers } from "shared/DTO/encounterNumbers.js";
import { inSession } from "src/api/campaignsApi.js";
import { requestJson } from "src/api/request.js";
import { preferenceSession } from "src/api/userPreferencesApi.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { EncounterApiError, encounterError } from "../../../encounterApi.js";
import { ENCOUNTER_KEYS } from "./keys.js";

export async function refreshEncounterNumbers(client: QueryClient) {
  // An initial request still in flight can have read the form that just ended.
  const queryKey = ENCOUNTER_KEYS.numbers();
  await client.cancelQueries({ queryKey });
  await client.invalidateQueries({ queryKey });
}

/**
 * The numbers of the characters in sight, for this board and sign-in. `state`: who they are and what the board changes about
 * them, so that a change reads again. The old numbers stay until the new ones are there. A change of a sheet comes as a signal.
 */
export function useEncounterNumbers(encounterId: number, campaignId: number, state: string) {
  const { currentUser, sessionToken } = useAuth();
  const session = currentUser && sessionToken ? preferenceSession(currentUser, sessionToken).scope : 0;
  const queryFn = async ({ signal }: { signal: AbortSignal }) => {
    try {
      return await inSession(sessionToken!, () => requestJson<EncounterNumbers>(
        `/api/dnd5e/encounters/${encounterId}/numbers?campaignId=${campaignId}`, "Could not load encounter numbers", { signal }, encounterError,
      ));
    } catch (error) {
      if (error instanceof EncounterApiError && [401, 403, 404].includes(error.status)) return null;
      throw error;
    }
  };
  const queryKey = ENCOUNTER_KEYS.numbersForSession(session, campaignId, encounterId, state);
  const { data } = useQuery({
    queryKey,
    queryFn,
    enabled: !!session && !!state,
    gcTime: 0,
    placeholderData: (previous, query) => query?.queryKey.slice(0, -1).join() === queryKey.slice(0, -1).join() ? previous : undefined,
  });
  return data;
}
