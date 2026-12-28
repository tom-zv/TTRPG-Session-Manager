import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { PcCatalogKind } from "shared/DTO/pcCatalog/types.js";
import type { PcCatalogOfficial } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import type { PcCatalogImportRow } from "src/imports/5etools/convert/pc-catalog-converter.js";
import type { SqlExecutor } from "src/db.js";

// Importer-only SQL for dnd5e.pc_catalog_options and their pending relations.

export interface ImportedRow extends RowDataPacket {
  id: number;
  kind: PcCatalogKind;
  name: string;
  source: string;
  official: PcCatalogOfficial | null;
  locally_edited: number;
  deleted: number;
}

/** The option imported under the key, locked for update with `lock`; undefined when there is none yet. */
export async function readImportedPcCatalogOption(
  connection: PoolConnection, key: string, { lock }: { lock: boolean },
): Promise<ImportedRow | undefined> {
  const [[prior]] = await connection.execute<ImportedRow[]>(
    `SELECT id, kind, name, source, official, locally_edited, deleted_at IS NOT NULL AS deleted
       FROM dnd5e.pc_catalog_options WHERE import_key = ? ${lock ? "FOR UPDATE" : ""}`,
    [key],
  );
  return prior;
}

/** The other live imported options with the name, whatever their source and kind. */
export async function readImportedNamesakes(
  connection: PoolConnection, name: string, exceptId: number | undefined,
): Promise<Array<{ import_key: string; locally_edited: number }>> {
  const [rows] = await connection.execute<Array<RowDataPacket & { import_key: string; locally_edited: number }>>(
    `SELECT import_key, locally_edited FROM dnd5e.pc_catalog_options
       WHERE name = ? AND id <> ? AND import_key IS NOT NULL AND deleted_at IS NULL`, [name, exceptId ?? 0],
  );
  return rows;
}

/** Whether the option is deleted, holding a shared lock on it until commit when it is. */
export async function lockDeletedPcCatalogOption(connection: PoolConnection, id: number): Promise<boolean> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    "SELECT id FROM dnd5e.pc_catalog_options WHERE id = ? AND deleted_at IS NOT NULL FOR SHARE", [id],
  );
  return rows.length > 0;
}

/** Stores the option's official and upstream versions and the import revision; `deleted` also deletes it. */
export async function updatePcCatalogImport(
  connection: PoolConnection, id: number, official: PcCatalogOfficial, upstream: PcCatalogImportRow["upstream"], revision: string, deleted: boolean,
): Promise<void> {
  await connection.execute(
    `UPDATE dnd5e.pc_catalog_options SET official = ?, upstream = ?, import_revision = ?${deleted ? ", deleted_at = CURRENT_TIMESTAMP" : ""}
       WHERE id = ?`,
    [JSON.stringify(official), JSON.stringify(upstream), revision, id],
  );
}

/** Points pending imported relations at the options now imported under their target key and kind. */
export async function linkPendingPcCatalogRelations(db: SqlExecutor): Promise<void> {
  await db.execute(
    `UPDATE dnd5e.pc_catalog_relations r
       JOIN dnd5e.pc_catalog_options t ON t.import_key = r.target_key AND t.kind = r.target_kind
       SET r.target_id = t.id
       WHERE r.target_id IS NULL AND r.target_key IS NOT NULL`,
  );
}
