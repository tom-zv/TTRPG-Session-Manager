import type { PoolConnection } from 'mysql2/promise';
import { audioPool, withReadSnapshot, withTransaction, type SqlExecutor } from 'src/db.js';
import { blockMove, type FileMove } from 'shared/domain/audio/blockMove.js';
import collectionModel from './collectionModel.js';
import { closePositionGaps } from './positionModel.js';
import macroModel from '../macros/macroModel.js';
import { ValidationError, NotFoundError, ConflictError } from 'src/api/HttpErrors.js';

import type {
  CollectionDB,
  CollectionAudioFileDB,
  MacroDB,
} from '../types.js';

/**
 * Get all collections of a specific type
 * @param type The collection type (playlist, ambience, sfx)
 */
async function getAllCollections(type: string): Promise<CollectionDB[]> {
  return await collectionModel.getAllCollections(type);
}

async function getAllCollectionsAllTypes(): Promise<CollectionDB[]> {
  return await collectionModel.getAllCollectionsAllTypes();
}

/**
 * Get a collection by its ID and type
 * @param type The collection type (playlist, ambience, sfx)
 * @param id The collection ID
 */
async function getCollectionById(type: string, id: number, db: SqlExecutor = audioPool): Promise<CollectionDB> {
  const collections = await collectionModel.getCollectionById(type, id, db);

  if (collections.length === 0) {
    throw new NotFoundError(`${type} collection not found`);
  }
  return collections[0];
}

type CollectionWithItems = CollectionDB & { files: CollectionAudioFileDB[]; macros: MacroDB[] };

/**
 * A soundboard's files and macros come from separate queries but share one sequence of positions, so
 * they are read from one snapshot: a macro placed in between would otherwise show with the files'
 * old positions.
 */
const readCollections = <T>(type: string, read: (db: SqlExecutor) => Promise<T>): Promise<T> =>
  type === 'sfx' ? withReadSnapshot(audioPool, read) : read(audioPool);

/** Only sfx collections hold macros. */
async function getCollectionWithFiles(type: string, id: number): Promise<CollectionWithItems> {
  return readCollections(type, async db => {
    const collection = await getCollectionById(type, id, db);
    const { files, macros } = await collectionModel.getCollectionItems(db, type, id);
    return { ...collection, files, macros, item_count: files.length + macros.length };
  });
}

/** Reads the items of all collections together, so the number of queries does not grow with the collections. */
async function getAllCollectionsWithFiles(type: string): Promise<CollectionWithItems[]> {
  return readCollections(type, async db => {
    const rows = await collectionModel.getAllCollections(type, db);
    const collections = rows.map((row): CollectionWithItems => ({ ...row, files: [], macros: [] }));
    const byId = new Map(collections.map(collection => [collection.id, collection]));
    const { files, macros } = await collectionModel.getCollectionItems(db, type);
    for (const file of files) byId.get(file.collection_id)?.files.push(file);
    for (const macro of macros) byId.get(macro.collection_id)?.macros.push(macro);
    return collections;
  });
}

async function createCollection(
  type: string,
  name: string,
  description: string | null
): Promise<CollectionDB> {
  if (!name) {
    throw new ValidationError('Collection name is required');
  }

  const insertId = await collectionModel.createCollection(type, name, description);

  if (!insertId) {
    throw new Error(`Failed to create ${type} collection`);
  }

  const collection = await getCollectionById(type, insertId);
  return collection;
}

async function updateCollection(
  type: string,
  id: number, 
  name?: string, 
  description?: string ,
  imageUrl?: string
): Promise<void> {
  const affectedRows = await collectionModel.updateCollection(type, id, name, description, imageUrl);

  if (affectedRows === 0) {
    // Check if collection exists
    await getCollectionById(type, id);
    throw new ValidationError(`No changes made to ${type} collection`);
  }
}

async function deleteCollection(type: string, id: number): Promise<void> {
  // Check if collection exists first
  await getCollectionById(type, id);

  const affectedRows = await collectionModel.deleteCollection(type, id);

  if (!affectedRows) {
    throw new Error(`Failed to delete ${type} collection`);
  }
}

/* Collection file management endpoints 
 ****************************************/

async function addFileToCollection(
  type: string,
  collectionId: number,
  fileId: number,
  position: number | null = null
): Promise<number> {
  return addFilesToCollection(type, collectionId, [fileId], position);
}

/**
 * Adds distinct files that are not yet members as one block, locking the files before the
 * collection (the same order as file deletion) and closing gaps in the same transaction.
 */
async function addFilesToCollection(
  type: string,
  collectionId: number,
  fileIds: number[],
  startPosition: number | null = null
): Promise<number> {
  const distinct = [...new Set(fileIds)];
  if (distinct.length === 0) {
    throw new ValidationError('No files specified');
  }

  return withTransaction(audioPool, async connection => {
    const found = await macroModel.lockFiles(connection, distinct);
    if (!await collectionModel.lockCollection(connection, type, collectionId)) {
      throw new NotFoundError(`${type} collection not found`);
    }
    const missing = distinct.filter(id => !found.has(id));
    if (missing.length > 0) {
      throw new NotFoundError(`Audio files not found: ${missing.join(', ')}`);
    }
    const added = await collectionModel.addFilesToCollection(
      connection, collectionId, distinct, startPosition
    );
    if (added > 0) {
      await closePositionGaps(connection, [collectionId]);
    }
    return added;
  });
}

