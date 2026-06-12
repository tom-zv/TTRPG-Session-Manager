import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { ENTITY_SCOPE_JOIN, entityVisibleTo } from "../entities/entityScope.js";
import type { SpellDB, SpellLockDB, SpellScopeDB, SpellSummaryDB, SpellTagDB, SpellViewer, SpellWriteDB } from "./types.js";

type Queryable = Pool | PoolConnection;

// ─── Campaign scope ───────────────────────────────────────────────────────────
// Reads filter with these fragments, which hold no input: the campaign the read is in (or NULL
// for a GM's library read) is bound once as the derived row `cs`, and its value always comes first
// in a query's values. In a campaign, a spell is available when it is in every campaign ('all') or
// listed for that campaign (a spell_campaigns row, sv). Its visibility there is that row's flag,
// else an 'all' spell's library default. Players never see a hidden spell.

const SCOPE = "CROSS JOIN (SELECT CAST(? AS SIGNED) AS id) cs";
const SCOPE_JOIN = "LEFT JOIN dnd5e.spell_campaigns sv ON sv.spell_id = s.id AND sv.campaign_id = cs.id";
const SPELL_HIDDEN = "COALESCE(sv.is_hidden, s.is_hidden)";
const fromSpells = `FROM dnd5e.spells s ${SCOPE} ${SCOPE_JOIN}`;

function visibleTo(viewer: SpellViewer): string {
  const available = "(s.availability = 'all' OR sv.spell_id IS NOT NULL)";
  return viewer.isGm ? available : `${available} AND ${SPELL_HIDDEN} = 0`;
}

const SCOPE_COLUMNS = `${SPELL_HIDDEN} AS scoped_hidden, s.is_hidden AS library_hidden,
  (s.availability = 'all' AND sv.is_hidden IS NOT NULL) AS overridden,
  IF(s.availability = 'listed', (SELECT GROUP_CONCAT(c.campaign_id ORDER BY c.campaign_id)
    FROM dnd5e.spell_campaigns c WHERE c.spell_id = s.id), NULL) AS campaign_ids`;

const mapScope = (row: RowDataPacket): SpellScopeDB => ({
  is_hidden: Boolean(row.scoped_hidden),
  library_hidden: Boolean(row.library_hidden),
  overridden: Boolean(row.overridden),
  campaign_ids: row.campaign_ids === null || row.campaign_ids === undefined
    ? null
    : String(row.campaign_ids).split(",").map(Number),
});

const WRITE_COLUMNS = [
  "name",
  "source",
  "page",
  "level",
  "school",
  "ritual",
  "concentration",
  "casting_time",
  "casting_unit",
  "casting_trigger",
  "range_text",
  "range_feet",
  "comp_v",
  "comp_s",
  "comp_m",
  "material",
  "material_cost_cp",
  "material_consumed",
  "duration",
  "description",
  "higher_levels",
] as const satisfies ReadonlyArray<keyof SpellWriteDB>;

const writeValues = (spell: SpellWriteDB) => WRITE_COLUMNS.map(column => spell[column]);

