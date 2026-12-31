import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import type { PcCatalogOptionDetail, PcCatalogSpellList } from "shared/DTO/pcCatalog/types.js";
import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import { buildSpellLookup, spellKey, type SpellInput, type SpellListQuery, type SpellRef, type SpellUsage } from "shared/domain/dnd5e/spell.js";
import { pcCatalogOptionVisibility, pcCatalogOriginSql } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { formerSpellName, identifySpell, type SpellRefEntry } from "src/imports/5etools/convert/spell-references.js";
import { ENTITY_SCOPE_JOIN, entityVisibleTo } from "../entities/entityScopeModel.js";
import type { SpellDB, SpellLockDB, SpellScopeDB, SpellSummaryDB, SpellTagDB, SpellViewer, SpellWriteDB } from "./types.js";

type Queryable = Pool | PoolConnection;

// ─── Campaign scope ───────────────────────────────────────────────────────────
// Reads filter with these fragments, which hold no input: the campaign the read is in (or NULL
// for a GM's library read) is bound once as the derived row `cs`, and its value always comes first
// in a query's values. In a campaign, a spell is available when it is in every campaign ('all') or
// listed for that campaign (a spell_campaigns row, sv). Its visibility there is that row's flag,
// else an 'all' spell's library default. Players never see a hidden spell, and nobody a deleted one.

const SCOPE = "CROSS JOIN (SELECT CAST(? AS SIGNED) AS id) cs";
const SCOPE_JOIN = "LEFT JOIN dnd5e.spell_campaigns sv ON sv.spell_id = s.id AND sv.campaign_id = cs.id";
const SPELL_HIDDEN = "COALESCE(sv.is_hidden, s.is_hidden)";
const fromSpells = `FROM dnd5e.spells s ${SCOPE} ${SCOPE_JOIN}`;

function visibleTo(viewer: SpellViewer): string {
  const available = "s.deleted_at IS NULL AND (s.availability = 'all' OR sv.spell_id IS NOT NULL)";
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
  "cast_rules",
] as const satisfies ReadonlyArray<keyof SpellWriteDB>;

const writeValues = (spell: SpellWriteDB) => WRITE_COLUMNS.map(column => column === "cast_rules" ? JSON.stringify(spell[column]) : spell[column]);

/** The live spell with this name and source. */
export async function findSpellIdByNameSource(db: Queryable, name: string, source: string): Promise<number | undefined> {
  const [rows] = await db.execute<RowDataPacket[]>(
    "SELECT id FROM dnd5e.spells WHERE name = ? AND source = ? AND deleted_at IS NULL",
    [name, source]
  );
  return rows[0]?.id as number | undefined;
}

/**
 * The row an imported spell updates, also a deleted one: the one with its key, or else a live one with
 * the same name and source that was imported before spells had keys. A spell made in the app also has
 * no key, but is always marked as edited.
 */