/**
 * The collection is held before its members are touched, so a file and a macro removed from one
 * soundboard at the same time renumber it one after the other.
 */
async function removeFileFromCollection(type: string, collectionId: number, fileId: number): Promise<void> {
  await withTransaction(audioPool, async connection => {
    if (!await collectionModel.lockCollection(connection, type, collectionId)) {
      throw new NotFoundError(`${type} collection not found`);
    }
    if (!await collectionModel.removeFileFromCollection(connection, collectionId, fileId)) {
      throw new NotFoundError(`File not found in ${type} collection`);
    }
    await closePositionGaps(connection, [collectionId]);
  });
}

async function reorderFiles(type: string, collectionId: number, move: FileMove): Promise<void> {
  if (type !== 'playlist' && type !== 'ambience') {
    throw new ValidationError('Only playlist and ambience files can be reordered');
  }
  await withTransaction(audioPool, async connection => {
    const files = await collectionModel.lockCollectionFiles(connection, type, collectionId);
    if (!files) throw new NotFoundError('Collection not found');
    const ordered = blockMove(files, move);
    if (!ordered) throw new ConflictError('Collection membership changed');
    await collectionModel.writeFileOrder(connection, collectionId, ordered.map(file => file.id));
  });
}

async function updateCollectionFile(
  collectionId: number,
  fileId: number,
  params: {
    active?: boolean,
    volume?: number
  }
): Promise<void> {
  // First, verify the file exists in the collection
  if (!(await collectionModel.isFileInCollection(collectionId, fileId))) {
    throw new NotFoundError('File not found in collection');
  }

  // Update collection_files table properties if needed
  const collectionFileParams: Partial<Pick<CollectionAudioFileDB, 'active' | 'volume'>> = {};
  if (params.active !== undefined) collectionFileParams.active = params.active;
  if (params.volume !== undefined) collectionFileParams.volume = params.volume;

  if (Object.keys(collectionFileParams).length === 0) {
    throw new ValidationError('No collection file fields to update');
  }

  const affectedRows = await collectionModel.updateCollectionFile(
    collectionId,
    fileId,
    collectionFileParams
  );

  if (!affectedRows) {
    throw new Error('No collection file fields were updated');
  }
}

/**
 * Runs `change` with the macros and the soundboard held, then leaves the soundboard's positions dense.
 * Macros are locked before the collection, as in the deletion of a macro.
 */
async function changeSoundboard(
  collectionId: number, macroIds: number[], change: (connection: PoolConnection) => Promise<void>
): Promise<void> {
  await withTransaction(audioPool, async connection => {
    const found = await macroModel.lockMacros(connection, macroIds);
    const missing = macroIds.filter(id => !found.has(id));
    if (missing.length > 0) throw new NotFoundError(`Macros not found: ${missing.join(', ')}`);
    if (!await collectionModel.lockCollection(connection, 'sfx', collectionId)) {
      throw new NotFoundError('sfx collection not found');
    }
    await change(connection);
    await closePositionGaps(connection, [collectionId]);
  });
}

/** Refuses a macro that is already in the collection. */
async function addMacroToCollection(collectionId: number, macroId: number, position: number | null): Promise<void> {
  await changeSoundboard(collectionId, [macroId], async connection => {
    if (await collectionModel.isMacroInCollection(connection, collectionId, macroId)) {
      throw new ValidationError('Macro already exists in this collection');
    }
    await collectionModel.placeMacros(connection, collectionId, [macroId], position);
  });
}

/** Places the macros as one block. Members among them move into it, and a repeated id counts once. */
async function addMacrosToCollection(
  collectionId: number, macroIds: number[], startPosition: number | null
): Promise<void> {
  const distinct = [...new Set(macroIds)];
  await changeSoundboard(collectionId, distinct, connection =>
    collectionModel.placeMacros(connection, collectionId, distinct, startPosition));
}

/** Removes the macro from this soundboard only and closes the gap across its files and macros. */
async function removeMacroFromCollection(collectionId: number, macroId: number): Promise<void> {
  await changeSoundboard(collectionId, [macroId], async connection => {
    if (!await collectionModel.removeMacroFromCollection(connection, collectionId, macroId)) {
      throw new NotFoundError('Macro not found in this collection');
    }
  });
}

export default {
  getAllCollections,
  getAllCollectionsAllTypes,
  getAllCollectionsWithFiles,
  getCollectionById,
  getCollectionWithFiles,
  createCollection,
  updateCollection,
  deleteCollection,
  addFileToCollection,
  addFilesToCollection,
  updateCollectionFile,
  removeFileFromCollection,
  reorderFiles,
  // Functions for handling macros in collections (kept for backward compatibility)
  addMacroToCollection,
  addMacrosToCollection,
  removeMacroFromCollection
};