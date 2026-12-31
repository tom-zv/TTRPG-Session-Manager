import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { isTextSuggestion, type PcCatalogKind } from "shared/DTO/pcCatalog/types.js";
import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import type { RenameResult } from "shared/domain/dnd5e/references.js";
import { fitsReferenceTag } from "shared/domain/dnd5e/richText.js";
import { spellKey, type SpellRef } from "shared/domain/dnd5e/spell.js";
import { pcCatalogSearchText } from "src/api/compendium/pcCatalog/pcCatalogOptionModel.js";
import { notifyPcSheetChanged } from "src/api/pcSheets/pcSheetChanges.js";
import { fetchSpellRefIndex } from "src/api/compendium/spells/spellModel.js";
import type { PcCatalogContent } from "src/imports/5etools/convert/pc-catalog-converter.js";

// Repairs the references to a renamed catalog record: the {@tag name|source} text of the four
// Compendium families, and the names stored next to a spell's id. `official` columns keep the
// upstream text, and a repair does not mark a record as edited.

export interface RecordName {
  name: string;
  source: string;
  /** Options only. */
  kind?: PcCatalogKind;
}

/** A reference as its author wrote it. A part left out fits any record with the name. */
interface NameReference {
  name: string;
  source?: string;
  kind?: string;
}

/** A catalog record before and after a rename or a source change, and how incomplete references follow it. */
export type RenamedRecord = { from: RecordName; to: RecordName } & (
  | {
    tag: "spell";
    /**
     * The old name belongs to this record alone, so a reference without a source means it. Otherwise
     * such a reference stays, and resolves to the record that still has the name.
     */
    followUnsourced: boolean;
    /** Another record has the new name, so a repaired reference without a source gets one. */
    qualifyUnsourced: boolean;
  }
  | {
    tag: "item" | "option" | "creature";
    /** Other live records with the old or the new name: these families allow the same name and source twice. */
    others: RecordName[];
  }
);

const TAG_PATTERN = /\{@(\w+) ([^{}]*)\}/g;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const fits = (reference: NameReference, record: RecordName) => same(reference.name, record.name)
  && (!reference.source || same(reference.source, record.source)) && (!reference.kind || reference.kind === record.kind);

/** Whether the reference means the record under its old name, and no other record. */
export function means(reference: NameReference, record: RenamedRecord): boolean {
  if (!fits(reference, record.from)) return false;
  return record.tag === "spell"
    ? Boolean(reference.source) || record.followUnsourced
    : !record.others.some(other => fits(reference, other));
}

/** The reference under its new name, or the same object when it does not mean the record. `linked`: it holds the record's id. */
export function renameReference<T extends NameReference>(reference: T, record: RenamedRecord, linked = false): T {
  const { from, to } = record;
  if (!linked && !means(reference, record)) return reference;
  // A linked reference may use an alias or the player's own label, which stays.
  const named = same(reference.name, from.name);
  const name = named ? to.name : reference.name;
  const kind = reference.kind && to.kind;
  const qualify = named && (record.tag === "spell"
    ? record.qualifyUnsourced
    : record.others.some(other => fits({ name, source: reference.source && to.source, kind }, other)));
  const source = reference.source || qualify ? to.source : reference.source;
  const next = { name, source, ...(kind || qualify && to.kind ? { kind: to.kind } : {}) };
  // Another record already has the new name, source and kind: the repaired tag would fit both. Leave it,
  // so it keeps meaning this record, and renaming back restores the link.
  if (!linked && record.tag !== "spell" && record.others.some(other => fits({ name, source: to.source, kind: to.kind }, other))) return reference;
  return name === reference.name && source === reference.source && next.kind === reference.kind ? reference : { ...reference, ...next };
}

