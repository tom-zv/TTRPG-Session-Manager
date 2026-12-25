import { audioPool, isDuplicateEntryError, type SqlExecutor } from "src/db.js";
import { ExecuteValues, RowDataPacket, ResultSetHeader } from "mysql2";
import type {
  CollectionDB,
  CollectionAudioFileDB,
  MacroDB,
} from "../types.js";
import {
  MACRO_SOUND_COLUMNS, MACRO_SOUND_JOINS, MACRO_SOUND_ORDER, addSoundFromRow, macroFromRow, type MacroSoundRow,
} from "../macros/macroModel.js";

const COLLECTIONS_TABLE = 'collections';
const COLLECTION_FILES_TABLE = 'collection_files';
const COLLECTION_SFX_MACROS_TABLE = 'collection_sfx_macros';

export async function getAllCollections(type: string, db: SqlExecutor = audioPool): Promise<CollectionDB[]> {
  if (!['playlist', 'sfx', 'ambience'].includes(type)) {
    throw new Error(`Invalid collection type: ${type}`);
  }
  
  let query;
  // Use a different query for SFX collections to count both files and macros
  if (type === 'sfx') {
    query = `
      SELECT c.*, 
        (
          SELECT COUNT(cf.file_id) 
          FROM ${COLLECTION_FILES_TABLE} cf 
          WHERE cf.collection_id = c.id
        ) + (
          SELECT COUNT(cm.macro_id) 
          FROM ${COLLECTION_SFX_MACROS_TABLE} cm 
          WHERE cm.collection_id = c.id
        ) AS item_count
      FROM ${COLLECTIONS_TABLE} c
      WHERE c.type = ?
      GROUP BY c.id
      ORDER BY c.name ASC
    `;
  } else {
    query = `
      SELECT c.*, COUNT(cf.file_id) AS item_count
      FROM ${COLLECTIONS_TABLE} c
      LEFT JOIN ${COLLECTION_FILES_TABLE} cf ON c.id = cf.collection_id
      WHERE c.type = ?
      GROUP BY c.id
      ORDER BY c.name ASC
    `;
  }

  const [result] = await db.execute(query, [type]);
  return result as CollectionDB[];
}

export async function getAllCollectionsAllTypes(): Promise<CollectionDB[]> {
  const [result] = await audioPool.execute(
    `SELECT c.*, COUNT(cf.file_id) AS item_count
       FROM ${COLLECTIONS_TABLE} c
       LEFT JOIN ${COLLECTION_FILES_TABLE} cf ON c.id = cf.collection_id
       GROUP BY c.id
       ORDER BY c.type, c.name ASC`
  );
  return result as CollectionDB[];
}

export async function getCollectionById(
  type: string, collectionId: number, db: SqlExecutor = audioPool
): Promise<CollectionDB[]> {
  if (!['playlist', 'sfx', 'ambience'].includes(type)) {
    throw new Error(`Invalid collection type: ${type}`);
  }
  
  const [result] = await db.execute(
    `SELECT * FROM ${COLLECTIONS_TABLE} WHERE id = ? AND type = ?`,
    [collectionId, type]
  );
  return result as CollectionDB[];
}

export async function createCollection(type: string, name: string, description: string | null): Promise<number> {
  if (!['playlist', 'sfx', 'ambience'].includes(type)) {
    throw new Error(`Invalid collection type: ${type}`);
  }
  
  const [result] = await audioPool.execute(
    `INSERT INTO ${COLLECTIONS_TABLE} (name, description, type) VALUES (?, ?, ?)`,
    [name, description, type]
  );
  return (result as ResultSetHeader).insertId || 0;
}

