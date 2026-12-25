import type { PoolConnection } from 'mysql2/promise';
import type { MacroLayerInput, MacroWrite } from 'shared/DTO/audio/collections.js';
import { audioPool, withTransaction } from 'src/db.js';
import collectionModel from '../collections/collectionModel.js';
import { closePositionGaps } from '../collections/positionModel.js';
import macroModel from './macroModel.js';
import type { MacroDB } from '../types.js';
import { NotFoundError, ValidationError } from 'src/api/HttpErrors.js';

async function getAllMacros(): Promise<MacroDB[]> {
   return await macroModel.getAllMacros();
}

async function getMacroById(id: number): Promise<MacroDB> {
  const macro = await macroModel.getMacroById(id);
  
  if (!macro) throw new NotFoundError(`Macro with ID ${id} not found`);

  return macro;
}

/** Missing files are refused before the macro's sounds change; the caller's transaction undoes the rest. */
async function writeItems(connection: PoolConnection, macroId: number, items: MacroLayerInput[]): Promise<void> {
  const fileIds = items.map(item => item.fileId);
  const found = await macroModel.lockFiles(connection, fileIds);
  const missing = fileIds.filter(id => !found.has(id));
  if (missing.length > 0) throw new ValidationError(`Audio files not found: ${missing.join(', ')}`);
  await macroModel.replaceMacroFiles(connection, macroId, items);
}

async function readWritten(connection: PoolConnection, id: number): Promise<MacroDB> {
  const macro = await macroModel.getMacroById(id, connection);
  if (!macro) throw new Error(`Macro ${id} is missing after its write`);
  return macro;
}

/** Creates the macro and its sounds together, or nothing. */
async function createMacro({ items = [], ...fields }: MacroWrite & { name: string }): Promise<MacroDB> {
  return withTransaction(audioPool, async connection => {
    const id = await macroModel.createMacro(connection, fields);
    await writeItems(connection, id, items);
    return readWritten(connection, id);
  });
}

/** Adds distinct files that exist, or none. Files already in the macro keep their delay and volume. */
async function addFilesToMacro(macroId: number, fileIds: number[], delay: number): Promise<void> {
  await withTransaction(audioPool, async connection => {
    if (!await macroModel.lockMacro(connection, macroId)) throw new NotFoundError('Macro not found');
    const found = await macroModel.lockFiles(connection, fileIds);
    const missing = fileIds.filter(id => !found.has(id));
    if (missing.length > 0) throw new NotFoundError(`Audio files not found: ${missing.join(', ')}`);
    await macroModel.addFilesToMacro(connection, macroId, fileIds, delay);
  });
}

/** Writes the given fields, and the sounds when `items` is given, together or not at all. */
async function updateMacro(id: number, { items, ...fields }: MacroWrite): Promise<MacroDB> {
  return withTransaction(audioPool, async connection => {
    if (!await macroModel.lockMacro(connection, id)) throw new NotFoundError('Macro not found');
    await macroModel.updateMacro(connection, id, fields);
    if (items) await writeItems(connection, id, items);
    return readWritten(connection, id);
  });
}

async function updateMacroFile(
  macroId: number, fileId: number, change: { delay?: number; volume?: number }
): Promise<void> {
  if (!await macroModel.updateMacroFile(audioPool, macroId, fileId, change)) {
    throw new NotFoundError('File not found in macro');
  }
}

/** Deletes the macro with its memberships and closes the gap in every soundboard that held it. */
async function deleteMacro(id: number): Promise<void> {
  await withTransaction(audioPool, async connection => {
    if (!await macroModel.lockMacro(connection, id)) throw new NotFoundError('Macro not found');
    const collectionIds = await collectionModel.lockCollectionsWithMacro(connection, id);
    await macroModel.deleteMacro(connection, id);
    await closePositionGaps(connection, collectionIds);
  });
}

async function removeFileFromMacro(macroId: number, fileId: number): Promise<void> {
  if (!await macroModel.removeFileFromMacro(audioPool, macroId, fileId)) {
    throw new NotFoundError('File not found in macro');
  }
}

export default {
  getAllMacros,
  getMacroById,
  createMacro,
  updateMacro,
  deleteMacro,
  addFilesToMacro,
  updateMacroFile,
  removeFileFromMacro
};