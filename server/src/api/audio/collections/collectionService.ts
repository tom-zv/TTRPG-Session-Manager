import { audioPool, withTransaction } from 'src/db.js';
import { blockMove, type FileMove } from 'shared/domain/audio/blockMove.js';
import collectionModel from './collectionModel.js';
import macroService from '../macros/macroService.js';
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
async function getCollectionById(type: string, id: number): Promise<CollectionDB> {
  const collections = await collectionModel.getCollectionById(type, id);

  if (collections.length === 0) {
    throw new NotFoundError(`${type} collection not found`);
  }
  return collections[0];
}

type CollectionWithItems = CollectionDB & { files: CollectionAudioFileDB[]; macros: MacroDB[] };

/** Only sfx collections hold macros. */
async function getCollectionWithFiles(type: string, id: number): Promise<CollectionWithItems> {
  const collection = await getCollectionById(type, id);
  return { ...collection, ...await collectionModel.getCollectionItems(type, id) };
}

/** Reads the items of all collections together, so the number of queries does not grow with the collections. */
async function getAllCollectionsWithFiles(type: string): Promise<CollectionWithItems[]> {
  const rows = await collectionModel.getAllCollections(type);
  const collections = rows.map((row): CollectionWithItems => ({ ...row, files: [], macros: [] }));
  const byId = new Map(collections.map(collection => [collection.id, collection]));
  const { files, macros } = await collectionModel.getCollectionItems(type);
  for (const file of files) byId.get(file.collection_id)?.files.push(file);
  for (const macro of macros) byId.get(macro.collection_id)?.macros.push(macro);
  return collections;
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
): Promise<void> {
  const affectedRows = await collectionModel.addFileToCollection(
    type, collectionId, fileId, position
  );

  if (affectedRows === 0) {
    throw new Error(`Failed to add file to ${type} collection`);
  }
}

async function addFilesToCollection(
  type: string,
  collectionId: number,
  fileIds: number[],
  startPosition: number | null = null
): Promise<void> {
  if (!fileIds || fileIds.length === 0) {
    throw new ValidationError('No files specified');
  }

  const affectedRows = await collectionModel.addFilesToCollection(
    type, collectionId, fileIds, startPosition
  );

  if (affectedRows === 0) {
    throw new Error(`Failed to add files to ${type} collection`);
  }
}

async function removeFileFromCollection(
  type: string,
  collectionId: number, 
  fileId: number
): Promise<void> {
  const affectedRows = await collectionModel.removeFileFromCollection(
    type, collectionId, fileId
  );

  if (!affectedRows) {
    throw new NotFoundError(`File not found in ${type} collection`);
  }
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

// Functions to maintain backward compatibility with SFX collections containing macros
async function addMacroToCollection(
  collectionId: number,
  macroId: number,
  position: number | null = null
): Promise<void> {
  // Check if collection exists and is of sfx type
  await getCollectionById('sfx', collectionId);

  // Check if macro exists using macroService
  await macroService.getMacroById(macroId);

  const affectedRows = await collectionModel.addMacroToCollection(collectionId, macroId, position);

  if (affectedRows === 0) {
    throw new Error('Failed to add macro to SFX collection');
  } else if (affectedRows === -1) {
    throw new ValidationError('Macro already exists in this collection');
  }
}

async function addMacrosToCollection(
  collectionId: number,
  macroIds: number[],
  startPosition: number | null = null
): Promise<void> {
  if (!macroIds || macroIds.length === 0) {
    throw new ValidationError('No macros specified');
  }

  // Check if collection exists and is of sfx type
  await getCollectionById('sfx', collectionId);

  // Check if all macros exist using macroService
  for (const macroId of macroIds) {
    await macroService.getMacroById(macroId);
  }

  const affectedRows = await collectionModel.addMacrosToCollection(collectionId, macroIds, startPosition);

  if (affectedRows === 0) {
    throw new Error('Failed to add macros to SFX collection');
  }
}

async function removeMacroFromCollection(
  collectionId: number, 
  macroId: number
): Promise<void> {
  // Check if collection exists and is of sfx type
  await getCollectionById('sfx', collectionId);

  // Check if macro exists using macroService
  await macroService.getMacroById(macroId);

  const affectedRows = await collectionModel.removeMacroFromCollection(collectionId, macroId);

  if (!affectedRows) {
    throw new NotFoundError('Macro not found in this collection');
  }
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