export async function findImportedSpellId(db: Queryable, importKey: string, name: string, source: string): Promise<number | undefined> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT id FROM dnd5e.spells
     WHERE import_key = ? OR (import_key IS NULL AND locally_edited = 0 AND deleted_at IS NULL AND name = ? AND source = ?)
     ORDER BY import_key IS NULL LIMIT 1`,
    [importKey, name, source]
  );
  return rows[0]?.id as number | undefined;
}

/** Records what an import read; the live columns are written separately. */
export async function setSpellOfficial(db: Queryable, id: number, importKey: string, official: SpellInput, revision: string | null): Promise<void> {
  await db.execute(
    "UPDATE dnd5e.spells SET import_key = ?, official = ?, import_revision = ? WHERE id = ?",
    [importKey, JSON.stringify(official), revision, id]
  );
}

// locallyEdited: true for spells made in the app, so an import never overwrites them. Without a
// placement (imports) the spell is in every campaign and shown.
export async function insertSpell(
  db: Queryable,
  spell: SpellWriteDB,
  locallyEdited = false,
  placement: { campaignIds: number[] | null; hidden: boolean } = { campaignIds: null, hidden: false },
  derivedFromId: number | null = null
): Promise<number> {
  const [result] = await db.execute<ResultSetHeader>(
    `INSERT INTO dnd5e.spells (${WRITE_COLUMNS.join(", ")}, locally_edited, availability, is_hidden, derived_from_id)
     VALUES (${WRITE_COLUMNS.map(() => "?").join(", ")}, ?, ?, ?, ?)`,
    [...writeValues(spell), locallyEdited, placement.campaignIds === null ? "all" : "listed", placement.hidden, derivedFromId]
  );
  if (placement.campaignIds !== null) {
    await insertSpellCampaigns(db, result.insertId, placement.campaignIds.map(campaignId => ({ campaignId, hidden: placement.hidden })));
  }
  return result.insertId;
}

export async function softDeleteSpell(db: Queryable, id: number): Promise<void> {
  await db.execute("UPDATE dnd5e.spells SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?", [id]);
}

// For content that changed: it advances the revision. locallyEdited: true for edits made in the app, false when an import overwrites the row.
export async function updateSpell(
  db: Queryable,
  id: number,
  spell: SpellWriteDB,
  locallyEdited: boolean
): Promise<void> {
  await db.execute(
    `UPDATE dnd5e.spells SET ${WRITE_COLUMNS.map(column => `${column} = ?`).join(", ")}, locally_edited = ?, revision = revision + 1 WHERE id = ?`,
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

// What resolves references (shared resolveSpell), of every live spell or only those that may match `names`.
export async function fetchSpellRefIndex(db: Queryable, names?: string[]): Promise<(SpellRefEntry & { importKey: string | null; edited: boolean })[]> {
  if (names?.length === 0) return [];
  const [spells] = await db.query<RowDataPacket[]>(
    `SELECT id, name, source, import_key, locally_edited FROM dnd5e.spells WHERE deleted_at IS NULL${names ? ` AND (name IN (?)
       OR id IN (SELECT spell_id FROM dnd5e.spell_tags WHERE tag_type = 'alias' AND tag IN (?))
       OR SUBSTRING_INDEX(import_key, '|', 1) IN (?))` : ""} ORDER BY id`,
    names ? [names, names, names.map(name => name.trim().toLowerCase())] : []
  );
  if (spells.length === 0) return [];
  const [aliases] = await db.query<RowDataPacket[]>(
    "SELECT spell_id, tag FROM dnd5e.spell_tags WHERE tag_type = 'alias' AND spell_id IN (?)",
    [spells.map(row => row.id as number)]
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
    importKey: row.import_key as string | null,
    edited: Boolean(row.locally_edited),
    formerly: formerSpellName(row as { import_key: string | null; name: string; source: string }),
  }));
}

interface LinkedSpell {
  spellId: number | null;
  name: string;
  source: string | null;
}

/**
 * Ties a stat block's spell names to catalog spells, for a write that replaces its spell lists. Call
 * it before the old rows go: a name that stays keeps its spell, also a deleted one. A renamed
 * imported spell's upstream name (a re-import) is stored under the new one.
 */
export async function createSpellLinker(db: Queryable, entityId: number, refs: SpellRef[]): Promise<(ref: SpellRef) => LinkedSpell> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT es.spell_id, es.spell_name, es.spell_source, s.deleted_at IS NULL AS live
     FROM dnd5e.entity_spells es
     JOIN dnd5e.entity_spellcasting sc ON sc.id = es.spellcasting_id
     JOIN dnd5e.spells s ON s.id = es.spell_id
     WHERE sc.entity_id = ?`,
    [entityId]
  );
  const stored = new Map(rows.map(row => [
    spellKey(row.spell_name as string, (row.spell_source as string | null) ?? undefined),
    { id: row.spell_id as number, live: Boolean(row.live) },
  ]));
  const lookup = buildSpellLookup(await fetchSpellRefIndex(db, [...new Set(refs.map(ref => ref.name))]));

  return ref => {
    const asWritten = { name: ref.name, source: ref.source ?? null };
    const previous = stored.get(spellKey(ref.name, ref.source));
    if (previous?.live) return { spellId: previous.id, ...asWritten };
    const spell = identifySpell(lookup, ref);
    if (!spell) return { spellId: previous?.id ?? null, ...asWritten };
    const name = ref.name.trim().toLowerCase();
    const current = [spell.name, ...spell.aliases].some(known => known.trim().toLowerCase() === name)
      && (!ref.source || ref.source.trim().toLowerCase() === spell.source.toLowerCase());
    return current
      ? { spellId: spell.id, ...asWritten }
      : { spellId: spell.id, name: spell.name, source: ref.source ? spell.source : null };
  };
}

