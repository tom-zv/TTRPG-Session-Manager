import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { PcCatalogOptionIdentity, PcCatalogPage } from "shared/DTO/pcCatalog/types.js";
import type { RecordUsage } from "shared/domain/dnd5e/references.js";
import { dnd5ePool, type SqlExecutor } from "src/db.js";
import { booksOfEdition } from "src/imports/5etools/convert/pcChoicePools.js";
import {
  insertPcCatalogCampaigns, pcCatalogOptionVisibility, pcCatalogOriginSql, pcCatalogPlacementSql, pcDemonHunterSql, projectPcCatalogIdentity,
  projectPcCatalogPlacement, type PcCatalogOfficial, type PcCatalogVisibility,
} from "./pcCatalogOptionModel.js";
import { readRecordUsage } from "src/api/compendium/references/recordUsage.js";
import { readNamedRecord, type RecordName } from "src/api/compendium/references/renameReferences.js";
import type {
  PcCatalogIncomingLink, PcCatalogListQuery, PcCatalogListRow, PcCatalogTargetRow, PcCatalogWriteRow,
  PcEligibilityLinkRow, PcEligibilityRow,
} from "./types.js";

function visibleOptions(scope: PcCatalogVisibility) {
  const visibility = pcCatalogOptionVisibility("o", scope);
  return {
    sql: `WITH visible_options AS (
        SELECT o.id, o.kind, o.name, o.source, o.edition, o.level, o.families, o.search_text, o.content,
          ${pcCatalogOriginSql("o")} AS origin, ${pcDemonHunterSql("o")} AS demon_hunter
        FROM dnd5e.pc_catalog_options o WHERE ${visibility.sql}
      )`,
    params: visibility.params,
  };
}

const visibleParent = `(SELECT JSON_OBJECT('id', p.id, 'kind', p.kind, 'name', p.name, 'source', p.source,
              'origin', p.origin, 'demon_hunter', p.demon_hunter, 'edition', p.edition, 'level', p.level, 'families', p.families)
       FROM dnd5e.pc_catalog_relations r
       JOIN visible_options p ON p.id = r.target_id AND p.kind = r.target_kind
       WHERE r.option_id = o.id AND r.relation = 'parent'
       ORDER BY r.position LIMIT 1)`;

const visiblePositions = `(SELECT JSON_ARRAYAGG(r.position)
  FROM dnd5e.pc_catalog_relations r
  JOIN visible_options target ON target.id = r.target_id AND target.kind = r.target_kind
  WHERE r.option_id = o.id)`;

// stripInlineTags for text read inside a query: a tag becomes its display text, else its name. The
// display text of an option or a rule follows its kind. No "?" here, which query() would take for a placeholder.
const TRIMMED = " *([^{}|]*[^{}| ])";
const TAG_SQL = [
  ...["option", "rule"].flatMap(tag => [`[{]@${tag} [^{}|]*[|][^{}|]*[|][^{}|]*[|]${TRIMMED}[^{}]*[}]`, `[{]@${tag}${TRIMMED}[^{}]*[}]`]),
  `[{]@[a-z0-9_]+ [^{}|]*[|][^{}|]*[|]${TRIMMED}[^{}]*[}]`, `[{]@[a-z0-9_]+${TRIMMED}[^{}]*[}]`,
].join("|");
const plainTextSql = (text: string) => `REGEXP_REPLACE(${text}, '${TAG_SQL}', '$1$2$3$4$5$6')`;

