import mysql, { type RowDataPacket } from "mysql2/promise";
import type { Dnd5eSource, RuleDefinition, RuleRef, VocabularyKind, VocabularyTerm } from "shared/DTO/dnd5eLibrary/types.js";
import { dnd5ePool, type SqlExecutor } from "src/db.js";

interface SourceRow extends RowDataPacket, Omit<Dnd5eSource, "createdAt" | "recordCount"> {
  created_at: Date;
  record_count?: number | string;
}

interface RuleRow extends RowDataPacket {
  kind: RuleDefinition["kind"];
  name: string;
  source: string;
  detail: string | null;
  page: number | null;
  body: string;
  edition: Dnd5eSource["edition"];
}

interface TermRow extends RowDataPacket, Omit<VocabularyTerm, "builtIn"> {
  built_in: number;
}

function sourceDto(row: SourceRow): Dnd5eSource {
  const { code, name, kind, edition, created_at, record_count } = row;
  return {
    code, name, kind, edition, createdAt: created_at.toISOString(),
    ...(record_count === undefined ? {} : { recordCount: Number(record_count) }),
  };
}

function termDto(row: TermRow): VocabularyTerm {
  const { kind, code, label, built_in, position } = row;
  return { kind, code, label, builtIn: Boolean(built_in), position };
}

const sourceColumns = "code, name, kind, edition, created_at";
const termColumns = "kind, code, label, built_in, position";

export async function listSources(): Promise<Dnd5eSource[]> {
  // Live records only, like the usage check that guards a delete.
  const [rows] = await dnd5ePool.execute<SourceRow[]>(
    `SELECT s.code, s.name, s.kind, s.edition, s.created_at, COALESCE(used.total, 0) AS record_count
     FROM dnd5e.sources s
     LEFT JOIN (
       SELECT source, COUNT(*) AS total FROM (
         SELECT source FROM dnd5e.entities WHERE deleted_at IS NULL
         UNION ALL SELECT source FROM dnd5e.spells WHERE deleted_at IS NULL
         UNION ALL SELECT source FROM dnd5e.items WHERE deleted_at IS NULL
         UNION ALL SELECT source FROM dnd5e.pc_catalog_options WHERE deleted_at IS NULL
       ) records GROUP BY source
     ) used ON used.source COLLATE utf8mb4_0900_as_ci = s.code
     ORDER BY s.name, s.code`,
  );
  return rows.map(sourceDto);
}

export async function listTerms(): Promise<VocabularyTerm[]> {
  const [rows] = await dnd5ePool.execute<TermRow[]>(
    `SELECT ${termColumns} FROM dnd5e.vocabulary_terms ORDER BY kind, built_in DESC, position, code`,
  );
  return rows.map(termDto);
}

export async function findSource(executor: SqlExecutor, code: string, lock = false): Promise<Dnd5eSource | null> {
  const [rows] = await executor.execute<SourceRow[]>(
    `SELECT ${sourceColumns} FROM dnd5e.sources WHERE code = ?${lock ? " FOR UPDATE" : ""}`, [code],
  );
  return rows[0] ? sourceDto(rows[0]) : null;
}

export async function findTerm(
  executor: SqlExecutor, kind: VocabularyKind, code: string, lock = false,
): Promise<VocabularyTerm | null> {
  const [rows] = await executor.execute<TermRow[]>(
    `SELECT ${termColumns} FROM dnd5e.vocabulary_terms WHERE kind = ? AND code = ?${lock ? " FOR UPDATE" : ""}`,
    [kind, code],
  );
  return rows[0] ? termDto(rows[0]) : null;
}

export async function insertSource(
  executor: SqlExecutor, code: string, name: string, edition: Dnd5eSource["edition"],
): Promise<void> {
  await executor.execute(
    "INSERT INTO dnd5e.sources (code, name, kind, edition) VALUES (?, ?, 'homebrew', ?)", [code, name, edition],
  );
}

export async function insertSourceIfMissing(executor: SqlExecutor, code: string): Promise<void> {
  await executor.execute(
    `INSERT INTO dnd5e.sources (code, name, kind) VALUES (?, ?, 'homebrew')
     ON DUPLICATE KEY UPDATE code = code`, [code, code],
  );
}

export async function upsertOfficialSource(
  executor: SqlExecutor, code: string, name = code, edition: Dnd5eSource["edition"] = null,
): Promise<void> {
  await executor.execute(
    `INSERT INTO dnd5e.sources (code, name, kind, edition) VALUES (?, ?, 'official', ?)
     ON DUPLICATE KEY UPDATE kind = 'official'`,
    [code, name, edition],
  );
}

export async function insertTerm(
  executor: SqlExecutor, term: Pick<VocabularyTerm, "kind" | "code" | "label" | "position">,
): Promise<void> {
  await executor.execute(
    "INSERT INTO dnd5e.vocabulary_terms (kind, code, label, position) VALUES (?, ?, ?, ?)",
    [term.kind, term.code, term.label, term.position],
  );
}

