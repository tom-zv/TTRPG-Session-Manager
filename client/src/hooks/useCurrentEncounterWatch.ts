import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { CAMPAIGN_KEYS, isCampaignStatsKey } from "src/api/query/keys.js";
import { readAgain, refreshEncounterLists } from "src/api/query/useCampaignQueries.js";
import { watchCampaign } from "src/services/SocketService/namespaces/campaigns.js";

/**
 * Keep this account's answers for the campaign's current encounter and, for a GM, its encounter list
 * fresh: re-read them on each change signal and after each (re)watch. Signals of another campaign
 * never touch this campaign's keys. A socket holds one watch, so mount this once at a time.
 */
export function useCurrentEncounterWatch(campaignId: number | null): void {
  const queryClient = useQueryClient();
  const { currentUser, sessionToken } = useAuth();
  const userId = currentUser?.id;

  useEffect(() => {
    // A new session, also of the same account, gets its own socket and watch.
    if (campaignId === null || userId === undefined || sessionToken === null) return;
    return watchCampaign(campaignId, () => {
      // Only a GM ever reads the list, so for a player its key matches no query.
      void refreshEncounterLists(queryClient, campaignId);
      // A new start often follows an End, which adds a past fight.
      void readAgain(queryClient, { predicate: ({ queryKey }) => isCampaignStatsKey(queryKey, campaignId) });
      void readAgain(queryClient, { queryKey: CAMPAIGN_KEYS.encounterHistory(userId, campaignId), exact: true });
    });
  }, [campaignId, userId, sessionToken, queryClient]);
}
