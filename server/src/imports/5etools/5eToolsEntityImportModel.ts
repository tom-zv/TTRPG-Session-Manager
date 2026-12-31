import { isDeepStrictEqual } from "node:util";
import type { CreatureCatalog } from "shared/domain/encounters/dnd5e/catalog.js";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { EntityTagDB } from "src/imports/5etools/convert/monster-converter.js";
import type { DnD5eEntityDB } from "src/api/compendium/entities/dnd5e/types.js";
import type { UpdateEntityRequest } from "shared/domain/encounters/dnd5e/entityValidation.js";

// Importer-only SQL for entity identity, provenance and tags.

// Lowercases the ASCII letters A-Z only. toLowerCase() and MySQL LOWER() disagree on some Unicode
// letters (U+0130 becomes "i" + U+0307 in one and "i" in the other), so neither can define the key.
const asciiLower = (value: string): string => value.replace(/[A-Z]/g, letter => letter.toLowerCase());

/**
 * The immutable import identity, 'name|source' with ASCII letters lowercased. The migration
 * 20261120_entity_import_identity.sql builds the same key with byte-wise REPLACE calls.
 */
export const entityImportKey = (name: string, source: string): string =>
  `${asciiLower(name)}|${asciiLower(source)}`;

export interface ImportedEntityRow {
  id: number;
  name: string;
  source: string;
  page: number | null;
  role: DnD5eEntityDB["role"];
  catalog: CreatureCatalog | null;
  locallyEdited: boolean;
  /** Deleted in the app: an import keeps it deleted. */
  deleted: boolean;
  revision: string | null;
  /** As stored: null, or an older shape, until an import writes it. */
  official: unknown;
}

const IMPORTED_COLUMNS = "e.id, e.source, e.page, e.role, e.catalog, e.locally_edited, e.deleted_at, e.import_revision, e.official";

const toImportedEntity = (row: RowDataPacket, name: string): ImportedEntityRow => ({
  id: row.id as number,
  name,
  source: row.source as string,
  page: row.page as number | null,
  role: row.role as ImportedEntityRow["role"],
  catalog: row.catalog as CreatureCatalog | null,
  locallyEdited: Boolean(row.locally_edited),
  deleted: row.deleted_at !== null,
  revision: row.import_revision as string | null,
  official: row.official as unknown,
});

/** The entity imported under this key, without a lock. */
export async function findImportedEntity(
  connection: PoolConnection,
  importKey: string
): Promise<ImportedEntityRow | undefined> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT ${IMPORTED_COLUMNS}, c.name FROM dnd5e.entities e JOIN core.entities c ON c.id = e.id WHERE e.import_key = ?`,
    [importKey]
  );
  return rows[0] && toImportedEntity(rows[0], rows[0].name as string);
}

/**
 * Locks an imported entity until the transaction ends and reads it again: its core row, then its
 * D&D row. That is the order a cascading DELETE of the core row locks them, so the two cannot
 * deadlock. Undefined if the entity was deleted before the lock was granted: it no longer exists and
 * the import inserts it again.
 */
export async function lockImportedEntity(
  connection: PoolConnection,
  id: number
): Promise<ImportedEntityRow | undefined> {
  const [core] = await connection.execute<RowDataPacket[]>(
    "SELECT name FROM core.entities WHERE id = ? FOR UPDATE",
    [id]
  );
  if (!core[0]) return undefined;

  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT ${IMPORTED_COLUMNS} FROM dnd5e.entities e WHERE e.id = ? FOR UPDATE`,
    [id]
  );
  return rows[0] && toImportedEntity(rows[0], core[0].name as string);
}

export interface EntityProvenanceWrite {
  importKey: string;
  source: string;
  page: number | null;
  /** Upstream commit or input hash; NULL when the caller gave none. */
  revision: string | null;
  /** The upstream version in the PUT write shape. */
  official: UpdateEntityRequest;
}

/** The official version as its JSON column holds it: no undefined fields, any key order. */
const sameOfficial = (stored: ImportedEntityRow, { official }: Pick<EntityProvenanceWrite, "official">): boolean =>
  isDeepStrictEqual(stored.official, JSON.parse(JSON.stringify(official)));

/**
 * Whether the entity already holds what this import would write. The official version covers the name,
 * image, stat block and every child table but the tags. `source`, `page` and the tags are compared
 * with their own columns. Live text is not compared: a reference that an app rename repaired, and a
 * spell's id, differ without an edit, and stay while upstream does.
 */
