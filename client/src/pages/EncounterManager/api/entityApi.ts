import { authenticatedJsonHeaders } from "src/api/requestHeaders.js";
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

/** Compendium reads and GM writes name the campaign they are in; none is a GM's library read. */
const inCampaign = (campaignId: number | null) => campaignId === null ? '' : `?campaignId=${campaignId}`;

async function scopeWrite(url: string, body: unknown, fallback: string): Promise<EntityScopeResult> {
  const response = await fetch(url, {
    method: 'PUT',
    headers: authenticatedJsonHeaders(),
    credentials: 'include',
    body: JSON.stringify(body),
  });
  if (!response.ok) throw await writeFailure(response, fallback);
  return await response.json() as EntityScopeResult;
}

export class EntityApi {
  /** GM: hide or show in the campaign or the library; answers the summary as the campaign sees it. */
  static async setVisibility(system: 'dnd5e', id: number, change: CompendiumVisibilityInput, campaignId: number | null): Promise<EntityScopeResult> {
    return scopeWrite(`/api/${system}/entities/${id}/visibility${inCampaign(campaignId)}`, change, 'Failed to change who sees the entity');
  }

  /** GM: every campaign or only the listed ones; the summary is null once the campaign no longer has it. */
  static async setCampaigns(system: 'dnd5e', id: number, campaignIds: CompendiumCampaigns, campaignId: number | null): Promise<EntityScopeResult> {
    return scopeWrite(`/api/${system}/entities/${id}/campaigns${inCampaign(campaignId)}`, { campaignIds }, 'Failed to change the campaigns');
  }

  /**
   * Get all entity details for a specific system
   */
  static async getAllEntities<T extends SystemType>(
    system: T
  ): Promise<EntityDetailsBySystem<T>[]> {
    const response = await fetch(`/api/${system}/entities`, {
      method: 'GET',
      headers: authenticatedJsonHeaders(),
      credentials: 'include',
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Failed to fetch entities' }));
      throw new Error(error.message || 'Failed to fetch entities');
    }

    const data: EntityDetailsArrayResponse = await response.json();
    return data.entities as EntityDetailsBySystem<T>[];
  }

  /**
   * Get entity summaries for a specific system (lightweight data for lists)
   */
  static async getEntitySummaries<T extends SystemType>(
    system: T, campaignId: number | null, signal?: AbortSignal
  ): Promise<EntitySummaryBySystem<T>[]> {
    const response = await fetch(`/api/${system}/entities/summary${inCampaign(campaignId)}`, {
      method: 'GET',
      headers: authenticatedJsonHeaders(),
      credentials: 'include',
      signal,
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Failed to fetch entity summaries' }));
      throw new Error(error.message || 'Failed to fetch entity summaries');
    }

    const data: EntitySummariesResponse = await response.json();
    return data.entities as EntitySummaryBySystem<T>[];
  }

  /**
   * Get a specific entity by ID
   */
  /**
   * One entity: a GM's whole template, or a player's reference sheet of an entity visible in the
   * campaign. A player's 404 (hidden, not in the campaign, missing) answers null.
   */
  static async getEntityById<T extends SystemType>(
    system: T,
    id: number, campaignId: number | null, signal?: AbortSignal
  ): Promise<EntityDetailsBySystem<T> | null> {
    const response = await fetch(`/api/${system}/entities/${id}${inCampaign(campaignId)}`, {
      method: 'GET',
      headers: authenticatedJsonHeaders(),
      credentials: 'include',
      signal,
    });

    if (response.status === 404) return null;
    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Failed to fetch entity' }));
      throw new Error(error.message || 'Failed to fetch entity');
    }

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

    const response = await fetch(`/api/${system}/entities/batch`, {
      method: 'POST',
      headers: authenticatedJsonHeaders(),
      credentials: 'include',
      signal,
      body: JSON.stringify({ entityIds }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Failed to batch fetch entities' }));
      throw new Error(error.message || 'Failed to batch fetch entities');
    }

    const data: EntityDetailsArrayResponse = await response.json();
    return data.entities as EntityDetailsBySystem<T>[];
  }

  /**
   * Create a new entity
   */
  static async createEntity(
    system: 'dnd5e',
    entityData: CreateEntityRequest,
    placement: CompendiumPlacement,
    campaignId: number | null
  ): Promise<CreateEntityResponse> {
    const body: CreateEntityBody = { data: entityData, placement };
    const response = await fetch(`/api/${system}/entities${inCampaign(campaignId)}`, {
      method: 'POST',
      headers: authenticatedJsonHeaders(),
      credentials: 'include',
      body: JSON.stringify(body),
    });

    if (!response.ok) throw await writeFailure(response, 'Failed to create entity');

    return await response.json() as CreateEntityResponse;
  }

  /**
   * Update an existing entity. An imported one is changed in place only with `overwriteImported`;
   * without it the server answers 409.
   * @returns The updated entity
   */
  static async updateEntity<T extends SystemType>(
    system: T,
    id: number,
    updateData: UpdateEntityRequest,
    campaignId: number | null,
    options: { overwriteImported?: true } = {}
  ): Promise<EntityDetailsBySystem<T>> {
    const body: UpdateEntityBody = { data: updateData, ...options };
    const response = await fetch(`/api/${system}/entities/${id}${inCampaign(campaignId)}`, {
      method: 'PUT',
      headers: authenticatedJsonHeaders(),
      credentials: 'include',
      body: JSON.stringify(body),
    });

    if (!response.ok) throw await writeFailure(response, 'Failed to update entity');

    const data: EntityDetailsResponse = await response.json();
    return data.entity as EntityDetailsBySystem<T>;
  }

  /**
   * Delete an entity by ID
   */
  static async deleteEntity<T extends SystemType>(
    system: T,
    id: number,
    campaignId: number | null
  ): Promise<boolean> {
    const response = await fetch(`/api/${system}/entities/${id}${inCampaign(campaignId)}`, {
      method: 'DELETE',
      headers: authenticatedJsonHeaders(),
      credentials: 'include',
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Failed to delete entity' }));
      throw new Error(error.message || 'Failed to delete entity');
    }

    const data: {success: boolean} = await response.json();
    return data.success;
  }
}

export default EntityApi;