export async function findSpellIdByNameSource(
  db: Queryable,
  name: string,
  source: string,
  options: { forUpdate?: boolean } = {}
): Promise<{ id: number; locallyEdited: boolean } | undefined> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT id, locally_edited FROM dnd5e.spells WHERE name = ? AND source = ?${options.forUpdate ? " FOR UPDATE" : ""}`,
    [name, source]
  );
  return rows[0] ? { id: rows[0].id as number, locallyEdited: Boolean(rows[0].locally_edited) } : undefined;
}

// locallyEdited: true for spells made in the app, so an import never overwrites them. Without a
// placement (imports) the spell is in every campaign and shown.
export async function insertSpell(
  db: Queryable,
  spell: SpellWriteDB,
  locallyEdited = false,
  placement: { campaignIds: number[] | null; hidden: boolean } = { campaignIds: null, hidden: false }
): Promise<number> {
  const [result] = await db.execute<ResultSetHeader>(
    `INSERT INTO dnd5e.spells (${WRITE_COLUMNS.join(", ")}, locally_edited, availability, is_hidden)
     VALUES (${WRITE_COLUMNS.map(() => "?").join(", ")}, ?, ?, ?)`,
    [...writeValues(spell), locallyEdited, placement.campaignIds === null ? "all" : "listed", placement.hidden]
  );
  if (placement.campaignIds !== null) {
    await insertSpellCampaigns(db, result.insertId, placement.campaignIds.map(campaignId => ({ campaignId, hidden: placement.hidden })));
  }
  return result.insertId;
}

export async function deleteSpell(db: Queryable, id: number): Promise<boolean> {
  const [result] = await db.execute<ResultSetHeader>("DELETE FROM dnd5e.spells WHERE id = ?", [id]);
  return result.affectedRows > 0;
}

export const isDuplicateEntryError = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ER_DUP_ENTRY";

// locallyEdited: true for edits made in the app, false when an import overwrites the row.
export async function updateSpell(
  db: Queryable,
  id: number,
  spell: SpellWriteDB,
  locallyEdited: boolean
): Promise<void> {
  await db.execute(
    `UPDATE dnd5e.spells SET ${WRITE_COLUMNS.map(column => `${column} = ?`).join(", ")}, locally_edited = ? WHERE id = ?`,
    [...writeValues(spell), locallyEdited, id]
  );
}

export async function replaceSpellTags(db: Queryable, spellId: number, tags: SpellTagDB[]): Promise<void> {
  await db.execute("DELETE FROM dnd5e.spell_tags WHERE spell_id = ?", [spellId]);
  if (tags.length === 0) return;
  await db.query(
    "INSERT INTO dnd5e.spell_tags (spell_id, tag_type, tag) VALUES ?",
    [tags.map(tag => [spellId, tag.tag_type, tag.tag])]
  );
}

// Name, source and aliases of every spell: enough to resolve references (shared resolveSpell).
export async function fetchSpellRefIndex(
  db: Queryable
): Promise<Array<{ id: number; name: string; source: string; aliases: string[] }>> {
  const [spells] = await db.query<RowDataPacket[]>("SELECT id, name, source FROM dnd5e.spells");
  const [aliases] = await db.query<RowDataPacket[]>(
    "SELECT spell_id, tag FROM dnd5e.spell_tags WHERE tag_type = 'alias'"
  );
  const aliasesById = new Map<number, string[]>();
  for (const row of aliases) {
    const list = aliasesById.get(row.spell_id as number) ?? [];
    list.push(row.tag as string);
    aliasesById.set(row.spell_id as number, list);
  }
  return spells.map(row => ({
    id: row.id as number,
    name: row.name as string,
    source: row.source as string,
    aliases: aliasesById.get(row.id as number) ?? [],
  }));
}

const mapSpellRow = (row: RowDataPacket): SpellDB => ({
  ...mapScope(row),
  id: row.id as number,
  name: row.name as string,
  source: row.source as string,
  page: row.page as number | null,
  level: row.level as number,
  school: row.school as SpellDB["school"],
  ritual: Boolean(row.ritual),
  concentration: Boolean(row.concentration),
  casting_time: row.casting_time as string,
  casting_unit: row.casting_unit as SpellDB["casting_unit"],
  casting_trigger: row.casting_trigger as string | null,
  range_text: row.range_text as string,
  range_feet: row.range_feet as number | null,
  comp_v: Boolean(row.comp_v),
  comp_s: Boolean(row.comp_s),
  comp_m: Boolean(row.comp_m),
  material: row.material as string | null,
  material_cost_cp: row.material_cost_cp as number | null,
  material_consumed: Boolean(row.material_consumed),
  duration: row.duration as string,
  description: row.description as string,
  higher_levels: row.higher_levels as string | null,
  locally_edited: Boolean(row.locally_edited),
  created_at: row.created_at as Date,
  updated_at: row.updated_at as Date,
});

export interface SpellWithTags {
  spell: SpellDB;
  tags: SpellTagDB[];
}

export interface SpellSummaryWithTags {
  spell: SpellSummaryDB;
  tags: SpellTagDB[];
}

// The catalog never reads full text or detail-only tags.
export async function fetchAllSpells(db: Queryable, viewer: SpellViewer): Promise<SpellSummaryWithTags[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT s.id, s.name, s.source, s.level, s.school, s.ritual, s.concentration, s.casting_time, s.casting_unit,
            s.comp_v, s.comp_s, s.comp_m, ${SCOPE_COLUMNS}
     ${fromSpells} WHERE ${visibleTo(viewer)} ORDER BY s.level, s.name`,
    [viewer.campaignId]
  );
  const [tagRows] = await db.query<RowDataPacket[]>(
    `SELECT t.spell_id, t.tag_type, t.tag FROM dnd5e.spell_tags t
     JOIN dnd5e.spells s ON s.id = t.spell_id ${SCOPE} ${SCOPE_JOIN}
     WHERE t.tag_type IN ('class', 'damage', 'save', 'alias') AND ${visibleTo(viewer)} ORDER BY t.tag`,
    [viewer.campaignId]
  );

  const tagsById = new Map<number, SpellTagDB[]>();
  for (const row of tagRows) {
    const list = tagsById.get(row.spell_id as number) ?? [];
    list.push({ tag_type: row.tag_type as SpellTagDB["tag_type"], tag: row.tag as string });
    tagsById.set(row.spell_id as number, list);
  }
  return rows.map(row => ({ spell: {
    id: row.id as number, name: row.name as string, source: row.source as string,
    level: row.level as number, school: row.school as SpellSummaryDB["school"],
    ritual: Boolean(row.ritual), concentration: Boolean(row.concentration),
    casting_time: row.casting_time as string, casting_unit: row.casting_unit as SpellSummaryDB["casting_unit"],
    comp_v: Boolean(row.comp_v), comp_s: Boolean(row.comp_s), comp_m: Boolean(row.comp_m),
    ...mapScope(row),
  }, tags: tagsById.get(row.id as number) ?? [] }));
}

