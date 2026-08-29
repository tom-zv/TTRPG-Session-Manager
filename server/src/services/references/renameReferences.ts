import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import { spellKey, type SpellRef, type SpellRenameResult } from "shared/domain/dnd5e/spell.js";
import { fetchSpellRefIndex } from "src/api/encounter/spells/spellModel.js";

// Repairs the references to a renamed catalog record: the {@tag name|source} text of the four
// Compendium families, and the names stored next to a spell's id. `official` columns keep the
// upstream text, and a repair does not mark a record as edited.

interface RecordName {
  name: string;
  source: string;
}

/** A catalog record before and after a rename or a source change, and how references without a source follow it. */
export interface RenamedRecord {
  tag: "spell";
  from: RecordName;
  to: RecordName;
  /**
   * The old name belongs to this record alone, so a reference without a source means it. Otherwise
   * such a reference stays, and resolves to the record that still has the name.
   */
  followUnsourced: boolean;
  /** Another record has the new name, so a repaired reference without a source gets one. */
  qualifyUnsourced: boolean;
}

const TAG_PATTERN = /\{@(\w+) ([^{}]*)\}/g;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The reference under its new name, or the same object when it does not mean the record. `linked`: it holds the record's id. */
export function renameReference<T extends { name: string; source?: string }>(reference: T, record: RenamedRecord, linked = false): T {
  const { from, to } = record;
  const named = same(reference.name, from.name);
  if (!linked && (!named || (reference.source ? !same(reference.source, from.source) : !record.followUnsourced))) return reference;
  // A linked reference may use an alias or the player's own label, which stays.
  const name = named ? to.name : reference.name;
  const source = reference.source || (named && record.qualifyUnsourced) ? to.source : reference.source;
  return name === reference.name && source === reference.source ? reference : { ...reference, name, source };
}

/** Rewrites the tags that mean the record. Display text stays, unless it only repeated the old name. */
export function renameTags(text: string, record: RenamedRecord): string {
  // Such a name cannot be written in a tag.
  if (/[{}|]/.test(record.to.name + record.to.source)) return text;
  return text.replace(TAG_PATTERN, (match, tag: string, body: string) => {
    if (tag.toLowerCase() !== record.tag) return match;
    const [name, source = "", display = "", ...rest] = body.split("|").map(part => part.trim());
    const reference = { name, source };
    const renamed = renameReference(reference, record);
    if (renamed === reference) return match;
    const parts = [renamed.name, renamed.source, same(display, name) ? "" : display, ...rest];
    while (parts.at(-1) === "") parts.pop();
    return `{@${tag} ${parts.join("|")}}`;
  });
}

/** renameTags on every string of a JSON value. */
function renameTagsIn<T>(value: T, record: RenamedRecord): T {
  if (typeof value === "string") return renameTags(value, record) as T;
  if (Array.isArray(value)) return value.map((entry: unknown) => renameTagsIn(entry, record)) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, renameTagsIn(entry as unknown, record)])) as T;
}

interface ReferencingIds {
  entities: Set<number>;
  items: Set<number>;
  options: Set<number>;
  spells: Set<number>;
}

const ENTITY_TEXTS = [
  { table: "dnd5e.entity_traits", from: "dnd5e.entity_traits t", owner: "t.entity_id" },
  { table: "dnd5e.entity_actions", from: "dnd5e.entity_actions t", owner: "t.entity_id" },
  {
    table: "dnd5e.entity_spellcasting_descriptions",
    from: "dnd5e.entity_spellcasting_descriptions t JOIN dnd5e.entity_spellcasting sc ON sc.id = t.spellcasting_id",
    owner: "sc.entity_id",
  },
] as const;
const SPELL_TEXTS = ["description", "higher_levels", "casting_trigger"] as const;

const escapeLike = (value: string) => value.replace(/[\\%_]/g, "\\$&");
/** Case-insensitive search of a JSON column's text. */
const jsonText = (column: string) => `CONVERT(CAST(${column} AS CHAR) USING utf8mb4) COLLATE utf8mb4_0900_ai_ci`;
const tagPattern = ({ tag, from }: RenamedRecord) => `%{@${tag} %${escapeLike(from.name)}%`;
const jsonPattern = (name: string) => `%${escapeLike(JSON.stringify(name).slice(1, -1))}%`;

