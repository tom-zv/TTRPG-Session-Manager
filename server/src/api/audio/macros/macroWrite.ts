import type { MacroLayerInput, MacroWrite } from 'shared/DTO/audio/collections.js';
import { ValidationError } from 'src/api/HttpErrors.js';
import { isSoundIconChoice } from '../soundIcon.js';

// Limits of the columns in server/db/audio/04_sfx_macros.sql.
const MAX_NAME_CHARACTERS = 64;
const MAX_DESCRIPTION_BYTES = 65_535;
const MAX_DELAY_MS = 2_147_483_647;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A positive whole number sent as a number, unlike the ids in a path (`parseId`). */
export const isId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function parseDelay(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_DELAY_MS) {
    throw new ValidationError(`Delay must be whole milliseconds from 0 to ${MAX_DELAY_MS}`);
  }
  return value;
}

export function parseVolume(value: unknown): number {
  if (typeof value !== 'number' || !(value >= 0 && value <= 1)) {
    throw new ValidationError('Volume must be a number between 0 and 1');
  }
  return value;
}

function parseItems(value: unknown): MacroLayerInput[] {
  if (!Array.isArray(value)) throw new ValidationError('Items must be a list');
  const items = value.map((item: unknown): MacroLayerInput => {
    if (!isRecord(item)) throw new ValidationError('Invalid macro item');
    const { fileId, delay, volume } = item;
    if (!isId(fileId)) throw new ValidationError('Invalid file ID in a macro item');
    return { fileId, delay: parseDelay(delay), volume: parseVolume(volume) };
  });
  if (new Set(items.map(item => item.fileId)).size !== items.length) {
    throw new ValidationError('A file can be in a macro only once');
  }
  return items;
}

/** Reads a request body whose strings are trimmed (`trimBodyStrings`). Only the fields it holds are returned. */
export function parseMacroWrite(body: unknown): MacroWrite {
  if (!isRecord(body)) throw new ValidationError('Invalid macro');
  const { name, description, icon, volume, items } = body;
  const write: MacroWrite = {};
  if (name !== undefined) {
    if (typeof name !== 'string' || !name || [...name].length > MAX_NAME_CHARACTERS) {
      throw new ValidationError(`Macro name must have 1 to ${MAX_NAME_CHARACTERS} characters`);
    }
    write.name = name;
  }
  if (description !== undefined) {
    if (description !== null && typeof description !== 'string') throw new ValidationError('Invalid description');
    if (description !== null && Buffer.byteLength(description) > MAX_DESCRIPTION_BYTES) {
      throw new ValidationError('Description is too long');
    }
    write.description = description || null;
  }
  if (icon !== undefined) {
    if (!isSoundIconChoice(icon)) throw new ValidationError('Invalid icon');
    write.icon = icon;
  }
  if (volume !== undefined) write.volume = parseVolume(volume);
  if (items !== undefined) write.items = parseItems(items);
  return write;
}
