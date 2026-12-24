import type { CompendiumViewer } from "../compendiumScope.js";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type { CompendiumGmState } from "shared/domain/compendiumScope.js";

type Queryable = Pool | PoolConnection;

export type EntityViewer = CompendiumViewer;

// Reads filter with these fragments, which hold no input: the campaign the read is in (or NULL for
// a GM's library read) is bound once as the derived row `cs`, so its value is the first placeholder
// after the SELECT list. They expect the core entity row aliased as `c`. An entity is available in a
// campaign when it is in every campaign ('all') or listed for it (an entity_campaigns row, ev); its
// visibility there is that row's flag, else an 'all' entity's library default.

/** Joins after `FROM core.entities c ...`; binds the campaign. */
export const ENTITY_SCOPE_JOIN = `CROSS JOIN (SELECT CAST(? AS SIGNED) AS id) cs
  LEFT JOIN core.entity_campaigns ev ON ev.entity_id = c.id AND ev.campaign_id = cs.id`;

const ENTITY_HIDDEN = "COALESCE(ev.is_hidden, c.is_hidden)";

/** The WHERE condition for what the viewer may browse in the read's campaign. */
export function entityVisibleTo(viewer: EntityViewer): string {
  const available = "(c.availability = 'all' OR ev.entity_id IS NOT NULL)";
  return viewer.isGm ? available : `${available} AND ${ENTITY_HIDDEN} = 0`;
}

/** The scope columns a GM read maps with `mapEntityScope`. */
export const ENTITY_SCOPE_COLUMNS = `${ENTITY_HIDDEN} AS scoped_hidden, c.is_hidden AS library_hidden,
  (c.availability = 'all' AND ev.is_hidden IS NOT NULL) AS overridden,
  IF(c.availability = 'listed', (SELECT GROUP_CONCAT(l.campaign_id ORDER BY l.campaign_id)
    FROM core.entity_campaigns l WHERE l.entity_id = c.id), NULL) AS campaign_ids`;

/** The GM state of a row read with ENTITY_SCOPE_COLUMNS. */
export function mapEntityScope(row: RowDataPacket): CompendiumGmState {
  const campaignIds = row.campaign_ids === null || row.campaign_ids === undefined
    ? undefined
    : String(row.campaign_ids).split(",").map(Number);
  if (campaignIds !== undefined) return { hidden: Boolean(row.scoped_hidden), campaignIds };
  return {
    hidden: Boolean(row.scoped_hidden),
    libraryHidden: Boolean(row.library_hidden),
    ...(row.overridden ? { overridden: true as const } : {}),
  };
}

// ─── Campaign writes (GM) ─────────────────────────────────────────────────────

/** What a write needs to know about an entity, read under its core row lock. */
export interface EntityLockDB {
  availability: "all" | "listed";
  libraryHidden: boolean;
  /** Its campaign rows: an 'all' entity's overrides or a 'listed' entity's campaigns, by campaign. */
  rows: Map<number, boolean>;
}

/** Locks the core entity row and its campaign rows; null when the entity does not exist or is soft-deleted. */
export async function lockEntityScope(db: Queryable, id: number): Promise<EntityLockDB | null> {
  const [entities] = await db.execute<RowDataPacket[]>(
    // The template row is locked after the core row (the lock order of a delete); a soft-deleted one is gone.
    `SELECT c.availability, c.is_hidden FROM core.entities c LEFT JOIN dnd5e.entities e ON e.id = c.id
     WHERE c.id = ? AND e.deleted_at IS NULL FOR UPDATE`,
    [id]
  );
  const entity = entities[0];
  if (!entity) return null;
  const [rows] = await db.execute<RowDataPacket[]>(
    "SELECT campaign_id, is_hidden FROM core.entity_campaigns WHERE entity_id = ? FOR UPDATE",
    [id]
  );
  return {
    availability: entity.availability as "all" | "listed",
    libraryHidden: Boolean(entity.is_hidden),
    rows: new Map(rows.map(row => [row.campaign_id as number, Boolean(row.is_hidden)])),
  };
}

/** Whether the locked entity is in the viewer's campaign (a library read reaches only 'all' entities). */
export const isInScope = (locked: EntityLockDB, viewer: EntityViewer): boolean =>
  locked.availability === "all" || (viewer.campaignId !== null && locked.rows.has(viewer.campaignId));

/** An every-campaign entity's library default (a listed entity keeps it for campaigns added later). */
export async function setEntityHidden(db: Queryable, id: number, hidden: boolean): Promise<void> {
  await db.execute("UPDATE core.entities SET is_hidden = ? WHERE id = ?", [hidden, id]);
}

/** Makes the entity available in every campaign; its campaign rows become overrides. */
export async function setEntityAvailableToAll(db: Queryable, id: number): Promise<void> {
  await db.execute("UPDATE core.entities SET availability = 'all' WHERE id = ?", [id]);
}

/** An entity's flag in one campaign: an 'all' entity's override (null removes it), a listed entity's own. */
export async function setCampaignEntityHidden(db: Queryable, id: number, campaignId: number, hidden: boolean | null): Promise<void> {
  if (hidden === null) {
    await db.execute("DELETE FROM core.entity_campaigns WHERE entity_id = ? AND campaign_id = ?", [id, campaignId]);
    return;
  }
  await db.execute(
    `INSERT INTO core.entity_campaigns (entity_id, campaign_id, is_hidden) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE is_hidden = VALUES(is_hidden)`,
    [id, campaignId, hidden]
  );
}

async function insertEntityCampaigns(db: Queryable, id: number, rows: Array<{ campaignId: number; hidden: boolean }>): Promise<void> {
  if (rows.length === 0) return;
  await db.query(
    "INSERT INTO core.entity_campaigns (entity_id, campaign_id, is_hidden) VALUES ?",
    [rows.map(row => [id, row.campaignId, row.hidden])]
  );
}

/**
 * A new entity's availability, library default and first campaign rows. It has none to replace, and
 * deleting none would lock the end of the table: two characters created at once would then block
 * each other's insert, and one of them would fail.
 */
export async function placeNewEntity(
  db: Queryable,
  id: number,
  availability: "all" | "listed",
  rows: Array<{ campaignId: number; hidden: boolean }>,
  libraryHidden: boolean
): Promise<void> {
  await db.execute("UPDATE core.entities SET availability = ?, is_hidden = ? WHERE id = ?", [availability, libraryHidden, id]);
  await insertEntityCampaigns(db, id, rows);
}

/** Replaces an entity's availability and campaign rows. */
export async function replaceEntityCampaigns(
  db: Queryable,
  id: number,
  availability: "all" | "listed",
  rows: Array<{ campaignId: number; hidden: boolean }>
): Promise<void> {
  await db.execute("UPDATE core.entities SET availability = ? WHERE id = ?", [availability, id]);
  await db.execute("DELETE FROM core.entity_campaigns WHERE entity_id = ?", [id]);
  await insertEntityCampaigns(db, id, rows);
}