/** Fills the missing ids of stored stat block spells, after a spell import. */
export async function linkEntitySpells(db: Queryable): Promise<void> {
  const [rows] = await db.query<RowDataPacket[]>("SELECT id, spell_name, spell_source FROM dnd5e.entity_spells WHERE spell_id IS NULL");
  const lookup = buildSpellLookup(await fetchSpellRefIndex(db));
  const rowsBySpell = new Map<number, number[]>();
  for (const row of rows) {
    const spell = identifySpell(lookup, { name: row.spell_name as string, source: (row.spell_source as string | null) ?? undefined });
    if (spell) rowsBySpell.set(spell.id, [...rowsBySpell.get(spell.id) ?? [], row.id as number]);
  }
  for (const [spellId, ids] of rowsBySpell) {
    await db.query("UPDATE dnd5e.entity_spells SET spell_id = ? WHERE id IN (?) AND spell_id IS NULL", [spellId, ids]);
  }
}

const mapWriteColumns = (row: RowDataPacket): SpellWriteDB => ({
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
  cast_rules: row.cast_rules as SpellWriteDB["cast_rules"],
});

const mapSpellRow = (row: RowDataPacket): SpellDB => ({
  ...mapScope(row),
  ...mapWriteColumns(row),
  id: row.id as number,
  import_key: row.import_key as string | null,
  revision: row.revision as number,
  derived_from_id: row.derived_from_id as number | null,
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
export async function fetchAllSpells(db: Queryable, viewer: SpellViewer, filter: SpellListQuery = {}, expanded: number[] = []): Promise<SpellSummaryWithTags[]> {
  const conditions = [visibleTo(viewer)];
  const values: Array<string | number | number[]> = [];
  if (filter.origin !== undefined) {
    conditions.push("IF(s.import_key IS NULL, 'homebrew', IF(s.locally_edited, 'edited', 'imported')) = ?");
    values.push(filter.origin);
  }
  if (filter.source !== undefined) {
    conditions.push("s.source = ?");
    values.push(filter.source);
  }
  if (filter.listOptionId !== undefined) {
    // A list the viewer cannot see is empty.
    if ((await fetchListOptionIds(db, viewer, [filter.listOptionId])).length === 0) return [];
    const plain = "EXISTS (SELECT 1 FROM dnd5e.spell_list_entries l WHERE l.spell_id = s.id AND l.option_id = ?)";
    conditions.push(expanded.length ? `(${plain} OR s.id IN (?))` : plain);
    values.push(filter.listOptionId);
    if (expanded.length) values.push(expanded);
  }
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT s.id, s.name, s.source, s.level, s.school, s.ritual, s.concentration, s.casting_time, s.casting_unit,
            s.comp_v, s.comp_s, s.comp_m, s.import_key, s.locally_edited, ${SCOPE_COLUMNS}
     ${fromSpells} WHERE ${conditions.join(" AND ")} ORDER BY s.level, s.name`,
    [viewer.campaignId, ...values]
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
    import_key: row.import_key as string | null, locally_edited: Boolean(row.locally_edited),
    ...mapScope(row),
  }, tags: tagsById.get(row.id as number) ?? [] }));
}

/** Player-visible official printings for prewritten spellbook pages. Two reads for any number of books. */
export async function readImportedSpellPages(db: Queryable, campaignId: number | null, keys: string[]): Promise<Map<string, SpellWithTags>> {
  if (!keys.length) return new Map();
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT s.*, ${SCOPE_COLUMNS} ${fromSpells}
     WHERE s.import_key IN (?) AND s.locally_edited = 0 AND ${visibleTo({ campaignId, isGm: false })}`,
    [campaignId, keys],
  );
  if (!rows.length) return new Map();
  const pages = new Map<number, SpellWithTags>(rows.map(row => [row.id as number, { spell: mapSpellRow(row), tags: [] }]));
  const [tags] = await db.query<RowDataPacket[]>(
    "SELECT spell_id, tag_type, tag FROM dnd5e.spell_tags WHERE spell_id IN (?) ORDER BY tag",
    [[...pages.keys()]],
  );
  for (const row of tags) pages.get(row.spell_id as number)?.tags.push({ tag_type: row.tag_type as SpellTagDB["tag_type"], tag: row.tag as string });
  return new Map([...pages.values()].map(page => [page.spell.import_key!, page]));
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

/** Only unedited, imported spells visible to players can supply special Paladin effects. */
export async function readPaladinSpellPrintings(db: Queryable, ids: number[], campaignId: number) {
  type Printing = Pick<SpellDB, "id" | "name" | "source" | "level">;
  if (!ids.length) return new Map<number, Printing>();
  const [rows] = await db.query<(Printing & RowDataPacket)[]>(
    `SELECT s.id, s.name, s.source, s.level ${fromSpells}
     WHERE s.id IN (?) AND s.import_key IS NOT NULL AND s.locally_edited = 0 AND ${visibleTo({ campaignId, isGm: false })}`,
    [campaignId, ids],
  );
  return new Map<number, Printing>(rows.map(row => [row.id, row]));
}

/** What reading the effect that a spell leaves takes. */
export type SpellEffectRow = Pick<SpellDB, "id" | "name" | "source" | "level" | "revision" | "import_key" | "concentration" | "locally_edited"> & { effect: unknown };

/** The spells that leave an effect and that the viewer may read, in one statement without their text. */
export async function fetchSpellEffects(db: Queryable, viewer: SpellViewer, ids?: readonly number[]): Promise<SpellEffectRow[]> {
  if (ids?.length === 0) return [];
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT s.id, s.name, s.source, s.level, s.revision, s.import_key, s.concentration, s.locally_edited, s.cast_rules->'$.effect' AS effect
     ${fromSpells} WHERE ${visibleTo(viewer)} AND JSON_CONTAINS_PATH(s.cast_rules, 'one', '$.effect') ${ids ? "AND s.id IN (?)" : ""} ORDER BY s.name, s.id`,
    ids ? [viewer.campaignId, ids] : [viewer.campaignId]
  );
  return rows.map(row => ({
    id: row.id as number, name: row.name as string, source: row.source as string, level: row.level as number, revision: row.revision as number,
    import_key: row.import_key as string | null, concentration: Boolean(row.concentration), locally_edited: Boolean(row.locally_edited),
    effect: row.effect as unknown,
  }));
}

/** Which of these spells the viewer may read: one statement, the same scope as fetchSpellById. */
export async function readVisibleSpellIds(db: Queryable, ids: number[], viewer: SpellViewer): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT s.id ${fromSpells} WHERE s.id IN (?) AND ${visibleTo(viewer)}`,
    [viewer.campaignId, ids]
  );
  return new Set(rows.map(row => row.id as number));
}

/** Compare only catalog printings that a player in this campaign can see. Edited and custom spells keep their identity. */
export async function readVisibleSpellPrintings(db: Queryable, ids: number[], campaignId: number | null): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT s.id, s.name ${fromSpells} WHERE s.id IN (?) AND s.import_key IS NOT NULL AND s.locally_edited = 0
      AND ${visibleTo({ campaignId, isGm: false })}`,
    [campaignId, ids],
  );
  return new Map(rows.map(row => [row.id as number, (row.name as string).trim().toLowerCase()]));
}

/** What a write needs to know about a spell, also a deleted one. lockSpell reads the same under a lock. */
export async function readSpellForWrite(db: Queryable, id: number, locking = ""): Promise<SpellLockDB | null> {
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT * FROM dnd5e.spells WHERE id = ? ${locking}`, [id]);
  const row = rows[0];
  if (!row) return null;
  const [tags] = await db.execute<RowDataPacket[]>(`SELECT tag_type, tag FROM dnd5e.spell_tags WHERE spell_id = ? ORDER BY tag ${locking}`, [id]);
  return {
    id: row.id as number,
    availability: row.availability as "all" | "listed",
    library_hidden: Boolean(row.is_hidden),
    locally_edited: Boolean(row.locally_edited),
    official: row.official as SpellInput | null,
    spell: mapWriteColumns(row),
    tags: tags.map(tag => ({ tag_type: tag.tag_type as SpellTagDB["tag_type"], tag: tag.tag as string })),
    deleted: row.deleted_at !== null,
  };
}