export async function updateCollection(
  type: string,
  collectionId: number,
  name?: string,
  description?: string | null,
  imageUrl?: string
): Promise<number> {
  if (!['playlist', 'sfx', 'ambience'].includes(type)) {
    throw new Error(`Invalid collection type: ${type}`);
  }

  const updates: [string, ExecuteValues | undefined][] = [
    ['name = ?', name],
    ['description = ?', description],
    ['image_url = ?', imageUrl],
  ];

  const fields: string[] = [];
  const params: ExecuteValues[] = [];

  for (const [field, value] of updates) {
    if (value !== undefined) {
      fields.push(field);
      params.push(value);
    }
  }

  if (fields.length === 0) {
    return 0;
  }

  params.push(collectionId, type);

  const sql = `
    UPDATE ${COLLECTIONS_TABLE}
    SET ${fields.join(', ')}
    WHERE id = ? AND type = ?
  `;

  const [result] = await audioPool.execute<ResultSetHeader>(sql, params);
  
  return result.affectedRows;
}

export async function deleteCollection(type: string, collectionId: number): Promise<number> {
  if (!['playlist', 'sfx', 'ambience'].includes(type)) {
    throw new Error(`Invalid collection type: ${type}`);
  }
  
  const [result] = await audioPool.execute(
    `DELETE FROM ${COLLECTIONS_TABLE} WHERE id = ? AND type = ?`,
    [collectionId, type]
  );
  return (result as ResultSetHeader).affectedRows || 0;
}

/* Collection file management endpoints 
 ****************************************/

/**
 * The files and macros in every collection of the type, or in one of them, in position order.
 * A row names its collection in `collection_id`.
 */
export async function getCollectionItems(
  db: SqlExecutor,
  type: string,
  collectionId?: number
): Promise<{ files: CollectionAudioFileDB[]; macros: (MacroDB & { collection_id: number })[] }> {
  const where = collectionId === undefined ? 'c.type = ?' : 'c.type = ? AND c.id = ?';
  const params = collectionId === undefined ? [type] : [type, collectionId];

  const [files] = await db.execute<(CollectionAudioFileDB & RowDataPacket)[]>(
    `SELECT af.*, cf.collection_id, cf.position, cf.volume, cf.active
       FROM ${COLLECTIONS_TABLE} c
       JOIN ${COLLECTION_FILES_TABLE} cf ON cf.collection_id = c.id
       JOIN files af ON af.id = cf.file_id
       WHERE ${where}
       ORDER BY cf.position, cf.file_id`,
    params
  );
  if (type !== 'sfx') return { files, macros: [] };

  const [rows] = await db.execute<(MacroSoundRow & { collection_id: number; position: number })[]>(
    `SELECT ${MACRO_SOUND_COLUMNS}, cm.collection_id, cm.position
       FROM ${COLLECTIONS_TABLE} c
       JOIN ${COLLECTION_SFX_MACROS_TABLE} cm ON cm.collection_id = c.id
       JOIN sfx_macros m ON m.id = cm.macro_id
       ${MACRO_SOUND_JOINS}
       WHERE ${where}
       ORDER BY cm.position, m.id, ${MACRO_SOUND_ORDER}`,
    params
  );
  // A macro in two collections is two items, each with its own position.
  const macros = new Map<string, MacroDB & { collection_id: number }>();
  for (const row of rows) {
    const key = `${row.collection_id}:${row.macro_id}`;
    const macro = macros.get(key)
      ?? { ...macroFromRow(row), collection_id: row.collection_id, position: row.position };
    macros.set(key, macro);
    addSoundFromRow(macro, row);
  }
  return { files, macros: [...macros.values()] };
}

