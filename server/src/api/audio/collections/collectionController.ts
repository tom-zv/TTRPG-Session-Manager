import type { Request, Response, NextFunction } from 'express';
import collectionService from './collectionService.js';
import fileService from '../files/fileService.js';
import { collectionToDTO, collectionWithItemsToDTO } from '../audioTransformer.js';
import { ValidationError } from 'src/api/HttpErrors.js';
import { parseId } from 'src/api/requestParams.js';
import { isId } from '../macros/macroWrite.js';

// Valid collection types - macros are now handled separately
const collectionTypes = ['playlist', 'ambience', 'sfx'];

/** An omitted or null position means the end. */
function insertPosition(position: unknown): number | null {
  if (position === undefined || position === null) return null;
  if (typeof position !== 'number' || !Number.isSafeInteger(position) || position < 0) {
    throw new ValidationError('Invalid position');
  }
  return position;
}

/**
 * Get all collections of a specific type
 * @route GET /api/audio/collections/{type}
 * @param {string} req.params.type - Collection type (playlist, ambience, sfx)
 * @param {boolean} [req.query.includeFiles] - Whether to include files in the response
 * @returns {Object[]} 200 - Array of collection objects
 * @throws {ValidationError} 400 - Invalid collection type
 */
const getAllCollections = async (
  req: Request, 
  res: Response, 
  next: NextFunction
) => {
  try {
    const type = String(req.params.type);
    
    // Validate collection type
    if (!collectionTypes.includes(type)) {
      throw new ValidationError('Invalid collection type');
    }
    
    const includeFiles = req.query.includeFiles === 'true';
    const collections = includeFiles
      ? (await collectionService.getAllCollectionsWithFiles(type)).map(collectionWithItemsToDTO)
      : (await collectionService.getAllCollections(type)).map(collectionToDTO);

    res.status(200).json(collections);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all collections of all types
 * @route GET /api/audio/collections
 * @returns {Object[]} 200 - Array of all collections
 */
const getAllCollectionsAllTypes = async (
  _req: Request, 
  res: Response, 
  next: NextFunction
) => {
  try {
    const collections = await collectionService.getAllCollectionsAllTypes();
    res.status(200).json(collections);
  } catch (error) {
    next(error);
  }
};

/**
 * Get a collection by ID
 * @route GET /api/audio/collections/{type}/{id}
 * @param {string} req.params.type - Collection type
 * @param {number} req.params.id - Collection ID
 * @param {boolean} [req.query.includeFiles] - Whether to include files/macros in the response
 * @returns {Object} 200 - Collection object (with items if includeFiles is true)
 * @throws {ValidationError} 400 - Invalid collection type or ID
 */
const getCollectionById = async (
  req: Request, 
  res: Response, 
  next: NextFunction
): Promise<void> => {
  try {
    const type = String(req.params.type);
    const id = parseInt(String(req.params.id));
    
    // Validate collection type
    if (!collectionTypes.includes(type)) {
      throw new ValidationError('Invalid collection type');
    }
    
    if (isNaN(id)) {
      throw new ValidationError('Invalid collection ID');
    }
    
    const includeFiles = req.query.includeFiles === 'true';
    if (includeFiles) {
      const collection = await collectionService.getCollectionWithFiles(type, id);
      res.status(200).json(collectionWithItemsToDTO(collection));
    } else {
      const collection = await collectionService.getCollectionById(type, id);
      res.status(200).json(collection);
    }
  } catch (error) {
    next(error);
  }
};

/**
 * Create a new collection
 * @route POST /api/audio/collections/{type}
 * @param {string} req.params.type - Collection type
 * @param {string} req.body.name - Name of the collection
 * @param {string} [req.body.description] - Description of the collection
 * @returns {Object} 201 - Created collection object
 * @throws {ValidationError} 400 - Invalid collection type or missing name
 */
const createCollection = async (
  req: Request, 
  res: Response, 
  next: NextFunction
) => {
  try {
    const type = String(req.params.type);
    const { name, description } = req.body;
    
    // Validate collection type
    if (!collectionTypes.includes(type)) {
      throw new ValidationError('Invalid collection type');
    }
    
    if (!name) {
      throw new ValidationError('Collection name is required');
    }
    
    const collection = await collectionService.createCollection(type, name, description || null);
    res.status(201).json(collection);
  } catch (error) {
    next(error);
  }
};

/**
 * Update an existing collection
 * @route PUT /api/audio/collections/{type}/{id}
 * @param {string} req.params.type - Collection type
 * @param {number} req.params.id - Collection ID
 * @param {string} [req.body.name] - New name for the collection
 * @param {string} [req.body.description] - New description for the collection
 * @param {string} [req.body.imageUrl] - New image path for the collection 
 * @returns {Object} 200 - Success message
 * @throws {ValidationError} 400 - Invalid collection type, ID, or no update parameters
 */
const updateCollection = async (
  req: Request, 
  res: Response, 
  next: NextFunction
) => {
  try {
    const type = String(req.params.type);
    const id = parseInt(String(req.params.id));
    const { name, description, imageUrl } = req.body; 

    if (!collectionTypes.includes(type)) {
      throw new ValidationError('Invalid collection type');
    }
    if (isNaN(id)) {
      throw new ValidationError(`Invalid ${type} collection ID`);
    }

    // All fields are optional, but at least one must be provided
    if (name === undefined && description === undefined && imageUrl === undefined) {
      throw new ValidationError('No update parameters provided');
    }

    await collectionService.updateCollection(type, id, name, description, imageUrl);
    res.status(200).json({ message: `${type} collection updated successfully` });
  } catch (error) {
    next(error);
  }
};

/**
 * Delete a collection by ID
 * @route DELETE /api/audio/collections/{type}/{id}
 * @param {string} req.params.type - Collection type
 * @param {number} req.params.id - Collection ID
 * @returns {Object} 200 - Success message
 * @throws {ValidationError} 400 - Invalid collection type or ID
 */
const deleteCollection = async (
  req: Request, 
  res: Response, 
  next: NextFunction
) => {
  try {
    const type = String(req.params.type);
    const id = parseInt(String(req.params.id));
    
    // Validate collection type
    if (!collectionTypes.includes(type)) {
      throw new ValidationError('Invalid collection type');
    }
    
    if (isNaN(id)) {
      throw new ValidationError(`Invalid ${type} collection ID`);
    }
    
    await collectionService.deleteCollection(type, id);
    res.status(200).json({ message: `${type} collection deleted successfully` });
  } catch (error) {
    next(error);
  }
};

/**
 * Add a file to a collection
 * @route POST /api/audio/collections/{type}/{id}/files
 * @param {string} req.params.type - Collection type
 * @param {number} req.params.id - Collection ID
 * @param {number} req.body.fileId - Audio file ID to add
 * @param {number} [req.body.position] - Position in the collection
 * @returns {Object} 201 - Success message
 * @throws {ValidationError} 400 - Invalid parameters or audio file not found
 */
const addFileToCollection = async (
  req: Request, 
  res: Response, 
  next: NextFunction
) => {
  try {
    const type = String(req.params.type);
    const collectionId = parseInt(String(req.params.id));
    const { fileId, position } = req.body;
    
    // Validate collection type
    if (!collectionTypes.includes(type)) {
      throw new ValidationError('Invalid collection type');
    }
    
    if (isNaN(collectionId) || !fileId) {
      throw new ValidationError(`Invalid ${type} collection ID or audio file ID`);
    }
    
    // Check if collection exists
    await collectionService.getCollectionById(type, collectionId);
    
    // Check if audio file exists
    const audioFile = await fileService.getAudioFile(fileId);
    if (!audioFile) {
      throw new ValidationError('Audio file not found');
    }
    
    await collectionService.addFileToCollection(type, collectionId, fileId, position);
    res.status(201).json({ message: `Audio file added to ${type} collection` });
  } catch (error) {
    next(error);
  }
};

/**
 * Add multiple files to a collection
 * @route POST /api/audio/collections/{type}/{id}/files/batch
 * @param {string} req.params.type - Collection type
 * @param {number} req.params.id - Collection ID
 * @param {number[]} req.body.fileIds - Array of audio file IDs to add
 * @param {number} [req.body.startPosition] - Start position for adding files
 * @returns {Object} 201 - Success message
 * @throws {ValidationError} 400 - Invalid parameters
 */
const addFilesToCollection = async (
  req: Request, 
  res: Response, 
  next: NextFunction
) => {
  try {
    const type = String(req.params.type);
    const collectionId = parseInt(String(req.params.id));
    const { fileIds, startPosition } = req.body;
    
    // Validate collection type
    if (!collectionTypes.includes(type)) {
      throw new ValidationError('Invalid collection type');
    }
    
    if (isNaN(collectionId) || !Array.isArray(fileIds) || fileIds.length === 0) {
      throw new ValidationError(`Invalid ${type} collection ID or audio file IDs`);
    }
    
    // Check if collection exists
    await collectionService.getCollectionById(type, collectionId);
    
    await collectionService.addFilesToCollection(
      type, 
      collectionId, 
      fileIds, 
      startPosition !== undefined ? startPosition : null
    );
    
    res.status(201).json({ message: `Added ${fileIds.length} files to ${type} collection` });
  } catch (error) {
    next(error);
  }
};

/**
 * Remove a file from a collection
 * @route DELETE /api/audio/collections/{type}/{id}/files/{fileId}
 * @param {string} req.params.type - Collection type
 * @param {number} req.params.id - Collection ID
 * @param {number} req.params.fileId - Audio file ID to remove
 * @returns {Object} 200 - Success message
 * @throws {ValidationError} 400 - Invalid parameters
 */
const removeFileFromCollection = async (
  req: Request, 
  res: Response, 
  next: NextFunction
) => {
  try {
    const type = String(req.params.type);
    const collectionId = parseInt(String(req.params.id));
    const fileId = parseInt(String(req.params.fileId));
    
    // Validate collection type
    if (!collectionTypes.includes(type)) {
      throw new ValidationError('Invalid collection type');
    }
    
    if (isNaN(collectionId) || isNaN(fileId)) {
      throw new ValidationError(`Invalid ${type} collection ID or audio file ID`);
    }
    
    await collectionService.removeFileFromCollection(type, collectionId, fileId);
    res.status(200).json({ message: `Audio file removed from ${type} collection` });
  } catch (error) {
    next(error);
  }
};

const reorderFiles = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const collectionId = Number(req.params.id);
    const { fileIds, beforeFileId } = req.body ?? {};
    if (!isId(collectionId) || !Array.isArray(fileIds) || !fileIds.length ||
        !fileIds.every(isId) || new Set(fileIds).size !== fileIds.length ||
        (beforeFileId !== null && (!isId(beforeFileId) || fileIds.includes(beforeFileId)))) {
      throw new ValidationError('Invalid collection, file selection or insertion point');
    }
    await collectionService.reorderFiles(String(req.params.type), collectionId, { fileIds, beforeFileId });
    res.status(200).json({ success: true });
  } catch (error) {
    next(error);
  }
};

