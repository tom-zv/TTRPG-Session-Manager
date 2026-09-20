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
import dnd5eInventoryModel, { readRowsWithRules } from "./dnd5e/dnd5eInventoryModel.js";
import { syncPcBuildWithTemplateWrite } from "src/api/pcSheets/pcSheetModel.js";
import { registerSource } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js";
import { dnd5eEntityDbToDomain, dnd5eEntityToWriteDb } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import { prepareRename, retryRename, sameRecord, StaleRename, type RecordName } from "src/api/compendium/references/renameReferences.js";
import type { CreateEntityRequest, UpdateEntityRequest } from "shared/domain/encounters/dnd5e/entityValidation.js";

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
 * never readable without them. With `derivedFrom` (a duplicate's full input, see
 * DuplicateEntityRequest) the original must be a non-PC template in the viewer's scope, as for a
 * short duplicate; it is recorded as `derived_from_id` and nothing else is read from it.
 */
async function insertEntity<T extends SystemType>(
  system: T,
  data: DnD5eEntityWriteDB,
  placement: CompendiumPlacement,
  derivedFrom?: { id: number; viewer: EntityViewer }
): Promise<number | null | "outOfScope" | "playerCharacter"> {
  // Extract only core entity fields for core.entities table
  const coreData = extractCoreEntityFields(data);

  const connection = await corePool.getConnection();
  await connection.beginTransaction();

  try{
    if (derivedFrom) {
      const original = await lockTemplateInScope(connection, derivedFrom.id, derivedFrom.viewer)
        && await dnd5eModel.readEntity(connection, derivedFrom.id);
      if (!original || original.role === "pc") {
        await connection.rollback();
        return original ? "playerCharacter" : "outOfScope";
      }
    }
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
        if (data.source !== undefined) await registerSource(connection, data.source);
        await dnd5eModel.insertEntity(
          connection,
          entityId,
          data
        );
        if (derivedFrom) await dnd5eModel.setDerivedFrom(connection, entityId, derivedFrom.id);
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

/** The scope and template locks every lifecycle write takes, in the order a delete of the core row uses. */
async function lockTemplateInScope(connection: PoolConnection, id: number, viewer: EntityViewer) {
  const locked = await lockEntityScope(connection, id);
  if (!locked || !isInScope(locked, viewer)) return null;
  const template = await dnd5eModel.lockTemplate(connection, id);
  return template.deleted ? null : template;
}

/**
 * Writes the template columns and children. A PC's overlapping fields update its build, which writes
 * its own through, and the sheet's revisions advance for what changed.
 */
async function writeTemplate(connection: PoolConnection, id: number, data: DnD5eEntityUpdateDB, { campaignId }: EntityViewer): Promise<void> {
  // Items count as the campaign's players see them, whoever saves.
  const pc = await syncPcBuildWithTemplateWrite(connection, id, data, () => readRowsWithRules(connection, id, { isGm: true, campaignId }));
  await updateCoreEntity(connection, id, pc.data);
  await dnd5eModel.updateEntity(connection, id, pc.data);
  await pc.finish();
}

async function inScopedTransaction<R>(work: (connection: PoolConnection) => Promise<R>): Promise<R> {
  const connection = await corePool.getConnection();
  try {
    await connection.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * A template write that may rename the entity. The records that refer to it are locked before the
 * entity (see prepareRename), so the rename is planned from an unlocked read. Player characters are
 * not link targets. `write` runs `repair` after its save.
 */
async function writeNames<R>(
  id: number,
  nameAfter: (current: RecordName, official: RecordName | null) => RecordName,
  write: (connection: PoolConnection, repair: () => Promise<RenameResult | undefined>) => Promise<R>
): Promise<R> {
  return retryRename(() => inScopedTransaction(async connection => {
    const names = async () => {
      const [rows] = await connection.execute<RowDataPacket[]>(
        `SELECT c.name, COALESCE(e.source, '') AS source, e.official->>'$.name' AS official_name, e.official->>'$.source' AS official_source
         FROM core.entities c JOIN dnd5e.entities e ON e.id = c.id WHERE c.id = ? AND e.role <> 'pc'`,
        [id]
      );
      const row = rows[0];
      if (!row) return null;
      const from: RecordName = { name: row.name as string, source: row.source as string };
      const official = row.official_name === null ? null : { name: row.official_name as string, source: (row.official_source as string | null) ?? "" };
      return { from, to: nameAfter(from, official) };
    };
    const before = await names();
    const repair = before && await prepareRename(connection, "creature", id, before.from, before.to);
    await lockEntityScope(connection, id);
    // Committed reads, so this one sees the entity as it is now locked.
    const locked = await names();
    if (before && locked && !(sameRecord(before.from, locked.from) && sameRecord(before.to, locked.to))) {
      throw new StaleRename("The entity was renamed at the same time. Try again.");
    }
    return write(connection, async () => repair ? (await repair()).counts : undefined);
  }));
}

/**
 * An app edit of an entity template, in place: an imported entity becomes locally edited, so
 * re-imports skip it. A new name or source repairs the references to it, and a new `source` code is
 * registered as a homebrew source, in the same transaction.
 */
async function updateEntity<T extends SystemType>(
  system: T,
  id: number,
  data: DnD5eEntityUpdateDB,
  viewer: EntityViewer
): Promise<{ renamed?: RenameResult } | "outOfScope"> {
  await getEntityById(system, id);
  if (system !== "dnd5e") throw new ValidationError(`Unsupported system: ${String(system)}`);
  const nameAfter = (current: RecordName) => ({
    name: data.name ?? current.name, source: data.source === undefined ? current.source : data.source ?? "",
  });
  return writeNames(id, nameAfter, async (connection, repair) => {
    // A GM edits only the entities in the campaign they read in. Locks the core row first.
    if (!await lockTemplateInScope(connection, id, viewer)) return "outOfScope";
    if (data.source !== undefined) await registerSource(connection, data.source);
    await writeTemplate(connection, id, data, viewer);
    await dnd5eModel.markLocallyEdited(connection, id);
    return { renamed: await repair() };
  });
}

/** The stored upstream version in the PUT write shape; "none" for homebrew. */
async function getOfficialEntity<T extends SystemType>(
  system: T,
  id: number,
  viewer: EntityViewer
): Promise<UpdateEntityRequest | "outOfScope" | "none"> {
  if (system !== "dnd5e") throw new ValidationError(`Unsupported system: ${String(system)}`);
  return inScopedTransaction(async connection => {
    const template = await lockTemplateInScope(connection, id, viewer);
    if (!template) return "outOfScope";
    return template.official ?? "none";
  });
}

/** Applies the stored official version through the update path and clears `locally_edited`. */
async function resetEntity<T extends SystemType>(
  system: T,
  id: number,
  viewer: EntityViewer
): Promise<{ renamed?: RenameResult } | "outOfScope" | "none"> {
  if (system !== "dnd5e") throw new ValidationError(`Unsupported system: ${String(system)}`);
  return writeNames(id, (current, official) => official ?? current, async (connection, repair) => {
    const template = await lockTemplateInScope(connection, id, viewer);
    if (!template) return "outOfScope";
    if (!template.official) return "none";
    await writeTemplate(connection, id, dnd5eEntityToWriteDb(template.official), viewer);
    await dnd5eModel.clearLocallyEdited(connection, id);
    return { renamed: await repair() };
  });
}

/** Creates the homebrew copy of an entity in the caller's scope; null when the original is not available there. */
async function duplicateEntity<T extends SystemType>(
  system: T,
  id: number,
  copy: { name?: string; source?: string },
  viewer: EntityViewer
): Promise<number | "outOfScope" | "playerCharacter"> {
  if (system !== "dnd5e") throw new ValidationError(`Unsupported system: ${String(system)}`);
  const connection = await corePool.getConnection();
  try {
    await connection.beginTransaction();
    if (!await lockTemplateInScope(connection, id, viewer)) {
      await connection.rollback();
      return "outOfScope";
    }
    const original = await dnd5eModel.readEntity(connection, id);
    if (!original) {
      await connection.rollback();
      return "outOfScope";
    }
    if (original.role === "pc") {
      await connection.rollback();
      return "playerCharacter";
    }
    const source = copy.source ?? "homebrew";
    await registerSource(connection, source);
    const write = dnd5eEntityToWriteDb(dnd5eEntityDbToDomain(original) as CreateEntityRequest);
    write.name = copy.name ?? `${[...original.name].slice(0, 128 - " (copy)".length).join("")} (copy)`;
    write.source = source;
    write.image_url = original.image_url;
    const entityId = await insertCoreEntity(connection, write);
    await replaceEntityCampaigns(
      connection,
      entityId,
      viewer.campaignId === null ? "all" : "listed",
      viewer.campaignId === null ? [] : [{ campaignId: viewer.campaignId, hidden: true }],
      true
    );
    await dnd5eModel.insertEntity(connection, entityId, write);
    await dnd5eModel.setDerivedFrom(connection, entityId, id);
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

/** Replace the users who control an entity. Returns false when the entity does not exist or is soft-deleted. */
export async function setEntityControllers(entityId: number, userIds: number[]): Promise<boolean> {
  const connection = await corePool.getConnection();
  try {
    await connection.beginTransaction();
    const [entities] = await connection.execute<RowDataPacket[]>(
      `SELECT c.id FROM core.entities c LEFT JOIN dnd5e.entities e ON e.id = c.id
       WHERE c.id = ? AND e.deleted_at IS NULL FOR UPDATE`, [entityId]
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
  getOfficialEntity,
  resetEntity,
  duplicateEntity,
  insertPartyCharacter,
  setEntityControllers,
  deleteEntity
};
