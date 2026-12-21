import { corePool, withReadSnapshot } from "src/db.js";
import { readCampaignAndCurrentEncounter } from "src/api/campaigns/currentEncounterModel.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import { getSnapshot } from "src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js";
import { PcEncounterAuthority } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import { lifecycleReview } from "src/services/encounters/dnd5e/lifecycle.js";
import type { LifecycleAction } from "shared/domain/encounters/dnd5e/lifecycle.js";

/** Fresh accepted review for tests arranging a phase. The lifecycle cases exercise HTTP directly. */
export const confirmation = (id: number, action: LifecycleAction) => withReadSnapshot(corePool, async db => {
  const { campaign_id: campaignId } = (await encounterModel.getEncounterDetailsById(id, db))!;
  const campaign = await readCampaignAndCurrentEncounter(db, campaignId);
  const board = (await getSnapshot(id, db))!;
  const authority = await PcEncounterAuthority.previewLifecycle(db, campaign, board);
  const { review } = await lifecycleReview(db, campaignId, board, authority, action);
  return { campaignId, review };
});

export async function reviewed(id: number, type: "endCombat" | "resetEncounter") {
  const { review } = await confirmation(id, type);
  return { type, values: { review } };
}