async function readIds(connection: PoolConnection, sql: string, values: unknown[]): Promise<number[]> {
  const [rows] = await connection.query<Array<RowDataPacket & { id: number }>>(sql, values);
  return rows.map(row => row.id);
}

/** Records that may hold such a reference. Takes no locks; the repair checks each one again. */
async function findCandidates(connection: PoolConnection, record: RenamedRecord): Promise<ReferencingIds> {
  const text = tagPattern(record);
  const json = jsonPattern(record.from.name);
  return {
    entities: new Set(await readIds(connection, [
      ...ENTITY_TEXTS.map(({ from, owner }) => `SELECT ${owner} AS id FROM ${from} WHERE t.description LIKE ?`),
      `SELECT id FROM dnd5e.entities WHERE ${jsonText("legendary_header")} LIKE ?`,
    ].join(" UNION "), [...ENTITY_TEXTS.map(() => text), json])),
    items: new Set(await readIds(connection,
      `SELECT id FROM dnd5e.items WHERE deleted_at IS NULL
         AND (${jsonText("details->'$.description'")} LIKE ? OR ${jsonText("details->'$.spells'")} LIKE ?
           OR ${jsonText("details->'$.effects'")} LIKE ?)`, [json, json, json])),
    options: new Set(await readIds(connection,
      `SELECT id FROM dnd5e.pc_catalog_options WHERE deleted_at IS NULL AND ${jsonText("content")} LIKE ?`, [json])),
    spells: new Set(await readIds(connection,
      `SELECT id FROM dnd5e.spells WHERE deleted_at IS NULL AND (${SPELL_TEXTS.map(column => `${column} LIKE ?`).join(" OR ")})`,
      SPELL_TEXTS.map(() => text))),
  };
}

const LOCKED_TABLES = [
  ["core.entities", "entities"], ["dnd5e.entities", "entities"], ["dnd5e.items", "items"],
  ["dnd5e.pc_catalog_options", "options"], ["dnd5e.spells", "spells"],
] as const;

