import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import {
  ITEM_ID_MAX,
  itemAliasKey,
  itemUid,
  type ItemCategory,
  type ItemDetails,
  type ItemKind,
  type ItemOrigin,
  type ItemRarity,
  type ItemRelation,
  type StoredItemDetails,
} from "shared/domain/dnd5e/item.js";
import { isTextSuggestion, type PcCatalogEquipmentSuggestion } from "shared/DTO/pcCatalog/types.js";
import type { RecordUsage } from "shared/domain/dnd5e/references.js";
import { readRecordUsage } from "src/api/compendium/references/recordUsage.js";
import { means, readNamedRecord, type RecordName } from "src/api/compendium/references/renameReferences.js";
import type { SqlExecutor } from "src/db.js";
import { HAS_INVENTORY_SQL } from "../entities/dnd5e/dnd5eEntityModel.js";
import type { ItemDB, ItemLockDB, ItemOfficial, ItemSummaryDB, ItemViewer, ItemWriteDB } from "./types.js";

type SqlValue = string | number | boolean | null | Array<string | number>;

// ─── Visibility ───────────────────────────────────────────────────────────────
// Every read below filters with these fragments. They hold no input: the one value, the campaign
// the read is in (or NULL for a GM's library read), is bound once as the derived row `cs`, which
// every fragment refers to. Its value always comes first in a query's values.
//
// In a campaign, an item is available when it is in every campaign ('all') or listed for that
// campaign (an item_campaigns row, iv). Its visibility there is that row's flag: an override for an
// 'all' item, its own flag for a listed one; without a row, an 'all' item's library default.
// A specific also takes its family's (families are always 'all'). A GM's library read (cs.id NULL)
// sees the 'all' items with their defaults.
// Nobody sees a deleted item, or a specific whose family is deleted. Players also never see a
// hidden item, or a specific whose family is hidden.

const SCOPE = "CROSS JOIN (SELECT CAST(? AS SIGNED) AS id) cs";
const scopeValue = (viewer: ItemViewer): SqlValue => viewer.campaignId;

// After `i` and `cs`: the family and the campaign's rows for the item and for its family.
const ITEM_JOINS = `LEFT JOIN dnd5e.items f ON f.id = i.family_id
  LEFT JOIN dnd5e.item_campaigns iv ON iv.item_id = i.id AND iv.campaign_id = cs.id
  LEFT JOIN dnd5e.item_campaigns fv ON fv.item_id = f.id AND fv.campaign_id = cs.id`;

const ITEM_HIDDEN = "COALESCE(iv.is_hidden, i.is_hidden)";
const FAMILY_HIDDEN = "COALESCE(fv.is_hidden, f.is_hidden, 0)";

function visibleTo(viewer: ItemViewer): string {
  const available = `i.deleted_at IS NULL AND (i.family_id IS NULL OR f.deleted_at IS NULL)
    AND (i.availability = 'all' OR iv.item_id IS NOT NULL)`;
  return viewer.isGm ? available : `${available} AND ${ITEM_HIDDEN} = 0 AND ${FAMILY_HIDDEN} = 0`;
}

// A base item never has a family (the service enforces it), so its own campaigns and visibility
// decide. Where the base is not available, the item reads as having none. Needs `b` and `cs`.
export function baseVisibleTo(viewer: Pick<ItemViewer, "isGm">): string {
  const row = "SELECT bv.is_hidden FROM dnd5e.item_campaigns bv WHERE bv.item_id = b.id AND bv.campaign_id = cs.id";
  const available = `b.deleted_at IS NULL AND (b.availability = 'all' OR EXISTS (${row}))`;
  return viewer.isGm ? available : `${available} AND COALESCE((${row}), b.is_hidden) = 0`;
}

// A listed item's campaigns, for GM state; NULL for an 'all' item.
const CAMPAIGN_IDS = `IF(i.availability = 'listed', (SELECT GROUP_CONCAT(c.campaign_id ORDER BY c.campaign_id)
  FROM dnd5e.item_campaigns c WHERE c.item_id = i.id), NULL)`;

