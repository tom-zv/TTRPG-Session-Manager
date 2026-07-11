import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { PcCatalogPage } from "shared/DTO/pcCatalog/types.js";
import { dnd5ePool } from "src/db.js";
import { pcCatalogOptionVisibility, projectPcCatalogIdentity, type PcCatalogVisibility } from "src/services/pcCatalog/pcCatalogRepository.js";
import type { PcCatalogIncomingLink, PcCatalogListQuery, PcCatalogListRow, PcCatalogStoredOption, PcCatalogWriteRow } from "./types.js";

function listConditions(query: PcCatalogListQuery) {
  const conditions: string[] = [];
  const params: Array<string | number> = [];
  for (const field of ["kind", "source", "edition", "level"] as const) {
    const value = query[field];
    if (value === undefined) continue;
    conditions.push(`o.${field} = ?`);
    params.push(value);
  }
  if (query.family !== undefined) {
    conditions.push("JSON_CONTAINS(o.families, JSON_QUOTE(?))");
    params.push(query.family);
  }
  if (query.parentId !== undefined) {
    conditions.push(`EXISTS (
      SELECT 1 FROM dnd5e.pc_catalog_relations r
      JOIN visible_options p ON p.id = r.target_id AND p.kind = r.target_kind
      WHERE r.option_id = o.id AND r.relation = 'parent' AND p.id = ?
    )`);
    params.push(query.parentId);
  }
  if (query.q !== undefined) {
    // Unconditional text is stored separately. Search a guarded section only when every
    // resolved target is visible, matching the detail projection. LOCATE treats % and _ literally.
    // Keep the r.option_id = o.id correlation below: MySQL 8.0 does not count JSON_TABLE's outer
    // reference as a dependency, so without it the section table is built once for all rows.
    const needle = "CONVERT(? USING utf8mb4) COLLATE utf8mb4_0900_ai_ci";
    conditions.push(`(
      LOCATE(${needle}, o.name) > 0 OR LOCATE(${needle}, o.search_text) > 0 OR EXISTS (
        SELECT 1 FROM JSON_TABLE(
          JSON_MERGE_PRESERVE(o.content->'$.sections', COALESCE(o.content->'$.prerequisites', JSON_ARRAY())),
          '$[*]' COLUMNS (
            title VARCHAR(255) PATH '$.title',
            rules_text TEXT PATH '$.text',
            guards JSON PATH '$.requires'
          )
        ) AS section
        WHERE section.guards IS NOT NULL
          AND LOCATE(${needle}, CONCAT_WS(' ', section.title, section.rules_text)) > 0
          AND NOT EXISTS (
            SELECT 1 FROM dnd5e.pc_catalog_relations r
            LEFT JOIN visible_options target ON target.id = r.target_id AND target.kind = r.target_kind
            WHERE r.option_id = o.id AND r.target_id IS NOT NULL AND target.id IS NULL
              AND JSON_CONTAINS(section.guards, CAST(r.position AS JSON))
          )
      )
    )`);
    params.push(query.q, query.q, query.q);
  }
  return { sql: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "", params };
}

export async function listOptions(scope: PcCatalogVisibility, query: PcCatalogListQuery): Promise<PcCatalogPage> {
  const visibility = pcCatalogOptionVisibility("o", scope);
  const filters = listConditions(query);
  const { limit, offset } = query;
  // A single statement gives the page, total and parent summaries one read view, including empty pages.
  const [rows] = await dnd5ePool.query<PcCatalogListRow[]>(
    `WITH visible_options AS (
        SELECT o.id, o.kind, o.name, o.source, o.edition, o.level, o.families, o.search_text, o.content,
          o.import_key IS NOT NULL AS imported
        FROM dnd5e.pc_catalog_options o WHERE ${visibility.sql}
      ),
      matches AS (SELECT o.id, o.name FROM visible_options o ${filters.sql}),
      page_rows AS (SELECT id FROM matches ORDER BY name, id LIMIT ? OFFSET ?)
    SELECT totals.total, o.id, o.kind, o.name, o.source, o.import_key IS NOT NULL AS imported,
      o.edition, o.level, o.families, o.campaign_id, o.is_hidden,
      (SELECT JSON_OBJECT('id', p.id, 'kind', p.kind, 'name', p.name, 'source', p.source,
              'imported', p.imported, 'edition', p.edition, 'level', p.level, 'families', p.families)
       FROM dnd5e.pc_catalog_relations r
       JOIN visible_options p ON p.id = r.target_id AND p.kind = r.target_kind
       WHERE r.option_id = o.id AND r.relation = 'parent'
       ORDER BY r.position LIMIT 1) AS parent
    FROM (SELECT COUNT(*) AS total FROM matches) totals
    LEFT JOIN page_rows page ON TRUE
    LEFT JOIN dnd5e.pc_catalog_options o ON o.id = page.id
    ORDER BY o.name, o.id`,
    [...visibility.params, ...filters.params, limit, offset],
  );
  return {
    rows: rows.flatMap(({ id, parent, campaign_id, is_hidden, ...row }) => id === null ? [] : [{
      ...projectPcCatalogIdentity({ id, ...row }),
      parent: parent ? projectPcCatalogIdentity(parent) : undefined,
      placement: scope.includeHidden ? { campaignId: campaign_id, hidden: Boolean(is_hidden) } : undefined,
    }]),
    total: rows[0].total, limit, offset,
  };
}

