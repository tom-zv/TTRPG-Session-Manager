import { isDeepStrictEqual } from "node:util";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { registerOfficialSource } from "src/api/compendium/dnd5eLibrary/dnd5eLibraryService.js";
import { linkImportedSpellLists } from "src/api/compendium/spells/spellModel.js";
import { isAtOrBelow, lockIncomingLinks } from "src/api/compendium/pcCatalog/pcCatalogModel.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import {
  insertPcCatalogOption, lockStoredPcCatalogOption, pcCatalogParentId, resolvePcCatalogOfficial,
  updatePcCatalogOption, type PcCatalogOfficial, type PcCatalogStoredOption,
} from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import type { PcCatalogImportPlan, PcCatalogImportRow } from "src/imports/5etools/convert/pc-catalog-converter.js";
import type { FiveEToolsImportMode } from "./5eToolsEntityImportService.js";

interface ImportOptions {
  revision: string;
  mode: FiveEToolsImportMode;
  continueOnError: boolean;
  /** Also overwrite options edited or deleted in the app. Deleted ones stay deleted. */
  force?: boolean;
}

type WriteStatus = "inserted" | "updated" | "unchanged" | "skipped";

interface ImportedRow extends RowDataPacket {
  id: number;
  official: PcCatalogOfficial | null;
  locally_edited: number;
  deleted: number;
}

function isRetryable(error: unknown, retryDuplicate: boolean): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error.code === "ER_LOCK_DEADLOCK" || retryDuplicate && error.code === "ER_DUP_ENTRY");
}

async function retryWrite<T>(write: () => Promise<T>, retryDuplicate = false): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await write();
    } catch (error) {
      if (attempt === 3 || !isRetryable(error, retryDuplicate)) throw error;
    }
  }
}

/** A new option below a deleted one starts deleted, so a wider import does not bring back part of a deleted class. */
async function hasDeletedParent(connection: PoolConnection, option: PcCatalogStoredOption): Promise<boolean> {
  const parentId = pcCatalogParentId(option);
  if (parentId === undefined) return false;
  const [rows] = await connection.execute<RowDataPacket[]>(
    "SELECT id FROM dnd5e.pc_catalog_options WHERE id = ? AND deleted_at IS NOT NULL FOR SHARE", [parentId],
  );
  return rows.length > 0;
}

/** As the JSON columns hold it, without undefined fields. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** Other options' links do not fit the official version. Their own forced import may still resolve it. */
class LinkConflict extends Error {}

/** Replaces the live option. Only an option edited in the app can conflict with links made to it since. */
async function overwriteOption(connection: PoolConnection, { id, locally_edited }: ImportedRow, official: PcCatalogOfficial): Promise<boolean> {
  const stored = await lockStoredPcCatalogOption(connection, id);
  const incoming = locally_edited ? await lockIncomingLinks(connection, id) : [];
  const option = await resolvePcCatalogOfficial(connection, official, { lock: true });
  if (locally_edited) {
    if (stored.kind !== option.kind && incoming.length) throw new LinkConflict("A referenced option cannot change kind.");
    const parentId = pcCatalogParentId(option);
    if (parentId !== undefined && await isAtOrBelow(connection, parentId, id)) throw new LinkConflict("The parent would create a cycle.");
  } else if (isDeepStrictEqual(plain(stored), plain(option))) return false;
  await updatePcCatalogOption(connection, id, option, { edited: false });
  return true;
}

/**
 * Refreshes the option's official version. The live option follows it when it changed, except where
 * the GM edited or deleted the option (unless forced). Deletion, campaigns and visibility always stay.
 */
async function writeRow({ key, upstream, ...row }: PcCatalogImportRow, { revision, mode, force }: ImportOptions): Promise<WriteStatus> {
  const official = plain(row) as PcCatalogOfficial;
  return retryWrite(() => withTransaction(dnd5ePool, async connection => {
    const [[prior]] = await connection.execute<ImportedRow[]>(
      `SELECT id, official, locally_edited, deleted_at IS NOT NULL AS deleted
       FROM dnd5e.pc_catalog_options WHERE import_key = ? FOR UPDATE`,
      [key],
    );
    if (prior && mode === "skip") return "skipped";
    if (prior && mode === "insert") throw new Error("already imported");

    await registerOfficialSource(connection, official.source, official.edition ?? null);

    const kept = Boolean(prior && (prior.locally_edited || prior.deleted));
    let id: number;
    let deleted = false;
    let changed = false;
    if (!prior) {
      const option = await resolvePcCatalogOfficial(connection, official, { lock: true });
      id = await insertPcCatalogOption(connection, option, { importKey: key });
      deleted = await hasDeletedParent(connection, option);
    } else {
      id = prior.id;
      if (kept ? force : !isDeepStrictEqual(prior.official, official)) {
        changed = await overwriteOption(connection, prior, official);
      }
    }
    await connection.execute(
      `UPDATE dnd5e.pc_catalog_options SET official = ?, upstream = ?, import_revision = ?${deleted ? ", deleted_at = CURRENT_TIMESTAMP" : ""}
       WHERE id = ?`,
      [JSON.stringify(official), JSON.stringify(upstream), revision, id],
    );
    if (!prior) return "inserted";
    if (kept && !force) return "skipped";
    return changed ? "updated" : "unchanged";
  }), mode !== "insert");
}

export async function import5eToolsPcCatalog(plan: PcCatalogImportPlan, options: ImportOptions) {
  const result = { inserted: 0, updated: 0, unchanged: 0, skipped: 0, failed: [] as Array<{ key: string; message: string }> };
  if (plan.invalid.length && !options.continueOnError) return result;

  // A conflicting row waits until the rest of the plan is written, then gets one more try.
  const deferred: PcCatalogImportRow[] = [];
  passes: for (const rows of [plan.rows, deferred]) {
    for (const row of rows) {
      try {
        const status = await writeRow(row, options);
        result[status] += 1;
      } catch (error) {
        if (error instanceof LinkConflict && rows !== deferred) {
          deferred.push(row);
          continue;
        }
        result.failed.push({ key: row.key, message: error instanceof Error ? error.message : String(error) });
        if (!options.continueOnError) break passes;
      }
    }
  }
  // Restrict reconciliation to pending imported references so skip mode and partial imports
  // leave authored content and resolved links alone.
  if (result.inserted > 0 || result.updated > 0 || result.unchanged > 0 || result.skipped > 0) {
    await retryWrite(() => dnd5ePool.execute(
      `UPDATE dnd5e.pc_catalog_relations r
       JOIN dnd5e.pc_catalog_options t ON t.import_key = r.target_key AND t.kind = r.target_kind
       SET r.target_id = t.id
       WHERE r.target_id IS NULL AND r.target_key IS NOT NULL`,
    ));
    // Spells imported before their classes existed get their class lists now.
    await retryWrite(() => withTransaction(dnd5ePool, linkImportedSpellLists, "READ COMMITTED"));
  }
  return result;
}
