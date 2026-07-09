import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { dnd5ePool, withTransaction } from "src/db.js";
import type { PcCatalogImportPlan, PcCatalogImportRow } from "src/utils/5etools/pc-catalog-transformer.js";
import type { FiveEToolsImportMode } from "./5eToolsEntityImportService.js";

interface ImportOptions {
  revision: string;
  mode: FiveEToolsImportMode;
  continueOnError: boolean;
}

type WriteStatus = "inserted" | "updated" | "skipped";

interface ImportedRow extends RowDataPacket {
  id: number;
}

interface ImportTarget extends ImportedRow {
  import_key: string;
  kind: PcCatalogImportRow["kind"];
}

function valuesFor(row: PcCatalogImportRow, revision: string) {
  // Guarded text can be projected for a visible detail but cannot be used as unconditional search text.
  const search = [...row.content.sections, ...(row.content.prerequisites ?? [])]
    .filter(section => !section.requires?.length)
    .map(({ title, text }) => [title, text].filter(Boolean).join(" ")).join("\n");
  return [
    row.kind, row.name, row.source, row.edition ?? null, row.page ?? null, row.level ?? null, JSON.stringify(row.families),
    search, JSON.stringify(row.content), JSON.stringify(row.upstream), revision,
  ];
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

async function writeRow(row: PcCatalogImportRow, { revision, mode }: ImportOptions): Promise<WriteStatus> {
  return retryWrite(() => withTransaction(dnd5ePool, async connection => {
    const [existing] = await connection.execute<ImportedRow[]>(
      "SELECT id FROM dnd5e.pc_catalog_options WHERE import_key = ? FOR UPDATE",
      [row.key],
    );
    const prior = existing[0];
    if (prior && mode === "skip") return "skipped";
    if (prior && mode === "insert") throw new Error("already imported");

    const values = valuesFor(row, revision);
    let id: number;
    if (prior) {
      id = prior.id;
      await connection.execute(
        `UPDATE dnd5e.pc_catalog_options
         SET kind = ?, name = ?, source = ?, edition = ?, page = ?, level = ?, families = ?,
             search_text = ?, content = ?, upstream = ?, import_revision = ?
         WHERE id = ?`,
        [...values, id],
      );
      await connection.execute("DELETE FROM dnd5e.pc_catalog_relations WHERE option_id = ?", [id]);
    } else {
      const [inserted] = await connection.execute<ResultSetHeader>(
        `INSERT INTO dnd5e.pc_catalog_options
           (import_key, kind, name, source, edition, page, level, families, search_text, content, upstream, import_revision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [row.key, ...values],
      );
      id = inserted.insertId;
    }
    if (row.references.length) {
      const keys = [...new Set(row.references.map(({ target }) => target.key))];
      const [targets] = await connection.execute<ImportTarget[]>(
        `SELECT id, import_key, kind FROM dnd5e.pc_catalog_options WHERE import_key IN (${keys.map(() => "?").join(", ")})`,
        keys,
      );
      const byKey = new Map(targets.map(target => [target.import_key, target]));
      const tuples = row.references.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
      await connection.execute(
        `INSERT INTO dnd5e.pc_catalog_relations
           (option_id, position, relation, target_kind, target_key, target_id, level, grants_subclass)
         VALUES ${tuples}`,
        row.references.flatMap(({ relation, target, level, grantsSubclass }, position) => {
          const match = byKey.get(target.key);
          return [id, position, relation, target.kind, target.key, match?.kind === target.kind ? match.id : null, level ?? null, grantsSubclass ? 1 : 0];
        }),
      );
    }
    return prior ? "updated" : "inserted";
  }), mode !== "insert");
}

export async function import5eToolsPcCatalog(plan: PcCatalogImportPlan, options: ImportOptions) {
  const result = { inserted: 0, updated: 0, skipped: 0, failed: [] as Array<{ key: string; message: string }> };
  if (plan.invalid.length && !options.continueOnError) return result;

  for (const row of plan.rows) {
    try {
      const status = await writeRow(row, options);
      result[status] += 1;
    } catch (error) {
      result.failed.push({ key: row.key, message: error instanceof Error ? error.message : String(error) });
      if (!options.continueOnError) break;
    }
  }
  // Restrict reconciliation to pending imported references so skip mode and partial imports
  // leave authored content and resolved links alone.
  if (result.inserted > 0 || result.updated > 0 || result.skipped > 0) {
    await retryWrite(() => dnd5ePool.execute(
      `UPDATE dnd5e.pc_catalog_relations r
       JOIN dnd5e.pc_catalog_options t ON t.import_key = r.target_key AND t.kind = r.target_kind
       SET r.target_id = t.id
       WHERE r.target_id IS NULL AND r.target_key IS NOT NULL`,
    ));
  }
  return result;
}
