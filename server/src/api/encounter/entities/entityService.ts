import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import {
  getEntityById as getEntityByIdFromModel,
  EntityDB,
  EntitySummaryDB,
  type EntityInventory,
  type EntityInventoryAppend,
  type EntityInventoryItem,
  type InventoryViewer,
} from "./entityModel.js";
import entityModel from "./entityModel.js";
import encounterModel from "../encounters/encounterModel.js";
import type { DnD5eEntityUpdateDB, DnD5eEntityWriteDB } from "./dnd5e/types.js";
import { ConflictError, HttpError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import userModel from "src/api/users/userModel.js";
import type { UserDB } from "src/api/users/types.js";
import campaignService from "src/api/campaigns/campaignService.js";

async function getEntityById<T extends SystemType>(system: T, id: number): Promise<EntityDB<T>> {
  return getEntityByIdFromModel(system, id);
}

async function getEntitiesByIds<T extends SystemType>(
  system: T, 
  ids: number[]
): Promise<EntityDB<T>[]> {
  if (!ids || ids.length === 0) {
    return [];
  }
  
  const entities = await entityModel.getEntitiesByIds(system, ids);
  
  if (!entities) {
    throw new Error(`Failed to retrieve entities for system ${system}`);
  }
  
  return entities;
}

async function getAllEntities<T extends SystemType>(system: T): Promise<EntityDB<T>[]> {
  const entities = await entityModel.getAllEntities(system);
  
  if (!entities) {
    throw new Error(`Failed to retrieve entities for system ${system}`);
  }
  
  return entities;
}

async function getEntitySummaries<T extends SystemType>(system: T): Promise<EntitySummaryDB<T>[]> {
  const entities = await entityModel.getEntitySummaries(system);
  
  if (!entities) {
    throw new Error(`Failed to retrieve entity summaries for system ${system}`);
  }
  
  return entities;
}

/**
 * My Characters: the player characters the user runs that are in the campaign's party. A campaign
 * the user cannot reach is the campaign 404.
 */
async function getPartyCharacterSummaries<T extends SystemType>(
  system: T,
  user: Pick<UserDB, "id" | "is_gm">,
  campaignId: number
): Promise<EntitySummaryDB<T>[]> {
  await campaignService.assertCampaignAccess(user, campaignId);
  return entityModel.getPartyCharacterSummaries(system, { userId: user.id, campaignId });
}

/**
 * One of the user's party characters in the campaign. A missing ID, a non-PC, a character the user
 * does not run and one outside this campaign's party are the same 404, so a player cannot tell
 * which IDs exist.
 */
async function getPartyCharacter<T extends SystemType>(
  system: T,
  user: Pick<UserDB, "id" | "is_gm">,
  campaignId: number,
  entityId: number
): Promise<EntityDB<T>> {
  await campaignService.assertCampaignAccess(user, campaignId);
  const entity = await entityModel.getPartyCharacterById(system, { userId: user.id, campaignId }, entityId);
  if (!entity) throw new NotFoundError("Character not found");
  return entity;
}

/**
 * An entity's inventory, with what the viewer may know of linked catalog items. GMs read any player
 * character or featured NPC. Other users read only their characters in the party of `campaignId`,
 * a campaign they can reach; without one there is nothing to read. Anything else, including an
 * existing but ineligible entity, is the same 404.
 */
async function getInventory<T extends SystemType>(
  system: T,
  viewer: Pick<UserDB, "id" | "is_gm">,
  entityId: number,
  campaignId: number | null
): Promise<EntityInventory<T>> {
  if (campaignId !== null) await campaignService.assertCampaignAccess(viewer, campaignId);
  const inventoryViewer: InventoryViewer = viewer.is_gm
    ? { isGm: true, campaignId }
    : { isGm: false, party: { userId: viewer.id, campaignId: requireInventoryCampaign(campaignId) } };
  const inventory = await entityModel.getInventory(system, entityId, inventoryViewer);
  if (!inventory) throw new NotFoundError("Inventory not found");
  return inventory;
}

function requireInventoryCampaign(campaignId: number | null): number {
  if (campaignId === null) throw new NotFoundError("Inventory not found");
  return campaignId;
}

/**
 * Replace a player character's or featured NPC's whole inventory (GM). A stale `expectedRevision`
 * is a 409 carrying the stored list and revision; an unavailable link is a 400 naming the row;
 * a missing or ineligible entity is a 404.
 */
async function replaceInventory<T extends SystemType>(
  system: T,
  entityId: number,
  items: EntityInventoryItem<T>[],
  expectedRevision: number | undefined,
  viewer: Pick<UserDB, "id" | "is_gm">,
  campaignId: number | null
): Promise<EntityInventory<T>> {
  if (campaignId !== null) await campaignService.assertCampaignAccess(viewer, campaignId);
  const result = await entityModel.replaceInventory(system, entityId, items, expectedRevision, campaignId);
  if (!result) throw new NotFoundError("Inventory not found");
  switch (result.status) {
    case "saved":
      return result.inventory;
    case "conflict":
      throw new ConflictError("The inventory changed since it was loaded.", {
        revision: result.inventory.revision,
        items: result.inventory.items,
      });
    case "invalidLink":
      throw new ValidationError(result.reason === "notConcrete"
        ? `Item ${result.row}: only a single catalog item can be linked, not a group or magic variant`
        : `Item ${result.row}: the linked catalog item is not available`);
  }
}

/**
 * Append one catalog item to the latest inventory (GM), under the entity's row lock. A missing or
 * ineligible entity is a 404 ("Inventory not found"), as is an unavailable item ("Item not found").
 */
async function appendInventoryItem<T extends SystemType>(
  system: T,
  entityId: number,
  append: EntityInventoryAppend<T>,
  viewer: Pick<UserDB, "id" | "is_gm">,
  campaignId: number | null
): Promise<EntityInventory<T>> {
  if (campaignId !== null) await campaignService.assertCampaignAccess(viewer, campaignId);
  const result = await entityModel.appendInventoryItem(system, entityId, append, campaignId);
  if (!result) throw new NotFoundError("Inventory not found");
  switch (result.status) {
    case "saved":
      return result.inventory;
    case "itemUnavailable":
      throw new NotFoundError("Item not found");
    case "full":
      throw new ValidationError("The inventory is full");
  }
}

async function insertEntity<T extends SystemType>(
  system: T, 
  data: DnD5eEntityWriteDB
): Promise<number> {
  const insertId = await entityModel.insertEntity(system, data);

  if (!insertId) {
    throw new Error(`Failed to insert entity for system ${system}`);
  }

  return insertId;
}

/**
 * Update an entity template (GM). An imported entity is a 409 unless `overwriteImported` confirms
 * editing the original in place; the edit then marks it locally edited, so re-imports skip it.
 */
async function updateEntity<T extends SystemType>(
  system: T,
  id: number,
  data: DnD5eEntityUpdateDB,
  options: { overwriteImported?: boolean } = {}
): Promise<EntityDB<T>> {
  const result = await entityModel.updateEntity(system, id, data, options);
  if (result === "imported") {
    throw new HttpError(409, "This entity was imported. Save the changes as a homebrew copy, or confirm overwriting the imported original.");
  }
  return getEntityById(system, id);
}

/** Assign the users who may run this entity in an encounter. An empty list leaves it to the GM. */
async function setEntityControllers(entityId: number, userIds: number[]): Promise<number[]> {
  const uniqueIds = [...new Set(userIds)];
  const users = await Promise.all(uniqueIds.map((userId) => userModel.getUserById(userId)));
  const missing = uniqueIds.filter((_, index) => !users[index]);
  if (missing.length > 0) {
    throw new ValidationError(`Unknown user ID${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}`);
  }

  const found = await entityModel.setEntityControllers(entityId, uniqueIds);
  if (!found) {
    throw new NotFoundError(`Entity with ID ${entityId} not found`);
  }

  return uniqueIds;
}

async function deleteEntity(id: number): Promise<boolean> {
  // Encounters refer to entities by ID, so one that is still in use must stay. The foreign key on
  // core.encounter_entities enforces this; checking first gives the user a usable message.
  const encounterIds = await encounterModel.getEncounterIdsUsingEntity(id);
  if (encounterIds.length > 0) {
    throw new HttpError(
      409,
      `This entity is used in ${encounterIds.length} encounter${encounterIds.length === 1 ? "" : "s"}. Remove it from them first.`
    );
  }

  const result = await entityModel.deleteEntity(id);
  
  if (!result) {
    throw new Error(`Failed to delete entity with ID ${id}`);
  }
  
  return result;
}

export default {
  getEntityById,
  getEntitiesByIds,
  getAllEntities,
  getEntitySummaries,
  getPartyCharacterSummaries,
  getPartyCharacter,
  getInventory,
  replaceInventory,
  appendInventoryItem,
  insertEntity,
  updateEntity,
  setEntityControllers,
  deleteEntity
}
