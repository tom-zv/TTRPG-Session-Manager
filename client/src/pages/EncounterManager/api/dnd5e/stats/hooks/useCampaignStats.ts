import { useQuery } from "@tanstack/react-query";
import { getCampaignStats } from "src/api/campaignsApi.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { useAuth } from "src/app/contexts/AuthContext.js";

export function useCampaignStats(campaignId: number, includeRunning = false) {
  const { currentUser } = useAuth();
  const withRunning = Boolean(currentUser?.isGm && includeRunning);

  return useQuery({
    queryKey: CAMPAIGN_KEYS.stats(currentUser?.id ?? 0, campaignId, withRunning),
    queryFn: ({ signal }) => getCampaignStats(campaignId, withRunning, signal),
    enabled: currentUser !== null,
    // Corrections made in another session do not arrive as encounter operations.
    refetchOnMount: "always",
  });
}