const SUMMARY_COLUMNS = `i.id, i.kind, i.import_key, i.name, i.source, i.category, i.rarity, i.requires_attunement,
  i.attunement_note, i.value_cp, i.weight_lb, i.locally_edited, ${ITEM_HIDDEN} AS is_hidden, i.is_hidden AS library_hidden,
  (i.availability = 'all' AND iv.is_hidden IS NOT NULL) AS overridden, ${CAMPAIGN_IDS} AS campaign_ids,
  i.family_id, f.name AS family_name,
  f.source AS family_source, ${FAMILY_HIDDEN} AS family_hidden, i.base_item_id, b.name AS base_name, b.source AS base_source`;

const fromItems = (viewer: ItemViewer) => `FROM dnd5e.items i ${SCOPE}
  ${ITEM_JOINS}
  LEFT JOIN dnd5e.items b ON b.id = i.base_item_id AND ${baseVisibleTo(viewer)}`;

// For counts, which need no base item.
const COUNT_FROM = `FROM dnd5e.items i ${SCOPE} ${ITEM_JOINS}`;

const ORDER_COLUMNS = "i.name, i.source, i.id";
const ORDER = `ORDER BY ${ORDER_COLUMNS}`;

// mysql2 returns DECIMAL columns as strings.
const decimal = (value: unknown) => (value === null || value === undefined ? null : Number(value));

const mapSummaryRow = (row: RowDataPacket): ItemSummaryDB => ({
  id: row.id as number,
  kind: row.kind as ItemKind,
  import_key: row.import_key as string | null,
  name: row.name as string,
  source: row.source as string,
  category: row.category as ItemCategory | null,
  rarity: row.rarity as ItemRarity,
  requires_attunement: Boolean(row.requires_attunement),
  attunement_note: row.attunement_note as string | null,
  value_cp: decimal(row.value_cp),
  weight_lb: decimal(row.weight_lb),
  locally_edited: Boolean(row.locally_edited),
  is_hidden: Boolean(row.is_hidden),
  library_hidden: Boolean(row.library_hidden),
  overridden: Boolean(row.overridden),
  campaign_ids: row.campaign_ids === null || row.campaign_ids === undefined
    ? null
    : String(row.campaign_ids).split(",").map(Number),
  family_id: row.family_id as number | null,
  family_name: row.family_name as string | null,
  family_source: row.family_source as string | null,
  family_hidden: Boolean(row.family_hidden),
  base_item_id: row.base_item_id as number | null,
  base_name: row.base_name as string | null,
  base_source: row.base_source as string | null,
  aliases: [],
});

async function withAliases<T extends ItemSummaryDB>(db: PoolConnection, rows: T[]): Promise<T[]> {
  if (rows.length === 0) return rows;
  const [aliases] = await db.query<RowDataPacket[]>(
    "SELECT item_id, alias FROM dnd5e.item_aliases WHERE item_id IN (?) ORDER BY item_id, alias",
    [rows.map(row => row.id)]
  );
  const byItem = new Map<number, string[]>();
  for (const alias of aliases) {
    const list = byItem.get(alias.item_id as number) ?? [];
    list.push(alias.alias as string);
    byItem.set(alias.item_id as number, list);
  }
  for (const row of rows) row.aliases = byItem.get(row.id) ?? [];
  return rows;
}

// ─── Index ────────────────────────────────────────────────────────────────────

/** What a list and its facets have in common: the viewer, the search and whether specifics count. */
export interface ItemListScope {
  q?: string;
  includeSpecifics: boolean;
}

export interface ItemListFilter extends ItemListScope {
  kinds?: ItemKind[];
  categories?: ItemCategory[];
  origins?: ItemOrigin[];
  rarities?: ItemRarity[];
  sources?: string[];
  attunement?: boolean;
  offset: number;
  limit?: number;
}

const likeContains = (q: string) => `%${q.replace(/[\\%_]/g, match => `\\${match}`)}%`;

function scopeConditions(scope: ItemListScope, viewer: ItemViewer) {
  const where = [visibleTo(viewer)];
  const values: SqlValue[] = [];
  if (scope.q) {
    where.push("(i.name LIKE ? OR EXISTS (SELECT 1 FROM dnd5e.item_aliases a WHERE a.item_id = i.id AND a.alias LIKE ?))");
    values.push(likeContains(scope.q), likeContains(scope.q));
  }
  if (!scope.includeSpecifics) where.push("i.family_id IS NULL");
  return { where, values };
}