/** Locks a spell row for a write, also a deleted one. */
export const lockSpell = (db: Queryable, id: number): Promise<SpellLockDB | null> => readSpellForWrite(db, id, "FOR UPDATE");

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

// ─── Spell lists ──────────────────────────────────────────────────────────────

export type ExpansionOption = Pick<PcCatalogOptionDetail, "id" | "kind" | "origin" | "metadata"> & {
  parentId: number | null;
};

/** Read just the rules of the visible owners and casting list, in the caller's transaction. */
export async function fetchExpansionOptions(db: Queryable, viewer: SpellViewer, ids: number[]): Promise<ExpansionOption[]> {
  const visible = pcCatalogOptionVisibility("o", { campaignId: viewer.campaignId, includeHidden: viewer.isGm });
  const [rows] = await db.query<(RowDataPacket & ExpansionOption)[]>(
    `SELECT o.id, o.kind, ${pcCatalogOriginSql("o")} AS origin, o.content->'$.metadata' AS metadata, r.target_id AS parentId
     FROM dnd5e.pc_catalog_options o
     LEFT JOIN dnd5e.pc_catalog_relations r ON r.option_id = o.id AND r.relation = 'parent'
     WHERE o.id IN (?) AND ${visible.sql}`, [ids, ...visible.params],
  );
  return rows;
}

