import { inCampaign, readFailure, requestJson, send } from "src/api/request.js";
import { writeFailure } from "src/api/writeFailure.js";
import type { 
  EntityDetailsBySystem,
  EntitySummaryBySystem,
} from "shared/domain/encounters/coreEntity.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";

import type {
  CreateEntityBody,
  CreateEntityRequest,
  CreateEntityResponse,
  EntityScopeResult,
  UpdateEntityBody,
  UpdateEntityRequest,
} from "shared/domain/encounters/dnd5e/entityValidation.js";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import type { CompendiumCampaigns, CompendiumPlacement, CompendiumVisibilityInput } from "shared/domain/compendiumScope.js";

interface EntityDetailsResponse<T = EntityDetailsBySystem<SystemType>> {
  entity: T;
}

interface EntityDetailsArrayResponse<T = EntityDetailsBySystem<SystemType>> {
  entities: T[];
}

interface EntitySummariesResponse<T = EntitySummaryBySystem<SystemType>> {
  entities: T[];
}

function scopeWrite(url: string, body: unknown, fallback: string): Promise<EntityScopeResult> {
  return requestJson<EntityScopeResult>(url, fallback, { method: 'PUT', body: JSON.stringify(body) }, writeFailure);
}

export class EntityApi {
  /** GM: hide or show in the campaign or the library; answers the summary as the campaign sees it. */
  static async setVisibility(system: 'dnd5e', id: number, change: CompendiumVisibilityInput, campaignId: number | null): Promise<EntityScopeResult> {
    return scopeWrite(inCampaign(`/api/${system}/entities/${id}/visibility`, campaignId), change, 'Failed to change who sees the entity');
  }

  /** GM: every campaign or only the listed ones; the summary is null once the campaign no longer has it. */
  static async setCampaigns(system: 'dnd5e', id: number, campaignIds: CompendiumCampaigns, campaignId: number | null): Promise<EntityScopeResult> {
    return scopeWrite(inCampaign(`/api/${system}/entities/${id}/campaigns`, campaignId), { campaignIds }, 'Failed to change the campaigns');
  }

  /**
   * Get entity summaries for a specific system (lightweight data for lists)
   */
  static async getEntitySummaries<T extends SystemType>(
    system: T, campaignId: number | null, signal?: AbortSignal
  ): Promise<EntitySummaryBySystem<T>[]> {
    const data = await requestJson<EntitySummariesResponse>(
      inCampaign(`/api/${system}/entities/summary`, campaignId),
      'Failed to fetch entity summaries',
      { method: 'GET', signal },
    );
    return data.entities as EntitySummaryBySystem<T>[];
  }

  /**
   * One entity: a GM's whole template, or a player's reference sheet of an entity visible in the
   * campaign. A player's 404 (hidden, not in the campaign, missing) answers null.
   */
  static async getEntityById<T extends SystemType>(
    system: T,
    id: number, campaignId: number | null, signal?: AbortSignal
  ): Promise<EntityDetailsBySystem<T> | null> {
    const response = await send(inCampaign(`/api/${system}/entities/${id}`, campaignId), { method: 'GET', signal });

    if (response.status === 404) return null;
    if (!response.ok) throw new Error((await readFailure(response, 'Failed to fetch entity')).message);

    const data: EntityDetailsResponse = await response.json();
    return data.entity as EntityDetailsBySystem<T>;
  }

  /**
   * Batch fetch entities by IDs (single HTTP request)
   */
  static async getEntityTemplatesByIds<T extends SystemType>(
    system: T,
    entityIds: number[], signal?: AbortSignal
  ): Promise<EntityDetailsBySystem<T>[]> {
    if (!entityIds || entityIds.length === 0) {
      return [];
    }

    const data = await requestJson<EntityDetailsArrayResponse>(
      `/api/${system}/entities/batch`,
      'Failed to batch fetch entities',
      { method: 'POST', signal, body: JSON.stringify({ entityIds }) },
    );
    return data.entities as EntityDetailsBySystem<T>[];
  }

  /**
   * Create a new entity. With `derivedFromId` (a "Duplicate" draft of a non-PC template) the same body
   * goes to that template's duplicate endpoint, which records where the copy came from
   * (DuplicateEntityRequest).
   */
  static async createEntity(
    system: 'dnd5e',
    entityData: CreateEntityRequest,
    placement: CompendiumPlacement,
    campaignId: number | null,
    derivedFromId?: number
  ): Promise<CreateEntityResponse> {
    const body: CreateEntityBody = { data: entityData, placement };
    const path = derivedFromId === undefined ? 'entities' : `entities/${derivedFromId}/duplicate`;
    return requestJson<CreateEntityResponse>(
      inCampaign(`/api/${system}/${path}`, campaignId),
      'Failed to create entity',
      { method: 'POST', body: JSON.stringify(body) },
      writeFailure,
    );
  }

  /**
   * Update an existing entity in place. An imported one becomes locally edited (origin `edited`).
   * @returns The updated entity
   */
  static async updateEntity<T extends SystemType>(
    system: T,
    id: number,
    updateData: UpdateEntityRequest,
    campaignId: number | null
  ): Promise<{ entity: EntityDetailsBySystem<T>; renamed?: RenameResult }> {
    const body: UpdateEntityBody = { data: updateData };
    return requestJson<{ entity: EntityDetailsBySystem<T>; renamed?: RenameResult }>(
      inCampaign(`/api/${system}/entities/${id}`, campaignId),
      'Failed to update entity',
      { method: 'PUT', body: JSON.stringify(body) },
      writeFailure,
    );
  }

  /**
   * Delete an entity by ID
   */
  static async deleteEntity<T extends SystemType>(
    system: T,
    id: number,
    campaignId: number | null
  ): Promise<boolean> {
    const data = await requestJson<{ success: boolean }>(
      inCampaign(`/api/${system}/entities/${id}`, campaignId),
      'Failed to delete entity',
      { method: 'DELETE' },
    );
    return data.success;
  }
}

export default EntityApi;