export async function lockActiveCampaign(connection: PoolConnection, id: number): Promise<boolean> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    "SELECT id FROM core.campaigns WHERE id = ? AND archived_at IS NULL FOR SHARE", [id],
  );
  return rows.length > 0;
}

export async function lockOptions(
  connection: PoolConnection, scope: PcCatalogVisibility, ids: number[], mode: "UPDATE" | "SHARE",
): Promise<PcCatalogWriteRow[]> {
  if (ids.length === 0) return [];
  const visibility = pcCatalogOptionVisibility("o", scope);
  const [rows] = await connection.execute<PcCatalogWriteRow[]>(
    `SELECT o.id, o.campaign_id, o.kind, o.import_key IS NOT NULL AS imported
     FROM dnd5e.pc_catalog_options o WHERE o.id IN (${ids.map(() => "?").join(", ")}) AND ${visibility.sql}
     ORDER BY o.id FOR ${mode}`,
    [...ids, ...visibility.params],
  );
  return rows;
}

export async function lockParents(connection: PoolConnection, id: number): Promise<number[]> {
  const [rows] = await connection.execute<Array<RowDataPacket & { target_id: number }>>(
    `SELECT target_id FROM dnd5e.pc_catalog_relations
     WHERE option_id = ? AND relation = 'parent' AND target_id IS NOT NULL FOR SHARE`, [id],
  );
  return rows.map(row => row.target_id);
}

export async function lockIncomingLinks(connection: PoolConnection, id: number): Promise<PcCatalogIncomingLink[]> {
  const [rows] = await connection.execute<PcCatalogIncomingLink[]>(
    "SELECT option_id, relation FROM dnd5e.pc_catalog_relations WHERE target_id = ? FOR SHARE", [id],
  );
  return rows;
}

export async function saveOption(
  connection: PoolConnection, option: PcCatalogStoredOption, campaignId: number | null, existingId?: number,
): Promise<number> {
  const { content, links } = option;
  const searchText = [...content.sections, ...content.prerequisites ?? []]
    .filter(section => !section.requires?.length)
    .map(({ title, text }) => [title, text].filter(Boolean).join(" ")).join("\n");
  const values = [
    option.kind, option.name, option.source ?? "homebrew", option.edition ?? null, option.level ?? null,
    JSON.stringify(option.families ?? []), searchText, JSON.stringify(content),
  ];
  let id = existingId;
  if (id === undefined) {
    const [result] = await connection.execute<ResultSetHeader>(
      `INSERT INTO dnd5e.pc_catalog_options (kind, name, source, edition, level, families, search_text, content, campaign_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [...values, campaignId],
    );
    id = result.insertId;
  } else {
    await connection.execute(
      `UPDATE dnd5e.pc_catalog_options SET kind = ?, name = ?, source = ?, edition = ?, level = ?, families = ?,
        search_text = ?, content = ? WHERE id = ?`,
      [...values, id],
    );
    await connection.execute("DELETE FROM dnd5e.pc_catalog_relations WHERE option_id = ?", [id]);
  }
  if (links.length) {
    await connection.execute(
      `INSERT INTO dnd5e.pc_catalog_relations (option_id, position, relation, target_kind, target_id, level, grants_subclass)
       VALUES ${links.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ")}`,
      links.flatMap(({ relation, target, level, grantsSubclass }, position) =>
        [id, position, relation, target.kind, target.id, level ?? null, grantsSubclass ? 1 : 0]),
    );
  }
  return id;
}

export async function updateVisibility(connection: PoolConnection, id: number, hidden: boolean): Promise<void> {
  await connection.execute("UPDATE dnd5e.pc_catalog_options SET is_hidden = ? WHERE id = ?", [hidden, id]);
}