/** Class expansions follow current list memberships, including GM additions, never display tags or subclass lists. */
export async function fetchExpandedSpellIds(
  db: Queryable, viewer: SpellViewer, lists: PcCatalogSpellList[], exact: number[], fallback: Map<number, string>,
): Promise<number[]> {
  const conditions: string[] = [];
  const values: Array<number | string | number[] | string[] | null> = [viewer.campaignId];
  let join = "";
  if (lists.some(list => list.classes?.length)) {
    const visible = pcCatalogOptionVisibility("o", { campaignId: viewer.campaignId, includeHidden: viewer.isGm });
    join = `LEFT JOIN dnd5e.spell_list_entries l ON l.spell_id = s.id
      LEFT JOIN dnd5e.pc_catalog_options o ON o.id = l.option_id AND o.kind = 'class' AND ${visible.sql}`;
    values.push(...visible.params);
  }
  for (const { classes, sources, levels } of lists) {
    const match = [];
    if (classes?.length) { match.push("o.name IN (?)"); values.push(classes); }
    if (sources?.length) { match.push("s.source IN (?)"); values.push(sources); }
    if (!match.length) continue;
    if (levels?.length) { match.push("s.level IN (?)"); values.push(levels); }
    conditions.push(`(${match.join(" AND ")})`);
  }
  if (exact.length) { conditions.push("s.id IN (?)"); values.push(exact); }
  for (const [id, key] of fallback) {
    conditions.push("(s.id = ? AND s.import_key = CAST(? AS BINARY))");
    values.push(id, key);
  }
  if (!conditions.length) return [];
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT DISTINCT s.id ${fromSpells} ${join} WHERE ${visibleTo(viewer)} AND (${conditions.join(" OR ")})`, values,
  );
  return rows.map(row => row.id as number);
}

/** Which of these options, or of every option with the spell on its list, are classes or subclasses the viewer sees. */
export async function fetchListOptionIds(db: Queryable, viewer: SpellViewer, of: number[] | { spellId: number }): Promise<number[]> {
  if (Array.isArray(of) && of.length === 0) return [];
  const visibility = pcCatalogOptionVisibility("o", { campaignId: viewer.campaignId, includeHidden: viewer.isGm });
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT o.id FROM dnd5e.pc_catalog_options o
     WHERE ${Array.isArray(of) ? "o.id IN (?)" : "o.id IN (SELECT option_id FROM dnd5e.spell_list_entries WHERE spell_id = ?)"}
       AND o.kind IN ('class', 'subclass') AND ${visibility.sql} ORDER BY o.id`,
    [Array.isArray(of) ? of : of.spellId, ...visibility.params]
  );
  return rows.map(row => row.id as number);
}