export async function isStoredEntityCurrent(
  connection: PoolConnection,
  stored: ImportedEntityRow,
  provenance: EntityProvenanceWrite,
  tags: EntityTagDB[]
): Promise<boolean> {
  if (stored.source !== provenance.source || stored.page !== provenance.page || !sameOfficial(stored, provenance)) return false;
  const [rows] = await connection.execute<RowDataPacket[]>(
    "SELECT tag_type, tag FROM dnd5e.entity_tags WHERE entity_id = ?",
    [stored.id]
  );
  const keys = (list: EntityTagDB[]) => list.map(({ tag_type, tag }) => `${tag_type}:${tag}`).sort();
  return isDeepStrictEqual(keys(rows as EntityTagDB[]), keys(distinctTags(tags)));
}

// An import of the live row makes it upstream data again, so it clears locally_edited.
export async function writeEntityProvenance(
  connection: PoolConnection,
  entityId: number,
  provenance: EntityProvenanceWrite
): Promise<void> {
  await connection.execute(
    `UPDATE dnd5e.entities
     SET import_key = ?, source = ?, page = ?, imported_at = CURRENT_TIMESTAMP, locally_edited = 0,
         import_revision = ?, official = ?
     WHERE id = ?`,
    [provenance.importKey, provenance.source, provenance.page, provenance.revision, JSON.stringify(provenance.official), entityId]
  );
}

/** The book's number of reactions, for a creature without one. A number that is stored stays, whoever set it. Says whether it wrote. */
export async function fillReactions(connection: PoolConnection, entityId: number, reactions: number): Promise<boolean> {
  const [{ affectedRows }] = await connection.execute<ResultSetHeader>(
    "UPDATE dnd5e.entities SET settings = JSON_MERGE_PATCH(JSON_OBJECT('combat', JSON_OBJECT('reactions', ?)), COALESCE(settings, JSON_OBJECT())) WHERE id = ? AND JSON_EXTRACT(settings, '$.combat.reactions') IS NULL",
    [reactions, entityId],
  );
  return affectedRows > 0;
}

/** Records the revision that confirmed an unchanged entity. */
export async function setEntityRevision(connection: PoolConnection, entityId: number, revision: string | null): Promise<void> {
  await connection.execute("UPDATE dnd5e.entities SET import_revision = ? WHERE id = ?", [revision, entityId]);
}

/**
 * Refreshes only the upstream version and revision of a row the import leaves alone (edited in the
 * app, or deleted), so a later reset or diff sees what upstream says now. Writes nothing when it has both.
 */
export async function refreshEntityOfficial(
  connection: PoolConnection,
  stored: ImportedEntityRow,
  provenance: Pick<EntityProvenanceWrite, "revision" | "official">
): Promise<void> {
  if (stored.revision === provenance.revision && sameOfficial(stored, provenance)) return;
  await connection.execute(
    "UPDATE dnd5e.entities SET import_revision = ?, official = ? WHERE id = ?",
    [provenance.revision, JSON.stringify(provenance.official), stored.id]
  );
}

export async function replaceImportedEntityTags(
  connection: PoolConnection,
  entityId: number,
  tags: EntityTagDB[]
): Promise<void> {
  await connection.execute(`DELETE FROM dnd5e.entity_tags WHERE entity_id = ?`, [entityId]);
  await writeImportedEntityTags(connection, entityId, tags);
}

const tagCollator = new Intl.Collator("en", { sensitivity: "base" });

/** The table keeps the first of two tags that differ only in letter case or accents. */
const distinctTags = (tags: EntityTagDB[]): EntityTagDB[] => tags.filter((tag, index) => tags.findIndex(other =>
  other.tag_type === tag.tag_type && tagCollator.compare(other.tag, tag.tag) === 0) === index);

export async function writeImportedEntityTags(
  connection: PoolConnection,
  entityId: number,
  tags: EntityTagDB[]
): Promise<void> {
  for (const tag of distinctTags(tags)) {
    await connection.execute(
      `INSERT IGNORE INTO dnd5e.entity_tags (entity_id, tag_type, tag) VALUES (?, ?, ?)`,
      [entityId, tag.tag_type, tag.tag]
    );
  }
}
