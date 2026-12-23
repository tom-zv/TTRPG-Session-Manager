import { audioPool, isDuplicateEntryError, type SqlExecutor } from "src/db.js";
import { ExecuteValues, RowDataPacket, ResultSetHeader } from "mysql2";
import type {
  CollectionDB,
  CollectionAudioFileDB,
  MacroDB,
} from "../types.js";

const COLLECTIONS_TABLE = 'collections';
const COLLECTION_FILES_TABLE = 'collection_files';
const COLLECTION_SFX_MACROS_TABLE = 'collection_sfx_macros';

export async function getAllCollections(type: string): Promise<CollectionDB[]> {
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

  const [result] = await audioPool.execute(query, [type]);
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

export async function getCollectionById(type: string, collectionId: number): Promise<CollectionDB[]> {
  if (!['playlist', 'sfx', 'ambience'].includes(type)) {
    throw new Error(`Invalid collection type: ${type}`);
  }
  
  const [result] = await audioPool.execute(
    `SELECT * FROM ${COLLECTIONS_TABLE} WHERE id = ? AND type = ?`,
    [collectionId, type]
  );
  return result as CollectionDB[];
}

/** Whether a collection of any type has the id. */
export async function collectionExists(collectionId: number): Promise<boolean> {
  const [rows] = await audioPool.execute<RowDataPacket[]>(
    `SELECT id FROM collections WHERE id = ?`,
    [collectionId]
  );
  return rows.length > 0;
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
  type: string,
  collectionId?: number
): Promise<{ files: CollectionAudioFileDB[]; macros: (MacroDB & { collection_id: number })[] }> {
  const where = collectionId === undefined ? 'c.type = ?' : 'c.type = ? AND c.id = ?';
  const params = collectionId === undefined ? [type] : [type, collectionId];

  const [files] = await audioPool.execute<(CollectionAudioFileDB & RowDataPacket)[]>(
    `SELECT af.*, cf.collection_id, cf.position, cf.volume, cf.active
       FROM ${COLLECTIONS_TABLE} c
       JOIN ${COLLECTION_FILES_TABLE} cf ON cf.collection_id = c.id
       JOIN files af ON af.id = cf.file_id
       WHERE ${where}
       ORDER BY cf.position, cf.file_id`,
    params
  );
  if (type !== 'sfx') return { files, macros: [] };

  const [macros] = await audioPool.execute<(MacroDB & { collection_id: number } & RowDataPacket)[]>(
    `SELECT m.*, cm.collection_id, cm.position,
            COUNT(mf.file_id) AS item_count,
            GROUP_CONCAT(
              CASE
                WHEN af.id IS NOT NULL THEN JSON_OBJECT(
                  'id', af.id,
                  'name', af.name,
                  'audio_type', af.audio_type,
                  'rel_path', af.rel_path,
                  'folder_id', af.folder_id,
                  'url', af.url,
                  'duration', af.duration,
                  'delay', mf.delay,
                  'volume', mf.volume
                )
                ELSE NULL
              END
              ORDER BY mf.delay, mf.file_id
            ) AS files
       FROM ${COLLECTIONS_TABLE} c
       JOIN ${COLLECTION_SFX_MACROS_TABLE} cm ON cm.collection_id = c.id
       JOIN sfx_macros m ON m.id = cm.macro_id
       LEFT JOIN sfx_macro_files mf ON mf.macro_id = m.id
       LEFT JOIN files af ON af.id = mf.file_id
       WHERE ${where}
       GROUP BY cm.collection_id, m.id, cm.position
       ORDER BY cm.position, m.id`,
    params
  );
  return { files, macros };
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

export async function removeFileFromCollection(
  type: string,
  collectionId: number, 
  fileId: number
): Promise<number> {
  if (!['playlist', 'sfx', 'ambience'].includes(type)) {
    throw new Error(`Invalid collection type: ${type}`);
  }
  
  const connection = await audioPool.getConnection();
  
  try {
    await connection.beginTransaction();
    
    // Get the current position of the file to be removed
    const [fileRows] = await connection.execute<RowDataPacket[]>(
      `SELECT position FROM ${COLLECTION_FILES_TABLE} WHERE collection_id = ? AND file_id = ?`,
      [collectionId, fileId]
    );
    
    if (fileRows.length === 0) {
      await connection.commit();
      return 0; // File not found
    }
    
    const currentPosition = fileRows[0].position;
    
    // Delete the file
    const [deleteResult] = await connection.execute(
      `DELETE FROM ${COLLECTION_FILES_TABLE} WHERE collection_id = ? AND file_id = ?`,
      [collectionId, fileId]
    );
    
    // Update position for all files that have a higher position
    await connection.execute(
      `UPDATE ${COLLECTION_FILES_TABLE} SET position = position - 1 WHERE collection_id = ? AND position > ? ORDER BY position ASC`,
      [collectionId, currentPosition]
    );
    
    // For SFX collections, also update positions in the macros table
    if (type === 'sfx') {
      await connection.execute(
        `UPDATE ${COLLECTION_SFX_MACROS_TABLE} SET position = position - 1 WHERE collection_id = ? AND position > ? ORDER BY position ASC`,
        [collectionId, currentPosition]
      );
    }
    
    await connection.commit();
    return (deleteResult as ResultSetHeader).affectedRows || 0;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function lockCollectionFiles(db: SqlExecutor, type: string, collectionId: number) {
  const [collections] = await db.execute<RowDataPacket[]>(
    `SELECT id FROM ${COLLECTIONS_TABLE} WHERE id = ? AND type = ? FOR UPDATE`,
    [collectionId, type],
  );
  if (!collections.length) return null;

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

export async function addMacroToCollection(
  collectionId: number,
  macroId: number,
  position: number | null = null
): Promise<number> {
  const connection = await audioPool.getConnection();
  try {
    await connection.beginTransaction();
    
    // If position is not provided, find the highest current Position and add 1
    if (position === null) {
      // For macros, we need to check both tables for the max position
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
      // If inserting at a specific position, move all existing items up in both tables
      await connection.execute(
        `UPDATE ${COLLECTION_FILES_TABLE} SET position = position + 1 WHERE collection_id = ? AND position >= ? ORDER BY position DESC`,
        [collectionId, position]
      );
      
      await connection.execute(
        `UPDATE ${COLLECTION_SFX_MACROS_TABLE} SET position = position + 1 WHERE collection_id = ? AND position >= ? ORDER BY position DESC`,
        [collectionId, position]
      );
    }
    
    // Insert new entry
    const [result] = await connection.execute(
      `INSERT INTO ${COLLECTION_SFX_MACROS_TABLE} (collection_id, macro_id, position) VALUES (?, ?, ?)`,
      [collectionId, macroId, position]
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

export async function addMacrosToCollection(
  collectionId: number,
  macroIds: number[],
  startPosition: number | null = null
): Promise<number> {
  if (!macroIds.length) return 0;
  
  const connection = await audioPool.getConnection();
  
  try {
    await connection.beginTransaction();
    
    let insertPosition = startPosition;
    
    // If position is not provided, find the highest current position and add 1
    if (insertPosition === null) {
      // For macros, check max positions across both tables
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
      // If inserting at a specific position, move all existing items up in both tables
      await connection.execute(
        `UPDATE ${COLLECTION_FILES_TABLE} SET position = position + ? WHERE collection_id = ? AND position >= ? ORDER BY position DESC`,
        [macroIds.length, collectionId, insertPosition]
      );
      
      await connection.execute(
        `UPDATE ${COLLECTION_SFX_MACROS_TABLE} SET position = position + ? WHERE collection_id = ? AND position >= ? ORDER BY position DESC`,
        [macroIds.length, collectionId, insertPosition]
      );
    }
    
    // Prepare batch insert values
    const values = macroIds.map((macroId, index) => [
      collectionId, 
      macroId, 
      insertPosition! + index
    ]);
    
    // Use multi-row insert for better performance
    const placeholders = values.map(() => '(?, ?, ?)').join(', ');
    const flatValues = values.flat();
    
    const [result] = await connection.execute(
      `INSERT INTO ${COLLECTION_SFX_MACROS_TABLE} (collection_id, macro_id, position) VALUES ${placeholders} 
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

export async function removeMacroFromCollection(
  collectionId: number, 
  macroId: number
): Promise<number> {
  const connection = await audioPool.getConnection();
  
  try {
    await connection.beginTransaction();
    
    // Get the current position of the macro to be removed
    const [macroRows] = await connection.execute<RowDataPacket[]>(
      `SELECT position FROM ${COLLECTION_SFX_MACROS_TABLE} WHERE collection_id = ? AND macro_id = ?`,
      [collectionId, macroId]
    );
    
    if (macroRows.length === 0) {
      await connection.commit();
      return 0; // Macro not found
    }
    
    const currentPosition = macroRows[0].position;
    
    // Delete the macro
    const [deleteResult] = await connection.execute(
      `DELETE FROM ${COLLECTION_SFX_MACROS_TABLE} WHERE collection_id = ? AND macro_id = ?`,
      [collectionId, macroId]
    );
    
    // Update position for all files and macros that have a higher position
    // First update macro positions
    await connection.execute(
      `UPDATE ${COLLECTION_SFX_MACROS_TABLE} SET position = position - 1 WHERE collection_id = ? AND position > ? ORDER BY position ASC`,
      [collectionId, currentPosition]
    );
    
    // Also update file positions
    await connection.execute(
      `UPDATE ${COLLECTION_FILES_TABLE} SET position = position - 1 WHERE collection_id = ? AND position > ? ORDER BY position ASC`,
      [collectionId, currentPosition]
    );
    
    await connection.commit();
    return (deleteResult as ResultSetHeader).affectedRows || 0;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export default {
  getAllCollections,
  getAllCollectionsAllTypes,
  getCollectionById,
  collectionExists,
  createCollection,
  updateCollection,
  deleteCollection,
  getCollectionItems,
  addFileToCollection,
  addFilesToCollection,
  isFileInCollection,
  updateCollectionFile,  
  removeFileFromCollection,
  lockCollectionFiles,
  writeFileOrder,
  addMacroToCollection,
  addMacrosToCollection,
  removeMacroFromCollection
};