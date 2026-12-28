import { Request, Response, NextFunction } from 'express';
import macroService from './macroService.js';
import { ValidationError } from '../../HttpErrors.js';
import { isId, parseId } from '../../requestParams.js';
import { parseDelay, parseMacroWrite, parseVolume } from './macroWrite.js';
import { macroToDTO, macroWithItemsToDTO } from 'src/api/audio/audioTransformer.js';

const macroIdOf = (req: Request) => parseId(req.params.id, 'macro ID');
const fileIdOf = (req: Request) => parseId(req.params.fileId, 'file ID');

/** Without `includeFiles=true` a macro is sent without `items`. */
const readTransformer = (req: Request) =>
  req.query.includeFiles === 'true' ? macroWithItemsToDTO : macroToDTO;

/**
 * Get all macros
 * @route GET /api/audio/macro
 * @param {boolean} [req.query.includeFiles] - Whether to include files in each macro
 * @returns {AudioMacroDTO[]} 200 - Every macro, by name
 */
const getAllMacros = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const macros = await macroService.getAllMacros();
    res.status(200).json(macros.map(readTransformer(req)));
  } catch (error) {
    next(error);
  }
};

/**
 * Get a macro by ID
 * @route GET /api/audio/macro/{id}
 * @param {boolean} [req.query.includeFiles] - Whether to include files in the macro
 * @returns {AudioMacroDTO} 200
 * @throws {ValidationError} 400 - Invalid macro ID
 * @throws {NotFoundError} 404 - Macro not found
 */
const getMacroById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const macro = await macroService.getMacroById(macroIdOf(req));
    res.status(200).json(readTransformer(req)(macro));
  } catch (error) {
    next(error);
  }
};

/**
 * Create a macro, with its sounds when `items` is given
 * @route POST /api/audio/macro
 * @param {MacroWrite} req.body - `name` is required
 * @returns {AudioMacroDTO} 201 - The created macro with its items
 * @throws {ValidationError} 400 - Invalid field or missing audio file; nothing is created
 */
const createMacro = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name, ...write } = parseMacroWrite(req.body);
    if (name === undefined) throw new ValidationError('Macro name is required');
    const macro = await macroService.createMacro({ ...write, name });
    res.status(201).json(macroWithItemsToDTO(macro));
  } catch (error) {
    next(error);
  }
};

/**
 * Update a macro; omitted fields keep their value and `items` replaces all its sounds
 * @route PUT /api/audio/macro/{id}
 * @param {MacroWrite} req.body - At least one field
 * @returns {AudioMacroDTO} 200 - The saved macro with its items
 * @throws {ValidationError} 400 - Invalid field or missing audio file; nothing is changed
 * @throws {NotFoundError} 404 - Macro not found
 */
const updateMacro = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = macroIdOf(req);
    const write = parseMacroWrite(req.body);
    if (Object.keys(write).length === 0) throw new ValidationError('No update parameters provided');
    const macro = await macroService.updateMacro(id, write);
    res.status(200).json(macroWithItemsToDTO(macro));
  } catch (error) {
    next(error);
  }
};

/**
 * Update the delay or volume of a file in a macro
 * @route PUT /api/audio/macro/{id}/files/{fileId}
 * @param {number} [req.body.volume] - 0 to 1
 * @param {number} [req.body.delay] - Whole milliseconds
 * @returns {Object} 200 - Success message
 * @throws {ValidationError} 400 - Invalid ID or value, or neither value given
 * @throws {NotFoundError} 404 - The file is not in the macro, or there is no such macro
 */
const updateMacroFile = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const macroId = macroIdOf(req);
    const fileId = fileIdOf(req);
    const { volume, delay } = req.body ?? {};
    const change: { volume?: number; delay?: number } = {};
    if (volume !== undefined) change.volume = parseVolume(volume);
    if (delay !== undefined) change.delay = parseDelay(delay);
    if (Object.keys(change).length === 0) throw new ValidationError('No update parameters provided');
    await macroService.updateMacroFile(macroId, fileId, change);
    res.status(200).json({ message: 'File updated successfully in macro' });
  } catch (error) {
    next(error);
  }
};

/**
 * Delete a macro
 * @route DELETE /api/audio/macro/{id}
 * @returns {Object} 200 - Success message
 * @throws {ValidationError} 400 - Invalid macro ID
 * @throws {NotFoundError} 404 - Macro not found
 */
const deleteMacro = async (req: Request, res: Response, next: NextFunction) => {
  try {
    await macroService.deleteMacro(macroIdOf(req));
    res.status(200).json({ message: 'Macro deleted successfully' });
  } catch (error) {
    next(error);
  }
};

/**
 * Add a file to a macro at full volume; a file already in it keeps its delay and volume
 * @route POST /api/audio/macro/{id}/files
 * @param {number} req.body.fileId - File ID to add
 * @param {number} [req.body.delay] - Whole milliseconds, 0 when omitted
 * @returns {Object} 201 - Success message
 * @throws {ValidationError} 400 - Invalid ID or delay
 * @throws {NotFoundError} 404 - Macro or file not found
 */
const addFileToMacro = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const macroId = macroIdOf(req);
    const { fileId, delay } = req.body ?? {};
    if (!isId(fileId)) throw new ValidationError('Invalid file ID');
    await macroService.addFilesToMacro(macroId, [fileId], delay === undefined ? 0 : parseDelay(delay));
    res.status(201).json({ message: 'Audio file added to macro' });
  } catch (error) {
    next(error);
  }
};

/**
 * Add files to a macro without delay, at full volume; those already in it keep their delay and volume
 * @route POST /api/audio/macro/{id}/files/batch
 * @param {number[]} req.body.fileIds - File IDs to add
 * @returns {Object} 201 - Success message
 * @throws {ValidationError} 400 - Invalid macro ID or file IDs
 * @throws {NotFoundError} 404 - Macro or file not found; nothing is added
 */
const addFilesToMacro = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const macroId = macroIdOf(req);
    const { fileIds } = req.body ?? {};
    if (!Array.isArray(fileIds) || fileIds.length === 0 || !fileIds.every(isId)) {
      throw new ValidationError('Invalid file IDs');
    }
    await macroService.addFilesToMacro(macroId, [...new Set(fileIds)], 0);
    res.status(201).json({ message: 'Audio files added to macro' });
  } catch (error) {
    next(error);
  }
};

/**
 * Remove a file from a macro
 * @route DELETE /api/audio/macro/{id}/files/{fileId}
 * @returns {Object} 200 - Success message
 * @throws {ValidationError} 400 - Invalid macro ID or file ID
 * @throws {NotFoundError} 404 - The file is not in the macro, or there is no such macro
 */
const removeFileFromMacro = async (req: Request, res: Response, next: NextFunction) => {
  try {
    await macroService.removeFileFromMacro(macroIdOf(req), fileIdOf(req));
    res.status(200).json({ message: 'Audio file removed from macro' });
  } catch (error) {
    next(error);
  }
};

export default {
  getAllMacros,
  getMacroById,
  createMacro,
  updateMacro,
  deleteMacro,
  addFileToMacro,
  addFilesToMacro,
  updateMacroFile,
  removeFileFromMacro
};