export async function addFileToCollection(
  type: string,
  collectionId: number,
  fileId: number,
  position: number | null
): Promise<number> {
  if (!['playlist', 'sfx', 'ambience'].includes(type)) {
    throw new Error(`Invalid collection type: ${type}`);
  }
  
  const connection = await audioPool.getConnection();
  try {
    await connection.beginTransaction();
    
    // If position is not provided, find the highest current Position and add 1
    if (position === null) {
      if (type === 'sfx') {
        // For SFX collections, we need to check both collection file & macro tables for the max position
        const [filePositions] = await connection.execute<RowDataPacket[]>(
          `SELECT MAX(position) as maxPosition FROM ${COLLECTION_FILES_TABLE} WHERE collection_id = ?`,
          [collectionId]
        );
        
        const [macroPositions] = await connection.execute<RowDataPacket[]>(
          `SELECT MAX(position) as maxPosition FROM ${COLLECTION_SFX_MACROS_TABLE} WHERE collection_id = ?`,
          [collectionId]
        );
        
        const fileMaxPos = filePositions[0]?.maxPosition || 0;
        const macroMaxPos = macroPositions[0]?.maxPosition || 0;
        position = Math.max(fileMaxPos, macroMaxPos) + 1;
      } else {
        const [currentPositions] = await connection.execute<RowDataPacket[]>(
          `SELECT MAX(position) as maxPosition FROM ${COLLECTION_FILES_TABLE} WHERE collection_id = ?`,
          [collectionId]
        );
        
        position = (currentPositions[0]?.maxPosition ?? -1) + 1;
      }
    } else {
      // If inserting at a specific position, move all existing items up
      await connection.execute(
        `UPDATE ${COLLECTION_FILES_TABLE} SET position = position + 1 WHERE collection_id = ? AND position >= ? ORDER BY position DESC`,
        [collectionId, position]
      );
      
      // For SFX collections, also update positions in the macros table
      if (type === 'sfx') {
        await connection.execute(
          `UPDATE ${COLLECTION_SFX_MACROS_TABLE} SET position = position + 1 WHERE collection_id = ? AND position >= ? ORDER BY position DESC`,
          [collectionId, position]
        );
      }
    }
    
    
    // Insert new entry
    const [result] = await connection.execute(
      `INSERT INTO ${COLLECTION_FILES_TABLE} (collection_id, file_id, position) VALUES (?, ?, ?)`,
      [collectionId, fileId, position]
    );
    
    await connection.commit();
    return (result as ResultSetHeader).affectedRows || 0;
  } catch (error: unknown) {
    await connection.rollback();
    if (isDuplicateEntryError(error)) {
      return -1; // Special code to indicate duplicate entry
    }
    throw error;
  } finally {
    connection.release();
  }
}

