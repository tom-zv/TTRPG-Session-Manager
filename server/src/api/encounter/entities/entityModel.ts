import { corePool } from "src/db.js";
import type { PartyCharacterScope } from "./types.js";
import type { CompendiumPlacement } from "shared/domain/compendiumScope.js";
import { isInScope, lockEntityScope, replaceEntityCampaigns, type EntityViewer } from "./entityScope.js";
import type { DnD5eEntityDB, DnD5eEntitySummaryDB, DnD5eEntityUpdateDB, DnD5eEntityWriteDB } from "./dnd5e/types.js";
import { ExecuteValues, ResultSetHeader, RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";
import dnd5eModel from "./dnd5e/dnd5eEntityModel.js";
import { ValidationError } from "src/api/HttpErrors.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import type { DnD5eInventory, DnD5eInventoryAppend, DnD5eInventoryItem } from "shared/domain/encounters/dnd5e/inventory.js";
import dnd5eInventoryModel from "./dnd5e/dnd5eInventoryModel.js";
import { syncPcBuildWithTemplateWrite } from "./dnd5e/pcSheetModel.js";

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
function extractCoreEntityFields(data: Partial<CoreEntityTableData>): Partial<CoreEntityTableData> {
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

export async function getEntitiesByIds<T extends SystemType>(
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

async function getAllEntities<T extends SystemType>(
  system: T
): Promise<EntityDB<T>[]> {

  const connection = await corePool.getConnection();

  try {
    switch (system) {
      case "dnd5e":
        return (await dnd5eModel.getAllEntities(connection)) as EntityDB<T>[];

      default:
        throw new ValidationError(`Unsupported system: ${String(system)}`);
    }
  } finally {
    connection.release();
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

/**
 * Inserts an entity template with its campaigns and first visibility, in one transaction, so it is
 * never readable without them.
 */
async function insertEntity<T extends SystemType>(
  system: T,
  data: DnD5eEntityWriteDB,
  placement: CompendiumPlacement
): Promise<number | null> {
  // Extract only core entity fields for core.entities table
  const coreData = extractCoreEntityFields(data);

  const connection = await corePool.getConnection();
  await connection.beginTransaction();

  try{
    const entityId = await insertCoreEntity(connection, coreData);
    await replaceEntityCampaigns(
      connection,
      entityId,
      placement.campaignIds === null ? "all" : "listed",
      (placement.campaignIds ?? []).map(campaignId => ({ campaignId, hidden: placement.hidden })),
      placement.hidden
    );

    switch (system) {
      case "dnd5e":
        await dnd5eModel.insertEntity(
          connection,
          entityId,
          data
        );
        break;
      default:
        throw new ValidationError(`Unsupported system: ${String(system)}`);
    }

    await connection.commit();
    return entityId;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * An app edit of an entity template. Returns "imported", writing nothing, when the entity has an
 * import identity and `overwriteImported` was not given.
 */
async function updateEntity<T extends SystemType>(
  system: T,
  id: number,
  data: DnD5eEntityUpdateDB,
  viewer: EntityViewer,
  options: { overwriteImported?: boolean } = {}
): Promise<"updated" | "imported" | "outOfScope"> {
  await getEntityById(system, id);

  // Start transaction
  const connection = await corePool.getConnection();
  try {
    await connection.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await connection.beginTransaction();
    // A GM edits only the entities in the campaign they read in. Locks the core row first, as the
    // template claim below does.
    const locked = await lockEntityScope(connection, id);
    if (!locked || !isInScope(locked, viewer)) {
      await connection.rollback();
      return "outOfScope";
    }
    // Handle system-specific updates
    switch (system) {
      case "dnd5e":
        if (await dnd5eModel.claimTemplateEdit(connection, id, options.overwriteImported === true) === "imported") {
          await connection.rollback();
          return "imported";
        }
        {
          // A PC: overlapping fields update its build, which writes its own through, and the
          // sheet's revisions advance for what changed.
          const pc = await syncPcBuildWithTemplateWrite(connection, id, data);
          await updateCoreEntity(connection, id, pc.data);
          await dnd5eModel.updateEntity(connection, id, pc.data);
          await pc.finish();
        }
        break;
      default:
        throw new ValidationError(`Unsupported system: ${String(system)}`);
    }

    await connection.commit();
    return "updated";
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * A player's new character: a player character template listed only in the scope's campaign and
 * hidden from browsing there, run by the player and in that campaign's party, all in one
 * transaction so it never exists without them. The caller checks campaign access.
 */
async function insertPartyCharacter<T extends SystemType>(
  system: T,
  data: DnD5eEntityWriteDB,
  scope: PartyCharacterScope
): Promise<number> {
  const connection = await corePool.getConnection();
  await connection.beginTransaction();
  try {
    const entityId = await insertCoreEntity(connection, extractCoreEntityFields(data));
    await replaceEntityCampaigns(connection, entityId, "listed", [{ campaignId: scope.campaignId, hidden: true }], true);
    switch (system) {
      case "dnd5e":
        await dnd5eModel.insertEntity(connection, entityId, data);
        break;
      default:
        throw new ValidationError(`Unsupported system: ${String(system)}`);
    }
    await connection.execute("INSERT INTO core.user_entities (user_id, entity_id) VALUES (?, ?)", [scope.userId, entityId]);
    await connection.execute("INSERT INTO core.campaign_party (campaign_id, entity_id) VALUES (?, ?)", [scope.campaignId, entityId]);
    await connection.commit();
    return entityId;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * A player's edit of one of their party characters: the same template write as a GM's, after
 * locking the core row and checking the character is still theirs in this party. An imported
 * character is marked locally edited, as a GM's confirmed overwrite would be. False, writing
 * nothing, when it is not theirs.
 */
async function updatePartyCharacter<T extends SystemType>(
  system: T,
  scope: PartyCharacterScope,
  entityId: number,
  data: DnD5eEntityUpdateDB
): Promise<boolean> {
  const connection = await corePool.getConnection();
  try {
    await connection.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await connection.beginTransaction();
    const [locked] = await connection.execute<RowDataPacket[]>("SELECT id FROM core.entities WHERE id = ? FOR UPDATE", [entityId]);
    let updated = false;
    switch (system) {
      case "dnd5e":
        if (locked.length > 0 && await dnd5eModel.isPartyCharacter(connection, scope, entityId)) {
          await dnd5eModel.claimTemplateEdit(connection, entityId, true);
          const pc = await syncPcBuildWithTemplateWrite(connection, entityId, data);
          await updateCoreEntity(connection, entityId, pc.data);
          await dnd5eModel.updateEntity(connection, entityId, pc.data);
          await pc.finish();
          updated = true;
        }
        break;
      default:
        throw new ValidationError(`Unsupported system: ${String(system)}`);
    }
    await connection.commit();
    return updated;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/** Replace the users who control an entity. Returns false when the entity does not exist. */
export async function setEntityControllers(entityId: number, userIds: number[]): Promise<boolean> {
  const connection = await corePool.getConnection();
  try {
    await connection.beginTransaction();
    const [entities] = await connection.execute<RowDataPacket[]>(
      "SELECT id FROM core.entities WHERE id = ? FOR UPDATE", [entityId]
    );
    if (!entities[0]) {
      await connection.rollback();
      return false;
    }
    await connection.execute("DELETE FROM core.user_entities WHERE entity_id = ?", [entityId]);
    for (const userId of userIds) {
      await connection.execute(
        "INSERT INTO core.user_entities (user_id, entity_id) VALUES (?, ?)", [userId, entityId]
      );
    }
    await connection.commit();
    return true;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/** Deletes the entity in the caller's transaction, which already locked its scope. */
async function deleteEntity(id: number, connection: PoolConnection): Promise<boolean> {
  const [result] = await connection.execute<ResultSetHeader>("DELETE FROM core.entities WHERE id = ?", [id]);
  return result.affectedRows > 0;
}

export default {
  getEntityById,
  getEntitiesByIds,
  getAllEntities,
  getEntitySummaries,
  getBrowsableEntityById,
  getEntitySummaryById,
  getPartyCharacterSummaries,
  getPartyCharacterById,
  getInventory,
  replaceInventory,
  appendInventoryItem,
  insertCoreEntity,
  updateCoreEntity,
  insertEntity,
  updateEntity,
  insertPartyCharacter,
  updatePartyCharacter,
  setEntityControllers,
  deleteEntity
};