/** Rewrites the tags that mean the record. Display text stays, unless it only repeated the old name. */
export function renameTags(text: string, record: RenamedRecord): string {
  if (!fitsReferenceTag(record.to.name + record.to.source)) return text;
  return text.replace(TAG_PATTERN, (match, tag: string, body: string) => {
    if (tag.toLowerCase() !== record.tag) return match;
    const reference = tagReference(record, body);
    const renamed = renameReference(reference, record);
    if (renamed === reference) return match;
    const { name, source, kind, display, rest } = renamed;
    const parts = [name, source, ...(record.tag === "option" ? [kind] : []), same(display, reference.name) ? "" : display, ...rest];
    while (!parts.at(-1)) parts.pop();
    return `{@${tag} ${parts.map(part => part ?? "").join("|")}}`;
  });
}

/** The parts of a tag: an {@option} has its kind before the display text. */
function tagReference(record: RenamedRecord, body: string) {
  const [name, source = "", ...more] = body.split("|").map(part => part.trim());
  const kind = record.tag === "option" ? more.shift() || undefined : undefined;
  const [display = "", ...rest] = more;
  return { name, source, kind, display, rest };
}

/** Whether a tag in the text means the record (`from`). */
export function mentions(text: string, record: RenamedRecord): boolean {
  return [...text.matchAll(TAG_PATTERN)].some(([, tag, body]) => tag.toLowerCase() === record.tag && means(tagReference(record, body), record));
}

/** renameTags on every string of a JSON value, except one that `settled` has too in the same place. */
function renameTagsIn<T>(value: T, record: RenamedRecord, settled?: unknown): T {
  if (typeof value === "string") return value === settled ? value : renameTags(value, record) as T;
  if (typeof value !== "object" || value === null) return value;
  const kept = (typeof settled === "object" && settled !== null ? settled : {}) as Record<string, unknown>;
  if (Array.isArray(value)) return value.map((entry: unknown, at) => renameTagsIn(entry, record, kept[at])) as T;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, renameTagsIn(entry as unknown, record, kept[key])])) as T;
}

