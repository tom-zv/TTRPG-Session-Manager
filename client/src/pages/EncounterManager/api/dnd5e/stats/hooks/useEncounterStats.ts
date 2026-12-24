import { useMutation, useQuery, useQueryClient, type QueryClient, type QueryFilters } from "@tanstack/react-query";
import type { UpdateCombatEventRequest } from "shared/DTO/combatStats.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import { EncounterApiError } from "../../../encounterApi.js";
import { readAgain } from "src/api/query/useCampaignQueries.js";
import { CAMPAIGN_KEYS, isCampaignStatsKey } from "src/api/query/keys.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { ENCOUNTER_KEYS } from "../../encounters/query/keys.js";
import { getEncounterStats, updateCombatEvent } from "../encounterStatsApi.js";

export function useEncounterStats(system: SystemType, encounterId: number, campaignId?: number) {
  const userId = useAuth().currentUser?.id;
  // The campaign scopes recovery only. Stats are read by system, encounter and viewer.
  const queryFn = async ({ signal, client }: { signal: AbortSignal; client: QueryClient }) => {
    try {
      return await getEncounterStats(system, encounterId, signal);
    } catch (error) {
      // A missing fight and a lost membership both return 404. Let the campaign reads
      // decide whether to return to Past fights or retire the whole campaign.
      if (!signal.aborted && userId !== undefined && campaignId !== undefined &&
          error instanceof EncounterApiError && error.status === 404) {
        void readAgain(client, { queryKey: CAMPAIGN_KEYS.currentEncounter(userId, campaignId), exact: true });
        void readAgain(client, { queryKey: CAMPAIGN_KEYS.encounterHistory(userId, campaignId), exact: true });
      }
      throw error;
    }
  };
  return useQuery({
    queryKey: ENCOUNTER_KEYS.statsForUser(encounterId, userId ?? 0, system),
    queryFn,
    enabled: userId !== undefined,
    // A correction in another session sends no socket operation.
    refetchOnMount: "always",
  });
}

export function useUpdateCombatEvent(system: SystemType, encounterId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, patch }: { eventId: number; patch: UpdateCombatEventRequest }) =>
      updateCombatEvent(system, encounterId, eventId, patch),
    // The reply may be all that was lost, so read what is saved. Nothing is sent again.
    onError: () => queryClient.invalidateQueries({ queryKey: ENCOUNTER_KEYS.stats(encounterId, system) }),
    onSuccess: async ({ campaignId }) => {
      const encounterFilter = { queryKey: ENCOUNTER_KEYS.stats(encounterId, system) };
      const campaignFilter: QueryFilters = { predicate: ({ queryKey }) => isCampaignStatsKey(queryKey, campaignId) };
      await Promise.all([
        queryClient.cancelQueries(encounterFilter),
        queryClient.cancelQueries(campaignFilter),
      ]);
      await Promise.all([
        queryClient.invalidateQueries(encounterFilter),
        queryClient.invalidateQueries(campaignFilter),
      ]);
    },
  });
}
