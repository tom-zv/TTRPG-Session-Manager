import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { RuleKind } from "shared/DTO/dnd5eLibrary/types.js";
import type { RuleRow } from "./convert/rules-converter.js";

// The only writer of dnd5e.rules_glossary: the app reads it and never changes it.

export type StoredRule = RuleRow & { importRevision: string };

/** The stored rules of these books, locked for update. */
export async function lockRules(connection: PoolConnection, sources: readonly string[]): Promise<StoredRule[]> {
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT kind, name, source, detail, page, body, import_revision
       FROM dnd5e.rules_glossary WHERE source IN (?) FOR UPDATE`, [sources],
  );
  return rows.map(row => ({
    kind: row.kind as RuleKind, name: row.name as string, source: row.source as string,
    detail: row.detail as string | null, page: row.page as number | null, body: row.body as string,
    importRevision: row.import_revision as string,
  }));
}

export async function deleteRule(connection: PoolConnection, { kind, name, source }: RuleRow): Promise<void> {
  await connection.execute("DELETE FROM dnd5e.rules_glossary WHERE kind = ? AND name = ? AND source = ?", [kind, name, source]);
}

export async function insertRule(connection: PoolConnection, rule: RuleRow, revision: string): Promise<void> {
  await connection.execute(
    `INSERT INTO dnd5e.rules_glossary (kind, name, source, detail, page, body, import_revision)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [rule.kind, rule.name, rule.source, rule.detail, rule.page, rule.body, revision],
  );
}

/** Marks the stored rules of these books as read from another commit. */
export async function setRulesRevision(connection: PoolConnection, sources: readonly string[], revision: string): Promise<void> {
  await connection.query("UPDATE dnd5e.rules_glossary SET import_revision = ? WHERE source IN (?)", [revision, sources]);
}