export async function changeSpellLists(db: Queryable, spellId: number, removed: number[], added: number[]): Promise<void> {
  if (removed.length > 0) await db.query("DELETE FROM dnd5e.spell_list_entries WHERE spell_id = ? AND option_id IN (?)", [spellId, removed]);
  if (added.length > 0) await db.query("INSERT IGNORE INTO dnd5e.spell_list_entries (spell_id, option_id) VALUES ?", [added.map(id => [spellId, id])]);
}

/** Records the lists upstream puts the spell on. One it left takes its entry along; new ones wait for linkImportedSpellLists. */
export async function replaceSpellListImports(db: Queryable, spellId: number, optionKeys: string[]): Promise<void> {
  const left = optionKeys.length > 0 ? " AND i.option_key NOT IN (?)" : "";
  const values = optionKeys.length > 0 ? [spellId, optionKeys] : [spellId];
  await db.query(
    `DELETE e FROM dnd5e.spell_list_entries e
     JOIN dnd5e.pc_catalog_options o ON o.id = e.option_id
     JOIN dnd5e.spell_list_imports i ON i.spell_id = e.spell_id AND i.option_key = o.import_key
     WHERE i.linked = 1 AND i.spell_id = ?${left}`,
    values
  );
  await db.query(`DELETE i FROM dnd5e.spell_list_imports i WHERE i.spell_id = ?${left}`, values);
  if (optionKeys.length > 0) {
    await db.query("INSERT IGNORE INTO dnd5e.spell_list_imports (spell_id, option_key) VALUES ?", [optionKeys.map(key => [spellId, key])]);
  }
}

/**
 * Turns upstream list memberships into entries where the class or subclass is imported. Each becomes
 * an entry once, so one the GM removed does not return. Run it after importing spells or PC options.
 */
