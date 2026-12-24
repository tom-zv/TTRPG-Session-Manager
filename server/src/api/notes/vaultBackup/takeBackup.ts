import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { NoteBackupReason } from "shared/DTO/notes/types.js";
import { HttpError } from "src/api/HttpErrors.js";
import { VAULT_UNAVAILABLE, errorCode } from "../vaultStore.js";
import { chunksOf, digest, ensureFolder, flushFolder, forEachFew, publish, publishBytes, READ_FLAGS } from "./files.js";
import { encodeInventory, INVENTORIES, OBJECTS } from "./format.js";
import { recordNewBackup, refreshUsage } from "./listBackups.js";
import { newVaultRecord, VAULT_RECORD_NAME, VAULTS_FOLDER } from "./location.js";
import { checkObject, inventoryPath, objectPath } from "./objects.js";
import { sameFile, sameTree, VaultMoved, vaultReadFailure, walkTree, type FileIdentity, type VaultTree, type WalkedFile } from "./vaultWalk.js";

export type ReportProgress = (filesDone: number, filesTotal: number) => void;

export interface BackupSource {
  /** Real paths of the vault and of the backup location. */
  root: string;
  base: string;
  vaultId: string;
  configured: string;
}

const MAX_ROUNDS = 5;
/** A file system may give two writes this close together the same time. */
const CLOCK_TICK_MS = 50;

async function* vaultChunks(handle: FileHandle, rel: string): AsyncGenerator<Buffer> {
  try {
    yield* chunksOf(handle);
  } catch (err) {
    throw vaultReadFailure(err, rel);
  }
}

/** Opens the file that was walked; VaultMoved when another one is there now, or it changes while read. */
async function withVaultFile<T>(file: WalkedFile, use: (chunks: AsyncGenerator<Buffer>) => Promise<T>): Promise<T> {
  let handle: FileHandle;
  try {
    handle = await fs.open(file.abs, READ_FLAGS);
  } catch (err) {
    throw vaultReadFailure(err, file.path);
  }
  try {
    const assertSame = async () => {
      if (!sameFile(await handle.stat({ bigint: true }), file)) throw new VaultMoved(file.path);
    };
    await assertSame();
    const result = await use(vaultChunks(handle, file.path));
    await assertSame();
    return result;
  } finally {
    await handle.close();
  }
}

/** Puts one file's bytes in the store, checked on the disk, and gives their hash. */
async function storeFile(store: string, file: WalkedFile, goodObjects: Map<string, Promise<void>>): Promise<string> {
  const age = Date.now() - Number(file.mtimeNs / 1_000_000n);
  // Written just now: a second write in the same tick would leave size and time as they are.
  if (age >= 0 && age < CLOCK_TICK_MS) await new Promise(resolve => setTimeout(resolve, CLOCK_TICK_MS));

  const source = await withVaultFile(file, chunks => digest(chunks));
  const writeObject = async () => {
    if (await checkObject(store, source, true) === "good") return;
    const target = objectPath(store, source.sha256);
    await ensureFolder(path.dirname(target));
    await publish(target, handle => withVaultFile(file, async chunks => {
      const copied = await digest(chunks, chunk => handle.writeFile(chunk));
      if (copied.sha256 !== source.sha256) throw new VaultMoved(file.path);
      return copied;
    }));
  };
  // Files with equal bytes share one object, also while it is being written.
  let stored = goodObjects.get(source.sha256);
  if (!stored) {
    stored = writeObject();
    goodObjects.set(source.sha256, stored);
    stored.catch(() => goodObjects.delete(source.sha256));
  }
  await stored;
  return source.sha256;
}

interface ConsistentVault {
  tree: VaultTree;
  hashes: ReadonlyMap<string, string>;
  takenAt: string;
}

/**
 * Stores the vault's files until a walk made after the last read finds every one of them as it was
 * read. All of them then had these bytes at the moment that walk began.
 */
