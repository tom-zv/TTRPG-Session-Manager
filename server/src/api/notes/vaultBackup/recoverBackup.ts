import { randomBytes } from "node:crypto";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { NoteBackupCheckDTO, NoteRecoveryDTO } from "shared/DTO/notes/types.js";
import { HttpError, NotFoundError } from "src/api/HttpErrors.js";
import { errorCode } from "../vaultStore.js";
import { chunksOf, digest, digestFile, ensureFolder, flushFolder, forEachFew, READ_FLAGS } from "./files.js";
import type { Inventory, InventoryFile } from "./format.js";
import { readInventory, recordCheck, rememberUnsavedCheck } from "./listBackups.js";
import { RECOVERED_FOLDER } from "./location.js";
import { checkObject, objectPath, type StoredBytes } from "./objects.js";
import type { ReportProgress } from "./takeBackup.js";
import { VaultMoved, walkTree } from "./vaultWalk.js";

const DAMAGED_LISTED = 20;

export interface CheckedBackup {
  /** Null when the inventory is damaged. */
  inventory: Inventory | null;
  check: NoteBackupCheckDTO;
}

/** An unplugged drive loses every file at once, which says nothing about the backup. */
async function assertInventoryPresent(store: string, vaultId: string, id: string): Promise<void> {
  if (await readInventory(store, vaultId, id) === undefined) {
    throw new HttpError(503, "The backup folder is not available any more");
  }
}

/** Reads the inventory and every object it names, and keeps the result for the list. 404 for an unknown ID. */
export async function checkBackup(
  store: string,
  vaultId: string,
  id: string,
  onProgress: ReportProgress,
): Promise<CheckedBackup> {
  const inventory = await readInventory(store, vaultId, id);
  if (inventory === undefined) throw new NotFoundError("Backup not found");

  const damaged: string[] = [];
  if (inventory !== null) {
    // Equal files share an object, which is read once.
    const objects = new Map<string, { stored: StoredBytes; paths: string[] }>();
    for (const file of inventory.files) {
      const key = `${file.sha256}:${file.size}`;
      const known = objects.get(key);
      if (known) known.paths.push(file.path);
      else objects.set(key, { stored: file, paths: [file.path] });
    }
    let done = 0;
    onProgress(done, inventory.files.length);
    await forEachFew([...objects.values()], async ({ stored, paths }) => {
      if (await checkObject(store, stored) !== "good") damaged.push(...paths);
      done += paths.length;
      onProgress(done, inventory.files.length);
    });
    damaged.sort();
    if (damaged.length > 0) await assertInventoryPresent(store, vaultId, id);
  }

  const check: NoteBackupCheckDTO = {
    checkedAt: new Date().toISOString(),
    result: inventory !== null && damaged.length === 0 ? "verified" : "damaged",
    damagedFiles: damaged.length,
    damagedPaths: damaged.slice(0, DAMAGED_LISTED),
  };
  try {
    await recordCheck(store, id, check);
  } catch (err) {
    console.error("Notes backup: the result of a check could not be saved.", err);
    return { inventory, check: rememberUnsavedCheck(store, id, check) };
  }
  return { inventory, check };
}

function damagedMessage({ damagedFiles, damagedPaths }: NoteBackupCheckDTO): string {
  if (damagedFiles === 0) return "This backup is damaged: its list of files cannot be trusted. Nothing was recovered";
  const more = damagedFiles - damagedPaths.length;
  return `This backup is damaged. Nothing was recovered. Damaged or missing: ${damagedPaths.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** The vault's folder name as a name any disk accepts. */
function folderName(vaultName: string): string {
  // eslint-disable-next-line no-control-regex
  const plain = vaultName.replace(/[\u0000-\u001f<>:"/\\|?*\u007f]/g, "_").replace(/^[.\s]+|[.\s]+$/g, "");
  return Array.from(plain).slice(0, 50).join("") || "Vault";
}

function localTime(now: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} `
    + `${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`;
}

/** Codes a disk gives for a name it has no way to write. */
const BAD_NAME = new Set(["EINVAL", "ENAMETOOLONG", "EILSEQ", "ENOENT", "ENOTDIR", "EISDIR"]);

function createFailure(err: unknown, rel: string): unknown {
  const code = errorCode(err) ?? "";
  if (code === "EEXIST") {
    return new HttpError(422, `The backup disk takes "${rel}" for the same name as another file or folder in this backup. Nothing was recovered`);
  }
  if (BAD_NAME.has(code)) return new HttpError(422, `The backup disk cannot hold the name "${rel}". Nothing was recovered`);
  return err;
}

const inFolder = (folder: string, rel: string) => path.join(folder, ...rel.split("/"));