export async function linkImportedSpellLists(connection: PoolConnection): Promise<void> {
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT i.spell_id, i.option_key, o.id AS option_id FROM dnd5e.spell_list_imports i
     JOIN dnd5e.pc_catalog_options o ON o.import_key = i.option_key
     WHERE i.linked = 0 AND o.kind IN ('class', 'subclass') AND o.deleted_at IS NULL`
  );
  for (let start = 0; start < rows.length; start += 1000) {
    const batch = rows.slice(start, start + 1000);
    await connection.query("INSERT IGNORE INTO dnd5e.spell_list_entries (spell_id, option_id) VALUES ?",
      [batch.map(row => [row.spell_id as number, row.option_id as number])]);
    await connection.query("UPDATE dnd5e.spell_list_imports SET linked = 1 WHERE (spell_id, option_key) IN (?)",
      [batch.map(row => [row.spell_id as number, row.option_key as string])]);
  }
}

// ─── Usage ────────────────────────────────────────────────────────────────────

type UsageScope = { campaignId: number | null } | { spellId: number };

/** A record in the read's campaign, or one that shares any campaign with the spell. Binds one value. */
function usageScope(scope: UsageScope, alias: string, campaigns: string, idColumn: string): { sql: string; value: number | null } {
  if ("campaignId" in scope) {
    return {
      sql: `(${alias}.availability = 'all' OR EXISTS (SELECT 1 FROM ${campaigns} u WHERE u.${idColumn} = ${alias}.id AND u.campaign_id = ?))`,
      value: scope.campaignId,
    };
  }
  return {
    sql: `EXISTS (SELECT 1 FROM dnd5e.spells us WHERE us.id = ? AND (us.availability = 'all' OR ${alias}.availability = 'all' OR EXISTS (
      SELECT 1 FROM dnd5e.spell_campaigns sc JOIN ${campaigns} u ON u.campaign_id = sc.campaign_id
      WHERE sc.spell_id = us.id AND u.${idColumn} = ${alias}.id)))`,
    value: scope.spellId,
  };
}

/** Whether a JSON value holds a spell reference by id, e.g. a feature's chosen spell. Attack rolls name sheet rows by text ids. */
function holdsSpellId(value: unknown, id: number): boolean {
  if (typeof value !== "object" || value === null) return false;
  return "spellId" in value && value.spellId === id || Object.values(value).some(entry => holdsSpellId(entry, id));
}

/**
 * The records that use a spell: by id, or by its name or an alias where the reference has no id. One
 * that holds a deleted spell's id is not a use of a new spell with its name. A reference without a
 * source matches any source.
 */
export async function fetchSpellUsage(db: Queryable, spell: { id: number; source: string }, names: string[], scope: UsageScope): Promise<SpellUsage> {
  const known = new Set(names.map(name => name.trim().toLowerCase()));
  const usesSpell = (ref: SpellRef) => ref.spellId === undefined
    ? known.has(ref.name.trim().toLowerCase()) && (!ref.source || ref.source.trim().toLowerCase() === spell.source.toLowerCase())
    : ref.spellId === spell.id;
  const entityScope = "campaignId" in scope
    ? { join: ENTITY_SCOPE_JOIN, joinValues: [scope.campaignId], where: entityVisibleTo({ isGm: true, campaignId: scope.campaignId }), whereValues: [] }
    : (({ sql, value }) => ({ join: "", joinValues: [], where: sql, whereValues: [value] }))(usageScope(scope, "c", "core.entity_campaigns", "entity_id"));

  const [entities] = await db.query<RowDataPacket[]>(
    `SELECT DISTINCT c.id, c.name
     FROM dnd5e.entity_spells es
     JOIN dnd5e.entity_spellcasting sc ON sc.id = es.spellcasting_id
     JOIN core.entities c ON c.id = sc.entity_id
     JOIN dnd5e.entities e ON e.id = c.id AND e.deleted_at IS NULL
     ${entityScope.join}
     WHERE (es.spell_id = ? OR (es.spell_id IS NULL AND es.spell_name IN (?) AND (es.spell_source IS NULL OR es.spell_source = ?)))
       AND ${entityScope.where}
     ORDER BY c.name, c.id`,
    [...entityScope.joinValues, spell.id, names, spell.source, ...entityScope.whereValues]
  );
  const [sheets] = await db.query<Array<RowDataPacket & { id: number; name: string; build: PcBuild }>>(
    `SELECT c.id, c.name, p.build FROM dnd5e.pc_sheets p JOIN core.entities c ON c.id = p.entity_id
     JOIN dnd5e.entities e ON e.id = c.id AND e.role = 'pc' AND e.deleted_at IS NULL ${entityScope.join}
     WHERE p.build IS NOT NULL AND ${entityScope.where} ORDER BY c.name, c.id`,
    [...entityScope.joinValues, ...entityScope.whereValues]
  );
  const itemScope = usageScope(scope, "i", "dnd5e.item_campaigns", "item_id");
  // An item names a spell in its list or in a spell effect (both carry a name, and an effect may carry the id).
  const [items] = await db.query<Array<RowDataPacket & { id: number; name: string; source: string; spells: SpellRef[] | null; effects: ItemEffect[] | null }>>(
    `SELECT i.id, i.name, i.source, i.details->'$.spells' AS spells, i.details->'$.effects' AS effects FROM dnd5e.items i
     WHERE i.deleted_at IS NULL AND (i.details->'$.spells' IS NOT NULL OR i.details->'$.effects' IS NOT NULL) AND ${itemScope.sql}
     ORDER BY i.name, i.id`,
    [itemScope.value]
  );
  const itemUsesSpell = ({ spells, effects }: { spells: SpellRef[] | null; effects: ItemEffect[] | null }) =>
    (Array.isArray(spells) && spells.some(usesSpell))
    || (Array.isArray(effects) && effects.some(effect => effect.kind === "spell" && usesSpell(effect)));
  const optionScope = usageScope(scope, "o", "dnd5e.pc_catalog_campaigns", "option_id");
  const [options] = await db.query<RowDataPacket[]>(
    `SELECT o.id, o.kind, o.name, o.source FROM dnd5e.spell_list_entries l JOIN dnd5e.pc_catalog_options o ON o.id = l.option_id
     WHERE l.spell_id = ? AND o.kind IN ('class', 'subclass') AND o.deleted_at IS NULL AND ${optionScope.sql} ORDER BY o.name, o.id`,
    [spell.id, optionScope.value]
  );
  return {
    entities: entities.map(row => ({ id: row.id as number, name: row.name as string })),
    items: items.filter(itemUsesSpell).map(({ id, name, source }) => ({ id, name, source })),
    options: options.map(row => ({
      id: row.id as number, kind: row.kind as SpellUsage["options"][number]["kind"], name: row.name as string, source: row.source as string,
    })),
    characters: sheets.filter(({ build }) => holdsSpellId(build, spell.id) || build.spellSources.some(source => source.spells.some(usesSpell)))
      .map(({ id, name }) => ({ id, name })),
  };
}

/** EFA pp. 7–8, 11. Preparation and the one-cantrip exchange use the class list. Storage also accepts reached subclass spells. */
export async function fetchArtificerSpells(
  db: PoolConnection, campaignId: number, classId: number, expanded: number[], always: number[],
) {
  const viewer = { isGm: false, campaignId };
  if (!(await fetchListOptionIds(db, viewer, [classId])).length) return [];
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT s.id, s.name, s.level, s.source, s.concentration, s.ritual,
            (s.level BETWEEN 1 AND 3 AND s.casting_unit = 'action' AND s.material_consumed = 0) AS storable
     ${fromSpells}
     WHERE ${visibleTo(viewer)} AND s.import_key IS NOT NULL AND s.locally_edited = 0 AND s.level <= 5
       AND (EXISTS (SELECT 1 FROM dnd5e.spell_list_entries l WHERE l.spell_id = s.id AND l.option_id = ?)
            OR s.id IN (?) OR (s.level > 0 AND s.id IN (?)))
     ORDER BY s.level, s.name, s.source`,
    [campaignId, classId, expanded.length ? expanded : [0], always.length ? always : [0]],
  );
  return rows.map(row => ({
    id: row.id as number, name: row.name as string, source: row.source as string, level: row.level as number, concentration: !!row.concentration,
    storable: !!row.storable, ...(row.ritual && { ritual: true as const }),
  }));
}