function listConditions(filter: ItemListFilter, viewer: ItemViewer) {
  const { where, values } = scopeConditions(filter, viewer);
  const within = (column: string, list: SqlValue[] | undefined) => {
    if (!list || list.length === 0) return;
    where.push(`${column} IN (?)`);
    values.push(list as Array<string | number>);
  };
  within("i.kind", filter.kinds);
  within("i.category", filter.categories);
  within("i.rarity", filter.rarities);
  within("i.source", filter.sources);
  if (filter.origins?.length) {
    const origin: Record<ItemOrigin, string> = {
      homebrew: "i.import_key IS NULL",
      imported: "(i.import_key IS NOT NULL AND i.locally_edited = 0)",
      edited: "(i.import_key IS NOT NULL AND i.locally_edited = 1)",
    };
    where.push(`(${[...new Set(filter.origins)].map(name => origin[name]).join(" OR ")})`);
  }
  if (filter.attunement !== undefined) {
    where.push("i.requires_attunement = ?");
    values.push(filter.attunement);
  }
  return { where: where.join(" AND "), values };
}

export async function fetchItemPage(
  db: PoolConnection,
  filter: ItemListFilter,
  viewer: ItemViewer
): Promise<{ rows: ItemSummaryDB[]; total: number }> {
  const { where, values } = listConditions(filter, viewer);
  const [[count]] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total ${COUNT_FROM} WHERE ${where}`,
    [scopeValue(viewer), ...values]
  );
  // The item whose name was typed comes before the names that only contain it: Longsword before +1 Longsword.
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${SUMMARY_COLUMNS} ${fromItems(viewer)} WHERE ${where}
     ORDER BY ${filter.q ? "i.name = ? DESC, " : ""}${ORDER_COLUMNS} LIMIT ? OFFSET ?`,
    // MySQL takes OFFSET only with a LIMIT; the largest id also bounds the row count.
    [scopeValue(viewer), ...values, ...(filter.q ? [filter.q] : []), filter.limit ?? ITEM_ID_MAX, filter.offset]
  );
  return { rows: await withAliases(db, rows.map(mapSummaryRow)), total: Number(count.total) };
}

export interface ItemFacetRow {
  kind: ItemKind;
  category: ItemCategory | null;
  origin: ItemOrigin;
  rarity: ItemRarity;
  source: string;
}

// Distinct filter values among the items in scope, before the filters themselves apply.
export async function fetchItemFacetRows(db: PoolConnection, scope: ItemListScope, viewer: ItemViewer): Promise<ItemFacetRow[]> {
  const { where, values } = scopeConditions(scope, viewer);
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT DISTINCT i.kind, i.category,
       CASE WHEN i.import_key IS NULL THEN 'homebrew' WHEN i.locally_edited THEN 'edited' ELSE 'imported' END AS origin,
       i.rarity, i.source
     ${COUNT_FROM} WHERE ${where.join(" AND ")}`,
    [scopeValue(viewer), ...values]
  );
  return rows.map(row => ({
    kind: row.kind as ItemKind,
    category: row.category as ItemCategory | null,
    origin: row.origin as ItemOrigin,
    rarity: row.rarity as ItemRarity,
    source: row.source as string,
  }));
}

// ─── Detail and members ───────────────────────────────────────────────────────

export async function fetchItemById(db: PoolConnection, id: number, viewer: ItemViewer): Promise<ItemDB | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${SUMMARY_COLUMNS}, i.page, i.details, i.import_revision, i.derived_from_id
     ${fromItems(viewer)} WHERE i.id = ? AND ${visibleTo(viewer)}`,
    [scopeValue(viewer), id]
  );
  if (!rows[0]) return null;
  const row = rows[0];
  const [item] = await withAliases(db, [{
    ...mapSummaryRow(row),
    page: row.page as number | null,
    details: row.details as StoredItemDetails,
    import_revision: row.import_revision as string | null,
    derived_from_id: row.derived_from_id as number | null,
  }]);
  return item;
}