export async function updateSource(executor: SqlExecutor, oldCode: string, source: Dnd5eSource): Promise<void> {
  await executor.execute(
    "UPDATE dnd5e.sources SET code = ?, name = ?, edition = ? WHERE code = ?",
    [source.code, source.name, source.edition, oldCode],
  );
}

export async function updateTerm(executor: SqlExecutor, oldCode: string, term: VocabularyTerm): Promise<void> {
  await executor.execute(
    "UPDATE dnd5e.vocabulary_terms SET code = ?, label = ?, position = ? WHERE kind = ? AND code = ?",
    [term.code, term.label, term.position, term.kind, oldCode],
  );
}

export async function deleteSource(executor: SqlExecutor, code: string): Promise<void> {
  await executor.execute("DELETE FROM dnd5e.sources WHERE code = ?", [code]);
}

export async function deleteTerm(executor: SqlExecutor, kind: VocabularyKind, code: string): Promise<void> {
  await executor.execute("DELETE FROM dnd5e.vocabulary_terms WHERE kind = ? AND code = ?", [kind, code]);
}

/**
 * Where a code is stored: a plain column, or a value inside a JSON column at `path`. `list` paths
 * name an array of codes (`$.properties`), counted entry by entry.
 */
export type UsageColumn = readonly [table: string, column: string] | UsageJson;
interface UsageJson {
  table: string;
  column: string;
  /** A constant JSON path such as `$.damage.type`; for a list, the array's path without `[*]`. */
  path: string;
  list?: true;
  /** The code's constant path inside a list entry that is an object. */
  entry?: string;
}

const MATCH = "COLLATE utf8mb4_0900_as_ci = ?";

const SOFT_DELETED_TABLES = new Set(["dnd5e.entities", "dnd5e.spells", "dnd5e.items", "dnd5e.pc_catalog_options"]);
const ENTITY_CHILD_TABLES = new Set([
  "dnd5e.entity_resistances", "dnd5e.entity_immunities", "dnd5e.entity_vulnerabilities", "dnd5e.entity_condition_immunities",
]);

/** A condition that keeps a soft-deleted record (or a child of one) out of the count; `alias` prefixes its columns. */
function liveOnly(table: string, alias = ""): string {
  if (SOFT_DELETED_TABLES.has(table)) return ` AND ${alias}deleted_at IS NULL`;
  if (ENTITY_CHILD_TABLES.has(table)) {
    return ` AND ${alias}entity_id IN (SELECT id FROM dnd5e.entities WHERE deleted_at IS NULL)`;
  }
  return "";
}

function usageCount(usage: UsageColumn): string {
  if (Array.isArray(usage)) {
    const [table, column] = usage as readonly [string, string];
    return `(SELECT COUNT(*) FROM ${mysql.escapeId(table)} WHERE ${mysql.escapeId(column)} ${MATCH}${liveOnly(table)})`;
  }
  const { table, column, path, list, entry = "$" } = usage as UsageJson;
  if (list) {
    return `(SELECT COUNT(*) FROM ${mysql.escapeId(table)} t,
      JSON_TABLE(t.${mysql.escapeId(column)}, ${mysql.escape(`${path}[*]`)} COLUMNS (entry VARCHAR(255) PATH ${mysql.escape(entry)})) jt
      WHERE jt.entry ${MATCH}${liveOnly(table, "t.")})`;
  }
  return `(SELECT COUNT(*) FROM ${mysql.escapeId(table)}
    WHERE JSON_UNQUOTE(JSON_EXTRACT(${mysql.escapeId(column)}, ${mysql.escape(path)})) ${MATCH}${liveOnly(table)})`;
}

export async function countUsage(executor: SqlExecutor, code: string, columns: readonly UsageColumn[]): Promise<number> {
  if (columns.length === 0) return 0;
  const [rows] = await executor.execute<(RowDataPacket & { count: number })[]>(
    `SELECT ${columns.map(usageCount).join(" + ")} AS count`, columns.map(() => code),
  );
  return Number(rows[0].count);
}

/** Every printing of the named rules, with the edition of its book. */
export async function findRules(refs: readonly RuleRef[]): Promise<Array<{ rule: RuleDefinition; edition: Dnd5eSource["edition"] }>> {
  if (refs.length === 0) return [];
  const [rows] = await dnd5ePool.query<RuleRow[]>(
    `SELECT g.kind, g.name, g.source, g.detail, g.page, g.body, s.edition
     FROM dnd5e.rules_glossary g LEFT JOIN dnd5e.sources s ON s.code = g.source
     WHERE (g.kind, g.name) IN (?)`,
    [refs.map(ref => [ref.kind, ref.name])],
  );
  return rows.map(({ kind, name, source, detail, page, body, edition }) => ({
    rule: { kind, name, source, ...(detail === null ? {} : { detail }), ...(page === null ? {} : { page }), body }, edition,
  }));
}