export interface ReferencingIds {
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
/** Texts in the entity's own row: gear and the summoning spell are among the printed lines. */
const ENTITY_JSON_TEXTS = ["legendary_header", "printed_details"] as const;
const SPELL_TEXTS = ["description", "higher_levels", "casting_trigger"] as const;

const escapeLike = (value: string) => value.replace(/[\\%_]/g, "\\$&");
/** Case-insensitive search of a JSON column's text. */
const jsonText = (column: string) => `CONVERT(CAST(${column} AS CHAR) USING utf8mb4) COLLATE utf8mb4_0900_ai_ci`;
const tagPattern = ({ tag, from }: RenamedRecord) => `%{@${tag} %${escapeLike(from.name)}%`;
/** The name as a JSON column's text spells it. */
const jsonName = (name: string) => escapeLike(JSON.stringify(name).slice(1, -1));
/**
 * A JSON text where only tags are repaired: the name has to follow the start of one, so a plain "Fly 60 ft."
 * is no candidate. A name outside plain ASCII keeps the wide search for the name alone, because MySQL and
 * `same` may pair its letters differently.
 */
const jsonTagPattern = ({ tag, from }: RenamedRecord) =>
  /^[!-~]([ -~]*[!-~])?$/.test(from.name) ? `%{@${tag} %${jsonName(from.name)}%` : `%${jsonName(from.name)}%`;

async function readIds(connection: PoolConnection, sql: string, values: unknown[]): Promise<number[]> {
  const [rows] = await connection.query<Array<RowDataPacket & { id: number }>>(sql, values);
  return rows.map(row => row.id);
}

/** A soft-deleted entity keeps its text as it is. */
async function liveEntities(connection: PoolConnection, ids: number[]): Promise<Set<number>> {
  return new Set(ids.length > 0 ? await readIds(connection, "SELECT id FROM dnd5e.entities WHERE id IN (?) AND deleted_at IS NULL", [ids]) : []);
}

/** Live records that may hold such a reference. Takes no locks; the caller checks each one again. */
export async function findCandidates(connection: PoolConnection, record: RenamedRecord): Promise<ReferencingIds> {
  const text = tagPattern(record);
  // Items and options also hold names outside tags.
  const json = `%${jsonName(record.from.name)}%`;
  return {
    entities: await liveEntities(connection, await readIds(connection, [
      ...ENTITY_TEXTS.map(({ from, owner }) => `SELECT ${owner} AS id FROM ${from} WHERE t.description LIKE ?`),
      ...ENTITY_JSON_TEXTS.map(column => `SELECT id FROM dnd5e.entities WHERE ${jsonText(column)} LIKE ?`),
    ].join(" UNION "), [...ENTITY_TEXTS.map(() => text), ...ENTITY_JSON_TEXTS.map(() => jsonTagPattern(record))])),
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

type ItemSpellDetails = { spells?: SpellRef[]; effects?: ItemEffect[] };

/** An item's spell list and spell effects after a spell's rename. One that holds another spell's id stays. */
function renameItemSpells({ spells, effects }: ItemSpellDetails, spellId: number, record: RenamedRecord): ItemSpellDetails {
  const rename = <T extends SpellRef>(spell: T): T => {
    if (spell.spellId !== undefined && spell.spellId !== spellId) return spell;
    // Only the name and source: an effect's own `kind` would read as an option's.
    return { ...spell, ...renameReference({ name: spell.name, source: spell.source }, record, spell.spellId === spellId) };
  };
  return {
    ...(spells ? { spells: spells.map(rename) } : {}),
    ...(effects ? { effects: effects.map(effect => effect.kind === "spell" ? rename(effect) : effect) } : {}),
  };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

type PcCatalogStoredChoice = PcCatalogContent["choices"][number];

const filterHasSource = (sources: string[] | undefined, source: string) =>
  !sources?.length || sources.some(entry => same(entry.split("|")[0], source));

/** A spell choice's startsAs and filter.names, or an item-linked choice value's item, after a rename. */
function renameOptionChoice(choice: PcCatalogStoredChoice, record: RenamedRecord): PcCatalogStoredChoice {
  if (record.tag === "spell" && choice.kind === "spell") {
    const startsAs = choice.startsAs && renameReference(choice.startsAs, record);
    const renameNames = Boolean(choice.filter.names?.length) && record.followUnsourced && !record.qualifyUnsourced
      && !same(record.from.name, record.to.name)
      && filterHasSource(choice.filter.sources, record.from.source)
      && filterHasSource(choice.filter.sources, record.to.source);
    const filter = renameNames
      ? { ...choice.filter, names: choice.filter.names!.map(name => same(name, record.from.name) ? record.to.name : name) }
      : choice.filter;
    return { ...choice, ...(startsAs ? { startsAs } : {}), filter };
  }
  if (record.tag === "item" && "values" in choice) {
    return {
      ...choice,
      values: choice.values.map(value => value.item ? { ...value, item: renameReference(value.item, record) } : value),
    };
  }
  return choice;
}

/** Rewrites the locked candidates' text and structured names, and returns the records that changed. */
async function repairCandidates(
  connection: PoolConnection, ids: ReferencingIds, recordId: number, record: RenamedRecord, officialOptions?: ReadonlySet<number>,
): Promise<ReferencingIds> {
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
    const [rows] = await connection.query<Array<RowDataPacket & { id: number } & Record<typeof ENTITY_JSON_TEXTS[number], unknown>>>(
      `SELECT id, ${ENTITY_JSON_TEXTS.join(", ")} FROM dnd5e.entities WHERE id IN (?) FOR UPDATE`, [[...ids.entities]],
    );
    for (const row of rows) {
      for (const column of ENTITY_JSON_TEXTS) {
        const next = renameTagsIn(row[column], record);
        if (sameJson(next, row[column])) continue;
        await connection.execute(`UPDATE dnd5e.entities SET ${column} = ? WHERE id = ?`, [JSON.stringify(next), row.id]);
        touched.entities.add(row.id);
      }
    }
  }
  if (ids.items.size > 0) {
    const [rows] = await connection.query<Array<RowDataPacket & { id: number; details: ItemSpellDetails & { description?: string } }>>(
      "SELECT id, details FROM dnd5e.items WHERE id IN (?) FOR UPDATE", [[...ids.items]],
    );
    for (const { id, details } of rows) {
      const next = {
        ...details,
        ...(details.description ? { description: renameTags(details.description, record) } : {}),
        ...(record.tag === "spell" ? renameItemSpells(details, recordId, record) : {}),
      };
      if (sameJson(next, details)) continue;
      await connection.execute("UPDATE dnd5e.items SET details = ?, revision = revision + 1 WHERE id = ?", [JSON.stringify(next), id]);
      touched.items.add(id);
    }
  }
  if (ids.options.size > 0) {
    const [rows] = await connection.query<Array<RowDataPacket & { id: number; content: PcCatalogContent; official: unknown }>>(
      "SELECT id, content, official->'$.content' AS official FROM dnd5e.pc_catalog_options WHERE id IN (?) FOR UPDATE", [[...ids.options]],
    );
    for (const { id, content, official } of rows) {
      const next = renameTagsIn(content, record, officialOptions?.has(id) ? official : undefined);
      if (record.tag === "spell" && next.metadata?.spellSuggestions) {
        next.metadata.spellSuggestions = next.metadata.spellSuggestions.map(suggestion => renameReference(suggestion, record));
      } else if (record.tag === "item" && next.metadata?.equipmentSuggestions) {
        // Text equipment names no item, so a rename leaves it as written.
        next.metadata.equipmentSuggestions = next.metadata.equipmentSuggestions.map(suggestion =>
          isTextSuggestion(suggestion) ? suggestion : renameReference(suggestion, record));
      }
      if (next.choices) next.choices = next.choices.map(choice => renameOptionChoice(choice, record));
      if (sameJson(next, content)) continue;
      await connection.execute(
        "UPDATE dnd5e.pc_catalog_options SET content = ?, search_text = ?, revision = revision + 1 WHERE id = ?",
        [JSON.stringify(next), pcCatalogSearchText(next), id],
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
      await connection.execute(`UPDATE dnd5e.spells SET ${SPELL_TEXTS.map(column => `${column} = ?`).join(", ")}, revision = revision + 1 WHERE id = ?`, [...texts, row.id]);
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

/** The record changed between the read that planned a rename and its lock. */
export class StaleRename extends Error {}

/** A write that also locks other records, retried on a deadlock. */
export async function retryRename<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await write();
    } catch (error) {
      if (attempt === 3 || !(isDeadlock(error) || error instanceof StaleRename)) throw error;
    }
  }
}

export interface RenameRepair {
  counts: RenameResult;
  /** Templates actually rewritten, separate from sheet-only repairs. */
  entityIds: number[];
  /** Characters whose sheet changed; signal them after the commit. */
  characterIds: number[];
}

/** Keep the repair local to this transaction attempt. Only its counts belong in the response. */
export async function writeWithRepair<T>(
  connection: PoolConnection, repair: (() => Promise<RenameRepair>) | null,
  write: (connection: PoolConnection, repair: () => Promise<RenameResult | undefined>) => Promise<T>,
) {
  let repaired: RenameRepair | undefined;
  const saved = await write(connection, async () => {
    repaired = await repair?.();
    return repaired?.counts;
  });
  return { saved, repaired };
}

/** Only the result returned by the committed attempt may reach the socket layer. */
export async function notifyRenameRepair(repaired: RenameRepair | undefined): Promise<void> {
  if (!repaired) return;
  for (const id of repaired.characterIds) notifyPcSheetChanged(id);
  if (!repaired.entityIds.length) return;
  // The importer also loads the repair code, without a socket server.
  const { notifyEntityTemplateUpdated } = await import("src/socket/namespaces/encounters/encounterBroadcasts.js");
  for (const id of repaired.entityIds) notifyEntityTemplateUpdated(id);
}

/** The counts of a repair. The saved text is the GM's: a record that mentions itself is not another record. */
function countRepair(touched: ReferencingIds, characterIds: number[] = []): RenameRepair {
  const { entities, items, spells, options } = touched;
  return {
    entityIds: [...entities],
    characterIds,
    counts: {
      entities: entities.size, items: items.size, spells: spells.size, options: options.size, characters: characterIds.length,
      total: new Set([...entities, ...characterIds]).size + items.size + spells.size + options.size,
    },
  };
}

/**
 * Locks every record that may refer to a spell about to be renamed, then the spell itself, and
 * returns the repair to run once the spell is saved. Call it before locking the spell.
 */
export async function prepareSpellRename(
  connection: PoolConnection, spellId: number, record: RenamedRecord,
): Promise<() => Promise<RenameRepair>> {
  const ids = await findCandidates(connection, record);
  const holders = await readIds(connection,
    `SELECT sc.entity_id AS id FROM dnd5e.entity_spells es JOIN dnd5e.entity_spellcasting sc ON sc.id = es.spellcasting_id
       WHERE es.spell_id = ? OR (es.spell_id IS NULL AND es.spell_name = ?)
     UNION SELECT entity_id FROM dnd5e.pc_sheets
       WHERE JSON_CONTAINS(build->'$.spellSources[*].spells[*].spellId', CAST(? AS JSON))`,
    [spellId, record.from.name, String(spellId)],
  );
  for (const id of await liveEntities(connection, holders)) ids.entities.add(id);
  ids.spells.add(spellId);
  await lockCandidates(connection, ids);

  return async () => {
    const touched = await repairCandidates(connection, ids, spellId, record);
    for (const id of await repairEntitySpells(connection, ids.entities, spellId, record)) touched.entities.add(id);
    const characterIds = await repairSheetSpells(connection, ids.entities, spellId, record);
    touched.spells.delete(spellId);
    return countRepair(touched, characterIds);
  };
}

const NAMED_FAMILIES = {
  item: {
    family: "items",
    sql: `SELECT i.name, i.source FROM dnd5e.items i LEFT JOIN dnd5e.items f ON f.id = i.family_id
      WHERE i.name IN (?) AND i.id <> ? AND i.deleted_at IS NULL AND f.deleted_at IS NULL`,
  },
  option: {
    family: "options",
    sql: "SELECT name, source, kind FROM dnd5e.pc_catalog_options WHERE name IN (?) AND id <> ? AND deleted_at IS NULL",
  },
  // A player character is not a link target.
  creature: {
    family: "entities",
    sql: `SELECT c.name, COALESCE(e.source, '') AS source FROM core.entities c JOIN dnd5e.entities e ON e.id = c.id
      WHERE c.name IN (?) AND c.id <> ? AND e.role <> 'pc' AND e.deleted_at IS NULL`,
  },
} as const satisfies Record<string, { family: keyof ReferencingIds; sql: string }>;

type NamedTag = keyof typeof NAMED_FAMILIES;

/** An item, option or creature as references name it, and the other records such a name may mean. */
export async function readNamedRecord(
  connection: PoolConnection, tag: NamedTag, id: number, from: RecordName, to: RecordName = from,
): Promise<RenamedRecord> {
  const [others] = await connection.query<Array<RowDataPacket & RecordName>>(NAMED_FAMILIES[tag].sql, [[from.name, to.name], id]);
  return { tag, from, to, others };
}

/**
 * For an item, option or creature about to be saved as `to`: locks it and every record that may refer
 * to it, and returns the repair to run after the save. Null when its name, source and kind stay
 * (letter case aside). Call it before locking the record, and throw StaleRename if the locked record
 * is no longer `from`. An import passes the options it wrote in this run as `officialOptions`: a text of
 * theirs that is the official one already uses the names the run gives back, so it stays as it is.
 */
export async function prepareRename(
  connection: PoolConnection, tag: NamedTag, id: number, from: RecordName, to: RecordName, officialOptions?: ReadonlySet<number>,
): Promise<(() => Promise<RenameRepair>) | null> {
  if (sameRecord(from, to)) return null;
  const { family } = NAMED_FAMILIES[tag];
  const record = await readNamedRecord(connection, tag, id, from, to);
  const ids = await findCandidates(connection, record);
  ids[family].add(id);
  await lockCandidates(connection, ids);
  return async () => {
    const touched = await repairCandidates(connection, ids, id, record, officialOptions);
    touched[family].delete(id);
    return countRepair(touched);
  };
}

export const sameRecord = (a: RecordName, b: RecordName): boolean => same(a.name, b.name) && same(a.source, b.source) && a.kind === b.kind;
