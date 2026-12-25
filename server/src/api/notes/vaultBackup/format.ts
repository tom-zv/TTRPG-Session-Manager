/**
 * The stored format, version 1. Under `<location>/vaults/<vaultId>/`:
 * - `objects/<2 hex>/<sha256>`: the bytes of one file, stored once for every backup that has them.
 * - `backups/<id>.json`: the inventory. The ID ends in the sha256 of the inventory's bytes, so an
 *   edited or cut-off one no longer matches its name. A backup exists only when its inventory does.
 * - `backups/<id>.summary.json`, `backups/<id>.check.json`, `usage.json`: what the list shows. Only
 *   caches and notes: verifying and recovering read the inventory and the objects.
 * - `vault.json`: which vault this is (see location.ts).
 */
import { createHash } from "node:crypto";
import type { NoteBackupReason } from "shared/DTO/notes/types.js";

export const OBJECTS = "objects";
export const INVENTORIES = "backups";
const VERSION = 1;

/** The UTC time to the millisecond, so that IDs sort by time, and the inventory's checksum. */
export const BACKUP_ID = /^\d{8}T\d{9}Z-[0-9a-f]{64}$/;

export const isHash = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

export interface InventoryFile {
  /** Vault-relative, `/` between names. */
  path: string;
  size: number;
  sha256: string;
  /** Nanoseconds since 1970, which a JSON number cannot hold. */
  mtimeNs: string;
}

export interface Inventory {
  version: typeof VERSION;
  vaultId: string;
  vaultName: string;
  takenAt: string;
  /** Any text: a newer server sharing this store may write one that this server does not know. */
  reason: string;
  files: InventoryFile[];
  folders: string[];
  excluded: { hidden: number; special: number; symlinks: string[] };
}

export const sha256Of = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

const stampOf = (takenAt: string): string => takenAt.replace(/[-:.]/g, "");

export function encodeInventory(content: Omit<Inventory, "version">): { id: string; bytes: Buffer } {
  const inventory: Inventory = { version: VERSION, ...content };
  const bytes = Buffer.from(JSON.stringify(inventory), "utf8");
  return { id: `${stampOf(inventory.takenAt)}-${sha256Of(bytes)}`, bytes };
}

/** The time in an ID, for a backup whose inventory cannot be read. */
export function timeOfId(id: string): string {
  const [, y, mo, d, h, mi, s, ms] = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z/.exec(id) ?? [];
  const time = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}.${ms}Z`);
  return Number.isNaN(time.getTime()) ? new Date(0).toISOString() : time.toISOString();
}

/** A path that stays inside the folder it is joined to. */
export function isSafePath(value: unknown): value is string {
  if (typeof value !== "string" || value.includes("\0")) return false;
  if (process.platform === "win32" && /[\\:]/.test(value)) return false;
  // A leading dot covers "." and ".." too. A backslash is an ordinary character outside Windows.
  return value.split("/").every(segment => segment !== "" && !segment.startsWith("."));
}

const KNOWN_REASONS: readonly NoteBackupReason[] = ["manual", "daily", "before-change"];

export const readReason = (reason: string): NoteBackupReason => KNOWN_REASONS.find(known => known === reason) ?? "other";

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function isInventoryFile(value: unknown): value is InventoryFile {
  return typeof value === "object" && value !== null
    && "path" in value && isSafePath(value.path)
    && "size" in value && isCount(value.size)
    && "sha256" in value && isHash(value.sha256)
    && "mtimeNs" in value && typeof value.mtimeNs === "string" && /^-?\d{1,20}$/.test(value.mtimeNs);
}

function isInventory(value: unknown): value is Inventory {
  if (typeof value !== "object" || value === null) return false;
  if (!("version" in value) || value.version !== VERSION) return false;
  if (!("vaultId" in value) || !isHash(value.vaultId)) return false;
  if (!("vaultName" in value) || typeof value.vaultName !== "string") return false;
  if (!("takenAt" in value) || typeof value.takenAt !== "string") return false;
  if (!("reason" in value) || typeof value.reason !== "string") return false;
  if (!("files" in value) || !Array.isArray(value.files) || !value.files.every(isInventoryFile)) return false;
  if (!("folders" in value) || !Array.isArray(value.folders) || !value.folders.every(isSafePath)) return false;
  if (!("excluded" in value) || typeof value.excluded !== "object" || value.excluded === null) return false;
  const { excluded } = value;
  return "hidden" in excluded && isCount(excluded.hidden)
    && "special" in excluded && isCount(excluded.special)
    && "symlinks" in excluded && Array.isArray(excluded.symlinks)
    && excluded.symlinks.every((link: unknown) => typeof link === "string");
}

/** Every path once, and every folder that a path goes through listed as a folder. */
function isWholeTree({ files, folders }: Inventory): boolean {
  const folderSet = new Set(folders);
  const filePaths = new Set(files.map(file => file.path));
  if (folderSet.size !== folders.length || filePaths.size !== files.length) return false;
  return [...folders, ...filePaths].every(entry => {
    const parent = entry.slice(0, Math.max(0, entry.lastIndexOf("/")));
    return parent === "" || folderSet.has(parent);
  }) && !folders.some(folder => filePaths.has(folder));
}

/** The inventory in `bytes`, or null when they are not exactly what was published under `id`. */
export function decodeInventory(id: string, vaultId: string, bytes: Buffer): Inventory | null {
  if (!id.endsWith(`-${sha256Of(bytes)}`)) return null;
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
  if (!isInventory(value) || value.vaultId !== vaultId || !id.startsWith(`${stampOf(value.takenAt)}-`)) return null;
  return isWholeTree(value) ? value : null;
}