/** The spell as the viewer sees it in the read's campaign, or null when it is not available there. */
export async function fetchSpellById(db: Queryable, id: number, viewer: SpellViewer): Promise<SpellWithTags | null> {
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT s.*, ${SCOPE_COLUMNS} ${fromSpells} WHERE s.id = ? AND ${visibleTo(viewer)}`,
    [viewer.campaignId, id]
  );
  if (rows.length === 0) return null;

  const [tagRows] = await db.execute<RowDataPacket[]>(
    "SELECT tag_type, tag FROM dnd5e.spell_tags WHERE spell_id = ? ORDER BY tag",
    [id]
  );
  return {
    spell: mapSpellRow(rows[0]),
    tags: tagRows.map(row => ({ tag_type: row.tag_type as SpellTagDB["tag_type"], tag: row.tag as string })),
  };
}

// ─── Campaign writes (GM) ─────────────────────────────────────────────────────

/** Locks a spell row for a write. */
export async function lockSpell(db: Queryable, id: number): Promise<SpellLockDB | null> {
  const [rows] = await db.execute<RowDataPacket[]>(
    "SELECT id, availability, is_hidden FROM dnd5e.spells WHERE id = ? FOR UPDATE",
    [id]
  );
  const row = rows[0];
  return row
    ? { id: row.id as number, availability: row.availability as "all" | "listed", library_hidden: Boolean(row.is_hidden) }
    : null;
}

/** A spell's campaign rows (overrides or its list), locked for a change of its campaigns. */
export async function lockSpellCampaigns(db: Queryable, id: number): Promise<Map<number, boolean>> {
  const [rows] = await db.execute<RowDataPacket[]>(
    "SELECT campaign_id, is_hidden FROM dnd5e.spell_campaigns WHERE spell_id = ? FOR UPDATE",
    [id]
  );
  return new Map(rows.map(row => [row.campaign_id as number, Boolean(row.is_hidden)]));
}

/** An every-campaign spell's library default (a listed spell keeps it as the default for campaigns added later). */
export async function setSpellHidden(db: Queryable, id: number, hidden: boolean): Promise<void> {
  await db.execute("UPDATE dnd5e.spells SET is_hidden = ? WHERE id = ?", [hidden, id]);
}

/** A spell's flag in one campaign: an 'all' spell's override (null removes it), a listed spell's own. */
export async function setCampaignSpellHidden(db: Queryable, id: number, campaignId: number, hidden: boolean | null): Promise<void> {
  if (hidden === null) {
    await db.execute("DELETE FROM dnd5e.spell_campaigns WHERE spell_id = ? AND campaign_id = ?", [id, campaignId]);
    return;
  }
  await db.execute(
    `INSERT INTO dnd5e.spell_campaigns (spell_id, campaign_id, is_hidden) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE is_hidden = VALUES(is_hidden)`,
    [id, campaignId, hidden]
  );
}

async function insertSpellCampaigns(db: Queryable, id: number, rows: Array<{ campaignId: number; hidden: boolean }>): Promise<void> {
  if (rows.length === 0) return;
  await db.query(
    "INSERT INTO dnd5e.spell_campaigns (spell_id, campaign_id, is_hidden) VALUES ?",
    [rows.map(row => [id, row.campaignId, row.hidden])]
  );
}

/** Replaces a spell's availability and campaign rows. */
export async function replaceSpellCampaigns(
  db: Queryable,
  id: number,
  availability: "all" | "listed",
  rows: Array<{ campaignId: number; hidden: boolean }>
): Promise<void> {
  await db.execute("UPDATE dnd5e.spells SET availability = ? WHERE id = ?", [availability, id]);
  await db.execute("DELETE FROM dnd5e.spell_campaigns WHERE spell_id = ?", [id]);
  await insertSpellCampaigns(db, id, rows);
}

export interface SpellCasterDB {
  id: number;
  name: string;
}

const AFFECTED_ENTITY_SCOPE = `(s.availability = 'all' OR c.availability = 'all' OR EXISTS (
  SELECT 1 FROM dnd5e.spell_campaigns spell_campaign
  JOIN core.entity_campaigns entity_campaign ON entity_campaign.campaign_id = spell_campaign.campaign_id
  WHERE spell_campaign.spell_id = s.id AND entity_campaign.entity_id = c.id
))`;

// Entity lists match by spell name or alias. A list entry without a source matches any source.
// The read either uses one campaign or finds entities that share any campaign with the spell.
export async function fetchSpellCasters(
  db: Queryable,
  names: string[],
  source: string,
  scope: { campaignId: number | null } | { spellId: number }
): Promise<SpellCasterDB[]> {
  const inCampaign = "campaignId" in scope;
  const scopeJoin = inCampaign ? ENTITY_SCOPE_JOIN : "JOIN dnd5e.spells s ON s.id = ?";
  const available = inCampaign ? entityVisibleTo({ isGm: true, campaignId: scope.campaignId }) : AFFECTED_ENTITY_SCOPE;
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT DISTINCT c.id, c.name
     FROM dnd5e.entity_spells es
     JOIN dnd5e.entity_spellcasting sc ON sc.id = es.spellcasting_id
     JOIN core.entities c ON c.id = sc.entity_id
     ${scopeJoin}
     WHERE es.spell_name IN (?) AND (es.spell_source IS NULL OR es.spell_source = ?)
       AND ${available}
     ORDER BY c.name`,
    [inCampaign ? scope.campaignId : scope.spellId, names, source]
  );
  return rows.map(row => ({ id: row.id as number, name: row.name as string }));
}