function listConditions(query: PcCatalogListQuery, preview?: { ids?: number[] }) {
  const conditions: string[] = [];
  const params: Array<string | number> = [];
  if (preview?.ids) {
    conditions.push(`o.id IN (${preview.ids.map(() => "?").join(", ")})`);
    params.push(...preview.ids);
  }
  for (const field of ["kind", "source", "level", "origin"] as const) {
    const value = query[field];
    if (value === undefined) continue;
    conditions.push(`o.${field} = ?`);
    params.push(value);
  }
  if (query.edition !== undefined) {
    // The printed edition, as `editionOf` reads it: the stored one, else that of the book (TCE, EFA store none).
    // Neither says it for homebrew without an edition, which is listed under both.
    const others = booksOfEdition(query.edition === "2014" ? "2024" : "2014");
    conditions.push(`(o.edition = ? OR (o.edition IS NULL AND UPPER(o.source) NOT IN (${others.map(() => "?").join(", ")})))`);
    params.push(query.edition, ...others);
  }
  if (query.family !== undefined) {
    conditions.push("JSON_CONTAINS(o.families, JSON_QUOTE(?))");
    params.push(query.family);
  }
  if (query.parentId !== undefined) {
    // A class's subclass list also holds those of the classes that lend it theirs (World of Warcraft).
    // Keep the stored mention for old loans. Filter both custom children and new loans before counting.
    const direct = query.kind === "subclass" ? " AND (NOT p.demon_hunter OR o.demon_hunter)" : "";
    const lent = query.kind === "subclass" ? ` OR p.id IN (
        SELECT l.target_id FROM dnd5e.pc_catalog_relations l
        JOIN visible_options c ON c.id = l.option_id AND c.kind = 'class'
        WHERE l.option_id = ? AND l.relation = 'mention' AND l.grants_subclass = 1 AND l.target_kind = 'class'
          AND NOT c.demon_hunter
      )` : "";
    conditions.push(`EXISTS (
      SELECT 1 FROM dnd5e.pc_catalog_relations r
      JOIN visible_options p ON p.id = r.target_id AND p.kind = r.target_kind
      WHERE r.option_id = o.id AND r.relation = 'parent' AND (p.id = ?${direct}${lent})
    )`);
    params.push(query.parentId, ...lent ? [query.parentId] : []);
  }
  if (query.q !== undefined && query.match === "name") {
    conditions.push("LOCATE(CONVERT(? USING utf8mb4) COLLATE utf8mb4_0900_ai_ci, o.name) > 0");
    params.push(query.q);
  } else if (query.q !== undefined) {
    // Unconditional text is stored separately. Search a guarded section only when every
    // resolved target is visible, matching the detail projection. LOCATE treats % and _ literally.
    // Keep the r.option_id = o.id correlation below: MySQL 8.0 does not count JSON_TABLE's outer
    // reference as a dependency, so without it the section table is built once for all rows.
    // Preview reuses this guard, so a section guarded by a pending link is searchable there too.
    // Its rule decoder still treats that position as opaque (eligibilityCandidates).
    const guards = `NOT EXISTS (
            SELECT 1 FROM dnd5e.pc_catalog_relations r
            LEFT JOIN visible_options target ON target.id = r.target_id AND target.kind = r.target_kind
            WHERE r.option_id = o.id AND r.target_id IS NOT NULL AND target.id IS NULL
              AND JSON_CONTAINS(section.guards, CAST(r.position AS JSON))
          )`;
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
          AND LOCATE(${needle}, ${plainTextSql("CONCAT_WS(' ', section.title, section.rules_text)")}) > 0
          AND ${guards}
      )
    )`);
    params.push(query.q, query.q, query.q);
  }
  return { sql: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "", params };
}

/** Sorts a class's own subclasses before those another class lends it. Undefined for every other list. */
function lentLast({ kind, parentId }: PcCatalogListQuery) {
  if (kind !== "subclass" || parentId === undefined) return undefined;
  return { sql: `NOT EXISTS (
      SELECT 1 FROM dnd5e.pc_catalog_relations own
      WHERE own.option_id = o.id AND own.relation = 'parent' AND own.target_id = ?)`, params: [parentId] };
}

export async function listOptions(scope: PcCatalogVisibility, query: PcCatalogListQuery): Promise<PcCatalogPage> {
  const visibility = visibleOptions(scope);
  const filters = listConditions(query);
  const lent = lentLast(query);
  const { limit, offset } = query;
  // A single statement gives the page, total and parent summaries one read view, including empty pages.
  const [rows] = await dnd5ePool.query<PcCatalogListRow[]>(
    `${visibility.sql},
      matches AS (SELECT o.id, o.name, ${lent?.sql ?? "0"} AS lent FROM visible_options o ${filters.sql}),
      page_rows AS (SELECT id, lent FROM matches ORDER BY lent, name, id LIMIT ? OFFSET ?)
    SELECT totals.total, o.id, o.kind, o.name, o.source, ${pcCatalogOriginSql("o")} AS origin, ${pcDemonHunterSql("o")} AS demon_hunter,
      o.edition, o.level, o.families, ${pcCatalogPlacementSql("o")},
      ${visibleParent} AS parent
    FROM (SELECT COUNT(*) AS total FROM matches) totals
    LEFT JOIN page_rows page ON TRUE
    LEFT JOIN dnd5e.pc_catalog_options o ON o.id = page.id
    ORDER BY page.lent, o.name, o.id`,
    [...visibility.params, ...lent?.params ?? [], ...filters.params, limit, offset, scope.campaignId],
  );
  return {
    rows: rows.flatMap(({ id, parent, ...row }) => id === null ? [] : [{
      ...projectPcCatalogIdentity({ id, ...row }),
      parent: parent ? projectPcCatalogIdentity(parent) : undefined,
      placement: scope.includeHidden ? projectPcCatalogPlacement(row, scope.campaignId) : undefined,
    }]),
    total: rows[0].total, limit, offset,
  };
}

/** Use the caller's snapshot or write transaction. Even GM assignments use player scope. */
export async function readEligibilityLinks(executor: SqlExecutor, campaignId: number, ids: readonly number[]) {
  const found = new Map<number, PcEligibilityLinkRow>();
  if (!ids.length) return found;
  const visibility = pcCatalogOptionVisibility("o", { campaignId });
  const [rows] = await executor.execute<PcEligibilityLinkRow[]>(
    `SELECT o.id, o.kind, o.name, ${pcCatalogOriginSql("o")} AS origin, o.import_key, o.official->>'$.name' AS official_name, o.content->'$.choices' AS choices,
       o.content->'$.metadata.spellcasting' AS spellcasting,
       (SELECT r.target_id FROM dnd5e.pc_catalog_relations r
        WHERE r.option_id = o.id AND r.relation = 'parent' AND r.target_kind = 'class'
        ORDER BY r.position LIMIT 1) AS parent_id,
       (SELECT JSON_ARRAYAGG(r.target_id) FROM dnd5e.pc_catalog_relations r
        WHERE r.option_id = o.id AND r.relation = 'mention' AND r.grants_subclass = 1 AND r.target_kind = 'class') AS lender_ids
     FROM dnd5e.pc_catalog_options o
     WHERE o.id IN (${ids.map(() => "?").join(", ")}) AND ${visibility.sql}`,
    [...ids, ...visibility.params],
  );
  for (const row of rows) found.set(row.id, row);
  return found;
}

/** The classes whose subclasses this class also offers. IDs only, so a held class answers after the GM hid it. */
export async function readSubclassLenders(executor: SqlExecutor, classId: number): Promise<number[]> {
  const [rows] = await executor.execute<RowDataPacket[]>(
    `SELECT target_id AS id FROM dnd5e.pc_catalog_relations
     WHERE option_id = ? AND relation = 'mention' AND grants_subclass = 1 AND target_kind = 'class'`, [classId]);
  return rows.map(row => row.id as number);
}

/** Internal batches are independent of the requested result page. */
export async function* eligibilityCandidates(
  connection: PoolConnection, campaignId: number, query: PcCatalogListQuery, ids?: number[],
) {
  if (ids?.length === 0) return;
  const visibility = visibleOptions({ campaignId });
  const filters = listConditions(query, { ids });
  const lent = lentLast(query);
  const order = ids ? { sql: `FIELD(o.id, ${ids.map(() => "?").join(", ")})`, params: ids }
    : { sql: `${lent ? `${lent.sql}, ` : ""}o.name, o.id`, params: lent?.params ?? [] };
  const batch = 100;
  for (let start = 0; ; start += batch) {
    const [rows] = await connection.query<PcEligibilityRow[]>(
      `${visibility.sql}
       SELECT o.id, o.kind, o.name, o.source, o.origin, o.demon_hunter, o.edition, o.level, o.families,
         ${visibleParent} AS parent, o.content->'$.prerequisiteRules' AS rules,
         ${visiblePositions} AS positions, o.content->'$.metadata.repeatable' AS repeatable
       FROM visible_options o ${filters.sql} ORDER BY ${order.sql} LIMIT ? OFFSET ?`,
      [...visibility.params, ...filters.params, ...order.params, batch, start],
    );
    yield* rows;
    if (rows.length < batch) return;
  }
}

export async function lockActiveCampaign(connection: PoolConnection, id: number): Promise<boolean> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    "SELECT id FROM core.campaigns WHERE id = ? AND archived_at IS NULL FOR SHARE", [id],
  );
  return rows.length > 0;
}

/** Locks an option the scope can write: live and available there. */
export async function lockOption(connection: PoolConnection, scope: PcCatalogVisibility, id: number): Promise<PcCatalogWriteRow | undefined> {
  const visibility = pcCatalogOptionVisibility("o", { ...scope, includeHidden: true });
  const [rows] = await connection.execute<PcCatalogWriteRow[]>(
    `SELECT o.id, o.kind, o.revision, o.availability, o.is_hidden, o.locally_edited, o.official
     FROM dnd5e.pc_catalog_options o WHERE o.id = ? AND ${visibility.sql} FOR UPDATE`,
    [id, ...visibility.params],
  );
  return rows[0];
}

/**
 * Share-locks link targets, so none is deleted or changes kind while a link is written. `available`:
 * live, and in every one of the given campaigns (null: every campaign).
 */
export async function lockTargets(connection: PoolConnection, ids: number[], campaignIds: number[] | null): Promise<PcCatalogTargetRow[]> {
  if (ids.length === 0) return [];
  const listed = campaignIds?.length ? `OR (
    SELECT COUNT(*) FROM dnd5e.pc_catalog_campaigns c WHERE c.option_id = o.id AND c.campaign_id IN (${campaignIds.map(() => "?").join(", ")})
  ) = ${campaignIds.length}` : "";
  const [rows] = await connection.execute<PcCatalogTargetRow[]>(
    `SELECT o.id, o.kind, o.deleted_at IS NOT NULL AS deleted, o.deleted_at IS NULL AND (o.availability = 'all' ${listed}) AS available
     FROM dnd5e.pc_catalog_options o WHERE o.id IN (${ids.map(() => "?").join(", ")}) ORDER BY o.id FOR SHARE`,
    [...campaignIds ?? [], ...ids],
  );
  return rows;
}

/** Locks the live options below `id` through parent links, level by level. */
export async function lockDescendants(connection: PoolConnection, id: number): Promise<number[]> {
  const found = new Set<number>([id]);
  for (let parents = [id]; parents.length > 0;) {
    const [rows] = await connection.execute<Array<RowDataPacket & { id: number }>>(
      `SELECT o.id FROM dnd5e.pc_catalog_relations r JOIN dnd5e.pc_catalog_options o ON o.id = r.option_id
       WHERE r.relation = 'parent' AND r.target_id IN (${parents.map(() => "?").join(", ")}) AND o.deleted_at IS NULL FOR UPDATE`,
      parents,
    );
    parents = [...new Set(rows.map(row => row.id))].filter(child => !found.has(child));
    for (const child of parents) found.add(child);
  }
  found.delete(id);
  return [...found];
}

export async function softDeleteOptions(connection: PoolConnection, ids: number[]): Promise<void> {
  await connection.execute(
    `UPDATE dnd5e.pc_catalog_options SET deleted_at = CURRENT_TIMESTAMP WHERE id IN (${ids.map(() => "?").join(", ")})`, ids,
  );
}

/** Undefined: no such option in scope. Null: the option has no official version. */
export async function fetchOfficial(scope: PcCatalogVisibility, id: number): Promise<PcCatalogOfficial | null | undefined> {
  const visibility = pcCatalogOptionVisibility("o", scope);
  const [rows] = await dnd5ePool.execute<Array<RowDataPacket & { official: PcCatalogOfficial | null }>>(
    `SELECT o.official FROM dnd5e.pc_catalog_options o WHERE o.id = ? AND ${visibility.sql}`, [id, ...visibility.params],
  );
  return rows[0]?.official;
}

export async function lockParents(connection: PoolConnection, id: number): Promise<number[]> {
  const [rows] = await connection.execute<Array<RowDataPacket & { target_id: number }>>(
    `SELECT target_id FROM dnd5e.pc_catalog_relations
     WHERE option_id = ? AND relation = 'parent' AND target_id IS NOT NULL FOR SHARE`, [id],
  );
  return rows.map(row => row.target_id);
}

/** Whether `ancestorId` is `id` or above it through parent links. */
export async function isAtOrBelow(connection: PoolConnection, id: number, ancestorId: number): Promise<boolean> {
  const visited = new Set<number>();
  const pending = [id];
  for (const current of pending) {
    if (current === ancestorId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    pending.push(...await lockParents(connection, current));
  }
  return false;
}

/**
 * Links to this option from options that are not deleted. The subquery does not lock, so it looks
 * for deleted owners: an owner too new for this transaction's snapshot still counts.
 */
export async function lockIncomingLinks(connection: PoolConnection, id: number): Promise<PcCatalogIncomingLink[]> {
  const [rows] = await connection.execute<PcCatalogIncomingLink[]>(
    `SELECT r.option_id, r.relation FROM dnd5e.pc_catalog_relations r
     WHERE r.target_id = ? AND NOT EXISTS (
       SELECT 1 FROM dnd5e.pc_catalog_options o WHERE o.id = r.option_id AND o.deleted_at IS NOT NULL
     ) FOR SHARE`, [id],
  );
  return rows;
}

/** An option's campaign rows (overrides or its list), locked for a write. */
export async function lockOptionCampaigns(connection: PoolConnection, id: number): Promise<Map<number, boolean>> {
  const [rows] = await connection.execute<Array<RowDataPacket & { campaign_id: number; is_hidden: number }>>(
    "SELECT campaign_id, is_hidden FROM dnd5e.pc_catalog_campaigns WHERE option_id = ? ORDER BY campaign_id FOR UPDATE", [id],
  );
  return new Map(rows.map(row => [row.campaign_id, Boolean(row.is_hidden)]));
}

export async function replaceOptionCampaigns(
  connection: PoolConnection, id: number, availability: "all" | "listed", rows: Array<{ campaignId: number; hidden: boolean }>,
): Promise<void> {
  await connection.execute("UPDATE dnd5e.pc_catalog_options SET availability = ? WHERE id = ?", [availability, id]);
  await connection.execute("DELETE FROM dnd5e.pc_catalog_campaigns WHERE option_id = ?", [id]);
  await insertPcCatalogCampaigns(connection, id, rows);
}

/** The library default. */
export async function setLibraryHidden(connection: PoolConnection, id: number, hidden: boolean): Promise<void> {
  await connection.execute("UPDATE dnd5e.pc_catalog_options SET is_hidden = ? WHERE id = ?", [hidden, id]);
}

/** The flag in one campaign: an 'all' option's override (null removes it), a listed option's own. */
export async function setCampaignHidden(connection: PoolConnection, id: number, campaignId: number, hidden: boolean | null): Promise<void> {
  if (hidden === null) {
    await connection.execute("DELETE FROM dnd5e.pc_catalog_campaigns WHERE option_id = ? AND campaign_id = ?", [id, campaignId]);
    return;
  }
  await connection.execute(
    `INSERT INTO dnd5e.pc_catalog_campaigns (option_id, campaign_id, is_hidden) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE is_hidden = VALUES(is_hidden)`,
    [id, campaignId, hidden],
  );
}

// ─── References ──────────────────────────────────────────────────────────────

/**
 * The options available in the campaign with one of the names, each with whether the scope may see it.
 * The column ignores accents too, so the caller compares again.
 */
export async function fetchOptionsByName(
  scope: PcCatalogVisibility, names: string[],
): Promise<Array<{ option: PcCatalogOptionIdentity; visible: boolean }>> {
  if (names.length === 0) return [];
  const available = pcCatalogOptionVisibility("o", { ...scope, includeHidden: true });
  const visible = pcCatalogOptionVisibility("o", scope);
  const [rows] = await dnd5ePool.query<Array<PcCatalogListRow & { visible: number }>>(
    `SELECT o.id, o.kind, o.name, o.source, ${pcCatalogOriginSql("o")} AS origin, ${pcDemonHunterSql("o")} AS demon_hunter,
       o.edition, o.level, o.families, (${visible.sql}) AS visible
     FROM dnd5e.pc_catalog_options o WHERE o.name IN (?) AND ${available.sql} ORDER BY o.id`,
    [...visible.params, names, ...available.params],
  );
  return rows.flatMap(({ id, visible: seen, ...row }) => id === null ? [] : [{ option: projectPcCatalogIdentity({ id, ...row }), visible: seen === 1 }]);
}

/** The option's name now and in its official version (null for homebrew), without locking it. */
export async function readOptionNames(
  connection: PoolConnection, id: number,
): Promise<{ current: RecordName; official: RecordName | null } | null> {
  const [rows] = await connection.execute<Array<RowDataPacket & RecordName & { official: PcCatalogOfficial | null }>>(
    "SELECT kind, name, source, official FROM dnd5e.pc_catalog_options WHERE id = ?", [id],
  );
  if (!rows[0]) return null;
  const { official, ...current } = rows[0];
  return { current, official };
}

const holdsCatalogId = (value: unknown, id: number): boolean => typeof value === "object" && value !== null
  && ("catalogId" in value && value.catalogId === id || Object.values(value).some(entry => holdsCatalogId(entry, id)));

/**
 * What uses an option: the characters that have it, the options that link to it and every text that
 * links to it. The options that belong to it (its features, subclasses, lineages) are not uses.
 */
export async function fetchOptionUsage(
  connection: PoolConnection, scope: PcCatalogVisibility, { id, name, source, kind }: PcCatalogOptionIdentity,
): Promise<RecordUsage> {
  const [sheets] = await connection.query<Array<RowDataPacket & { id: number; build: unknown }>>(
    "SELECT entity_id AS id, build FROM dnd5e.pc_sheets WHERE build IS NOT NULL",
  );
  const [links] = await connection.execute<Array<RowDataPacket & { id: number }>>(
    "SELECT DISTINCT option_id AS id FROM dnd5e.pc_catalog_relations WHERE target_id = ? AND relation <> 'parent'", [id],
  );
  const record = await readNamedRecord(connection, "option", id, { name, source, kind });
  return readRecordUsage(connection, scope.campaignId, record, { family: "options", id }, {
    entities: sheets.filter(({ build }) => holdsCatalogId(build, id)).map(sheet => sheet.id),
    options: links.map(link => link.id),
  });
}