export async function addFilesToCollection(
  type: string,
  collectionId: number,
  fileIds: number[],
  startPosition: number | null = null
): Promise<number> {
  if (!fileIds.length) return 0;
  
  if (!['playlist', 'sfx', 'ambience'].includes(type)) {
    throw new Error(`Invalid collection type: ${type}`);
  }
  
  const connection = await audioPool.getConnection();
  
  try {
    await connection.beginTransaction();
    
    let insertPosition = startPosition;
    
    // If position is not provided, find the highest current position and add 1
    if (insertPosition === null) {
      if (type === 'sfx') {
        // For SFX collections, check max positions across both tables
        const [filePositions] = await connection.execute<RowDataPacket[]>(
          `SELECT MAX(position) as maxPosition FROM ${COLLECTION_FILES_TABLE} WHERE collection_id = ?`,
          [collectionId]
        );
        
        const [macroPositions] = await connection.execute<RowDataPacket[]>(
          `SELECT MAX(position) as maxPosition FROM ${COLLECTION_SFX_MACROS_TABLE} WHERE collection_id = ?`,
          [collectionId]
        );
        
        const fileMaxPos = filePositions[0]?.maxPosition || 0;
        const macroMaxPos = macroPositions[0]?.maxPosition || 0;
        insertPosition = Math.max(fileMaxPos, macroMaxPos) + 1;
      } else {
        const [currentPositions] = await connection.execute<RowDataPacket[]>(
          `SELECT MAX(position) as maxPosition FROM ${COLLECTION_FILES_TABLE} WHERE collection_id = ?`,
          [collectionId]
        );
        insertPosition = (currentPositions[0]?.maxPosition ?? -1) + 1;
      }
    } else {
      // If inserting at a specific position, move all existing items up by the number of files we're adding
      await connection.execute(
        `UPDATE ${COLLECTION_FILES_TABLE} SET position = position + ? WHERE collection_id = ? AND position >= ? ORDER BY position DESC`,
        [fileIds.length, collectionId, insertPosition]
      );
      
      // For SFX collections, also update positions in the macros table
      if (type === 'sfx') {
        await connection.execute(
          `UPDATE ${COLLECTION_SFX_MACROS_TABLE} SET position = position + ? WHERE collection_id = ? AND position >= ? ORDER BY position DESC`,
          [fileIds.length, collectionId, insertPosition]
        );
      }
    }
    
    // Prepare batch insert values
    const values = fileIds.map((fileId, index) => [
      collectionId, 
      fileId, 
      insertPosition! + index
    ]);
    
    // Use multi-row insert for better performance
    const placeholders = values.map(() => '(?, ?, ?)').join(', ');
    const flatValues = values.flat();
    
    const [result] = await connection.execute(
      `INSERT INTO ${COLLECTION_FILES_TABLE} (collection_id, file_id, position) VALUES ${placeholders} 
       ON DUPLICATE KEY UPDATE position = VALUES(position)`,
      flatValues
    );
    
    await connection.commit();
    return (result as ResultSetHeader).affectedRows || 0;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function isFileInCollection(collectionId: number, fileId: number): Promise<boolean> {
  const [rows] = await audioPool.execute<RowDataPacket[]>(
    `SELECT * FROM collection_files WHERE collection_id = ? AND file_id = ?`,
    [collectionId, fileId]
  );
  return rows.length > 0;
}

// Update collection file properties
export async function updateCollectionFile(
  collectionId: number,
  fileId: number,
  params: { 
    active?: boolean;
    volume?: number;
    position?: number;
  }
): Promise<number> {
  // Build dynamic query based on provided params
  const updateFields: string[] = [];
  const fields = [];
  
  if (params.active !== undefined) {
    updateFields.push('active = ?');
    fields.push(params.active);
  }

  if (params.volume !== undefined) {
    updateFields.push('volume = ?');
    fields.push(params.volume);
  }
  
  if (params.position !== undefined) {
    updateFields.push('position = ?');
    fields.push(params.position);
  }
  
  // If no fields to update, return early
  if (updateFields.length === 0) {
    return 0;
  }
  
  // Add parameters for WHERE clause
  fields.push(collectionId, fileId);
  
  const [result] = await audioPool.execute(
    `UPDATE ${COLLECTION_FILES_TABLE} SET ${updateFields.join(', ')} 
     WHERE collection_id = ? AND file_id = ?`,
    fields
  );
  
  return ((result as unknown) as ResultSetHeader).affectedRows || 0;
}

/** Leaves a gap, which the caller closes. False when the file was not a member. */
export async function removeFileFromCollection(
  db: SqlExecutor, collectionId: number, fileId: number
): Promise<boolean> {
  const [result] = await db.execute<ResultSetHeader>(
    `DELETE FROM ${COLLECTION_FILES_TABLE} WHERE collection_id = ? AND file_id = ?`,
    [collectionId, fileId]
  );
  return result.affectedRows > 0;
}

/** Holds the collection's row until the transaction ends. False when there is none of that type. */
export async function lockCollection(db: SqlExecutor, type: string, collectionId: number): Promise<boolean> {
  const [collections] = await db.execute<RowDataPacket[]>(
    `SELECT id FROM ${COLLECTIONS_TABLE} WHERE id = ? AND type = ? FOR UPDATE`,
    [collectionId, type],
  );
  return collections.length > 0;
}

export async function lockCollectionFiles(db: SqlExecutor, type: string, collectionId: number) {
  if (!await lockCollection(db, type, collectionId)) return null;

  const [rows] = await db.execute<(RowDataPacket & { id: number })[]>(
    `SELECT file_id AS id FROM ${COLLECTION_FILES_TABLE}
     WHERE collection_id = ? ORDER BY position, file_id FOR UPDATE`,
    [collectionId],
  );
  return rows;
}

export async function writeFileOrder(db: SqlExecutor, collectionId: number, fileIds: number[]) {
  await db.execute(
    `UPDATE ${COLLECTION_FILES_TABLE} cf
     JOIN JSON_TABLE(?, '$[*]' COLUMNS (ordinal FOR ORDINALITY, id INT PATH '$')) ordered
       ON ordered.id = cf.file_id
     SET cf.position = ordered.ordinal - 1
     WHERE cf.collection_id = ?`,
    [JSON.stringify(fileIds), collectionId],
  );
}

/* Macro collection management endpoints 
 ****************************************/

/** Holds the rows of every collection with the macro, in the order file deletion takes them. */
export async function lockCollectionsWithMacro(db: SqlExecutor, macroId: number): Promise<number[]> {
  const [rows] = await db.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM ${COLLECTIONS_TABLE} WHERE id IN (
       SELECT collection_id FROM ${COLLECTION_SFX_MACROS_TABLE} WHERE macro_id = ?
     ) ORDER BY id FOR UPDATE`,
    [macroId]
  );
  return rows.map(row => row.id);
}

export async function isMacroInCollection(db: SqlExecutor, collectionId: number, macroId: number): Promise<boolean> {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT 1 FROM ${COLLECTION_SFX_MACROS_TABLE} WHERE collection_id = ? AND macro_id = ?`,
    [collectionId, macroId]
  );
  return rows.length > 0;
}

/**
 * Puts distinct macros at `position` as one block, or after the last item when it is null or beyond
 * the end. A macro that is already a member moves there, which leaves a gap where it was: the
 * caller closes gaps in the same transaction.
 */
export async function placeMacros(
  db: SqlExecutor, collectionId: number, macroIds: number[], position: number | null
): Promise<void> {
  const [[{ end }]] = await db.execute<(RowDataPacket & { end: number })[]>(
    `SELECT COALESCE(MAX(position) + 1, 0) AS end FROM (
       SELECT position FROM ${COLLECTION_FILES_TABLE} WHERE collection_id = ?
       UNION ALL
       SELECT position FROM ${COLLECTION_SFX_MACROS_TABLE} WHERE collection_id = ?
     ) members`,
    [collectionId, collectionId]
  );
  const start = Math.min(position ?? end, end);
  if (start < end) {
    for (const table of [COLLECTION_FILES_TABLE, COLLECTION_SFX_MACROS_TABLE]) {
      await db.execute(
        `UPDATE ${table} SET position = position + ? WHERE collection_id = ? AND position >= ?`,
        [macroIds.length, collectionId, start]
      );
    }
  }
  await db.execute(
    `INSERT INTO ${COLLECTION_SFX_MACROS_TABLE} (collection_id, macro_id, position)
     VALUES ${macroIds.map(() => '(?, ?, ?)').join(', ')}
     ON DUPLICATE KEY UPDATE position = VALUES(position)`,
    macroIds.flatMap((macroId, index) => [collectionId, macroId, start + index])
  );
}

/** Leaves a gap, which the caller closes. False when the macro was not a member. */
export async function removeMacroFromCollection(
  db: SqlExecutor, collectionId: number, macroId: number
): Promise<boolean> {
  const [result] = await db.execute<ResultSetHeader>(
    `DELETE FROM ${COLLECTION_SFX_MACROS_TABLE} WHERE collection_id = ? AND macro_id = ?`,
    [collectionId, macroId]
  );
  return result.affectedRows > 0;
}

export default {
  getAllCollections,
  getAllCollectionsAllTypes,
  getCollectionById,
  createCollection,
  updateCollection,
  deleteCollection,
  getCollectionItems,
  addFileToCollection,
  addFilesToCollection,
  isFileInCollection,
  updateCollectionFile,  
  removeFileFromCollection,
  lockCollection,
  lockCollectionFiles,
  writeFileOrder,
  lockCollectionsWithMacro,
  isMacroInCollection,
  placeMacros,
  removeMacroFromCollection
};