/** Which of these items the viewer may read: one statement, the same scope as fetchItemById. */
export async function readVisibleItemIds(db: PoolConnection, ids: number[], viewer: ItemViewer): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT i.id ${COUNT_FROM} WHERE i.id IN (?) AND ${visibleTo(viewer)}`,
    [scopeValue(viewer), ids]
  );
  return new Set(rows.map(row => row.id as number));
}

export interface ItemPage {
  offset: number;
  limit: number;
}

// The family itself must be visible to the viewer; the service checks that first.
export async function fetchFamilySpecifics(
  db: PoolConnection,
  familyId: number,
  viewer: ItemViewer,
  page: ItemPage
): Promise<{ rows: ItemSummaryDB[]; total: number }> {
  const where = `i.family_id = ? AND ${visibleTo(viewer)}`;
  const [[count]] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total ${COUNT_FROM} WHERE ${where}`,
    [scopeValue(viewer), familyId]
  );
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${SUMMARY_COLUMNS} ${fromItems(viewer)} WHERE ${where} ${ORDER} LIMIT ? OFFSET ?`,
    [scopeValue(viewer), familyId, page.limit, page.offset]
  );
  return { rows: await withAliases(db, rows.map(mapSummaryRow)), total: Number(count.total) };
}

// Resolved members the viewer can see, in upstream order. Unresolved references are left out.
export async function fetchRelationMembers(
  db: PoolConnection,
  itemId: number,
  relation: ItemRelation,
  viewer: ItemViewer,
  page: ItemPage
): Promise<{ rows: Array<ItemSummaryDB & { quantity: number | null }>; total: number }> {
  const join = `FROM dnd5e.item_relations r ${SCOPE} JOIN dnd5e.items i ON i.id = r.member_item_id ${ITEM_JOINS}`;
  const where = `r.item_id = ? AND r.relation = ? AND ${visibleTo(viewer)}`;
  const [[count]] = await db.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total ${join} WHERE ${where}`,
    [scopeValue(viewer), itemId, relation]
  );
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT ${SUMMARY_COLUMNS}, r.quantity ${join}
     LEFT JOIN dnd5e.items b ON b.id = i.base_item_id AND ${baseVisibleTo(viewer)}
     WHERE ${where} ORDER BY r.position LIMIT ? OFFSET ?`,
    [scopeValue(viewer), itemId, relation, page.limit, page.offset]
  );
  const members = rows.map(row => ({ ...mapSummaryRow(row), quantity: row.quantity as number | null }));
  return { rows: await withAliases(db, members), total: Number(count.total) };
}

// ─── Resolution ───────────────────────────────────────────────────────────────

/**
 * Visible items whose name, or one of whose aliases, may match one of the keys (shared
 * itemAliasKey). Name matches come back from the case- and accent-insensitive column collation,
 * so the caller compares keys exactly; alias keys are stored and compared exactly.
 */
export async function fetchItemsByNameOrAlias(
  db: PoolConnection,
  keys: string[],
  viewer: ItemViewer
): Promise<{ byName: ItemSummaryDB[]; byAlias: Array<{ key: string; row: ItemSummaryDB }> }> {
  if (keys.length === 0) return { byName: [], byAlias: [] };
  const [nameRows] = await db.query<RowDataPacket[]>(
    `SELECT ${SUMMARY_COLUMNS} ${fromItems(viewer)} WHERE i.name IN (?) AND ${visibleTo(viewer)} ${ORDER}`,
    [scopeValue(viewer), keys]
  );
  const [aliasRows] = await db.query<RowDataPacket[]>(
    `SELECT ${SUMMARY_COLUMNS}, a.alias_key ${fromItems(viewer)}
     JOIN dnd5e.item_aliases a ON a.item_id = i.id
     WHERE a.alias_key IN (?) AND ${visibleTo(viewer)} ${ORDER}`,
    [scopeValue(viewer), keys]
  );
  const byName = await withAliases(db, nameRows.map(mapSummaryRow));
  const aliased = await withAliases(db, aliasRows.map(mapSummaryRow));
  return {
    byName,
    byAlias: aliased.map((row, index) => ({ key: aliasRows[index].alias_key as string, row })),
  };
}

// ─── Writes (GM) ──────────────────────────────────────────────────────────────

/**
 * Locks an item row for a write and reports whether it is deleted, counting a deleted family.
 * Lock order matches the importer: the item first, then a shared lock on its family.
 */
export async function lockItem(db: PoolConnection, id: number): Promise<ItemLockDB | null> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT id, kind, import_key, name, source, family_id, base_item_id, availability, is_hidden, locally_edited,
            deleted_at, details, official
     FROM dnd5e.items WHERE id = ? FOR UPDATE`,
    [id]
  );
  const row = rows[0];
  if (!row) return null;
  let familyDeleted = false;
  if (row.family_id !== null) {
    const [family] = await db.execute<RowDataPacket[]>(
      "SELECT deleted_at FROM dnd5e.items WHERE id = ? FOR SHARE",
      [row.family_id]
    );
    familyDeleted = family[0]?.deleted_at !== null;
  }
  return {
    id: row.id as number,
    kind: row.kind as ItemKind,
    import_key: row.import_key as string | null,
    family_id: row.family_id as number | null,
    base_item_id: row.base_item_id as number | null,
    availability: row.availability as "all" | "listed",
    library_hidden: Boolean(row.is_hidden),
    locally_edited: Boolean(row.locally_edited),
    deleted: row.deleted_at !== null || familyDeleted,
    details: row.details as StoredItemDetails,
    official: row.official === null ? null : row.official as ItemOfficial,
    name: row.name as string,
    source: row.source as string,
  };
}