/** An entity save locks its entity before a spell it links to, so spells come last here too. */
async function lockCandidates(connection: PoolConnection, ids: ReferencingIds): Promise<void> {
  for (const [table, family] of LOCKED_TABLES) {
    if (ids[family].size > 0) await connection.query(`SELECT id FROM ${table} WHERE id IN (?) ORDER BY id FOR UPDATE`, [[...ids[family]]]);
  }
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Rewrites the locked candidates' text and structured names, and returns the records that changed. */
async function repairCandidates(connection: PoolConnection, ids: ReferencingIds, record: RenamedRecord): Promise<ReferencingIds> {
  const touched: ReferencingIds = { entities: new Set(), items: new Set(), options: new Set(), spells: new Set() };
  if (ids.entities.size > 0) {
    for (const { table, from, owner } of ENTITY_TEXTS) {
      const [rows] = await connection.query<Array<RowDataPacket & { id: number; owner: number; description: string }>>(
        `SELECT t.id, ${owner} AS owner, t.description FROM ${from} WHERE ${owner} IN (?) AND t.description LIKE ? FOR UPDATE`,
        [[...ids.entities], tagPattern(record)],
      );
      for (const row of rows) {
        const description = renameTags(row.description, record);
        if (description === row.description) continue;
        await connection.execute(`UPDATE ${table} SET description = ? WHERE id = ?`, [description, row.id]);
        touched.entities.add(row.owner);
      }
    }
    const [headers] = await connection.query<Array<RowDataPacket & { id: number; legendary_header: unknown }>>(
      "SELECT id, legendary_header FROM dnd5e.entities WHERE id IN (?) AND legendary_header IS NOT NULL FOR UPDATE", [[...ids.entities]],
    );
    for (const { id, legendary_header } of headers) {
      const header = renameTagsIn(legendary_header, record);
      if (sameJson(header, legendary_header)) continue;
      await connection.execute("UPDATE dnd5e.entities SET legendary_header = ? WHERE id = ?", [JSON.stringify(header), id]);
      touched.entities.add(id);
    }
  }
  if (ids.items.size > 0) {
    const [rows] = await connection.query<Array<RowDataPacket & { id: number; details: { description?: string; spells?: SpellRef[]; effects?: ItemEffect[] } }>>(
      "SELECT id, details FROM dnd5e.items WHERE id IN (?) FOR UPDATE", [[...ids.items]],
    );
    for (const { id, details } of rows) {
      const next = {
        ...details,
        ...(details.description ? { description: renameTags(details.description, record) } : {}),
        ...(details.spells ? { spells: details.spells.map(spell => renameReference(spell, record)) } : {}),
        ...(details.effects ? { effects: details.effects.map(effect => effect.kind === "spell" ? renameReference(effect, record) : effect) } : {}),
      };
      if (sameJson(next, details)) continue;
      await connection.execute("UPDATE dnd5e.items SET details = ? WHERE id = ?", [JSON.stringify(next), id]);
      touched.items.add(id);
    }
  }
  if (ids.options.size > 0) {
    const [rows] = await connection.query<Array<RowDataPacket & {
      id: number; search_text: string; content: { metadata?: { spellSuggestions?: Array<{ name: string; source: string }> } };
    }>>("SELECT id, search_text, content FROM dnd5e.pc_catalog_options WHERE id IN (?) FOR UPDATE", [[...ids.options]]);
    for (const { id, search_text, content } of rows) {
      const next = renameTagsIn(content, record);
      const suggestions = next.metadata?.spellSuggestions;
      if (next.metadata && suggestions) next.metadata.spellSuggestions = suggestions.map(spell => renameReference(spell, record));
      if (sameJson(next, content)) continue;
      await connection.execute(
        "UPDATE dnd5e.pc_catalog_options SET content = ?, search_text = ?, revision = revision + 1 WHERE id = ?",
        [JSON.stringify(next), renameTags(search_text, record), id],
      );
      touched.options.add(id);
    }
  }
  if (ids.spells.size > 0) {
    const [rows] = await connection.query<Array<RowDataPacket & { id: number } & Record<typeof SPELL_TEXTS[number], string | null>>>(
      `SELECT id, ${SPELL_TEXTS.join(", ")} FROM dnd5e.spells WHERE id IN (?) FOR UPDATE`, [[...ids.spells]],
    );
    for (const row of rows) {
      const texts = SPELL_TEXTS.map(column => row[column] === null ? null : renameTags(row[column], record));
      if (SPELL_TEXTS.every((column, index) => texts[index] === row[column])) continue;
      await connection.execute(`UPDATE dnd5e.spells SET ${SPELL_TEXTS.map(column => `${column} = ?`).join(", ")} WHERE id = ?`, [...texts, row.id]);
      touched.spells.add(row.id);
    }
  }
  return touched;
}

/** Stat block spell lists, by id, or by name where a row has none yet; those get the id. */
async function repairEntitySpells(connection: PoolConnection, entityIds: Set<number>, spellId: number, record: RenamedRecord): Promise<number[]> {
  if (entityIds.size === 0) return [];
  const [rows] = await connection.query<Array<RowDataPacket & {
    id: number; entity_id: number; spell_id: number | null; spell_name: string; spell_source: string | null;
  }>>(
    `SELECT es.id, sc.entity_id, es.spell_id, es.spell_name, es.spell_source
     FROM dnd5e.entity_spells es JOIN dnd5e.entity_spellcasting sc ON sc.id = es.spellcasting_id
     WHERE sc.entity_id IN (?) AND (es.spell_id = ? OR (es.spell_id IS NULL AND es.spell_name = ?)) FOR UPDATE`,
    [[...entityIds], spellId, record.from.name],
  );
  const touched = [];
  for (const row of rows) {
    const reference = { name: row.spell_name, source: row.spell_source ?? undefined };
    const renamed = renameReference(reference, record, row.spell_id !== null);
    if (renamed === reference) continue;
    await connection.execute("UPDATE dnd5e.entity_spells SET spell_id = ?, spell_name = ?, spell_source = ? WHERE id = ?",
      [spellId, renamed.name, renamed.source ?? null, row.id]);
    touched.push(row.entity_id);
  }
  return touched;
}

/** Sheet spells that carry the id. A sheet's own snapshot without one stays as the player has it. */
async function repairSheetSpells(connection: PoolConnection, entityIds: Set<number>, spellId: number, record: RenamedRecord): Promise<number[]> {
  if (entityIds.size === 0) return [];
  const [rows] = await connection.query<Array<RowDataPacket & { entity_id: number; build: PcBuild }>>(
    "SELECT entity_id, build FROM dnd5e.pc_sheets WHERE entity_id IN (?) AND build IS NOT NULL ORDER BY entity_id FOR UPDATE", [[...entityIds]],
  );
  const touched = [];
  for (const { entity_id, build } of rows) {
    const spellSources = build.spellSources.map(source => ({
      ...source, spells: source.spells.map(spell => spell.spellId === spellId ? renameReference(spell, record, true) : spell),
    }));
    if (sameJson(spellSources, build.spellSources)) continue;
    await connection.execute("UPDATE dnd5e.pc_sheets SET build = ?, build_revision = build_revision + 1 WHERE entity_id = ?",
      [JSON.stringify({ ...build, spellSources }), entity_id]);
    touched.push(entity_id);
  }
  return touched;
}

/** How references follow the spell to its new name or source, or null when both stay (letter case aside). */
export async function planSpellRename(
  connection: PoolConnection, id: number, from: RecordName, to: RecordName,
): Promise<RenamedRecord | null> {
  if (spellKey(from.name, from.source) === spellKey(to.name, to.source)) return null;
  const others = (await fetchSpellRefIndex(connection, [from.name, to.name])).filter(spell => spell.id !== id);
  const taken = ({ name }: RecordName) => others.some(spell =>
    [spell.name, ...spell.aliases].some(known => same(known, name)));
  return {
    tag: "spell", from: { name: from.name, source: from.source }, to: { name: to.name, source: to.source },
    followUnsourced: !taken(from), qualifyUnsourced: taken(to),
  };
}

const isDeadlock = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ER_LOCK_DEADLOCK";

/** The spell changed between the read that planned a rename and its lock. */
export class StaleRename extends Error {}

/** A write that also locks other records, retried on a deadlock. */
export async function retrySpellWrite<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await write();
    } catch (error) {
      if (attempt === 3 || !(isDeadlock(error) || error instanceof StaleRename)) throw error;
    }
  }
}

