import { readFailure, requestJson } from "src/api/request.js";
import type {
  SystemType,
  EncounterSummaryBySystem,
  EncounterDetailsbySystem,
} from "shared/domain/encounters/coreEncounter.js";
import { CreatePayload, UpdatePayload } from "../types.js";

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

async function encounterError(response: Response, fallback: string): Promise<EncounterApiError> {
  return new EncounterApiError((await readFailure(response, fallback)).message, response.status);
}

export class EncounterApi {
  /**
   * Get encounter summaries (encounter details + entity summaries)
   */
  static async getEncounterSummaries<T extends SystemType>(
    system: T,
    campaignId: number,
    signal?: AbortSignal
  ): Promise<EncounterSummaryBySystem<T>[]> {
    const data = await requestJson<EncounterSummariesResponse>(
      `/api/${system}/encounters/summaries?campaignId=${campaignId}`,
      "Failed to fetch encounter summaries",
      { method: "GET", signal },
    );
    return data.encounters as EncounterSummaryBySystem<T>[];
  }

  /**
   * Get encounter details (metadata only, no entities)
   */
  static async getEncounterDetails<T extends SystemType>(
    system: T,
    campaignId: number,
    id: number,
    signal?: AbortSignal
  ): Promise<EncounterDetailsbySystem<T>> {
    const data = await requestJson<EncounterDetailsResponse>(
      `/api/${system}/encounters/${id}/details?campaignId=${campaignId}`,
      "Failed to fetch encounter details",
      { method: "GET", signal },
      encounterError,
    );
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
    );
    return data.insertId;
  }

  /**
   * Update an existing encounter
   */
  static async updateEncounter<T extends SystemType>(
    system: T,
    id: number,
    updateData: UpdatePayload<EncounterDetailsbySystem<T>>
  ): Promise<void> {
    await requestJson<unknown>(
      `/api/${system}/encounters/${id}`,
      "Failed to update encounter",
      { method: "PUT", body: JSON.stringify({ data: updateData }) },
    );
  }

  /**
   * Delete an encounter by ID
   */
  static async deleteEncounter<T extends SystemType>(
    system: T,
    id: number
  ): Promise<boolean> {
    const data = await requestJson<{ success: boolean }>(
      `/api/${system}/encounters/${id}`,
      "Failed to delete encounter",
      { method: "DELETE" },
    );
    return data.success;
  }
  
}

export default EncounterApi;