/** Writes one file that did not exist, hashing what is copied. */
async function recoverFile(
  store: string,
  folder: string,
  file: InventoryFile,
  sourceChanged: (rel: string) => Promise<HttpError>,
): Promise<void> {
  let source: FileHandle;
  try {
    source = await fs.open(objectPath(store, file.sha256), READ_FLAGS);
  } catch (err) {
    const code = errorCode(err);
    if (code === "ENOENT" || code === "ENOTDIR") throw await sourceChanged(file.path);
    throw err;
  }
  try {
    let target: FileHandle;
    try {
      target = await fs.open(inFolder(folder, file.path), "wx");
    } catch (err) {
      throw createFailure(err, file.path);
    }
    try {
      const copied = await digest(chunksOf(source), chunk => target.writeFile(chunk));
      if (copied.sha256 !== file.sha256 || copied.size !== file.size) throw await sourceChanged(file.path);
      const seconds = Number(file.mtimeNs) / 1e9;
      await target.utimes(seconds, seconds);
      await target.sync();
    } finally {
      await target.close();
    }
  } finally {
    await source.close();
  }
}

const changedOnDisk = (rel: string) =>
  new HttpError(422, `"${rel}" did not come back as it was backed up. Nothing was recovered`);

/** Compares the whole new folder with the inventory: nothing missing, nothing changed, nothing extra. */
async function assertRecovered(folder: string, { files, folders }: Inventory): Promise<void> {
  let tree;
  try {
    tree = await walkTree(folder);
  } catch (err) {
    if (err instanceof VaultMoved || err instanceof HttpError) {
      throw new HttpError(500, "The recovered folder could not be read back. Nothing was recovered");
    }
    throw err;
  }
  const found = new Set([...tree.files.map(file => file.path), ...tree.folders]);
  const expected = [...files.map(file => file.path), ...folders];
  const missing = expected.find(rel => !found.has(rel));
  if (missing !== undefined) throw changedOnDisk(missing);
  if (found.size !== expected.length || tree.hidden + tree.special + tree.symlinks.length > 0) {
    throw new HttpError(422, "The recovered folder holds something that is not in the backup. Nothing was recovered");
  }
  await forEachFew(files, async file => {
    const { sha256, size } = await digestFile(inFolder(folder, file.path));
    if (sha256 !== file.sha256 || size !== file.size) throw changedOnDisk(file.path);
  });
}

async function exists(abs: string): Promise<boolean> {
  try {
    await fs.lstat(abs);
    return true;
  } catch (err) {
    if (errorCode(err) === "ENOENT") return false;
    throw err;
  }
}

/** Gives the finished folder a name nothing has yet. */
async function publishFolder(unfinished: string, parent: string, name: string): Promise<string> {
  for (let attempt = 1; attempt <= 100; attempt++) {
    const candidate = attempt === 1 ? name : `${name} (${attempt})`;
    const target = path.join(parent, candidate);
    if (await exists(target)) continue;
    try {
      await fs.rename(unfinished, target);
    } catch (err) {
      // Another server took the name since the look above.
      if (errorCode(err) === "ENOTEMPTY" || errorCode(err) === "EEXIST") continue;
      throw err;
    }
    await flushFolder(parent);
    return candidate;
  }
  throw new Error(`No free name for a recovered folder in ${parent}`);
}

/**
 * Writes a checked backup into a new folder of the backup location. It has an unfinished name until
 * everything in it was read back; a failure removes it, and one left by a crash keeps that name.
 */
export async function recoverBackup(
  base: string,
  store: string,
  vaultId: string,
  id: string,
  onProgress: ReportProgress,
  onDamage: () => void = () => {},
): Promise<NoteRecoveryDTO> {
  const { inventory, check } = await checkBackup(store, vaultId, id, onProgress);
  if (inventory === null || check.result === "damaged") {
    onDamage();
    const warning = check.unsaved ? ". The check result could not be saved." : "";
    throw new HttpError(422, damagedMessage(check) + warning, { damagedFiles: check.damagedFiles, damagedPaths: check.damagedPaths });
  }

  const sourceChanged = async (rel: string) => {
    await assertInventoryPresent(store, vaultId, id);
    onDamage();
    return changedOnDisk(rel);
  };

  const parent = path.join(base, RECOVERED_FOLDER);
  await ensureFolder(parent);
  const name = `${folderName(inventory.vaultName)} ${localTime(new Date())}`;
  const unfinished = path.join(parent, `UNFINISHED ${name} ${randomBytes(4).toString("hex")}`);
  await fs.mkdir(unfinished);
  try {
    // A folder sorts before what it holds. The inventory's paths were validated when it was read.
    for (const folder of [...inventory.folders].sort()) {
      try {
        await fs.mkdir(inFolder(unfinished, folder));
      } catch (err) {
        throw createFailure(err, folder);
      }
    }
    let done = 0;
    onProgress(done, inventory.files.length);
    await forEachFew(inventory.files, async file => {
      await recoverFile(store, unfinished, file, sourceChanged);
      onProgress(++done, inventory.files.length);
    });
    await assertRecovered(unfinished, inventory);
    for (const folder of inventory.folders) await flushFolder(inFolder(unfinished, folder));
    await flushFolder(unfinished);
    const published = await publishFolder(unfinished, parent, name);
    return {
      folder: `${RECOVERED_FOLDER}/${published}`,
      files: inventory.files.length,
      folders: inventory.folders.length,
      bytes: inventory.files.reduce((sum, file) => sum + file.size, 0),
    };
  } catch (err) {
    await fs.rm(unfinished, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
