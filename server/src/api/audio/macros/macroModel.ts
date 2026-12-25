import { audioPool, type SqlExecutor } from "src/db.js";
import { ResultSetHeader, RowDataPacket } from "mysql2";
import type { MacroLayerInput, MacroWrite } from "shared/DTO/audio/collections.js";
import type { AudioFileDB, MacroDB } from "../types.js";

const MACRO_TABLE = 'sfx_macros';
const MACRO_FILES_TABLE = 'sfx_macro_files';

/** One macro with one of its sounds; the sound's columns are null for a macro without sounds. */
export type MacroSoundRow = RowDataPacket & Omit<AudioFileDB, 'id'> & {
  id: number | null;
  delay: number | null;
  volume: number | null;
  macro_id: number;
  macro_name: string;
  macro_icon: string | null;
  macro_description: string | null;
  macro_volume: number | null;
  macro_created_at: string;
};

/**
 * Select list and joins of a MacroSoundRow, for a query that has `sfx_macros m`. One row per sound,
 * because GROUP_CONCAT cuts its text at `group_concat_max_len` (1024 bytes: about four sounds).
 */
export const MACRO_SOUND_COLUMNS = `af.*, mf.delay, mf.volume, m.id AS macro_id, m.name AS macro_name,
  m.icon AS macro_icon, m.description AS macro_description, m.volume AS macro_volume,
  m.created_at AS macro_created_at`;
export const MACRO_SOUND_JOINS = `LEFT JOIN ${MACRO_FILES_TABLE} mf ON mf.macro_id = m.id
  LEFT JOIN files af ON af.id = mf.file_id`;
/** The order of a macro's sounds everywhere. */
export const MACRO_SOUND_ORDER = 'mf.delay, mf.file_id';

export function macroFromRow(row: MacroSoundRow): MacroDB {
  return {
    id: row.macro_id,
    name: row.macro_name,
    icon: row.macro_icon,
    description: row.macro_description,
    volume: row.macro_volume ?? 1,
    created_at: row.macro_created_at,
    files: [],
  };
}

export function addSoundFromRow(macro: MacroDB, row: MacroSoundRow): void {
  if (row.id === null) return;
  macro.files.push({
    id: row.id,
    name: row.name,
    icon: row.icon,
    audio_type: row.audio_type,
    duration: row.duration,
    url: row.url,
    rel_path: row.rel_path,
    folder_id: row.folder_id,
    added_at: row.added_at,
    delay: row.delay ?? 0,
    volume: row.volume ?? 1,
  });
}

async function readMacros(db: SqlExecutor, id?: number): Promise<MacroDB[]> {
  const [rows] = await db.execute<MacroSoundRow[]>(
    `SELECT ${MACRO_SOUND_COLUMNS}
     FROM ${MACRO_TABLE} m
     ${MACRO_SOUND_JOINS}
     ${id === undefined ? '' : 'WHERE m.id = ?'}
     ORDER BY m.name, m.id, ${MACRO_SOUND_ORDER}`,
    id === undefined ? [] : [id]
  );
  const macros = new Map<number, MacroDB>();
  for (const row of rows) {
    const macro = macros.get(row.macro_id) ?? macroFromRow(row);
    macros.set(macro.id, macro);
    addSoundFromRow(macro, row);
  }
  return [...macros.values()];
}

/** Every macro with its sounds, by name, in one query. */
export async function getAllMacros(db: SqlExecutor = audioPool): Promise<MacroDB[]> {
  return readMacros(db);
}

/** One macro with its sounds. */
export async function getMacroById(id: number, db: SqlExecutor = audioPool): Promise<MacroDB | null> {
  return (await readMacros(db, id))[0] ?? null;
}

