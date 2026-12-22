import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { itemAliasKey, type ItemDetails, type ItemInput, type ItemKind, type ItemRelation, type StoredItemDetails } from "shared/domain/dnd5e/item.js";
import type { ItemImportRecord } from "src/imports/5etools/convert/item-converter.js";
import type { ItemOfficial } from "src/api/compendium/items/types.js";

// Importer-only SQL for dnd5e.items. The importer never writes is_hidden or deleted_at: GM
// visibility and deletion survive every import mode.

type Queryable = Pool | PoolConnection;

export interface ImportedItemRow {
  id: number;
  importKey: string;
  kind: ItemKind;
  locallyEdited: boolean;
  deleted: boolean;
}

const toImportedItem = (row: RowDataPacket): ImportedItemRow => ({
  id: row.id as number,
  importKey: row.import_key as string,
  kind: row.kind as ItemKind,
  locallyEdited: Boolean(row.locally_edited),
  deleted: row.deleted_at !== null,
});

export async function findImportedItem(
  db: Queryable,
  importKey: string,
  options: { lock?: "update" | "share" } = {}
): Promise<ImportedItemRow | undefined> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT id, import_key, kind, locally_edited, deleted_at FROM dnd5e.items WHERE import_key = ?${options.lock === "update" ? " FOR UPDATE" : options.lock === "share" ? " FOR SHARE" : ""}`,
    [importKey]
  );
  return rows[0] ? toImportedItem(rows[0]) : undefined;
}

/** What an imported row stores that decides whether an import would change it. */
export interface StoredImportedItem extends ImportedItemRow {
  name: string;
  source: string;
  /** Untyped: an older import may have written another shape. */
  official: unknown;
  familyId: number | null;
  baseItemId: number | null;
  revision: string | null;
}

/** The row an import decides on, with the content that decision compares. */
export async function readStoredItem(
  db: PoolConnection, importKey: string, { lock }: { lock: boolean },
): Promise<StoredImportedItem | undefined> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT id, import_key, kind, name, source, locally_edited, deleted_at, official, family_id, base_item_id, import_revision
     FROM dnd5e.items WHERE import_key = ?${lock ? " FOR UPDATE" : ""}`,
    [importKey]
  );
  const row = rows[0];
  return row && {
    ...toImportedItem(row),
    name: row.name as string,
    source: row.source as string,
    official: row.official as unknown,
    familyId: row.family_id as number | null,
    baseItemId: row.base_item_id as number | null,
    revision: row.import_revision as string | null,
  };
}

export async function findImportedItems(db: Queryable, importKeys: string[]): Promise<Map<string, ImportedItemRow>> {
  const found = new Map<string, ImportedItemRow>();
  if (importKeys.length === 0) return found;
  const [rows] = await db.query<RowDataPacket[]>(
    "SELECT id, import_key, kind, locally_edited, deleted_at FROM dnd5e.items WHERE import_key IN (?)",
    [importKeys]
  );
  for (const row of rows) found.set(row.import_key as string, toImportedItem(row));
  return found;
}

export interface ItemImportWrite {
  record: ItemImportRecord;
  familyId: number | null;
  baseItemId: number | null;
  revision: string;
  relations: ItemRelationWrite[];
}

function splitUpstream(stored: StoredItemDetails): { details: ItemDetails; upstream?: Record<string, unknown> } {
  const { upstream, ...details } = stored;
  return { details, ...(upstream ? { upstream } : {}) };
}

/**
 * The record as the importer produced it: the PUT write shape, the preserved upstream record and
 * the resolved member rows. The live `details` column holds the normalized fields only.
 */
function officialItem({ record, baseItemId, relations }: Pick<ItemImportWrite, "record" | "baseItemId" | "relations">): ItemOfficial {
  const { details, upstream } = splitUpstream(record.details);
  const input: ItemInput = {
    name: record.name,
    source: record.source,
    ...(record.page !== undefined ? { page: record.page } : {}),
    ...(record.category !== undefined ? { category: record.category } : {}),
    rarity: record.rarity,
    requiresAttunement: record.requiresAttunement,
    ...(record.attunementNote !== undefined ? { attunementNote: record.attunementNote } : {}),
    ...(record.valueCp !== undefined ? { valueCp: record.valueCp } : {}),
    ...(record.weightLb !== undefined ? { weightLb: record.weightLb } : {}),
    aliases: record.aliases,
    ...(baseItemId !== null ? { baseItemId } : {}),
    details,
  };
  return { input, ...(upstream ? { upstream } : {}), relations };
}

/**
 * Whether the row already holds what this write would store. Compares the official version as its JSON
 * column holds it (no undefined fields, any key order), with the links kept outside it. Aliases and
 * relations are part of the official version. Live text is not compared: repaired references differ
 * without an edit, and an unchanged official version leaves them alone.
 */
export function isStoredItemCurrent(stored: StoredImportedItem, write: ItemImportWrite): boolean {
  return stored.kind === write.record.kind
    && stored.familyId === write.familyId
    && stored.baseItemId === write.baseItemId
    && isDeepStrictEqual(stored.official, JSON.parse(JSON.stringify(officialItem(write))));
}

const WRITE_COLUMNS = [
  "kind", "name", "source", "page", "category", "rarity", "requires_attunement", "attunement_note",
  "value_cp", "weight_lb", "details", "official", "family_id", "base_item_id", "import_revision",
] as const;

// DECIMAL(15,4)/(12,4): send the exact 4-place text so MySQL never sees a binary float.
const exactDecimal = (value: number | undefined) => value === undefined ? null : value.toFixed(4);

