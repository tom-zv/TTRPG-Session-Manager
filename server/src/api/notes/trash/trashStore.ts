/**
 * The trash: one JSON record per thing the GM removed, under `<location>/vaults/<vaultId>/trash/`. A
 * record holds no bytes. It names objects of the backup made before the removal, so a clean-up of
 * backups has to keep every object that a record names. Nothing removes objects today.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { NoteEntryKind, NoteOperationLinkDTO } from "shared/DTO/notes/types.js";
import { ensureFolder, publishBytes } from "../vaultBackup/files.js";
import { BACKUP_ID, isInventoryFile, isSafePath, type InventoryFile } from "../vaultBackup/format.js";
import { isOperationId, newOperationId, readJournal } from "../operations/journal.js";
import { errorCode } from "../vaultStore.js";

const TRASH = "trash";
const VERSION = 1;

/** Entries have IDs of the same form as operations, so they sort by time too. */
export const isEntryId = isOperationId;
export const newEntryId = (): string => newOperationId();

export interface TrashedLink extends NoteOperationLinkDTO {
  /** For a link that could mean several files: the ones that stayed. */
  others?: string[];
}

export interface TrashRecord {
  version: typeof VERSION;
  id: string;
  vaultId: string;
  operationId: string;
  backupId: string;
  trashedAt: string;
  path: string;
  kind: NoteEntryKind;
  files: InventoryFile[];
  /** The folder itself and those in it, a folder before what it holds. */
  folders: string[];
  /** Links in other files that led to it, or may have. */
  links: TrashedLink[];
  restoredAt: string | null;
}

const folderOf = (store: string) => path.join(store, TRASH);
const fileOf = (store: string, id: string) => path.join(folderOf(store), `${id}.json`);

export async function writeRecord(store: string, record: TrashRecord): Promise<void> {
  await ensureFolder(folderOf(store));
  await publishBytes(fileOf(store, record.id), Buffer.from(JSON.stringify(record), "utf8"));
}

/** Only for a removal that did not happen: the files are all in the vault. */
export async function removeRecord(store: string, id: string): Promise<void> {
  if (isEntryId(id)) await fs.rm(fileOf(store, id), { force: true });
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const KINDS: readonly unknown[] = ["note", "image", "file", "folder"] satisfies NoteEntryKind[];

const isLink = (value: unknown): value is TrashedLink =>
  isObject(value) && typeof value.path === "string" && typeof value.line === "number" && typeof value.excerpt === "string"
  && (value.others === undefined || Array.isArray(value.others) && value.others.every(other => typeof other === "string"));

/** What it names lies at or below its path, so that a restore writes nowhere else. */
function isRecord(value: unknown, id: string, vaultId: string): value is TrashRecord {
  if (!isObject(value) || value.version !== VERSION || value.id !== id || value.vaultId !== vaultId) return false;
  if (typeof value.operationId !== "string" || !isOperationId(value.operationId)) return false;
  if (typeof value.backupId !== "string" || !BACKUP_ID.test(value.backupId)) return false;
  if (typeof value.trashedAt !== "string" || Number.isNaN(Date.parse(value.trashedAt))) return false;
  if (value.restoredAt !== null && typeof value.restoredAt !== "string") return false;
  const { path: root, files, folders, links } = value;
  if (!isSafePath(root) || !KINDS.includes(value.kind) || !Array.isArray(links) || !links.every(isLink)) return false;
  if (!Array.isArray(files) || !files.every(isInventoryFile) || !Array.isArray(folders) || !folders.every(isSafePath)) return false;
  if (value.kind !== "folder") return folders.length === 0 && files.length === 1 && files[0]!.path === root;
  const isInside = (entry: string) => entry.startsWith(`${root}/`);
  return folders.includes(root) && folders.every(folder => folder === root || isInside(folder)) && files.every(file => isInside(file.path));
}

/** Null when there is no such record or it cannot be trusted. */
export async function readRecord(store: string, vaultId: string, id: string): Promise<TrashRecord | null> {
  if (!isEntryId(id)) return null;
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(fileOf(store, id));
  } catch (err) {
    if (errorCode(err) === "ENOENT") return null;
    throw err;
  }
  try {
    const value: unknown = JSON.parse(bytes.toString("utf8"));
    return isRecord(value, id, vaultId) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Whether the thing left the vault. Not while its removal runs, nor when that did not happen or was
 * undone. When the operation's own record is lost the entry is shown: hiding it could hide the last way back.
 */
async function hasLeft(store: string, vaultId: string, operationId: string): Promise<boolean> {
  const journal = await readJournal(store, vaultId, operationId).catch(() => null);
  return journal === null || !["running", "failed", "restored"].includes(journal.state);
}

/** One entry that can be restored; null when it is unknown, restored already, or its removal did not happen. */
export async function openEntry(store: string, vaultId: string, id: string): Promise<TrashRecord | null> {
  const record = await readRecord(store, vaultId, id);
  return record !== null && record.restoredAt === null && await hasLeft(store, vaultId, record.operationId) ? record : null;
}

/** What is in the trash, newest first, and how many records cannot be read. */
export async function listEntries(store: string, vaultId: string): Promise<{ entries: TrashRecord[]; unreadable: number }> {
  let names: string[];
  try {
    names = await fs.readdir(folderOf(store));
  } catch (err) {
    if (errorCode(err) === "ENOENT") return { entries: [], unreadable: 0 };
    throw err;
  }
  const ids = names.filter(name => name.endsWith(".json")).map(name => name.slice(0, -".json".length)).filter(isEntryId);
  const known = new Map<string, boolean>();
  const entries: TrashRecord[] = [];
  let unreadable = 0;
  for (const id of ids.sort().reverse()) {
    const record = await readRecord(store, vaultId, id).catch(() => null);
    if (record === null) {
      unreadable++;
      continue;
    }
    if (record.restoredAt !== null) continue;
    let isShown = known.get(record.operationId);
    if (isShown === undefined) known.set(record.operationId, isShown = await hasLeft(store, vaultId, record.operationId));
    if (isShown) entries.push(record);
  }
  return { entries, unreadable };
}
