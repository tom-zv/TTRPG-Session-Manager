import type { EncounterPrep } from "shared/DTO/encounterPrep.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { HttpError } from "src/api/HttpErrors.js";
import campaignService from "src/api/campaigns/campaignService.js";
import type { UserDB } from "src/api/users/types.js";
import { dnd5ePool } from "src/db.js";
import { readPrepTemplates } from "./prepModel.js";

async function getPrep(user: Pick<UserDB, "id" | "is_gm">, campaignId: number): Promise<EncounterPrep> {
  if (!user.is_gm) throw new HttpError(403, "Only GMs can do this");
  await campaignService.assertCampaignAccess(user, campaignId);
  const rows = await readPrepTemplates(dnd5ePool, campaignId);
  return {
    campaignId,
    templates: rows.map(({ build, dexterity, ...template }) => {
      const level = build ? pcTotalLevel(build) : 0;
      return {
        ...template,
        dexterity: typeof dexterity === "number" && Number.isSafeInteger(dexterity) && dexterity >= 0 ? dexterity : null,
        pcLevel: level > 0 ? level : null,
      };
    }),
  };
}

export default { getPrep };
