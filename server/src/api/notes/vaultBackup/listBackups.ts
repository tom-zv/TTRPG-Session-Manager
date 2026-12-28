import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoteBackupCheckDTO, NoteBackupDTO } from "shared/DTO/notes/types.js";
import { errorCode } from "../vaultStore.js";
import { publishBytes, TEMP_NAME } from "./files.js";
import { BACKUP_ID, decodeInventory, INVENTORIES, isHash, OBJECTS, readReason, timeOfId, type Inventory } from "./format.js";
import { inventoryPath } from "./objects.js";

const SYMLINKS_LISTED = 20;
const TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

type Contents = NonNullable<NoteBackupDTO["contents"]>;

interface Summary {
  /** The size of the inventory it was made from; another size means the inventory is not that one. */
  inventoryBytes: number;
  contents: Contents;
}

const summaryPath = (store: string, id: string) => path.join(store, INVENTORIES, `${id}.summary.json`);
const checkPath = (store: string, id: string) => path.join(store, INVENTORIES, `${id}.check.json`);
const usagePath = (store: string) => path.join(store, "usage.json");

async function readJson(abs: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(abs, "utf8"));
  } catch {
    return null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");

function readContents(value: unknown): Contents | null {
  if (!isRecord(value) || !isRecord(value.excluded)) return null;
  const { reason, files, folders, bytes, excluded } = value;
  const { hidden, symlinks, symlinkPaths, special } = excluded;
  if (typeof reason !== "string" || typeof files !== "number" || typeof folders !== "number" || typeof bytes !== "number") return null;
  if (typeof hidden !== "number" || typeof symlinks !== "number" || typeof special !== "number" || !isTextList(symlinkPaths)) return null;
  return { reason: readReason(reason), files, folders, bytes, excluded: { hidden, symlinks, symlinkPaths, special } };
}

function readSummary(value: unknown): Summary | null {
  if (!isRecord(value) || typeof value.inventoryBytes !== "number") return null;
  const contents = readContents(value.contents);
  return contents && { inventoryBytes: value.inventoryBytes, contents };
}

function readCheck(value: unknown): NoteBackupCheckDTO | null {
  if (!isRecord(value)) return null;
  const { checkedAt, result, damagedFiles, damagedPaths } = value;
  if (typeof checkedAt !== "string" || Number.isNaN(Date.parse(checkedAt))) return null;
  if ((result !== "verified" && result !== "damaged") || typeof damagedFiles !== "number" || !isTextList(damagedPaths)) return null;
  return { checkedAt, result, damagedFiles, damagedPaths };
}

const contentsOf = ({ reason, files, folders, excluded }: Inventory): Contents => ({
  reason: readReason(reason),
  files: files.length,
  folders: folders.length,
  bytes: files.reduce((sum, file) => sum + file.size, 0),
  excluded: {
    hidden: excluded.hidden,
    symlinks: excluded.symlinks.length,
    symlinkPaths: excluded.symlinks.slice(0, SYMLINKS_LISTED),
    special: excluded.special,
  },
});

/** The inventory of a backup: null when damaged, undefined when there is no such backup. */
export async function readInventory(store: string, vaultId: string, id: string): Promise<Inventory | null | undefined> {
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(inventoryPath(store, id));
  } catch (err) {
    const code = errorCode(err);
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    if (code === "EIO" || code === "EISDIR") return null;
    throw err;
  }
  return decodeInventory(id, vaultId, bytes);
}

const publishJson = (target: string, value: unknown) => publishBytes(target, Buffer.from(JSON.stringify(value), "utf8"));

// The check path includes the backup location, vault and inventory ID. Keep only recent failures
// so a read-only disk cannot grow process memory indefinitely. Never serialize the unsaved flag.
const MAX_UNSAVED_CHECKS = 256;
const unsavedChecks = new Map<string, NoteBackupCheckDTO>();

export function rememberUnsavedCheck(store: string, id: string, check: NoteBackupCheckDTO): NoteBackupCheckDTO {
  const key = checkPath(store, id);
  const result = { ...check, unsaved: true } satisfies NoteBackupCheckDTO;
  unsavedChecks.delete(key);
  unsavedChecks.set(key, result);
  if (unsavedChecks.size > MAX_UNSAVED_CHECKS) unsavedChecks.delete(unsavedChecks.keys().next().value!);
  return result;
}