function writeValues(write: ItemImportWrite): Array<string | number | boolean | null> {
  const { record, familyId, baseItemId, revision } = write;
  const { details } = splitUpstream(record.details);
  return [
    record.kind,
    record.name,
    record.source,
    record.page ?? null,
    record.category ?? null,
    record.rarity,
    record.requiresAttunement,
    record.attunementNote ?? null,
    exactDecimal(record.valueCp),
    exactDecimal(record.weightLb),
    JSON.stringify(details),
    JSON.stringify(officialItem(write)),
    familyId,
    baseItemId,
    revision,
  ];
}

export async function insertImportedItem(db: Queryable, write: ItemImportWrite): Promise<number> {
  const [result] = await db.execute<ResultSetHeader>(
    `INSERT INTO dnd5e.items (import_key, ${WRITE_COLUMNS.join(", ")}, imported_at)
     VALUES (?, ${WRITE_COLUMNS.map(() => "?").join(", ")}, CURRENT_TIMESTAMP)`,
    [write.record.importKey, ...writeValues(write)]
  );
  return result.insertId;
}

// The import key never changes. An overwrite clears locally_edited: the row is upstream data again.
export async function updateImportedItem(db: Queryable, id: number, write: ItemImportWrite): Promise<void> {
  await db.execute(
    `UPDATE dnd5e.items
     SET ${WRITE_COLUMNS.map(column => `${column} = ?`).join(", ")}, imported_at = CURRENT_TIMESTAMP, locally_edited = 0
     WHERE id = ?`,
    [...writeValues(write), id]
  );
}

/**
 * Refreshes only the upstream version and revision of a row the import leaves alone (edited in the
 * app, or deleted), so a later reset or diff sees what upstream says now.
 */
export async function refreshItemOfficial(
  db: Queryable,
  id: number,
  write: Pick<ItemImportWrite, "record" | "baseItemId" | "relations" | "revision">
): Promise<void> {
  await db.execute(
    "UPDATE dnd5e.items SET official = ?, import_revision = ? WHERE id = ?",
    [JSON.stringify(officialItem(write)), write.revision, id]
  );
}

/** Records the revision that confirmed an unchanged row. Its content did not change, so updated_at stays. */
export async function setItemRevision(db: Queryable, id: number, revision: string): Promise<void> {
  await db.execute("UPDATE dnd5e.items SET import_revision = ?, updated_at = updated_at WHERE id = ?", [revision, id]);
}

export async function replaceItemAliases(db: Queryable, itemId: number, aliases: string[]): Promise<void> {
  await db.execute("DELETE FROM dnd5e.item_aliases WHERE item_id = ?", [itemId]);
  if (aliases.length === 0) return;
  await db.query(
    "INSERT INTO dnd5e.item_aliases (item_id, alias, alias_key) VALUES ?",
    [aliases.map(alias => [itemId, alias, itemAliasKey(alias)])]
  );
}

export interface ItemRelationWrite {
  relation: ItemRelation;
  position: number;
  memberRef: string;
  memberItemId: number | null;
  quantity: number | null;
}

export async function replaceItemRelations(db: Queryable, itemId: number, relations: ItemRelationWrite[]): Promise<void> {
  await db.execute("DELETE FROM dnd5e.item_relations WHERE item_id = ?", [itemId]);
  if (relations.length === 0) return;
  await db.query(
    "INSERT INTO dnd5e.item_relations (item_id, relation, position, member_ref, member_item_id, quantity) VALUES ?",
    [relations.map(relation => [itemId, relation.relation, relation.position, relation.memberRef, relation.memberItemId, relation.quantity])]
  );
}

export async function listImportedItemReferences(db: Queryable) {
  const [rows] = await db.query<RowDataPacket[]>(`
    SELECT i.import_key, i.name, i.source, u.upstream_uid, r.member_ref AS legacy_ref
    FROM dnd5e.items i
    -- The preserved upstream record lives in official; rows imported before that kept it in details.
    JOIN (SELECT id, COALESCE(JSON_UNQUOTE(official->'$.upstream.uid'), JSON_UNQUOTE(details->'$.upstream.uid')) AS upstream_uid
          FROM dnd5e.items) u ON u.id = i.id
    LEFT JOIN dnd5e.item_relations r
      ON r.member_item_id = i.id AND i.import_key LIKE 'specific:%' AND u.upstream_uid IS NULL
    WHERE i.import_key IS NOT NULL
  `);
  return rows.map(row => ({
    importKey: row.import_key as string,
    name: row.name as string,
    source: row.source as string,
    upstreamUid: row.upstream_uid as string | null,
    legacyRef: row.legacy_ref as string | null,
  }));
}

/** Gives a family the category its specifics share. Returns whether that changed the row. */
export async function refreshImportedFamilyCategory(db: PoolConnection, familyKey: string): Promise<boolean> {
  const family = await findImportedItem(db, familyKey, { lock: "update" });
  if (!family || family.deleted || family.locallyEdited) return false;

  // Specific writers share-lock the family. Read the committed specifics without locking their rows.
  const [rows] = await db.execute<RowDataPacket[]>(`
    SELECT CASE
      WHEN COUNT(*) = COUNT(category) AND COUNT(DISTINCT category) = 1 THEN MIN(category)
      ELSE NULL
    END AS category
    FROM dnd5e.items WHERE family_id = ? AND deleted_at IS NULL
  `, [family.id]);
  const [result] = await db.execute<ResultSetHeader>(
    "UPDATE dnd5e.items SET category = ? WHERE id = ? AND NOT (category <=> ?)",
    [rows[0].category, family.id, rows[0].category]
  );
  return result.affectedRows > 0;
}
