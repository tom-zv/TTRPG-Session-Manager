import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { RecordUsage } from "shared/domain/dnd5e/references.js";
import { ENTITY_SCOPE_JOIN, entityVisibleTo } from "src/api/compendium/entities/entityScope.js";
import { pcCatalogOptionVisibility } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { findCandidates, mentions, type ReferencingIds, type RenamedRecord } from "./renameReferences.js";

const jsonStrings = (value: unknown): string[] => typeof value === "string" ? [value]
  : typeof value === "object" && value !== null ? Object.values(value).flatMap(jsonStrings) : [];

/** Each family's texts (plain or JSON), read for the candidates only. */
const TEXTS: Record<keyof ReferencingIds, string[]> = {
  entities: [
    "SELECT entity_id AS id, description AS text FROM dnd5e.entity_traits WHERE entity_id IN (?)",
    "SELECT entity_id AS id, description AS text FROM dnd5e.entity_actions WHERE entity_id IN (?)",
    `SELECT sc.entity_id AS id, d.description AS text FROM dnd5e.entity_spellcasting_descriptions d
     JOIN dnd5e.entity_spellcasting sc ON sc.id = d.spellcasting_id WHERE sc.entity_id IN (?)`,
    "SELECT id, legendary_header AS text FROM dnd5e.entities WHERE id IN (?)",
  ],
  items: ["SELECT id, details->'$.description' AS text FROM dnd5e.items WHERE id IN (?)"],
  options: ["SELECT id, content AS text FROM dnd5e.pc_catalog_options WHERE id IN (?)"],
  spells: ["SELECT id, JSON_ARRAY(description, higher_levels, casting_trigger) AS text FROM dnd5e.spells WHERE id IN (?)"],
};

/** The live records whose text has a tag that means the record. */
async function findMentions(connection: PoolConnection, record: RenamedRecord): Promise<ReferencingIds> {
  const ids = await findCandidates(connection, record);
  for (const family of ["entities", "items", "options", "spells"] as const) {
    if (ids[family].size === 0) continue;
    const mentioning = new Set<number>();
    for (const sql of TEXTS[family]) {
      const [rows] = await connection.query<Array<RowDataPacket & { id: number; text: unknown }>>(sql, [[...ids[family]]]);
      for (const row of rows) if (jsonStrings(row.text).some(text => mentions(text, record))) mentioning.add(row.id);
    }
    ids[family] = mentioning;
  }
  return ids;
}

/**
 * The records that mention `record` in their text, and those in `structured` (which hold a link to
 * it), as a GM finds them in the campaign. The record itself, `self`, is left out.
 */
export async function readRecordUsage(
  connection: PoolConnection, campaignId: number | null, record: RenamedRecord,
  self: { family: keyof ReferencingIds; id: number }, structured: Partial<Record<keyof ReferencingIds, number[]>>,
): Promise<RecordUsage> {
  const found = await findMentions(connection, record);
  const idsOf = (family: keyof ReferencingIds) => {
    const ids = new Set([...found[family], ...structured[family] ?? []]);
    if (family === self.family) ids.delete(self.id);
    return ids.size > 0 ? [...ids] : [0];
  };
  const inCampaign = (alias: string, table: string, column: string) =>
    `${alias}.deleted_at IS NULL AND (${alias}.availability = 'all' OR EXISTS (SELECT 1 FROM ${table} u WHERE u.${column} = ${alias}.id AND u.campaign_id = ?))`;

  const [entities] = await connection.query<Array<RowDataPacket & { id: number; name: string; role: string }>>(
    `SELECT c.id, c.name, e.role FROM core.entities c JOIN dnd5e.entities e ON e.id = c.id AND e.deleted_at IS NULL ${ENTITY_SCOPE_JOIN}
     WHERE c.id IN (?) AND ${entityVisibleTo({ isGm: true, campaignId })} ORDER BY c.name, c.id`,
    [campaignId, idsOf("entities")],
  );
  const [items] = await connection.query<RowDataPacket[]>(
    `SELECT i.id, i.name, i.source FROM dnd5e.items i LEFT JOIN dnd5e.items f ON f.id = i.family_id
     WHERE i.id IN (?) AND f.deleted_at IS NULL AND ${inCampaign("i", "dnd5e.item_campaigns", "item_id")} ORDER BY i.name, i.id`,
    [idsOf("items"), campaignId],
  );
  const [spells] = await connection.query<RowDataPacket[]>(
    `SELECT s.id, s.name, s.source FROM dnd5e.spells s
     WHERE s.id IN (?) AND ${inCampaign("s", "dnd5e.spell_campaigns", "spell_id")} ORDER BY s.name, s.id`,
    [idsOf("spells"), campaignId],
  );
  const visible = pcCatalogOptionVisibility("o", { campaignId, includeHidden: true });
  const [options] = await connection.query<RowDataPacket[]>(
    `SELECT o.id, o.kind, o.name, o.source FROM dnd5e.pc_catalog_options o WHERE o.id IN (?) AND ${visible.sql} ORDER BY o.name, o.id`,
    [idsOf("options"), ...visible.params],
  );
  const named = (rows: typeof entities) => rows.map(({ id, name }) => ({ id, name }));
  return {
    entities: named(entities.filter(entity => entity.role !== "pc")),
    items: items as RecordUsage["items"],
    spells: spells as RecordUsage["spells"],
    options: options as RecordUsage["options"],
    characters: named(entities.filter(entity => entity.role === "pc")),
  };
}