/** A prospective base item, share-locked so it cannot be deleted while the link is written. */
export async function findBaseCandidate(
  db: PoolConnection,
  id: number
): Promise<{ kind: ItemKind; hasFamily: boolean; deleted: boolean } | null> {
  const [rows] = await db.execute<RowDataPacket[]>(
    "SELECT kind, family_id, deleted_at FROM dnd5e.items WHERE id = ? FOR SHARE",
    [id]
  );
  return rows[0]
    ? {
      kind: rows[0].kind as ItemKind,
      hasFamily: rows[0].family_id !== null,
      deleted: rows[0].deleted_at !== null,
    }
    : null;
}

const WRITE_COLUMNS = [
  "name", "source", "page", "category", "rarity", "requires_attunement", "attunement_note",
  "value_cp", "weight_lb", "details", "base_item_id",
] as const satisfies ReadonlyArray<keyof ItemWriteDB>;

const writeValues = (item: ItemWriteDB): Array<string | number | boolean | null> =>
  WRITE_COLUMNS.map(column => (column === "details" ? JSON.stringify(item.details) : item[column]));

/**
 * A GM-made item with no import identity: concrete, or a family or group in every campaign. It is in
 * every campaign or the listed ones; a duplicate names the item it came from.
 */
export async function insertHomebrewItem(
  db: PoolConnection,
  item: ItemWriteDB,
  placement: { campaignIds: number[] | null; hidden: boolean },
  options: { kind?: ItemKind; derivedFromId?: number } = {}
): Promise<number> {
  const [result] = await db.execute<ResultSetHeader>(
    `INSERT INTO dnd5e.items (kind, ${WRITE_COLUMNS.join(", ")}, availability, is_hidden, derived_from_id)
     VALUES (?, ${WRITE_COLUMNS.map(() => "?").join(", ")}, ?, ?, ?)`,
    [options.kind ?? "concrete", ...writeValues(item), placement.campaignIds === null ? "all" : "listed", placement.hidden, options.derivedFromId ?? null]
  );
  if (placement.campaignIds !== null) {
    await insertItemCampaigns(db, result.insertId, placement.campaignIds.map(campaignId => ({ campaignId, hidden: placement.hidden })));
  }
  return result.insertId;
}

export async function updateItem(db: PoolConnection, id: number, item: ItemWriteDB, locallyEdited: boolean): Promise<void> {
  await db.execute(
    `UPDATE dnd5e.items SET ${WRITE_COLUMNS.map(column => `${column} = ?`).join(", ")}, locally_edited = ?, revision = revision + 1 WHERE id = ?`,
    [...writeValues(item), locallyEdited, id]
  );
}

