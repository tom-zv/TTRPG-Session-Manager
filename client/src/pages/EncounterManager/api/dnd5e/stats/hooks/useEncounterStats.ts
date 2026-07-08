import { useMutation, useQuery, useQueryClient, type QueryFilters } from "@tanstack/react-query";
import type { UpdateCombatEventRequest } from "shared/DTO/combatStats.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import { isCampaignStatsKey } from "src/api/query/keys.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { ENCOUNTER_KEYS } from "../../encounters/query/keys.js";
import { getEncounterStats, updateCombatEvent } from "../encounterStatsApi.js";

export function useEncounterStats(system: SystemType, encounterId: number, { enabled }: { enabled: boolean }) {
  const userId = useAuth().currentUser?.id;
  return useQuery({
    queryKey: ENCOUNTER_KEYS.statsForUser(encounterId, userId ?? 0, system),
    queryFn: ({ signal }) => getEncounterStats(system, encounterId, signal),
    enabled: enabled && userId !== undefined,
    // A correction in another session sends no socket operation.
    refetchOnMount: "always",
  });
}

export function useUpdateCombatEvent(system: SystemType, encounterId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, patch }: { eventId: number; patch: UpdateCombatEventRequest }) =>
      updateCombatEvent(system, encounterId, eventId, patch),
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
