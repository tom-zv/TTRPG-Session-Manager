import { randomUUID } from "node:crypto";
import type { CatalogPatch } from "shared/domain/encounters/dnd5e/catalog.js";
import { readEntity } from "./dnd5e/dnd5eEntityModel.js";
import { readUpload, saveCatalog } from "./dnd5e/catalogModel.js";
import { isIconPng } from "./dnd5e/iconPng.js";
import type { EntityControllers } from "shared/domain/encounters/coreEntity.js";
import { notifyPcSheetChanged } from "src/api/pcSheets/pcSheetChanges.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import type { EntityRef } from "shared/domain/dnd5e/references.js";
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
import entityWriteService from "./entityWriteService.js";
import encounterModel from "src/api/encounters/encounterModel.js";
import type { DnD5eEntityUpdateDB, DnD5eEntityWriteDB } from "./dnd5e/types.js";
import { ConflictError, HttpError, NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import userModel from "src/api/users/userModel.js";
import type { UserDB } from "src/api/users/types.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { lockCampaign, lockCampaignsInIdOrder } from "src/api/campaigns/campaignModel.js";
import type { PoolConnection } from "mysql2/promise";
import { corePool, withTransaction } from "src/db.js";
import { listJoinableTemplateIds } from "src/services/encounters/encounterSystems.js";
import { lockTemplateAuthority } from "src/services/encounters/dnd5e/pcEncounterAuthority.js";
import type { CompendiumCampaignsInput, CompendiumPlacement, CompendiumVisibilityInput } from "shared/domain/compendiumScope.js";
import type { EntityVocabulary, UpdateEntityRequest } from "shared/domain/encounters/dnd5e/entityValidation.js";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import { vocabularyCodes } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js";
import { checkCampaigns } from "../compendiumScope.js";
import {
  isInScope,
  lockEntityScope,
  replaceEntityCampaigns,
  setCampaignEntityHidden,
  setEntityAvailableToAll,
  setEntityHidden,
  type EntityLockDB,
  type EntityViewer,
} from "./entityScopeModel.js";

/** The stored terms a write is checked against. */
async function entityVocabulary(): Promise<EntityVocabulary> {
  const { damageType, condition, creatureSize } = await vocabularyCodes();
  return { damageType, condition, creatureSize };
}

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

/**
 * The templates a live or past board is composed from. A GM gets each one. A player gets those on a board they may
 * join, hidden or not, since everyone at the table receives its whole state, and those they run. Others are left out.
 */
async function getBoardTemplates<T extends SystemType>(
  system: T, user: Pick<UserDB, "id" | "is_gm">, ids: number[],
): Promise<EntityDB<T>[]> {
  if (user.is_gm) return getEntitiesByIds(system, ids);
  const readable = new Set((await Promise.all([
    listJoinableTemplateIds(system, user.id, ids), entityModel.listControlledIds(user.id, ids),
  ])).flat());
  return getEntitiesByIds(system, ids.filter(id => readable.has(id)));
}

// The same answer for a hidden entity (to a player), one not in the read's campaign and one that
// never existed.
const notFound = () => new NotFoundError("Entity not found");

/** The Compendium list in the viewer's campaign. */
async function getEntitySummaries<T extends SystemType>(system: T, viewer: EntityViewer): Promise<EntitySummaryDB<T>[]> {
  return entityModel.getEntitySummaries(system, viewer);
}

/**
 * Each reference's one entity in the viewer's campaign that has its name, and its source when given.
 * Matched before hiding: a reference that fits several is null for everyone, so a player is never led
 * to a record the GM's own page would not open, and cannot tell hidden from missing.
 */
async function resolveEntities<T extends SystemType>(
  system: T,
  viewer: EntityViewer,
  refs: EntityRef[]
): Promise<Array<{ ref: EntityRef; row: EntitySummaryDB<T> | null }>> {
  // The database compares names more loosely (accents) than a reference means.
  const key = (text: string) => text.trim().toLowerCase();
  const byName = new Map<string, EntitySummaryDB<T>[]>();
  for (const row of await entityModel.getAvailableEntitiesByName(system, viewer.campaignId, [...new Set(refs.map(ref => ref.name))])) {
    const group = byName.get(key(row.name));
    if (group) group.push(row);
    else byName.set(key(row.name), [row]);
  }
  return refs.map(ref => {
    const fitting = (byName.get(key(ref.name)) ?? []).filter(row => !ref.source || key(row.source) === key(ref.source));
    const only = fitting.length === 1 ? fitting[0] : null;
    return { ref, row: only && (viewer.isGm || only.scope?.hidden === false) ? only : null };
  });
}

/** One entity as the viewer may browse it in the read's campaign. */
async function getBrowsableEntity<T extends SystemType>(system: T, viewer: EntityViewer, id: number): Promise<EntityDB<T>> {
  const entity = await entityModel.getBrowsableEntityById(system, viewer, id);
  if (!entity) throw notFound();
  return entity;
}

/** A GM write reaches only entities available in its campaign; returns the locked scope. */
async function lockInScope(connection: PoolConnection, id: number, viewer: EntityViewer): Promise<EntityLockDB> {
  const locked = await lockEntityScope(connection, id);
  if (!locked || !isInScope(locked, viewer)) throw notFound();
  return locked;
}

async function requireSummary<T extends SystemType>(system: T, viewer: EntityViewer, id: number, connection: PoolConnection) {
  const summary = await entityModel.getEntitySummaryById(system, viewer, id, connection);
  if (!summary) throw notFound();
  return summary;
}

/** See CompendiumVisibilityInput. Answers with the summary as the read's campaign sees it. */
async function setEntityVisibility<T extends SystemType>(
  system: T,
  id: number,
  change: CompendiumVisibilityInput,
  viewer: EntityViewer
): Promise<EntitySummaryDB<T>> {
  if (change.scope === "campaign" && viewer.campaignId === null) {
    throw new ValidationError("A campaign visibility change needs a campaignId.");
  }
  return withTransaction(corePool, async connection => {
    if (change.scope === "campaign" && viewer.campaignId !== null) {
      await lockCampaign(connection, viewer.campaignId);
    }
    const locked = await lockInScope(connection, id, viewer);
    if (locked.availability === "listed") {
      if (change.scope !== "campaign" || change.hidden === null) {
        throw new ValidationError("An entity listed for some campaigns has no library default.");
      }
      await setCampaignEntityHidden(connection, id, viewer.campaignId!, change.hidden);
    } else if (change.scope === "campaign") {
      await setCampaignEntityHidden(connection, id, viewer.campaignId!, change.hidden);
    } else {
      await setEntityHidden(connection, id, change.hidden);
    }
    return requireSummary(system, viewer, id, connection);
  });
}

/** See CompendiumCampaignsInput. Null: the read's campaign no longer has the entity. */
async function setEntityCampaigns<T extends SystemType>(
  system: T,
  id: number,
  change: CompendiumCampaignsInput,
  viewer: EntityViewer
): Promise<EntitySummaryDB<T> | null> {
  const result = await withTransaction(corePool, async connection => {
    // Inserts reference these campaigns. Lock them before locking the character, as archive does.
    if (change.campaignIds?.length) {
      const ids = [...new Set(change.campaignIds)].sort((a, b) => a - b);
      const found = new Set(await lockCampaignsInIdOrder(connection, ids));
      const missing = ids.filter(campaignId => !found.has(campaignId));
      if (missing.length) throw new ValidationError(`Campaign ${missing.join(", ")} does not exist.`);
    }
    const locked = await lockInScope(connection, id, viewer);
    if (change.campaignIds === null) {
      if (locked.availability === "listed") {
        await setEntityAvailableToAll(connection, id);
      }
    } else {
      const live = await lockTemplateAuthority(connection, id);
      if (live && isInScope(locked, { isGm: true, campaignId: live.campaignId }) && !change.campaignIds.includes(live.campaignId)) {
        throw new ConflictError("End the live encounter before removing the character from its campaign.");
      }
      const listed = change.campaignIds.map(campaignId => ({ campaignId, hidden: locked.rows.get(campaignId) ?? locked.libraryHidden }));
      await replaceEntityCampaigns(connection, id, "listed", listed);
    }
    return entityModel.getEntitySummaryById(system, viewer, id, connection);
  }, "READ COMMITTED");
  notifyPcSheetChanged(id);
  return result;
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
 * A user's new character in the campaign's party (My characters), run by them. A campaign the user
 * cannot reach is the campaign 404. Returns the new entity's ID.
 */
async function createPartyCharacter<T extends SystemType>(
  system: T,
  user: Pick<UserDB, "id" | "is_gm">,
  campaignId: number,
  data: DnD5eEntityWriteDB
): Promise<number> {
  await campaignService.assertCampaignAccess(user, campaignId);
  return entityWriteService.insertPartyCharacter(system, data, { userId: user.id, campaignId });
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
  const inventory = await entityModel.getInventory(system, entityId, inventoryViewerOf(viewer, campaignId));
  if (!inventory) throw new NotFoundError("Inventory not found");
  return inventory;
}

function requireInventoryCampaign(campaignId: number | null): number {
  if (campaignId === null) throw new NotFoundError("Inventory not found");
  return campaignId;
}

/** GMs reach every eligible inventory; other users only their characters in the party of `campaignId`. */
function inventoryViewerOf(user: Pick<UserDB, "id" | "is_gm">, campaignId: number | null): InventoryViewer {
  return user.is_gm
    ? { isGm: true, campaignId }
    : { isGm: false, party: { userId: user.id, campaignId: requireInventoryCampaign(campaignId) } };
}

/**
 * Replace a player character's or featured NPC's whole inventory: GMs any, players their characters
 * in the party of `campaignId` (see dnd5eInventoryModel). A stale `expectedRevision`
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
  const result = await entityModel.replaceInventory(system, entityId, items, expectedRevision, inventoryViewerOf(viewer, campaignId));
  if (!result) throw new NotFoundError("Inventory not found");
  switch (result.status) {
    case "saved":
      notifyPcSheetChanged(entityId);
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
 * Append one catalog item to the latest inventory (GMs any, players their party characters'), under
 * the entity's row lock. A missing or ineligible entity is a 404 ("Inventory not found"), as is an
 * unavailable item ("Item not found").
 */
async function appendInventoryItem<T extends SystemType>(
  system: T,
  entityId: number,
  append: EntityInventoryAppend<T>,
  viewer: Pick<UserDB, "id" | "is_gm">,
  campaignId: number | null
): Promise<EntityInventory<T>> {
  if (campaignId !== null) await campaignService.assertCampaignAccess(viewer, campaignId);
  const result = await entityModel.appendInventoryItem(system, entityId, append, inventoryViewerOf(viewer, campaignId));
  if (!result) throw new NotFoundError("Inventory not found");
  switch (result.status) {
    case "saved":
      notifyPcSheetChanged(entityId);
      return result.inventory;
    case "itemUnavailable":
      throw new NotFoundError("Item not found");
    case "full":
      throw new ValidationError("The inventory is full");
  }
}

/**
 * Create an entity template (GM) in every campaign or in the listed ones, which include the campaign
 * it is created in. Returns its ID and its summary as that campaign sees it. `derivedFromId`: the
 * original of a duplicate's full input (see DuplicateEntityRequest); a 404 when it is not in scope.
 */
async function insertEntity<T extends SystemType>(
  system: T,
  data: DnD5eEntityWriteDB,
  placement: CompendiumPlacement,
  viewer: EntityViewer,
  derivedFromId?: number
): Promise<{ insertId: number; summary: EntitySummaryDB<T> }> {
  if (placement.campaignIds !== null && (viewer.campaignId === null || !placement.campaignIds.includes(viewer.campaignId))) {
    throw new ValidationError("A new entity's campaigns must include the campaign it is created in.");
  }
  if (placement.campaignIds !== null) {
    const campaignIds = placement.campaignIds;
    await withTransaction(corePool, connection => checkCampaigns(connection, campaignIds));
  }
  const insertId = await entityWriteService.insertEntity(
    system, data, placement, derivedFromId === undefined ? undefined : { id: derivedFromId, viewer }
  );
  if (insertId === "outOfScope") throw notFound();
  if (insertId === "playerCharacter") throw new ValidationError("A player character cannot be duplicated.");

  if (!insertId) {
    throw new Error(`Failed to insert entity for system ${system}`);
  }

  const summary = await withTransaction(corePool, connection => requireSummary(system, viewer, insertId, connection));
  return { insertId, summary };
}

/**
 * Update an entity template (GM) in place. An imported entity becomes locally edited (origin
 * `edited`), so re-imports skip it until it is reset or forced.
 */
async function updateEntity<T extends SystemType>(
  system: T,
  id: number,
  data: DnD5eEntityUpdateDB,
  viewer: EntityViewer
): Promise<{ entity: EntityDB<T>; renamed?: RenameResult }> {
  const result = await entityWriteService.updateEntity(system, id, data, viewer);
  if (result === "outOfScope") throw notFound();
  return { entity: await getEntityById(system, id), ...result };
}

/** The upstream version of an imported entity, as the PUT body takes it. 409 for homebrew. */
async function getOfficialEntity<T extends SystemType>(system: T, id: number, viewer: EntityViewer): Promise<UpdateEntityRequest> {
  const official = await entityWriteService.getOfficialEntity(system, id, viewer);
  if (official === "outOfScope") throw notFound();
  if (official === "none") throw new ConflictError("This entity has no official version.");
  return official;
}

/** Restores the official version and clears `locally_edited`. 409 for homebrew. */
async function resetEntity<T extends SystemType>(
  system: T, id: number, viewer: EntityViewer
): Promise<{ entity: EntityDB<T>; renamed?: RenameResult }> {
  const result = await entityWriteService.resetEntity(system, id, viewer);
  if (result === "outOfScope") throw notFound();
  if (result === "none") throw new ConflictError("This entity has no official version.");
  return { entity: await getEntityById(system, id), ...result };
}

/** A homebrew copy of the entity (GM): hidden, listed for the read's campaign. Returns the new entity and its summary. */
async function duplicateEntity<T extends SystemType>(
  system: T,
  id: number,
  copy: { name?: string; source?: string },
  viewer: EntityViewer
): Promise<{ insertId: number; summary: EntitySummaryDB<T> }> {
  const insertId = await entityWriteService.duplicateEntity(system, id, copy, viewer);
  if (insertId === "outOfScope") throw notFound();
  if (insertId === "playerCharacter") throw new ValidationError("A player character cannot be duplicated.");
  const summary = await withTransaction(corePool, connection => requireSummary(system, viewer, insertId, connection));
  return { insertId, summary };
}

/** Assign the users who may run this entity in an encounter. An empty list leaves it to the GM. */
async function setEntityControllers(entityId: number, userIds: number[]): Promise<EntityControllers> {
  const uniqueIds = [...new Set(userIds)];
  const users = await Promise.all(uniqueIds.map((userId) => userModel.getUserById(userId)));
  const missing = uniqueIds.filter((_, index) => !users[index]);
  if (missing.length > 0) {
    throw new ValidationError(`Unknown user ID${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}`);
  }

  const controllerRevision = await entityModel.setEntityControllers(entityId, uniqueIds);
  if (controllerRevision === null) {
    throw new NotFoundError(`Entity with ID ${entityId} not found`);
  }

  notifyPcSheetChanged(entityId);
  return { controllerUserIds: uniqueIds, controllerRevision };
}

/** Delete an entity (GM) in the viewer's campaign; one not in it is a 404. Soft delete, except for a player character. */
async function deleteEntity(id: number, viewer: EntityViewer): Promise<boolean> {
  const result = await withTransaction(corePool, async connection => {
    await lockInScope(connection, id, viewer);
    // The core row lock keeps scope and encounter references consistent through the delete.
    const encounterIds = await encounterModel.getEncounterIdsUsingEntity(id, connection);
    if (encounterIds.length > 0) {
      throw new HttpError(
        409,
        `This entity is used in ${encounterIds.length} encounter${encounterIds.length === 1 ? "" : "s"}. Remove it from them first.`
      );
    }

    // Legacy running snapshots can still contain a PC before a membership row was recorded.
    if (await lockTemplateAuthority(connection, id)) throw new ConflictError("Remove the character from the live encounter first.");
    if (!await entityModel.deleteEntity(id, connection)) throw notFound();
    return true;
  }, "READ COMMITTED");
  notifyPcSheetChanged(id);
  return result;
}

async function patchCatalog(id: number, viewer: EntityViewer, patch: CatalogPatch, png?: Buffer) {
  if (png && !isIconPng(png)) throw new ValidationError("Choose a static, non-interlaced PNG up to 1024 × 1024 and 512 KiB.");
  return withTransaction(corePool, async connection => {
    await lockInScope(connection, id, viewer);
    const entity = await readEntity(connection, id);
    if (!entity) throw notFound();
    const catalog = { ...entity.catalog, revision: (entity.catalog?.revision ?? 0) + 1 };
    if (catalog.revision !== patch.expectedRevision + 1) {
      throw new ConflictError("The icon or roles changed. Reopen the editor to review them.");
    }
    if (png) catalog.icon = { kind: "manual", value: "upload:" + randomUUID() };
    else if ("icon" in patch) catalog.icon = patch.icon ?? undefined;
    if ("roles" in patch) catalog.roles = patch.roles ?? undefined;
    await saveCatalog(connection, id, catalog, png ?? ("icon" in patch ? null : undefined));
    return { ...entity, catalog };
  });
}

async function getIcon(key: string) {
  const png = /^upload:[0-9a-f-]{36}$/.test(key) && await readUpload(corePool, key);
  if (!png) throw notFound();
  return png;
}

export default {
  patchCatalog, getIcon,
  entityVocabulary,
  getBrowsableEntity,
  setEntityVisibility,
  setEntityCampaigns,
  getEntityById,
  getEntitiesByIds,
  getBoardTemplates,
  getEntitySummaries,
  resolveEntities,
  getPartyCharacterSummaries,
  getPartyCharacter,
  createPartyCharacter,
  getInventory,
  replaceInventory,
  appendInventoryItem,
  insertEntity,
  updateEntity,
  getOfficialEntity,
  resetEntity,
  duplicateEntity,
  setEntityControllers,
  deleteEntity
}
