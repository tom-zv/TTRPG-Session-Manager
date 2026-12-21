import { inSession } from "src/api/campaignsApi.js";
import { requestJson } from "src/api/request.js";
import type { LifecycleAction, LifecycleReview } from "shared/domain/encounters/dnd5e/lifecycle.js";
import { CreatePayload } from "src/pages/EncounterManager/types.js";
import EncounterApi from "../../encounterApi.js";
import type { 
  DnD5eEncounterSummary, 
  DnD5eEncounterDetails
} from "shared/domain/encounters/dnd5e/encounter.js";

/**
 * API wrapper for DnD5e specific encounter operations
 * Provides type-safe access to encounter summaries, details, entities, and state
 */
class DnD5eEncounterApi {
  /**
   * Get encounter summaries (encounter details + entity summaries), as the session that opened the
   * caller reads them.
   */
  static async getEncounterSummaries(campaignId: number, sessionToken: string | null, signal?: AbortSignal): Promise<DnD5eEncounterSummary[]> {
    return EncounterApi.getEncounterSummaries("dnd5e", campaignId, signal, sessionToken);
  }

  /** One encounter, read within the campaign it is opened from. */
  static async getEncounterDetails(campaignId: number, id: number, sessionToken: string | null, signal?: AbortSignal): Promise<DnD5eEncounterDetails> {
    return EncounterApi.getEncounterDetails("dnd5e", campaignId, id, signal, sessionToken);
  }


  /**
   * Create a new encounter
   */
  static async createEncounter(
    campaignId: number,
    encounterData: CreatePayload<DnD5eEncounterDetails>
  ): Promise<number> {
    return EncounterApi.createEncounter("dnd5e", campaignId, encounterData);
  }

  static review(campaignId: number, id: number, action: LifecycleAction, session: string | null, signal: AbortSignal) {
    return inSession(session, () => requestJson<LifecycleReview>(
      `/api/dnd5e/encounters/${id}/lifecycle?campaignId=${campaignId}&action=${action}`,
      "Could not check the encounter. Try again.", { signal, cache: "no-store" },
    ));
  }


  static async deleteEncounter(id: number, campaignId: number, review: string): Promise<boolean> {
    return EncounterApi.deleteEncounter("dnd5e", id, campaignId, review);
  }

}

export default DnD5eEncounterApi;