export interface SpellRename {
  counts: SpellRenameResult;
  /** Characters whose sheet changed; signal them after the commit. */
  characterIds: number[];
}

/**
 * Locks every record that may refer to a spell about to be renamed, then the spell itself, and
 * returns the repair to run once the spell is saved. Call it before locking the spell.
 */
export async function prepareSpellRename(
  connection: PoolConnection, spellId: number, record: RenamedRecord,
): Promise<() => Promise<SpellRename>> {
  const ids = await findCandidates(connection, record);
  for (const id of await readIds(connection,
    `SELECT sc.entity_id AS id FROM dnd5e.entity_spells es JOIN dnd5e.entity_spellcasting sc ON sc.id = es.spellcasting_id
       WHERE es.spell_id = ? OR (es.spell_id IS NULL AND es.spell_name = ?)
     UNION SELECT entity_id FROM dnd5e.pc_sheets
       WHERE JSON_CONTAINS(build->'$.spellSources[*].spells[*].spellId', CAST(? AS JSON))`,
    [spellId, record.from.name, String(spellId)],
  )) ids.entities.add(id);
  ids.spells.add(spellId);
  await lockCandidates(connection, ids);

  return async () => {
    const touched = await repairCandidates(connection, ids, record);
    for (const id of await repairEntitySpells(connection, ids.entities, spellId, record)) touched.entities.add(id);
    const characterIds = await repairSheetSpells(connection, ids.entities, spellId, record);
    // The saved text is the GM's; a spell that mentions itself is not another record.
    touched.spells.delete(spellId);
    const { entities, items, spells, options } = touched;
    return {
      characterIds,
      counts: {
        entities: entities.size, items: items.size, spells: spells.size, options: options.size, characters: characterIds.length,
        total: new Set([...entities, ...characterIds]).size + items.size + spells.size + options.size,
      },
    };
  };
}
