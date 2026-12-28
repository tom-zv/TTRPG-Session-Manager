import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { EncounterArmor } from "shared/DTO/encounterArmor.js";
import { inSession } from "src/api/campaignsApi.js";
import { requestJson } from "src/api/request.js";
import { preferenceSession } from "src/api/userPreferencesApi.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { EncounterApiError, encounterError } from "../../../encounterApi.js";
import { ENCOUNTER_KEYS } from "./keys.js";

export async function refreshRosterArmor(client: QueryClient) {
  // An initial request still in flight can have read the form that just ended.
  const queryKey = ENCOUNTER_KEYS.rosterArmor();
  await client.cancelQueries({ queryKey });
  await client.invalidateQueries({ queryKey });
}

/** Keep the public number scoped to this board, sign-in and set of visible PC
 * copies. A sheet-only change does not need to advance the encounter version. */
export function useRosterArmor(encounterId: number, campaignId: number, copies: string) {
  const { currentUser, sessionToken } = useAuth();
  const session = currentUser && sessionToken ? preferenceSession(currentUser, sessionToken).scope : 0;
  const queryFn = async ({ signal }: { signal: AbortSignal }) => {
    try {
      return await inSession(sessionToken!, () => requestJson<EncounterArmor>(
        `/api/dnd5e/encounters/${encounterId}/roster-armor?campaignId=${campaignId}`, "Could not load armor class", { signal }, encounterError,
      ));
    } catch (error) {
      if (error instanceof EncounterApiError && [401, 403, 404].includes(error.status)) return null;
      throw error;
    }
  };
  const { data } = useQuery({
    queryKey: ENCOUNTER_KEYS.armorForSession(session, campaignId, encounterId, copies),
    queryFn,
    enabled: !!session && !!copies,
    gcTime: 0,
  });
  return data;
}
