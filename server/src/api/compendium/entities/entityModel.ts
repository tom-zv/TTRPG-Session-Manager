import { corePool, withTransaction } from "src/db.js";
import type { PartyCharacterScope } from "./types.js";
import type { EntityViewer } from "./entityScopeModel.js";
import type { DnD5eEntityDB, DnD5eEntitySummaryDB } from "./dnd5e/types.js";
import { ExecuteValues, ResultSetHeader, RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import dnd5eModel from "./dnd5e/dnd5eEntityModel.js";
import { ValidationError } from "src/api/HttpErrors.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eInventory, DnD5eInventoryAppend, DnD5eInventoryItem } from "shared/domain/encounters/dnd5e/inventory.js";
import dnd5eInventoryModel from "./dnd5e/dnd5eInventoryModel.js";

// Map systems to their entity types
export type EntityDB<T extends SystemType> = 
  T extends "dnd5e" ? DnD5eEntityDB
  : never;

// Map systems to their entity summary types
export type EntitySummaryDB<T extends SystemType> = 
  T extends "dnd5e" ? DnD5eEntitySummaryDB
  : never;

// Map systems to their inventory types: a stored row, a read (rows as the viewer may see them,
// plus the revision) and the body that appends one catalog item
export type EntityInventoryItem<T extends SystemType> =
  T extends "dnd5e" ? DnD5eInventoryItem
  : never;
export type EntityInventory<T extends SystemType> =
  T extends "dnd5e" ? DnD5eInventory
  : never;
export type EntityInventoryAppend<T extends SystemType> =
  T extends "dnd5e" ? DnD5eInventoryAppend
  : never;

/**
 * Who reads an inventory: GMs read every eligible inventory and see hidden catalog items; a player
 * reads only their characters in the party of the campaign they are in.
 */
export type InventoryViewer = { isGm: true; campaignId: number | null } | { isGm: false; party: PartyCharacterScope };

export type InventoryReplaceResult<T extends SystemType> =
  | { status: "saved"; inventory: EntityInventory<T> }
  /** The expected revision was stale; nothing was written. */
  | { status: "conflict"; inventory: EntityInventory<T> }
  /** A row links an unavailable or non-concrete catalog item. `row` is 1-based. */
  | { status: "invalidLink"; row: number; reason: "unavailable" | "notConcrete" };

export type InventoryAppendResult<T extends SystemType> =
  | { status: "saved"; inventory: EntityInventory<T> }
  | { status: "itemUnavailable" }
  | { status: "full" };

// Type for core.entities table columns only
interface CoreEntityTableData {
  name: string;
  image_url?: string | null;
}

/**
 * Extract only the fields that belong to the core.entities table
 */
export function extractCoreEntityFields(data: Partial<CoreEntityTableData>): Partial<CoreEntityTableData> {
  const coreFields: Partial<CoreEntityTableData> = {};
  
  if (data.name !== undefined) {
    coreFields.name = data.name;
  }
  
  if (data.image_url !== undefined) {
    coreFields.image_url = data.image_url;
  }
  
  return coreFields;
}

export async function insertCoreEntity(
  connection: PoolConnection,
  data: Partial<CoreEntityTableData>
): Promise<number> {
  const coreData = extractCoreEntityFields(data);

  const [coreResult] = await connection.execute<ResultSetHeader>(
    "INSERT INTO core.entities (name, image_url) VALUES (?, ?)",
    [coreData.name || null, coreData.image_url || null]
  );

  return coreResult.insertId;
}

export async function updateCoreEntity(
  connection: PoolConnection,
  id: number,
  data: Partial<CoreEntityTableData>
): Promise<void> {
  const coreData = extractCoreEntityFields(data);
  const coreFields: string[] = [];
  const coreValues: ExecuteValues[] = [];

  if (coreData.name !== undefined) {
    coreFields.push("name = ?");
    coreValues.push(coreData.name);
  }

  if (coreData.image_url !== undefined) {
    coreFields.push("image_url = ?");
    coreValues.push(coreData.image_url);
  }

  if (coreFields.length === 0) return;

  await connection.execute(
    `UPDATE core.entities SET ${coreFields.join(", ")} WHERE id = ?`,
    [...coreValues, id]
  );
}

export async function getEntityById<T extends SystemType>(
  system: T,
  id: number
): Promise<EntityDB<T>> {

  switch (system) {
    case "dnd5e":
      return (await dnd5eModel.getEntityById(id)) as EntityDB<T>;
    default:
      throw new ValidationError(`Unsupported system: ${String(system)}`);
  }
}

async function getEntitiesByIds<T extends SystemType>(
  system: T,
  ids: number[]
): Promise<EntityDB<T>[]> {

  switch (system) {
    case "dnd5e":
      return (await dnd5eModel.getEntitiesByIds(ids)) as EntityDB<T>[];
    default:
      throw new ValidationError(`Unsupported system: ${String(system)}`);
  }
}

async function getEntitySummaries<T extends SystemType>(
  system: T,
  viewer: EntityViewer
): Promise<EntitySummaryDB<T>[]> {
  switch (system) {
    case "dnd5e":
      return (await dnd5eModel.getEntitySummaries(viewer)) as EntitySummaryDB<T>[];
    default:
      throw new ValidationError(`Unsupported system: ${String(system)}`);
  }
}

/** Entities with these names in the read's campaign, hidden ones included; player characters never. */
async function getAvailableEntitiesByName<T extends SystemType>(
  system: T,
  campaignId: number | null,
  names: string[]
): Promise<EntitySummaryDB<T>[]> {
  switch (system) {
    case "dnd5e":
      return (await dnd5eModel.getAvailableEntitiesByName(campaignId, names)) as EntitySummaryDB<T>[];
    default:
      throw new ValidationError(`Unsupported system: ${String(system)}`);
  }
}

async function getBrowsableEntityById<T extends SystemType>(
  system: T,
  viewer: EntityViewer,
  entityId: number
): Promise<EntityDB<T> | null> {
  switch (system) {
    case "dnd5e":
      return (await dnd5eModel.getBrowsableEntityById(viewer, entityId)) as EntityDB<T> | null;
    default:
      throw new ValidationError(`Unsupported system: ${String(system)}`);
  }
}

/** One summary as the viewer browses it, read on the given connection (a write's own transaction). */
async function getEntitySummaryById<T extends SystemType>(
  system: T,
  viewer: EntityViewer,
  entityId: number,
  connection: PoolConnection
): Promise<EntitySummaryDB<T> | null> {
  switch (system) {
    case "dnd5e":
      return (await dnd5eModel.getEntitySummaryById(viewer, entityId, connection)) as EntitySummaryDB<T> | null;
    default:
      throw new ValidationError(`Unsupported system: ${String(system)}`);
  }
}

async function getPartyCharacterSummaries<T extends SystemType>(
  system: T,
  scope: PartyCharacterScope
): Promise<EntitySummaryDB<T>[]> {
  switch (system) {
    case "dnd5e":
      return (await dnd5eModel.getPartyCharacterSummaries(scope)) as EntitySummaryDB<T>[];
    default:
      throw new ValidationError(`Unsupported system: ${String(system)}`);
  }
}

async function getPartyCharacterById<T extends SystemType>(
  system: T,
  scope: PartyCharacterScope,
  entityId: number
): Promise<EntityDB<T> | null> {
  switch (system) {
    case "dnd5e":
      return (await dnd5eModel.getPartyCharacterById(scope, entityId)) as EntityDB<T> | null;
    default:
      throw new ValidationError(`Unsupported system: ${String(system)}`);
  }
}

async function getInventory<T extends SystemType>(
  system: T,
  entityId: number,
  viewer: InventoryViewer
): Promise<EntityInventory<T> | null> {
  switch (system) {
    case "dnd5e":
      return (await dnd5eInventoryModel.getInventory(entityId, viewer)) as EntityInventory<T> | null;
    default:
      throw new ValidationError(`Unsupported system: ${String(system)}`);
  }
}

async function replaceInventory<T extends SystemType>(
  system: T,
  entityId: number,
  items: EntityInventoryItem<T>[],
  expectedRevision: number | undefined,
  writer: InventoryViewer
): Promise<InventoryReplaceResult<T> | null> {
  switch (system) {
    case "dnd5e":
      return (await dnd5eInventoryModel.replaceInventory(entityId, items, expectedRevision, writer)) as InventoryReplaceResult<T> | null;
    default:
      throw new ValidationError(`Unsupported system: ${String(system)}`);
  }
}

async function appendInventoryItem<T extends SystemType>(
  system: T,
  entityId: number,
  append: EntityInventoryAppend<T>,
  writer: InventoryViewer
): Promise<InventoryAppendResult<T> | null> {
  switch (system) {
    case "dnd5e":
      return (await dnd5eInventoryModel.appendInventoryItem(entityId, append, writer)) as InventoryAppendResult<T> | null;
    default:
      throw new ValidationError(`Unsupported system: ${String(system)}`);
  }
}


/** A non-PC template's name and source and those of its official version; undefined for a player character. */
export async function readTemplateNames(connection: PoolConnection, id: number): Promise<RowDataPacket | undefined> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT c.name, COALESCE(e.source, '') AS source, e.official->>'$.name' AS official_name, e.official->>'$.source' AS official_source
     FROM core.entities c JOIN dnd5e.entities e ON e.id = c.id WHERE c.id = ? AND e.role <> 'pc'`,
    [id]
  );
  return rows[0];
}

export async function addEntityController(connection: PoolConnection, userId: number, entityId: number): Promise<void> {
  await connection.execute("INSERT INTO core.user_entities (user_id, entity_id) VALUES (?, ?)", [userId, entityId]);
}

/** Which of these entities the user runs. A deleted one keeps its assignment but is nobody's any more. */
async function listControlledIds(userId: number, entityIds: readonly number[]): Promise<number[]> {
  if (!entityIds.length) return [];
  const [rows] = await corePool.query<RowDataPacket[]>(
    `SELECT ue.entity_id FROM core.user_entities ue JOIN dnd5e.entities e ON e.id = ue.entity_id AND e.deleted_at IS NULL
     WHERE ue.user_id = ? AND ue.entity_id IN (?)`, [userId, entityIds]);
  return rows.map(row => row.entity_id as number);
}

export async function addPartyMember(connection: PoolConnection, campaignId: number, entityId: number): Promise<void> {
  await connection.execute("INSERT INTO core.campaign_party (campaign_id, entity_id) VALUES (?, ?)", [campaignId, entityId]);
}

/** Replace the users who control an entity. Return the new revision, or null for a missing or deleted template. */
async function setEntityControllers(entityId: number, userIds: number[]): Promise<number | null> {
  // The template row lock serializes replacements for one entity. READ COMMITTED keeps
  // deletes for different entities from locking the same gap before their inserts.
  return withTransaction(corePool, async connection => {
    const [entities] = await connection.execute<RowDataPacket[]>(
      `SELECT c.controller_revision FROM core.entities c LEFT JOIN dnd5e.entities e ON e.id = c.id
       WHERE c.id = ? AND e.deleted_at IS NULL FOR UPDATE`, [entityId]
    );
    if (!entities[0]) return null;

    await connection.execute("DELETE FROM core.user_entities WHERE entity_id = ?", [entityId]);
    for (const userId of userIds) {
      await addEntityController(connection, userId, entityId);
    }
    const revision = (entities[0].controller_revision as number) + 1;
    await connection.execute("UPDATE core.entities SET controller_revision = ? WHERE id = ?", [revision, entityId]);
    return revision;
  }, "READ COMMITTED");
}

/**
 * Deletes the entity in the caller's transaction, which already locked its scope. A player character
 * is removed outright. Any other template is soft-deleted: its id stays valid for snapshots, and an
 * import never brings it back. False when there is nothing to delete.
 */
async function deleteEntity(id: number, connection: PoolConnection): Promise<boolean> {
  const template = await dnd5eModel.lockTemplate(connection, id);
  if (template.deleted) return false;
  const [roles] = await connection.execute<RowDataPacket[]>("SELECT role FROM dnd5e.entities WHERE id = ?", [id]);
  if (roles[0]?.role === "pc") {
    const [result] = await connection.execute<ResultSetHeader>("DELETE FROM core.entities WHERE id = ?", [id]);
    return result.affectedRows > 0;
  }
  await dnd5eModel.softDeleteEntity(connection, id);
  return true;
}

export default {
  getEntityById,
  getEntitiesByIds,
  listControlledIds,
  getEntitySummaries,
  getAvailableEntitiesByName,
  getBrowsableEntityById,
  getEntitySummaryById,
  getPartyCharacterSummaries,
  getPartyCharacterById,
  getInventory,
  replaceInventory,
  appendInventoryItem,
  insertCoreEntity,
  updateCoreEntity,
  setEntityControllers,
  deleteEntity
};