/** TCE's All-Purpose Tool requires membership on a published class list visible in this campaign. */
export async function fetchToolCantrips(db: PoolConnection, campaignId: number, spellId?: number) {
  const viewer = { isGm: false, campaignId };
  const visibility = pcCatalogOptionVisibility("o", { campaignId });
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT s.id, s.name, s.source, s.concentration
     ${fromSpells}
     WHERE ${visibleTo(viewer)} AND s.import_key IS NOT NULL AND s.locally_edited = 0 AND s.level = 0
       AND EXISTS (
         SELECT 1 FROM dnd5e.spell_list_entries l
         JOIN dnd5e.pc_catalog_options o ON o.id = l.option_id
         JOIN dnd5e.spell_list_imports i ON i.spell_id = l.spell_id AND i.option_key = o.import_key
         WHERE l.spell_id = s.id AND o.kind = 'class' AND o.locally_edited = 0 AND ${visibility.sql}
       ) ${spellId === undefined ? "" : "AND s.id = ?"}
     ORDER BY s.name, s.source`,
    [campaignId, ...visibility.params, ...(spellId === undefined ? [] : [spellId])],
  );
  return rows.map(row => ({
    id: row.id as number, name: row.name as string, source: row.source as string, level: 0, concentration: !!row.concentration,
  }));
}