export async function replaceItemAliases(db: PoolConnection, itemId: number, aliases: string[]): Promise<void> {
  await db.execute("DELETE FROM dnd5e.item_aliases WHERE item_id = ?", [itemId]);
  if (aliases.length === 0) return;
  await db.query(
    "INSERT INTO dnd5e.item_aliases (item_id, alias, alias_key) VALUES ?",
    [aliases.map(alias => [itemId, alias, itemAliasKey(alias)])]
  );
}

/** An every-campaign item's library default (a listed item keeps it as the default for campaigns added later). */
export async function setItemHidden(db: PoolConnection, id: number, hidden: boolean): Promise<void> {
  await db.execute("UPDATE dnd5e.items SET is_hidden = ? WHERE id = ?", [hidden, id]);
}

/** An item's flag in one campaign: an 'all' item's override (null removes it), a listed item's own. */
export async function setCampaignItemHidden(db: PoolConnection, id: number, campaignId: number, hidden: boolean | null): Promise<void> {
  if (hidden === null) {
    await db.execute("DELETE FROM dnd5e.item_campaigns WHERE item_id = ? AND campaign_id = ?", [id, campaignId]);
    return;
  }
  await db.execute(
    `INSERT INTO dnd5e.item_campaigns (item_id, campaign_id, is_hidden) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE is_hidden = VALUES(is_hidden)`,
    [id, campaignId, hidden]
  );
}

/** An item's campaign rows (overrides or its list), locked for a change of its campaigns. */
export async function lockItemCampaigns(db: PoolConnection, id: number): Promise<Map<number, boolean>> {
  const [rows] = await db.execute<RowDataPacket[]>(
    "SELECT campaign_id, is_hidden FROM dnd5e.item_campaigns WHERE item_id = ? FOR UPDATE",
    [id]
  );
  return new Map(rows.map(row => [row.campaign_id as number, Boolean(row.is_hidden)]));
}

async function insertItemCampaigns(db: PoolConnection, id: number, rows: Array<{ campaignId: number; hidden: boolean }>): Promise<void> {
  if (rows.length === 0) return;
  await db.query(
    "INSERT INTO dnd5e.item_campaigns (item_id, campaign_id, is_hidden) VALUES ?",
    [rows.map(row => [id, row.campaignId, row.hidden])]
  );
}

/** Replaces an item's availability and campaign rows. */
export async function replaceItemCampaigns(
  db: PoolConnection,
  id: number,
  availability: "all" | "listed",
  rows: Array<{ campaignId: number; hidden: boolean }>
): Promise<void> {
  await db.execute("UPDATE dnd5e.items SET availability = ? WHERE id = ?", [availability, id]);
  await db.execute("DELETE FROM dnd5e.item_campaigns WHERE item_id = ?", [id]);
  await insertItemCampaigns(db, id, rows);
}

// Soft deletion keeps the row, its id and its import identity, so a re-import never resurrects it.
export async function softDeleteItem(db: PoolConnection, id: number): Promise<void> {
  await db.execute("UPDATE dnd5e.items SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?", [id]);
}

// ─── Membership (GM) ──────────────────────────────────────────────────────────

export interface MemberCandidate {
  id: number;
  kind: ItemKind;
  import_key: string | null;
  availability: "all" | "listed";
  family_id: number | null;
  name: string;
  source: string;
  deleted: boolean;
}