/**
 * Update collection-file parameters (active, volume)
 * @route PUT /api/audio/collections/{type}/{id}/files/{fileId}
 * @param {string} req.params.type - Collection type
 * @param {number} req.params.id - Collection ID
 * @param {number} req.params.fileId - Audio file ID
 * @param {boolean} [req.body.active] - Whether the file is active in the collection
 * @param {number} [req.body.volume] - Volume for the file in the collection
 * @returns {Object} 200 - Success message
 * @throws {ValidationError} 400 - Invalid parameters or no update parameters
 */
const updateFile = async (
  req: Request, 
  res: Response, 
  next: NextFunction
) => {
  try {
    const type = String(req.params.type);
    const collectionId = parseInt(String(req.params.id));
    const fileId = parseInt(String(req.params.fileId));
    
    const { active, volume } = req.body;

    if (isNaN(collectionId) || isNaN(fileId)) {
      throw new ValidationError('Invalid parameters');
    }

    // Collect only collection‐file parameters
    const collectionFileParams: {active?: boolean, volume?: number} = {};
    if (active !== undefined) collectionFileParams.active = active;
    if (volume !== undefined) collectionFileParams.volume = volume;

    if (Object.keys(collectionFileParams).length === 0) {
      throw new ValidationError('No update parameters provided');
    }

    await collectionService.updateCollectionFile(
      collectionId,
      fileId,
      collectionFileParams
    );

    res.status(200).json({
      message: `File updated successfully in ${type} collection`
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Add a macro to an SFX collection
 * @route POST /api/audio/collections/sfx/{id}/macros
 * @param {number} req.params.id - SFX collection ID
 * @param {number} req.body.macroId - Macro ID to add
 * @param {number} [req.body.position] - Position in the collection
 * @returns {Object} 201 - Success message
 * @throws {ValidationError} 400 - Invalid parameters
 */
const addMacroToCollection = async (
  req: Request, 
  res: Response, 
  next: NextFunction
) => {
  try {
    const collectionId = parseId(req.params.id, 'collection ID');
    const { macroId, position } = req.body ?? {};
    
    if (!isId(macroId)) throw new ValidationError('Invalid macro ID');
    
    await collectionService.addMacroToCollection(collectionId, macroId, insertPosition(position));
    
    res.status(201).json({ message: 'Macro added to SFX collection' });
  } catch (error) {
    next(error);
  }
};

/**
 * Add multiple macros to an SFX collection
 * @route POST /api/audio/collections/sfx/{id}/macros/batch
 * @param {number} req.params.id - SFX collection ID
 * @param {number[]} req.body.macroIds - Array of macro IDs to add
 * @param {number} [req.body.startPosition] - Start position for adding macros
 * @returns {Object} 201 - Success message
 * @throws {ValidationError} 400 - Invalid parameters
 */
const addMacrosToCollection = async (
  req: Request, 
  res: Response, 
  next: NextFunction
) => {
  try {
    const collectionId = parseId(req.params.id, 'collection ID');
    const { macroIds, startPosition } = req.body ?? {};
    
    if (!Array.isArray(macroIds) || macroIds.length === 0 || !macroIds.every(isId)) {
      throw new ValidationError('Invalid macro IDs');
    }
    
    await collectionService.addMacrosToCollection(collectionId, macroIds, insertPosition(startPosition));
    
    res.status(201).json({ message: 'Macros placed in SFX collection' });
  } catch (error) {
    next(error);
  }
};

/**
 * Remove a macro from an SFX collection
 * @route DELETE /api/audio/collections/sfx/{id}/macros/{macroId}
 * @param {number} req.params.id - SFX collection ID
 * @param {number} req.params.macroId - Macro ID to remove
 * @returns {Object} 200 - Success message
 * @throws {ValidationError} 400 - Invalid parameters
 */
const deleteMacroFromCollection = async (
  req: Request, 
  res: Response, 
  next: NextFunction
) => {
  try {
    const collectionId = parseId(req.params.id, 'collection ID');
    const macroId = parseId(req.params.macroId, 'macro ID');
    await collectionService.removeMacroFromCollection(collectionId, macroId);
    res.status(200).json({ message: 'Macro removed from SFX collection' });
  } catch (error) {
    next(error);
  }
};

export default {
  getAllCollections,
  getAllCollectionsAllTypes,
  getCollectionById,
  createCollection,
  updateCollection,
  deleteCollection,
  addFileToCollection,
  addFilesToCollection,
  removeFileFromCollection,
  reorderFiles,
  updateFile,
  addMacroToCollection,
  addMacrosToCollection,
  deleteMacroFromCollection
};