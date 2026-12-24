import { corePool, withTransaction } from "src/db.js";
import type { PartyCharacterScope } from "./types.js";
import type { CompendiumPlacement } from "shared/domain/compendiumScope.js";
import { isInScope, lockEntityScope, replaceEntityCampaigns, type EntityViewer } from "./entityScopeModel.js";
import type { DnD5eEntityUpdateDB, DnD5eEntityWriteDB } from "./dnd5e/types.js";
import type { PoolConnection } from "mysql2/promise";
import dnd5eModel from "./dnd5e/dnd5eEntityModel.js";
import { ValidationError } from "src/api/HttpErrors.js";
import type { SystemType } from "shared/domain/encounters/coreEncounter.js";
import { readRowsWithRules } from "./dnd5e/dnd5eInventoryModel.js";
import { syncPcBuildWithTemplateWrite } from "src/api/pcSheets/pcStatBlock.js";
import { registerSource } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js";
import { dnd5eEntityDbToDomain, dnd5eEntityToWriteDb } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import { notifyRenameRepair, writeWithRepair, prepareRename, retryRename, sameRecord, StaleRename, type RecordName } from "src/api/compendium/references/renameReferences.js";
import type { CreateEntityRequest, UpdateEntityRequest } from "shared/domain/encounters/dnd5e/entityValidation.js";
import { printedAfterEdit, type PrintedDetails } from "shared/domain/encounters/dnd5e/printedDetails.js";
import {
  addEntityController,
  addPartyMember,
  extractCoreEntityFields,
  getEntityById,
  insertCoreEntity,
  readTemplateNames,
  updateCoreEntity,
} from "./entityModel.js";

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
          data.role === "pc" ? { ...data, printed_details: null } : data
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
  const { saved, repaired } = await retryRename(() => withTransaction(corePool, async connection => {
    const names = async () => {
      const row = await readTemplateNames(connection, id);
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
    return writeWithRepair(connection, repair, write);
  }, "READ COMMITTED"));
  await notifyRenameRepair(repaired);
  return saved;
}

/**
 * The printed lines a row keeps after an app edit. A request that leaves them out keeps those whose
 * number did not change. A player character has only the Initiative line its sheet writes with this save
 * (`syncPcBuildWithTemplateWrite`), and keeps none when it becomes another role.
 */
async function printedAfterUpdate(connection: PoolConnection, id: number, data: DnD5eEntityUpdateDB): Promise<PrintedDetails | null | undefined> {
  const stored = await dnd5eModel.readEntity(connection, id);
  if (!stored?.printed_details && !data.printed_details) return data.printed_details;
  if (!stored || (data.role ?? stored.role) === "pc") return null;
  const before = dnd5eEntityDbToDomain(stored);
  if (stored.role === "pc" && (!data.printed_details || data.printed_details.initiative === before.printedDetails?.initiative)) return null;
  const sent = data.printed_details === undefined ? before.printedDetails : data.printed_details;
  return printedAfterEdit(before, {
    ac: data.ac ?? before.ac,
    hp: data.hp ?? before.hp,
    hpFormula: data.hp_formula === undefined ? before.hpFormula : data.hp_formula,
    speeds: data.speeds === undefined ? before.speeds : data.speeds,
    size: data.size ?? before.size,
    abilityScores: data.ability_scores ?? before.abilityScores,
    cr: data.cr === undefined ? before.cr : data.cr,
    printedDetails: sent,
  });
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
    await writeTemplate(connection, id, { ...data, printed_details: await printedAfterUpdate(connection, id, data) }, viewer);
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
  return withTransaction(corePool, async connection => {
    const template = await lockTemplateInScope(connection, id, viewer);
    if (!template) return "outOfScope";
    return template.official ?? "none";
  }, "READ COMMITTED");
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
    const official = dnd5eEntityToWriteDb(template.official);
    // The official version is written whole: its texts belong to its numbers, and without any it clears the row's.
    await writeTemplate(connection, id, { ...official, printed_details: official.printed_details ?? null }, viewer);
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
    await addEntityController(connection, scope.userId, entityId);
    await addPartyMember(connection, scope.campaignId, entityId);
    await connection.commit();
    return entityId;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export default {
  insertEntity,
  updateEntity,
  getOfficialEntity,
  resetEntity,
  duplicateEntity,
  insertPartyCharacter,
};
