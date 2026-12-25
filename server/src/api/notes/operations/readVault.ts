import { isUtf8 } from "node:buffer";
import fs from "node:fs/promises";
import path from "node:path";
import { MAX_NOTE_BYTES } from "shared/domain/notes/vaultPath.js";
import { HttpError } from "src/api/HttpErrors.js";
import { digestFile, forEachFew } from "../vaultBackup/files.js";
import type { Inventory } from "../vaultBackup/format.js";
import { objectPath } from "../vaultBackup/objects.js";
import { VaultMoved, VaultUnreadable, vaultReadFailure, walkTree, type VaultTree, type WalkedFile } from "../vaultBackup/vaultWalk.js";
import { errorCode, hashContent } from "../vaultStore.js";
import type { StuckEntry } from "./plan.js";
import { isCanvas, isNote, type VaultText } from "./vaultState.js";
import type { HashedVault } from "./verify.js";

const MAX_CANVAS_BYTES = 8 * MAX_NOTE_BYTES;
const MAX_ATTEMPTS = 5;
/** A file written this recently may be written again without its size or time changing. */
const STILL_FRESH_MS = 2000;

export const inVault = (root: string, rel: string): string => path.join(root, ...rel.split("/"));

function textOf(rel: string, bytes: Buffer): VaultText {
  const trouble = bytes.length > (isCanvas(rel) ? MAX_CANVAS_BYTES : MAX_NOTE_BYTES) ? "size"
    : !isUtf8(bytes) ? "encoding"
      : bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? "bom" : null;
  return { text: bytes.toString("utf8"), trouble };
}

interface KnownFile {
  sha256: string;
  text: VaultText | null;
}

/** What was read before, by path, identity, size and time, so that looking again reads only what changed. */
export type ReadCache = Map<string, KnownFile>;

async function readFile(file: WalkedFile, withHash: boolean, cache: ReadCache | undefined): Promise<KnownFile> {
  const key = [file.path, file.dev, file.ino, file.size, file.mtimeNs].join(":");
  const known = cache?.get(key);
  if (known) return known;
  let read: KnownFile;
  try {
    if (isNote(file.path) || isCanvas(file.path)) {
      const bytes = await fs.readFile(file.abs);
      read = { sha256: hashContent(bytes), text: textOf(file.path, bytes) };
    } else {
      read = { sha256: withHash ? (await digestFile(file.abs)).sha256 : "", text: null };
    }
  } catch (err) {
    throw vaultReadFailure(err, file.path);
  }
  if (withHash && Date.now() - Number(file.mtimeNs / 1_000_000n) > STILL_FRESH_MS) cache?.set(key, read);
  return read;
}

/** Notes behind a symlink, and symlinks to folders, whose content the app never lists. */
async function readSymlinks(root: string, symlinks: readonly string[]) {
  const notes: [string, VaultText][] = [];
  const folders: string[] = [];
  for (const rel of symlinks) {
    try {
      const stats = await fs.stat(inVault(root, rel));
      if (stats.isDirectory()) folders.push(rel);
      else if (stats.isFile() && isNote(rel)) {
        notes.push([rel, { text: await fs.readFile(inVault(root, rel), "utf8"), trouble: stats.size <= MAX_NOTE_BYTES ? "link" : "size" }]);
      }
    } catch {
      // It points at nothing that can be read.
    }
  }
  return { notes, folders };
}

export interface ReadVault extends HashedVault {
  tree: VaultTree;
  linkedFolders: string[];
}

async function readOnce(root: string, withHashes: boolean, cache?: ReadCache, unread?: string[]): Promise<ReadVault> {
  const tree = await walkTree(root);
  const hashes = new Map<string, string>();
  const notes = new Map<string, VaultText>();
  const canvases = new Map<string, VaultText>();
  await forEachFew(tree.files, async file => {
    let read: KnownFile;
    try {
      read = await readFile(file, withHashes, cache);
    } catch (err) {
      if (!unread || !(err instanceof VaultUnreadable)) throw err;
      unread.push(file.path);
      return;
    }
    const { sha256, text } = read;
    hashes.set(file.path, sha256);
    if (text) (isNote(file.path) ? notes : canvases).set(file.path, text);
  });
  const linked = await readSymlinks(root, tree.symlinks);
  // In path order, so that what the GM is shown does not depend on which file was read first.
  const sorted = <T>(map: Map<string, T>, more: [string, T][] = []) =>
    new Map([...map, ...more].sort(([a], [b]) => (a < b ? -1 : 1)));
  return {
    tree,
    files: new Set(tree.files.map(file => file.path)),
    folders: new Set(tree.folders),
    symlinks: tree.symlinks,
    linkedFolders: linked.folders,
    hashes,
    notes: sorted(notes, linked.notes),
    canvases: sorted(canvases),
  };
}

