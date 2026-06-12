import { useMemo } from "react";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useCampaignScope } from "src/app/contexts/CampaignSelectionContext.js";
import type { ItemViewer } from "../api/query/itemKeys.js";

/**
 * The signed-in viewer, as item queries scope it: account, role and the campaign selected in the
 * shell. null while signed out, and while the campaign selection is still loading.
 */
export function useItemViewer(): ItemViewer | null {
  const { currentUser } = useAuth();
  const { ready, campaignId } = useCampaignScope();
  const userId = currentUser?.id;
  const isGm = currentUser?.isGm ?? false;
  return useMemo(
    () => (userId === undefined || !ready ? null : { userId, isGm, campaignId }),
    [userId, isGm, campaignId, ready],
  );
}