export async function recordCheck(store: string, id: string, check: NoteBackupCheckDTO): Promise<void> {
  const key = checkPath(store, id);
  await publishJson(key, check);
  unsavedChecks.delete(key);
}

const damagedList = (): NoteBackupCheckDTO =>
  ({ checkedAt: new Date().toISOString(), result: "damaged", damagedFiles: 0, damagedPaths: [] });

async function loadContents(store: string, vaultId: string, id: string): Promise<Contents | null> {
  const stats = await fs.stat(inventoryPath(store, id));
  const summary = readSummary(await readJson(summaryPath(store, id)));
  if (summary !== null && summary.inventoryBytes === stats.size) return summary.contents;

  const inventory = await readInventory(store, vaultId, id);
  if (!inventory) return null;
  const contents = contentsOf(inventory);
  // Not kept for a reason only a newer server knows: that server would read "other" here.
  if (contents.reason === "other") return contents;
  await publishJson(summaryPath(store, id), { inventoryBytes: stats.size, contents } satisfies Summary)
    .catch((err: unknown) => console.error("Notes backup: a summary could not be written.", err));
  return contents;
}

/** One backup as the list shows it. Its own trouble marks it as damaged and never fails the list. */
export async function describeBackup(store: string, vaultId: string, id: string): Promise<NoteBackupDTO> {
  const takenAt = timeOfId(id);
  let contents: Contents | null = null;
  try {
    contents = await loadContents(store, vaultId, id);
  } catch (err) {
    console.error("Notes backup: a backup could not be read.", err);
  }
  const key = checkPath(store, id);
  const check = unsavedChecks.get(key) ?? readCheck(await readJson(key));
  if (contents === null) return { id, takenAt, contents, check: check?.result === "damaged" ? check : damagedList() };
  return { id, takenAt, contents, check };
}

/** Newest first. */
export async function listBackupIds(store: string): Promise<string[]> {
  let names: string[];
  try {
    names = await fs.readdir(path.join(store, INVENTORIES));
  } catch (err) {
    if (errorCode(err) === "ENOENT") return [];
    throw err;
  }
  return names
    .filter(name => name.endsWith(".json"))
    .map(name => name.slice(0, -".json".length))
    .filter(id => BACKUP_ID.test(id))
    .sort()
    .reverse();
}

export async function recordNewBackup(store: string, vaultId: string, id: string): Promise<void> {
  await recordCheck(store, id, { checkedAt: new Date().toISOString(), result: "verified", damagedFiles: 0, damagedPaths: [] });
  await loadContents(store, vaultId, id);
}

/** The entries of `folder`, without old temporary files of an interrupted backup, which are removed. */
async function sweep(folder: string): Promise<Dirent[]> {
  const entries = await fs.readdir(folder, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !TEMP_NAME.test(entry.name)) continue;
    const abs = path.join(folder, entry.name);
    const stats = await fs.lstat(abs).catch(() => null);
    if (stats && Date.now() - stats.mtimeMs > TEMP_MAX_AGE_MS) await fs.rm(abs, { force: true });
  }
  return entries;
}

/** Adds up what all backups take together, and removes old temporary files on the way. */
export async function refreshUsage(store: string): Promise<number> {
  const objects = path.join(store, OBJECTS);
  let storedBytes = 0;
  for (const shelf of await sweep(objects)) {
    if (!shelf.isDirectory()) continue;
    const folder = path.join(objects, shelf.name);
    const names = (await sweep(folder)).map(entry => entry.name).filter(isHash);
    const sizes = await Promise.all(names.map(async name => (await fs.stat(path.join(folder, name))).size));
    storedBytes += sizes.reduce((sum, size) => sum + size, 0);
  }
  for (const folder of [store, path.join(store, INVENTORIES)]) await sweep(folder);
  await publishJson(usagePath(store), { storedBytes });
  return storedBytes;
}

export async function readUsage(store: string): Promise<number> {
  const value = await readJson(usagePath(store));
  if (isRecord(value) && typeof value.storedBytes === "number") return value.storedBytes;
  return refreshUsage(store).catch(() => 0);
}
