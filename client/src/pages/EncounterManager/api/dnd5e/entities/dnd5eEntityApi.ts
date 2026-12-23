import type { EntityControllers } from "shared/domain/encounters/coreEntity.js";
import EntityApi from "../../entityApi.js";
import type {
  CreateEntityRequest,
  CreateEntityResponse,
  EntityOfficialResult,
  EntityScopeResult,
  UpdateEntityRequest,
} from "shared/domain/encounters/dnd5e/entityValidation.js";
import type { EntityRef, EntityResolveResult, RenameResult } from "shared/domain/dnd5e/references.js";
import type { CompendiumCampaigns, CompendiumPlacement, CompendiumVisibilityInput } from "shared/domain/compendiumScope.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { EntitySettings } from "shared/domain/encounters/dnd5e/settings.js";
import { inCampaign, requestJson } from "src/api/request.js";
import { writeFailure } from "src/api/writeFailure.js";

/** A saved or reset entity; `renamed` counts the references repaired after a name or source change. */
export type EntityWriteResult = { entity: DnD5eEntityDetails; renamed?: RenameResult };

/**
 * API wrapper for DnD5e specific entity operations
 * Provides type-safe access to entity details and summaries
 */
class DnD5eEntityApi {
  /** Assign the users who may run this entity. An empty list leaves it to the GM. */
  static setControllers(id: number, userIds: number[]): Promise<EntityControllers> {
    return requestJson<EntityControllers>(
      `/api/dnd5e/entities/${id}/controllers`,
      "Failed to assign the player",
      { method: "PUT", body: JSON.stringify({ userIds }) },
    );
  }

  static async patchSettings(id: number, patch: EntitySettings): Promise<EntitySettings> {
    const data = await requestJson<{ settings: EntitySettings }>(
      `/api/dnd5e/entities/${id}/settings`,
      "Failed to update entity settings",
      { method: "PATCH", body: JSON.stringify(patch) },
    );
    return data.settings;
  }
  /**
   * Get entity summaries for DnD5e (lightweight for lists)
   */
  static async getEntitySummaries(campaignId: number | null, signal?: AbortSignal): Promise<DnD5eEntitySummary[]> {
    return EntityApi.getEntitySummaries('dnd5e', campaignId, signal);
  }

  /** One creature this viewer may see in the campaign, or null, per reference and in order (at most ENTITY_RESOLVE_LIMIT per call). */
  static resolve(campaignId: number | null, refs: EntityRef[], signal?: AbortSignal): Promise<EntityResolveResult> {
    return requestJson<EntityResolveResult>(
      inCampaign("/api/dnd5e/entities/resolve", campaignId),
      "Failed to look up the creatures",
      { method: "POST", body: JSON.stringify({ refs }), signal },
    );
  }

  /**
   * Get a specific entity's details by ID
   */
  static async getEntityById(id: number, campaignId: number | null, signal?: AbortSignal): Promise<DnD5eEntityDetails | null> {
    return EntityApi.getEntityById('dnd5e', id, campaignId, signal);
  }

  /**
   * Batch fetch multiple entities by IDs in a single request
   * More efficient than calling getEntityById multiple times
   */
  static async getEntityTemplatesByIds(ids: number[], signal?: AbortSignal): Promise<DnD5eEntityDetails[]> {
    return EntityApi.getEntityTemplatesByIds('dnd5e', ids, signal);
  }

  /**
   * Create an entity in every campaign or the listed ones (see shared/domain/compendiumScope.ts);
   * `derivedFromId` as in EntityApi.createEntity.
   */
  static async createEntity(
    entityData: CreateEntityRequest,
    placement: CompendiumPlacement,
    campaignId: number | null,
    derivedFromId?: number
  ): Promise<CreateEntityResponse> {
    return EntityApi.createEntity('dnd5e', entityData, placement, campaignId, derivedFromId);
  }

  /** Update an entity in the GM's campaign; one not in it is a 404. */
  static async updateEntity(
    id: number,
    updateData: UpdateEntityRequest,
    campaignId: number | null
  ): Promise<EntityWriteResult> {
    return EntityApi.updateEntity('dnd5e', id, updateData, campaignId);
  }

  /** GM: the upstream version as the PUT body takes it; fails for a homebrew entity. */
  static async getOfficial(id: number, campaignId: number | null, signal?: AbortSignal): Promise<EntityOfficialResult["official"]> {
    const data = await requestJson<EntityOfficialResult>(
      inCampaign(`/api/dnd5e/entities/${id}/official`, campaignId),
      "Failed to load the official entity",
      { signal },
      writeFailure,
    );
    return data.official;
  }

  /** GM: restores the upstream version and clears the edited mark; answers the entity. */
  static async resetEntity(id: number, campaignId: number | null): Promise<EntityWriteResult> {
    return requestJson<EntityWriteResult>(
      inCampaign(`/api/dnd5e/entities/${id}/reset`, campaignId),
      "Failed to reset the entity",
      { method: "POST" },
      writeFailure,
    );
  }

  static async deleteEntity(id: number, campaignId: number | null): Promise<boolean> {
    return EntityApi.deleteEntity('dnd5e', id, campaignId);
  }

  static async setVisibility(id: number, change: CompendiumVisibilityInput, campaignId: number | null): Promise<EntityScopeResult> {
    return EntityApi.setVisibility('dnd5e', id, change, campaignId);
  }

  static async setCampaigns(id: number, campaignIds: CompendiumCampaigns, campaignId: number | null): Promise<EntityScopeResult> {
    return EntityApi.setCampaigns('dnd5e', id, campaignIds, campaignId);
  }
}

export default DnD5eEntityApi;