/** Locks the candidate members in ascending id order, so two membership writes cannot deadlock. */
export async function lockMemberCandidates(db: PoolConnection, ids: number[]): Promise<MemberCandidate[]> {
  if (ids.length === 0) return [];
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id, kind, import_key, availability, family_id, name, source, deleted_at
     FROM dnd5e.items WHERE id IN (?) ORDER BY id FOR UPDATE`,
    [ids]
  );
  return rows.map(row => ({
    id: row.id as number,
    kind: row.kind as ItemKind,
    import_key: row.import_key as string | null,
    availability: row.availability as "all" | "listed",
    family_id: row.family_id as number | null,
    name: row.name as string,
    source: row.source as string,
    deleted: row.deleted_at !== null,
  }));
}

/** The uses that an item without its own has from its family. */
export async function fetchFamilyUses(db: SqlExecutor, id: number): Promise<ItemDetails["uses"]> {
  const [[row]] = await db.execute<RowDataPacket[]>(
    `SELECT JSON_EXTRACT(f.details, '$.uses') AS uses FROM dnd5e.items i JOIN dnd5e.items f ON f.id = i.family_id
     WHERE i.id = ? AND i.details->'$.uses' IS NULL`, [id]);
  return typeof row?.uses === "string" ? JSON.parse(row.uses) as ItemDetails["uses"] : row?.uses ?? undefined;
}

/**
 * Makes `memberIds` the homebrew members of the family. Generated specifics belong to the importer
 * and keep their family.
 */
export async function replaceFamilyMembers(db: PoolConnection, familyId: number, memberIds: number[]): Promise<void> {
  await db.execute("UPDATE dnd5e.items SET family_id = NULL WHERE family_id = ? AND import_key IS NULL", [familyId]);
  if (memberIds.length === 0) return;
  await db.query("UPDATE dnd5e.items SET family_id = ? WHERE id IN (?)", [familyId, memberIds]);
}

/** Replaces a group's members, in the order given. Pack contents are not touched. */
export async function replaceGroupMembers(
  db: PoolConnection,
  groupId: number,
  members: Array<{ id: number; name: string; source: string }>
): Promise<void> {
  await db.execute("DELETE FROM dnd5e.item_relations WHERE item_id = ? AND relation = 'group_member'", [groupId]);
  if (members.length === 0) return;
  await db.query(
    "INSERT INTO dnd5e.item_relations (item_id, relation, position, member_ref, member_item_id, quantity) VALUES ?",
    [members.map((member, position) => [groupId, "group_member", position, itemUid(member.name, member.source), member.id, null])]
  );
}

/** Marks an imported row as edited in the app (a membership change is an in-app write). */
export async function markItemLocallyEdited(db: PoolConnection, id: number): Promise<void> {
  await db.execute("UPDATE dnd5e.items SET locally_edited = 1 WHERE id = ? AND import_key IS NOT NULL", [id]);
}

/** The ordered group members of an item, for a duplicate. */
export async function fetchGroupMemberIds(db: PoolConnection, groupId: number): Promise<number[]> {
  const [rows] = await db.execute<RowDataPacket[]>(
    "SELECT member_item_id FROM dnd5e.item_relations WHERE item_id = ? AND relation = 'group_member' AND member_item_id IS NOT NULL ORDER BY position",
    [groupId]
  );
  return rows.map(row => row.member_item_id as number);
}

/** Which of these spells exist and are not deleted. */
export async function findLiveSpellIds(connection: PoolConnection, ids: number[]): Promise<number[]> {
  if (ids.length === 0) return [];
  const [rows] = await connection.query<RowDataPacket[]>("SELECT id FROM dnd5e.spells WHERE id IN (?) AND deleted_at IS NULL", [ids]);
  return rows.map(row => row.id as number);
}

// ─── References ───────────────────────────────────────────────────────────────

/** The item's name now and in its official version (null for homebrew), without locking it. */
export async function readItemNames(
  db: PoolConnection, id: number
): Promise<{ current: RecordName; official: RecordName | null } | null> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT name, source, official->>'$.input.name' AS official_name, official->>'$.input.source' AS official_source
     FROM dnd5e.items WHERE id = ?`,
    [id]
  );
  const row = rows[0];
  if (!row) return null;
  return {
    current: { name: row.name as string, source: row.source as string },
    official: row.official_name === null ? null : { name: row.official_name as string, source: row.official_source as string },
  };
}

/**
 * What uses an item: the entities that carry it, the items based on it or holding it as a group
 * member or pack content, the options that suggest it as equipment, and every text that links to it.
 * Generated specifics are left out: they are their family applied to this base.
 */
