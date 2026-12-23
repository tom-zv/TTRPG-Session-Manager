import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { RecordUsage } from "shared/domain/dnd5e/references.js";
import { ENTITY_SCOPE_JOIN, entityVisibleTo } from "src/api/compendium/entities/entityScopeModel.js";
import { pcCatalogOptionVisibility } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import type { ReferencingIds } from "./renameReferences.js";

/** Each family's texts (plain or JSON), read for the candidates only. */
const TEXTS: Record<keyof ReferencingIds, string[]> = {
  entities: [
    "SELECT entity_id AS id, description AS text FROM dnd5e.entity_traits WHERE entity_id IN (?)",
    "SELECT entity_id AS id, description AS text FROM dnd5e.entity_actions WHERE entity_id IN (?)",
    `SELECT sc.entity_id AS id, d.description AS text FROM dnd5e.entity_spellcasting_descriptions d
     JOIN dnd5e.entity_spellcasting sc ON sc.id = d.spellcasting_id WHERE sc.entity_id IN (?)`,
    "SELECT id, JSON_ARRAY(legendary_header, printed_details) AS text FROM dnd5e.entities WHERE id IN (?)",
  ],
  items: ["SELECT id, details->'$.description' AS text FROM dnd5e.items WHERE id IN (?)"],
  options: ["SELECT id, content AS text FROM dnd5e.pc_catalog_options WHERE id IN (?)"],
  spells: ["SELECT id, JSON_ARRAY(description, higher_levels, casting_trigger) AS text FROM dnd5e.spells WHERE id IN (?)"],
};

/** The texts of the family's records, a row per text, read one statement after another. */
export async function readFamilyTexts(
  connection: PoolConnection, family: keyof ReferencingIds, ids: number[],
): Promise<Array<{ id: number; text: unknown }>> {
  const texts: Array<{ id: number; text: unknown }> = [];
  for (const sql of TEXTS[family]) {
    const [rows] = await connection.query<Array<RowDataPacket & { id: number; text: unknown }>>(sql, [ids]);
    texts.push(...rows);
  }
  return texts;
}

const inCampaign = (alias: string, table: string, column: string) =>
  `${alias}.deleted_at IS NULL AND (${alias}.availability = 'all' OR EXISTS (SELECT 1 FROM ${table} u WHERE u.${column} = ${alias}.id AND u.campaign_id = ?))`;

/** The live entities among `ids` a GM finds in the campaign, by name. */
export async function readReferringEntities(
  connection: PoolConnection, campaignId: number | null, ids: number[],
): Promise<Array<{ id: number; name: string; role: string }>> {
  const [entities] = await connection.query<Array<RowDataPacket & { id: number; name: string; role: string }>>(
    `SELECT c.id, c.name, e.role FROM core.entities c JOIN dnd5e.entities e ON e.id = c.id AND e.deleted_at IS NULL ${ENTITY_SCOPE_JOIN}
     WHERE c.id IN (?) AND ${entityVisibleTo({ isGm: true, campaignId })} ORDER BY c.name, c.id`,
    [campaignId, ids],
  );
  return entities;
}

/** The live items among `ids` a GM finds in the campaign, by name. */
export async function readReferringItems(
  connection: PoolConnection, campaignId: number | null, ids: number[],
): Promise<RecordUsage["items"]> {
  const [items] = await connection.query<RowDataPacket[]>(
    `SELECT i.id, i.name, i.source FROM dnd5e.items i LEFT JOIN dnd5e.items f ON f.id = i.family_id
     WHERE i.id IN (?) AND f.deleted_at IS NULL AND ${inCampaign("i", "dnd5e.item_campaigns", "item_id")} ORDER BY i.name, i.id`,
    [ids, campaignId],
  );
  return items as RecordUsage["items"];
}

/** The live spells among `ids` a GM finds in the campaign, by name. */
export async function readReferringSpells(
  connection: PoolConnection, campaignId: number | null, ids: number[],
): Promise<RecordUsage["spells"]> {
  const [spells] = await connection.query<RowDataPacket[]>(
    `SELECT s.id, s.name, s.source FROM dnd5e.spells s
     WHERE s.id IN (?) AND ${inCampaign("s", "dnd5e.spell_campaigns", "spell_id")} ORDER BY s.name, s.id`,
    [ids, campaignId],
  );
  return spells as RecordUsage["spells"];
}

/** The live options among `ids` a GM finds in the campaign, by name. */
export async function readReferringOptions(
  connection: PoolConnection, campaignId: number | null, ids: number[],
): Promise<RecordUsage["options"]> {
  const visible = pcCatalogOptionVisibility("o", { campaignId, includeHidden: true });
  const [options] = await connection.query<RowDataPacket[]>(
    `SELECT o.id, o.kind, o.name, o.source FROM dnd5e.pc_catalog_options o WHERE o.id IN (?) AND ${visible.sql} ORDER BY o.name, o.id`,
    [ids, ...visible.params],
  );
  return options as RecordUsage["options"];
}
