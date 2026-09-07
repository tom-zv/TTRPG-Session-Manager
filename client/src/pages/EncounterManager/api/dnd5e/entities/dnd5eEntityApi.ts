import EntityApi from "../../entityApi.js";
import type {
  CreateEntityRequest,
  CreateEntityResponse,
  DuplicateEntityBody,
  EntityOfficialResult,
  EntityScopeResult,
  UpdateEntityRequest,
} from "shared/domain/encounters/dnd5e/entityValidation.js";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import type { CompendiumCampaigns, CompendiumPlacement, CompendiumVisibilityInput } from "shared/domain/compendiumScope.js";
import type { DnD5eEntityDetails, DnD5eEntitySummary } from "shared/domain/encounters/dnd5e/entity.js";
import type { EntitySettings } from "shared/domain/encounters/dnd5e/settings.js";
import { authenticatedJsonHeaders } from "src/api/requestHeaders.js";
import { writeFailure } from "src/api/writeFailure.js";

/** A saved or reset entity; `renamed` counts the references repaired after a name or source change. */
export type EntityWriteResult = { entity: DnD5eEntityDetails; renamed?: RenameResult };

/** Compendium reads and GM writes name the campaign they are in; none is a GM's library read. */
const inCampaign = (campaignId: number | null) => campaignId === null ? "" : `?campaignId=${campaignId}`;

/**
 * API wrapper for DnD5e specific entity operations
 * Provides type-safe access to entity details and summaries
 */
export class DnD5eEntityApi {
  /** Assign the users who may run this entity. An empty list leaves it to the GM. */
  static async setControllers(id: number, userIds: number[]): Promise<number[]> {
    const response = await fetch(`/api/dnd5e/entities/${id}/controllers`, {
      method: "PUT",
      headers: authenticatedJsonHeaders(),
      credentials: "include",
      body: JSON.stringify({ userIds }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "Failed to assign the player");
    return data.controllerUserIds;
  }

  static async patchSettings(id: number, patch: EntitySettings): Promise<EntitySettings> {
    const response = await fetch(`/api/dnd5e/entities/${id}/settings`, {
      method: "PATCH",
      headers: authenticatedJsonHeaders(),
      credentials: "include",
      body: JSON.stringify(patch),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "Failed to update entity settings");
    return data.settings;
  }
  /**
   * Get entity summaries for DnD5e (lightweight for lists)
   */
  static async getEntitySummaries(campaignId: number | null, signal?: AbortSignal): Promise<DnD5eEntitySummary[]> {
    return EntityApi.getEntitySummaries('dnd5e', campaignId, signal);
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
    const response = await fetch(`/api/dnd5e/entities/${id}/official${inCampaign(campaignId)}`, {
      headers: authenticatedJsonHeaders(),
      credentials: "include",
      signal,
    });
    if (!response.ok) throw await writeFailure(response, "Failed to load the official entity");
    return ((await response.json()) as EntityOfficialResult).official;
  }

  /** GM: restores the upstream version and clears the edited mark; answers the entity. */
  static async resetEntity(id: number, campaignId: number | null): Promise<EntityWriteResult> {
    const response = await fetch(`/api/dnd5e/entities/${id}/reset${inCampaign(campaignId)}`, {
      method: "POST",
      headers: authenticatedJsonHeaders(),
      credentials: "include",
    });
    if (!response.ok) throw await writeFailure(response, "Failed to reset the entity");
    return (await response.json()) as EntityWriteResult;
  }

  /** GM: a homebrew copy (not for player characters), hidden, listed in the campaign read. */
  static async duplicateEntity(id: number, body: DuplicateEntityBody, campaignId: number | null): Promise<CreateEntityResponse> {
    const response = await fetch(`/api/dnd5e/entities/${id}/duplicate${inCampaign(campaignId)}`, {
      method: "POST",
      headers: authenticatedJsonHeaders(),
      credentials: "include",
      body: JSON.stringify(body),
    });
    if (!response.ok) throw await writeFailure(response, "Failed to duplicate the entity");
    return await response.json() as CreateEntityResponse;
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
