import type { PoolConnection } from "mysql2/promise";
import type { UserDB } from "src/api/users/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { findCampaigns } from "src/api/campaigns/campaignModel.js";
import { ValidationError } from "../HttpErrors.js";

export interface CompendiumViewer {
  isGm: boolean;
  campaignId: number | null;
}

/**
 * The viewer for a request in `campaignId`. Players must name a campaign they belong to; a GM may
 * name any campaign, or none for the library. An inaccessible campaign is a 404.
 */
export async function viewerFor(user: Pick<UserDB, "id" | "is_gm">, campaignId: number | null): Promise<CompendiumViewer> {
  if (campaignId === null) {
    if (!user.is_gm) throw new ValidationError("campaignId is required.");
    return { isGm: true, campaignId: null };
  }
  await campaignService.assertCampaignAccess(user, campaignId);
  return { isGm: user.is_gm, campaignId };
}

// Every listed campaign must exist.
export async function checkCampaigns(connection: PoolConnection, campaignIds: number[]): Promise<void> {
  const found = new Set(await findCampaigns(connection, campaignIds));
  const missing = campaignIds.filter(id => !found.has(id));
  if (missing.length > 0) throw new ValidationError(`Campaign ${missing.join(", ")} does not exist.`);
}