async function storeVault(root: string, store: string, onProgress: ReportProgress): Promise<ConsistentVault> {
  const read = new Map<string, FileIdentity & { sha256: string }>();
  const goodObjects = new Map<string, Promise<void>>();
  const isRead = (file: WalkedFile): boolean => {
    const known = read.get(file.path);
    return known !== undefined && sameFile(known, file);
  };

  let before: VaultTree | null = null;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    try {
      before ??= await walkTree(root);
      if (before.files.length === 0 && before.folders.length === 0) {
        throw new HttpError(422, "The vault is empty, so no backup was made");
      }
      const unread = before.files.filter(file => !isRead(file));
      const total = before.files.length;
      let done = total - unread.length;
      onProgress(done, total);
      await forEachFew(unread, async file => {
        try {
          read.set(file.path, { ...file, sha256: await storeFile(store, file, goodObjects) });
        } catch (err) {
          // Read again in the next round, if it is still there.
          if (!(err instanceof VaultMoved)) throw err;
        }
        onProgress(++done, total);
      });

      const takenAt = new Date().toISOString();
      const after = await walkTree(root);
      if (sameTree(before, after) && after.files.every(isRead)) {
        return { tree: after, hashes: new Map([...read].map(([rel, { sha256 }]) => [rel, sha256])), takenAt };
      }
      before = after;
    } catch (err) {
      if (!(err instanceof VaultMoved)) throw err;
      before = null;
    }
  }
  if (!(await fs.stat(root).then(stats => stats.isDirectory(), () => false))) throw new HttpError(503, VAULT_UNAVAILABLE);
  throw new HttpError(503, "The vault kept changing, so no backup was made. Try again when nothing is writing to it");
}

/** The folder that holds this vault's backups, made in a location that already exists. */
async function prepareStore({ base, vaultId, root, configured }: BackupSource): Promise<string> {
  const vaults = path.join(base, VAULTS_FOLDER);
  const store = path.join(vaults, vaultId);
  for (const folder of [vaults, store, path.join(store, OBJECTS), path.join(store, INVENTORIES)]) await ensureFolder(folder);
  const record = await newVaultRecord(store, vaultId, root, configured);
  if (record !== null) await publishBytes(path.join(store, VAULT_RECORD_NAME), record);
  return store;
}

/** Makes the names of all stored files last before an inventory relies on them. */
async function flushObjectFolders(store: string, hashes: Iterable<string>): Promise<void> {
  const folders = new Set([...hashes].map(sha256 => path.dirname(objectPath(store, sha256))));
  for (const folder of folders) await flushFolder(folder);
  await flushFolder(path.join(store, OBJECTS));
}

/**
 * Backs up the visible vault and returns the new backup's ID. The inventory is published last, once
 * every object it names is flushed and was read back with the right hash, so whatever stops this
 * earlier leaves no backup, and nothing that an earlier backup uses is ever removed.
 */
export async function takeBackup(
  source: BackupSource,
  reason: NoteBackupReason,
  onProgress: ReportProgress,
): Promise<string> {
  const store = await prepareStore(source);
  const { tree, hashes, takenAt } = await storeVault(source.root, store, onProgress);
  await flushObjectFolders(store, tree.files.map(file => hashes.get(file.path)!));

  const { id, bytes } = encodeInventory({
    vaultId: source.vaultId,
    vaultName: path.basename(source.root),
    takenAt,
    reason,
    files: tree.files.map(({ path: rel, size, mtimeNs }) => ({
      path: rel, size: Number(size), sha256: hashes.get(rel)!, mtimeNs: String(mtimeNs),
    })),
    folders: tree.folders,
    excluded: { hidden: tree.hidden, special: tree.special, symlinks: tree.symlinks },
  });
  await publishBytes(inventoryPath(store, id), bytes);

  // The backup is complete. What follows only serves the list, which can do without it.
  try {
    await recordNewBackup(store, source.vaultId, id);
    await refreshUsage(store);
  } catch (err) {
    console.error("Notes backup: saved, but its summary could not be written.", errorCode(err), err);
  }
  return id;
}
