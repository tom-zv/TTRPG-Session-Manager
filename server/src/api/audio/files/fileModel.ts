import { audioPool, type SqlExecutor } from "../../../db.js";
import { ResultSetHeader, RowDataPacket } from "mysql2";
import { AudioFileDB } from "../types.js";
import { PoolConnection } from "mysql2/promise";

export async function getAllAudioFiles(): Promise<AudioFileDB[]> {
  const [rows] = await audioPool.execute("SELECT * FROM files");
  return rows as AudioFileDB[] & RowDataPacket[];
}

export async function getAudioFile(id: number): Promise<AudioFileDB> {
  const [rows] = await audioPool.execute("SELECT * FROM files WHERE id = ?", [
    id,
  ]);
  // Return first row or null if no results
  return (rows as RowDataPacket[])[0] as AudioFileDB;
}

export interface FileInsertData {
  name: string;
  audio_type: string;
  folder_id: number;
  rel_path: string | null;
  url: string | null;
  duration?: number | null;
}

export async function insertAudioFiles(
  files: FileInsertData[],
  connection?: PoolConnection
): Promise<ResultSetHeader> {

  if (files.length === 0) {
    return {
      affectedRows: 0, insertId: 0, warningStatus: 0,
    } as ResultSetHeader;
  }

  const db = connection ?? audioPool;

  const query = `INSERT INTO files 
    (name, audio_type, rel_path, url, folder_id, duration) VALUES ?`;

  const values = files.map((file) => [
    file.name,
    file.audio_type,
    file.rel_path,
    file.url,
    file.folder_id,
    file.duration,
  ]);

  const [result] = await db.query(query, [values]);
  return result as ResultSetHeader;
}

export async function updateAudioFile(
  fileId: number,
  params: {
    name?: string;
    icon?: string | null;
    rel_path?: string;
    url?: string | null;
    duration?: number;
  }
): Promise<number> {
  const updateFields: string[] = [];
  const fields: (string | number | null)[] = [];

  if (params.name !== undefined) {
    updateFields.push("name = ?");
    fields.push(params.name);
  }

  if (params.icon !== undefined) {
    updateFields.push("icon = ?");
    fields.push(params.icon);
  }

  if (params.rel_path !== undefined) {
    updateFields.push("rel_path = ?");
    fields.push(params.rel_path);
  }

  if (params.url !== undefined) {
    updateFields.push("url = ?");
    fields.push(params.url);
  }

  if (params.duration !== undefined) {
    updateFields.push("duration = ?");
    fields.push(params.duration);
  }

  if (updateFields.length === 0) {
    return 0;
  }

  fields.push(fileId);

  const [result] = await audioPool.execute(
    `UPDATE files SET ${updateFields.join(", ")} 
     WHERE id = ?`,
    fields
  );

  return (result as ResultSetHeader).affectedRows || 0;
}

/**
 * Whether a row other than `excludeId` stores `relPath`. A row can own a path whose file is gone
 * (moved on disk, not yet scanned), so a vacant name on disk is not enough to take it. The column's
 * collation decides equality, as it does for `uq_files_rel_path`: a case or trailing-space variant
 * may also count as taken, which only costs a ` (1)` suffix or a refused rename.
 */
export async function isRelPathTaken(
  relPath: string,
  excludeId: number | null = null,
  executor: SqlExecutor = audioPool
): Promise<boolean> {
  const [rows] = await executor.execute<RowDataPacket[]>(
    "SELECT 1 FROM files WHERE rel_path = ? AND id <> ? LIMIT 1",
    [relPath, excludeId ?? 0]
  );
  return rows.length > 0;
}

/** Point a row at its file's new place; name, type, url and memberships stay. */
export async function moveAudioFile(
  fileId: number,
  relPath: string | null,
  folderId: number,
  executor: SqlExecutor = audioPool
): Promise<number> {
  const [result] = await executor.execute<ResultSetHeader>(
    "UPDATE files SET rel_path = ?, folder_id = ? WHERE id = ?",
    [relPath, folderId, fileId]
  );
  return result.affectedRows;
}

export async function deleteAudioFiles(
  fileIds: number[],
  connection?: PoolConnection
): Promise<{ deletedCount: number }> {
  if (fileIds.length === 0) {
    return { deletedCount: 0 };
  }

  const db = connection ?? audioPool;
  const placeholders = fileIds.map(() => "?").join(", ");
  const [result] = await db.execute<ResultSetHeader>(
    `DELETE FROM files WHERE id IN (${placeholders})`,
    fileIds
  );
  return { deletedCount: result.affectedRows };
}

export async function getFilesByIds(fileIds: number[]): Promise<AudioFileDB[]> {
  const [rows] = await audioPool.query<(AudioFileDB & RowDataPacket)[]>(
    "SELECT * FROM files WHERE id IN (?)", [fileIds]
  );
  return rows;
}

export async function getFilesInFolders(folderIds: number[]): Promise<AudioFileDB[]> {
  const [rows] = await audioPool.query<(AudioFileDB & RowDataPacket)[]>(
    "SELECT * FROM files WHERE folder_id IN (?)", [folderIds]
  );
  return rows;
}

export async function countMemberships(fileIds: number[]): Promise<number> {
  if (!fileIds.length) return 0;
  const [rows] = await audioPool.query<(RowDataPacket & { total: number })[]>(
    `SELECT (SELECT COUNT(*) FROM collection_files WHERE file_id IN (?))
          + (SELECT COUNT(*) FROM sfx_macro_files WHERE file_id IN (?)) AS total`,
    [fileIds, fileIds]
  );
  return rows[0].total;
}

/** Cascading a membership leaves a gap. Files and macros share a single sequence in an sfx collection. */
export async function deleteLibraryFiles(fileIds: number[], connection: PoolConnection) {
  if (!fileIds.length) return { deletedCount: 0 };
  const [collections] = await connection.query<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM collections WHERE id IN (
       SELECT collection_id FROM collection_files WHERE file_id IN (?)
     ) ORDER BY id FOR UPDATE`,
    [fileIds]
  );
  const result = await deleteAudioFiles(fileIds, connection);
  const affected = collections.map(({ id }) => id);
  if (affected.length) {
    await connection.query(
      `WITH members AS (
         SELECT collection_id, file_id, NULL AS macro_id, position
         FROM collection_files WHERE collection_id IN (?)
         UNION ALL
         SELECT collection_id, NULL, macro_id, position
         FROM collection_sfx_macros WHERE collection_id IN (?)
       ), ordered AS (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY collection_id ORDER BY position, file_id, macro_id) - 1 AS pos
         FROM members
       )
       UPDATE ordered o
       LEFT JOIN collection_files f ON f.collection_id = o.collection_id AND f.file_id = o.file_id
       LEFT JOIN collection_sfx_macros m ON m.collection_id = o.collection_id AND m.macro_id = o.macro_id
       SET f.position = o.pos, m.position = o.pos`,
      [affected, affected]
    );
  }
  return result;
}

export default {
  getFilesByIds,
  getFilesInFolders,
  countMemberships,
  deleteLibraryFiles,
  getAllAudioFiles,
  getAudioFile,
  insertAudioFiles,
  updateAudioFile,
  isRelPathTaken,
  moveAudioFile,
  deleteAudioFiles,
};