/**
 * The visible vault at `root` with the text of its notes and canvases, and with `withHashes` the hash
 * of every file. Read again when something moves meanwhile. A file that cannot be read fails it, unless
 * `unread` is there to take its path.
 */
export async function readVault(root: string, withHashes: boolean, cache?: ReadCache, unread?: string[]): Promise<ReadVault> {
  for (let attempt = 1; ; attempt++) {
    try {
      if (unread) unread.length = 0;
      return await readOnce(root, withHashes, cache, unread);
    } catch (err) {
      if (err instanceof VaultUnreadable) {
        throw new HttpError(422, `"${err.entry}" could not be read, so it is not certain what links where`);
      }
      if (!(err instanceof VaultMoved)) throw err;
      if (attempt >= MAX_ATTEMPTS) throw new HttpError(503, "The vault keeps changing. Try again when nothing is writing to it");
    }
  }
}

/** The vault as a backup holds it. Throws when one of its texts is not in the store as it was. */
export async function readBackedUpVault(store: string, { files, folders, excluded }: Inventory): Promise<HashedVault> {
  const notes = new Map<string, VaultText>();
  const canvases = new Map<string, VaultText>();
  await forEachFew(files.filter(file => isNote(file.path) || isCanvas(file.path)), async file => {
    const bytes = await readObject(store, file.sha256);
    (isNote(file.path) ? notes : canvases).set(file.path, textOf(file.path, bytes));
  });
  return {
    files: new Set(files.map(file => file.path)),
    folders: new Set(folders),
    symlinks: excluded.symlinks,
    hashes: new Map(files.map(file => [file.path, file.sha256])),
    notes,
    canvases,
  };
}

export const BACKUP_DAMAGED = "The backup made before the change is missing or damaged";

export async function readObject(store: string, sha256: string): Promise<Buffer> {
  const bytes = await fs.readFile(objectPath(store, sha256)).catch((err: unknown) => {
    console.error("Notes: a backed-up file could not be read.", err);
    return null;
  });
  if (bytes === null || hashContent(bytes) !== sha256) throw new HttpError(422, BACKUP_DAMAGED);
  return bytes;
}

/** The hash of one file in the vault, or null when there is none at exactly that name. */
export async function hashAt(root: string, rel: string): Promise<string | null> {
  const abs = inVault(root, rel);
  try {
    // A Windows drive finds a file under any case, so the name is looked up in its folder.
    if (!(await fs.readdir(path.dirname(abs))).includes(path.basename(abs))) return null;
    return (await digestFile(abs)).sha256;
  } catch (err) {
    const code = errorCode(err);
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP" || code === "EISDIR") return null;
    throw err;
  }
}

/** What lies in a folder that no visible move takes along. */
export async function stuckEntries(root: string, folder: string): Promise<StuckEntry[]> {
  const found: StuckEntry[] = [];
  const entries = await fs.readdir(inVault(root, folder), { withFileTypes: true, recursive: true }).catch((err: unknown) => {
    if (errorCode(err) === "ENOENT") return [];
    throw new HttpError(422, `Something in "${folder}" could not be read, so it is not certain what it holds`);
  });
  for (const entry of entries) {
    const rel = path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/");
    if (rel.slice(folder.length).split("/").slice(1, -1).some(name => name.startsWith("."))) continue;
    if (entry.name.startsWith(".")) found.push({ path: rel, what: "hidden" });
    else if (entry.isSymbolicLink()) found.push({ path: rel, what: "symlink" });
    else if (!entry.isFile() && !entry.isDirectory()) found.push({ path: rel, what: "special" });
  }
  return found;
}