export async function fetchItemUsage(db: PoolConnection, item: ItemDB, viewer: ItemViewer): Promise<RecordUsage> {
  const record = await readNamedRecord(db, "item", item.id, { name: item.name, source: item.source });
  const ids = async (sql: string, values: SqlValue[]) => {
    const [rows] = await db.execute<RowDataPacket[]>(sql, values);
    return rows.map(row => row.id as number);
  };
  const [suggesting] = await db.execute<RowDataPacket[]>(
    `SELECT id, content->'$.metadata.equipmentSuggestions' AS suggestions FROM dnd5e.pc_catalog_options
     WHERE deleted_at IS NULL AND content->'$.metadata.equipmentSuggestions' IS NOT NULL`
  );
  return readRecordUsage(db, viewer.campaignId, record, { family: "items", id: item.id }, {
    entities: await ids(
      `SELECT e.id FROM dnd5e.entities e WHERE ${HAS_INVENTORY_SQL} AND JSON_CONTAINS(e.inventory->'$[*].itemId', CAST(? AS JSON))`,
      [String(item.id)]
    ),
    items: await ids(
      `SELECT id FROM dnd5e.items WHERE base_item_id = ? AND family_id IS NULL
       UNION SELECT item_id FROM dnd5e.item_relations WHERE member_item_id = ?`,
      [item.id, item.id]
    ),
    options: suggesting
      .filter(row => (row.suggestions as PcCatalogEquipmentSuggestion[]).some(suggestion => !isTextSuggestion(suggestion) && means(suggestion, record)))
      .map(row => row.id as number),
  });
}

/** Small projection for a sheet's workshop. Even a GM cannot put an unseen label into player Gear this way. */
export async function fetchArtificerItems(
  db: PoolConnection, campaignId: number, filter: { ids?: number[]; names?: string[]; craft?: string } = {},
) {
  const viewer = { isGm: false, campaignId };
  const { ids, names, craft } = filter;
  if (ids?.length === 0 || names?.length === 0) return [];
  const limited = ids ? "i.id IN (?)" : names ? "(i.name IN (?) OR f.name IN (?))"
    : craft !== undefined ? "i.name LIKE ?" : "i.rarity IN ('common', 'uncommon', 'rare', 'very rare')";
  const args = ids ? [ids] : names ? [names, names] : craft !== undefined ? [likeContains(craft)] : [];
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT i.id, i.import_key, i.name, i.source, i.category, i.rarity, i.requires_attunement, i.attunement_note, i.value_cp,
            f.name AS family_name, b.id AS base_id, b.name AS base_name, b.value_cp AS base_cost,
            i.details->>'$.wondrous' AS wondrous, i.details->>'$.weaponCategory' AS weapon_kind,
            i.official->>'$.upstream.record.curse' AS cursed, i.official->>'$.upstream.family.inherits.curse' AS family_cursed,
            i.official->>'$.upstream.record.consumable' AS consumable, i.details->'$.spells' AS spells
     ${fromItems(viewer)}
     WHERE ${visibleTo(viewer)} AND i.kind = 'concrete' AND i.import_key IS NOT NULL AND i.locally_edited = 0
       AND (i.family_id IS NULL OR (f.import_key IS NOT NULL AND f.locally_edited = 0 AND b.id IS NOT NULL))
       AND ${limited} ${ORDER} ${craft !== undefined ? "LIMIT 100" : ""}`,
    [campaignId, ...args],
  );
  return rows.map(row => ({
    id: row.id as number, key: row.import_key as string, name: row.name as string, source: row.source as string,
    category: (row.category as string | null) ?? undefined, rarity: row.rarity as string, family: (row.family_name as string | null) ?? undefined,
    baseName: (row.base_name as string | null) ?? undefined, baseId: (row.base_id as number | null) ?? undefined,
    valueCp: decimal(row.value_cp) ?? undefined, baseCostCp: decimal(row.base_cost) ?? undefined,
    attuned: !!row.requires_attunement, note: row.attunement_note as string | null,
    wondrous: row.wondrous === "true", curse: row.cursed === "true" || row.family_cursed === "true",
    consumable: row.consumable === "true", martial: row.weapon_kind === "martial",
    spells: (typeof row.spells === "string" ? JSON.parse(row.spells) : row.spells) as { name: string }[] | null,
  }));
}