/** Holds the macro's row until the transaction ends. False when there is no such macro. */
export async function lockMacro(db: SqlExecutor, id: number): Promise<boolean> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT id FROM ${MACRO_TABLE} WHERE id = ? FOR UPDATE`,
    [id]
  );
  return rows.length > 0;
}

type MacroFields = Omit<MacroWrite, 'items'>;

export async function createMacro(
  db: SqlExecutor,
  { name, description = null, icon = null, volume = 1 }: MacroFields & { name: string }
): Promise<number> {
  const [result] = await db.execute<ResultSetHeader>(
    `INSERT INTO ${MACRO_TABLE} (name, description, icon, volume) VALUES (?, ?, ?, ?)`,
    [name, description, icon, volume]
  );
  return result.insertId;
}

/** Writes the given fields and leaves the others. */
export async function updateMacro(
  db: SqlExecutor, id: number, { name, description, icon, volume }: MacroFields
): Promise<void> {
  const fields = Object.entries({ name, description, icon, volume })
    .filter((field): field is [string, string | number | null] => field[1] !== undefined);
  if (fields.length === 0) return;
  await db.execute(
    `UPDATE ${MACRO_TABLE} SET ${fields.map(([column]) => `${column} = ?`).join(', ')} WHERE id = ?`,
    [...fields.map(([, value]) => value), id]
  );
}

/** Those of the ids that are files, each kept from deletion until the transaction ends. */
export async function lockFiles(db: SqlExecutor, fileIds: number[]): Promise<Set<number>> {
  if (fileIds.length === 0) return new Set();
  const [rows] = await db.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM files WHERE id IN (${fileIds.map(() => '?').join(', ')}) ORDER BY id FOR SHARE`,
    fileIds
  );
  return new Set(rows.map(row => row.id));
}

/** Makes `items` the only sounds of the macro. Two statements: call it inside a transaction. */
export async function replaceMacroFiles(db: SqlExecutor, id: number, items: MacroLayerInput[]): Promise<void> {
  await db.execute(`DELETE FROM ${MACRO_FILES_TABLE} WHERE macro_id = ?`, [id]);
  if (items.length === 0) return;
  await db.execute(
    `INSERT INTO ${MACRO_FILES_TABLE} (macro_id, file_id, delay, volume)
     VALUES ${items.map(() => '(?, ?, ?, ?)').join(', ')}`,
    items.flatMap(item => [id, item.fileId, item.delay, item.volume])
  );
}

/** Those of the ids that are macros, each kept from deletion until the transaction ends. */
export async function lockMacros(db: SqlExecutor, ids: number[]): Promise<Set<number>> {
  const [rows] = await db.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM ${MACRO_TABLE} WHERE id IN (${ids.map(() => '?').join(', ')}) ORDER BY id FOR SHARE`,
    ids
  );
  return new Set(rows.map(row => row.id));
}

/** The cascade leaves gaps in the collections that held the macro: the caller closes them. */
export async function deleteMacro(db: SqlExecutor, id: number): Promise<void> {
  await db.execute(`DELETE FROM ${MACRO_TABLE} WHERE id = ?`, [id]);
}

/** Adds files at full volume. One that is already in the macro keeps its delay and volume. */
export async function addFilesToMacro(
  db: SqlExecutor, id: number, fileIds: number[], delay: number
): Promise<void> {
  await db.execute(
    `INSERT INTO ${MACRO_FILES_TABLE} (macro_id, file_id, delay, volume)
     VALUES ${fileIds.map(() => '(?, ?, ?, 1.0)').join(', ')}
     ON DUPLICATE KEY UPDATE macro_id = macro_id`,
    fileIds.flatMap(fileId => [id, fileId, delay])
  );
}

/** Writes the given values. False when the file is not in the macro; unchanged values count as written. */
export async function updateMacroFile(
  db: SqlExecutor, id: number, fileId: number, { delay, volume }: { delay?: number; volume?: number }
): Promise<boolean> {
  const fields = Object.entries({ delay, volume })
    .filter((field): field is [string, number] => field[1] !== undefined);
  const [result] = await db.execute<ResultSetHeader>(
    `UPDATE ${MACRO_FILES_TABLE} SET ${fields.map(([column]) => `${column} = ?`).join(', ')}
     WHERE macro_id = ? AND file_id = ?`,
    [...fields.map(([, value]) => value), id, fileId]
  );
  return result.affectedRows > 0;
}

/** False when the file was not in the macro. */
export async function removeFileFromMacro(db: SqlExecutor, id: number, fileId: number): Promise<boolean> {
  const [result] = await db.execute<ResultSetHeader>(
    `DELETE FROM ${MACRO_FILES_TABLE} WHERE macro_id = ? AND file_id = ?`,
    [id, fileId]
  );
  return result.affectedRows > 0;
}

export default {
  getAllMacros,
  getMacroById,
  lockMacro,
  lockMacros,
  createMacro,
  updateMacro,
  lockFiles,
  replaceMacroFiles,
  deleteMacro,
  addFilesToMacro,
  updateMacroFile,
  removeFileFromMacro
};