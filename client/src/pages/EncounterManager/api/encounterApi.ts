import { inSession } from "src/api/campaignsApi.js";
import { readFailure, requestJson } from "src/api/request.js";
import type {
  SystemType,
  EncounterSummaryBySystem,
  EncounterDetailsbySystem,
} from "shared/domain/encounters/coreEncounter.js";
import { CreatePayload } from "../types.js";

interface EncounterDetailsResponse<T = EncounterDetailsbySystem<SystemType>> {
  encounterDetails: T;
}

interface EncounterSummariesResponse<T = EncounterSummaryBySystem<SystemType>> {
  encounters: T[];
}

export class EncounterApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "EncounterApiError";
  }
}

export async function encounterError(response: Response, fallback: string): Promise<EncounterApiError> {
  return new EncounterApiError((await readFailure(response, fallback)).message, response.status);
}

class EncounterApi {
  /**
   * Get encounter summaries (encounter details + entity summaries), as `sessionToken` reads them.
   * Without one, the session stored when the call is made.
   */
  static async getEncounterSummaries<T extends SystemType>(
    system: T,
    campaignId: number,
    signal?: AbortSignal,
    sessionToken: string | null = localStorage.getItem("sessionToken"),
  ): Promise<EncounterSummaryBySystem<T>[]> {
    // The default headers read the stored token in the same step that `inSession` compares it.
    const data = await inSession(sessionToken, () => requestJson<EncounterSummariesResponse>(
      `/api/${system}/encounters/summaries?campaignId=${campaignId}`,
      "Failed to fetch encounter summaries",
      { method: "GET", signal },
      encounterError,
    ));
    return data.encounters as EncounterSummaryBySystem<T>[];
  }

  /**
   * Get encounter details (metadata only, no entities)
   */
  static async getEncounterDetails<T extends SystemType>(
    system: T,
    campaignId: number,
    id: number,
    signal?: AbortSignal,
    sessionToken: string | null = localStorage.getItem("sessionToken"),
  ): Promise<EncounterDetailsbySystem<T>> {
    const data = await inSession(sessionToken, () => requestJson<EncounterDetailsResponse>(
      `/api/${system}/encounters/${id}/details?campaignId=${campaignId}`,
      "Failed to fetch encounter details",
      { method: "GET", signal },
      encounterError,
    ));
    return data.encounterDetails as EncounterDetailsbySystem<T>;
  }


  /**
   * Create a new encounter
   */
  static async createEncounter<T extends SystemType>(
    system: T,
    campaignId: number,
    encounterData: CreatePayload<EncounterDetailsbySystem<T>>
  ): Promise<number> {
    const data = await requestJson<{ insertId: number }>(
      `/api/${system}/encounters`,
      "Failed to create encounter",
      { method: "POST", body: JSON.stringify({ campaignId, data: encounterData }) },
      encounterError,
    );
    if (!Number.isSafeInteger(data.insertId) || data.insertId <= 0) throw new Error("Missing encounter ID.");
    return data.insertId;
  }

  /**
   * Delete an encounter by ID
   */
  static async deleteEncounter<T extends SystemType>(
    system: T,
    id: number, campaignId: number, review: string,
  ): Promise<boolean> {
    const data = await requestJson<{ success: boolean }>(
      `/api/${system}/encounters/${id}`,
      "Failed to delete encounter",
      { method: "DELETE", body: JSON.stringify({ campaignId, review }) },
      encounterError,
    );
    return data.success;
  }
  
}

export default EncounterApi;
