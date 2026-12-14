import folderModel from "./folderModel.js";
import type { Dirent } from "node:fs";
import path from "node:path";
import type { FolderUsageDTO, UpdateFolderRequestDTO } from "shared/DTO/audio/folders.js";
import type { LibraryDeleteResponseDTO } from "shared/DTO/audio/files.js";
import fileModel from "../files/fileModel.js";
import { isAudioFile } from "../files/fileScanner.js";
import { assertAvailablePath, directoryExists, prepareMoveDirectory, writeFileMoves } from "../files/fileService.js";
import type { FolderDB, AudioFileDB } from "../types.js";
import fs from "fs/promises";
import { toAbsolutePath, toRelativePath } from "../../../utils/path-utils.js";
import { NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import { FOLDERS } from "./constants.js";
import libraryLockModel from "../libraryLockModel.js";
import { audioPool, isDuplicateEntryError, withTransaction } from "../../../db.js";

export async function getAllFolders(): Promise<FolderDB[]> {
  return await folderModel.getAllFolders();
}

export async function getFolderById(id: number): Promise<FolderDB | null> {
  const folder = await folderModel.getFolderById(id);
  return folder;
}

export async function getSubFolders(
  parentFolderId: number
): Promise<FolderDB[]> {
  return await folderModel.getSubFolders(parentFolderId);
}

/** A folder name is one directory name: `.` and `..` would resolve to another directory. */
function assertFolderName(name: string): void {
  // eslint-disable-next-line no-control-regex
  if (!name.trim() || name === "." || name === ".." || /[<>:"/\\|?*\x00-\x1F]/.test(name)) {
    throw new ValidationError("Folder name is not allowed");
  }
  if (Array.from(name).length > 128 || Buffer.byteLength(name) > 255) {
    throw new ValidationError("Folder name is too long");
  }
}

/** `uq_folders_parent_name` is the backstop for the sibling checks below, which the lock makes reliable. */
async function refuseDuplicateName<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isDuplicateEntryError(error)) throw new ValidationError(DUPLICATE_FOLDER_NAME);
    throw error;
  }
}

const DUPLICATE_FOLDER_NAME = "A folder with this name already exists";

/** Creates the row and its directory under the library lock, so a scan cannot add the same folder. */
export async function createFolder(
  name: string,
  parentFolderId?: number,
  folderType?: string
): Promise<FolderDB | null> {
  assertFolderName(name);
  return libraryLockModel.withLibraryLock(() => createFolderLocked(name, parentFolderId, folderType));
}

async function createFolderLocked(
  name: string,
  parentFolderId?: number,
  folderType?: string
): Promise<FolderDB | null> {

  const type = folderType || "any";
  const parent_id = parentFolderId === undefined ? FOLDERS.ROOT : parentFolderId;

  // Two rows with one name under one parent would both stand for the same directory.
  const siblings = await folderModel.getSubFolders(parent_id);
  if (siblings.some((sibling) => sibling.name === name)) {
    throw new ValidationError(DUPLICATE_FOLDER_NAME);
  }

  // Create database record
  const insertId = await refuseDuplicateName(() => folderModel.createFolder({ name, type, parent_id }));

  if (!insertId) {
    return null;
  }

  // Create file system folder
  try {
    const parentPath = await folderModel.getFolderPath(parent_id);
    const folderRelativePath = parentPath ? `${parentPath}/${name}` : name;
    const folderAbsolutePath = toAbsolutePath(folderRelativePath);

    // Create the directory (with recursive option to create any missing parent directories)
    await fs.mkdir(folderAbsolutePath, { recursive: true });
  } catch {
    // Don't fail the whole operation if file system folder creation fails
    // The database entry is still valid and useful
  }
  
  const newFolder = await getFolderById(insertId);

  return newFolder;
}

function assertMutable(id: number) {
  const seedIds: number[] = Object.values(FOLDERS);
  if (seedIds.includes(id)) throw new ValidationError("The base library folders cannot be changed");
}

async function walkFolder(directory: string, visit: (entry: Dirent, fullPath: string) => void) {
  const queue = [directory];
  for (const dir of queue) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) queue.push(fullPath);
      else visit(entry, fullPath);
    }
  }
}

/** Only the transfer names issued by multer and the download worker belong to us. */
async function stagedTransfers(directory: string, requireEmpty = false): Promise<string[]> {
  const staged: string[] = [];
  await walkFolder(directory, (entry, fullPath) => {
    if (entry.isFile() && /^\.(upload|download)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.part$/.test(entry.name)) {
      staged.push(fullPath);
    } else if (requireEmpty) {
      throw new ValidationError("The folder still contains files on disk");
    }
  });
  return staged;
}

async function planPathChanges(destination: string, paths: Map<number, string>) {
  for (const suffix of paths.values()) {
    if (Array.from(path.join(destination, suffix)).length > 256) throw new ValidationError("Folder path is too long");
  }
  const files = await fileModel.getFilesInFolders([...paths.keys()]);
  const changed: AudioFileDB[] = [];
  for (const file of files) {
    if (!file.rel_path) continue;
    const relPath = path.join(destination, paths.get(file.folder_id)!, path.basename(file.rel_path));
    await assertAvailablePath(relPath, file.id);
    changed.push({ ...file, rel_path: relPath });
  }
  return changed;
}

export async function getFolderUsage(id: number): Promise<FolderUsageDTO> {
  return libraryLockModel.withLibraryLock(async () => {
    const { paths } = await subtree(id);
    const files = await fileModel.getFilesInFolders([...paths.keys()]);
    const memberships = await fileModel.countMemberships(files.map((file) => file.id));
    const directory = toAbsolutePath(await folderModel.getFolderPath(id));
    let unscannedFiles = 0;
    if (await directoryExists(directory)) {
      const scannedPaths = new Set(files.map((file) => file.rel_path));
      await walkFolder(directory, (entry, fullPath) => {
        if (entry.isFile() && isAudioFile(entry.name) && !scannedPaths.has(toRelativePath(fullPath))) {
          unscannedFiles++;
        }
      });
    }
    return { folders: paths.size, files: files.length, unscannedFiles, memberships };
  });
}

export async function deleteFolders(folderIds: number[], contents = false): Promise<LibraryDeleteResponseDTO> {
  return libraryLockModel.withLibraryLock(() => deleteFoldersLocked(folderIds, contents));
}

async function deleteFoldersLocked(folderIds: number[], contents: boolean): Promise<LibraryDeleteResponseDTO> {
  const directories: string[] = [];
  const allIds = new Set<number>();
  for (const id of folderIds) {
    assertMutable(id);
    const tree = await subtree(id);
    for (const childId of tree.paths.keys()) allIds.add(childId);
    directories.push(toAbsolutePath(await folderModel.getFolderPath(id)));
  }
  const files = await fileModel.getFilesInFolders([...allIds]);
  if (files.length && !contents) {
    throw new ValidationError("A folder that still contains files cannot be deleted without confirmation");
  }
  for (const directory of directories) {
    if (await directoryExists(directory) && !contents) await stagedTransfers(directory, true);
  }
  await withTransaction(audioPool, async (connection) => {
    await fileModel.deleteLibraryFiles(files.map(({ id }) => id), connection);
    // The parent FK cascades, so MySQL's affectedRows may omit descendants.
    await folderModel.deleteFolders([...allIds], connection);
  });

  const errors: string[] = [];
  for (const directory of directories) {
    await fs.rm(directory, { recursive: true, force: true }).catch((error) => {
      console.error("Unable to remove deleted audio directory", error);
      errors.push(`Could not remove ${path.basename(directory)} from disk`);
    });
  }
  return { success: !errors.length, deletedCount: allIds.size, errors: errors.length ? errors : undefined };
}

/** Include the selected folder itself and every descendant. */
async function subtree(id: number) {
  const folders = await folderModel.getAllFolders();
  const folder = folders.find((row) => row.id === id);
  if (!folder) throw new NotFoundError("Folder not found");
  const children = new Map<number, FolderDB[]>();
  for (const row of folders) {
    if (row.parent_id === null) continue;
    const siblings = children.get(row.parent_id) ?? [];
    siblings.push(row);
    children.set(row.parent_id, siblings);
  }
  // Paths are relative to the subject. Select by folder id even when names contain SQL wildcards.
  const paths = new Map([[id, ""]]);
  for (const [parentId, parentPath] of paths) {
    for (const child of children.get(parentId) ?? []) {
      if (paths.has(child.id)) throw new ValidationError("Circular folder hierarchy");
      paths.set(child.id, path.join(parentPath, child.name));
    }
  }
  return { folder, paths };
}

export async function updateFolder(id: number, change: UpdateFolderRequestDTO) {
  assertMutable(id);
  if (change.name !== undefined) assertFolderName(change.name);
  return libraryLockModel.withLibraryLock(async () => {
    const { folder, paths } = await subtree(id);
    const name = change.name ?? folder.name;
    const parentId = change.parentId ?? folder.parent_id;
    if (parentId === null || paths.has(parentId)) {
      throw new ValidationError("Cannot move a folder into itself or a descendant");
    }
    if (!await folderModel.getFolderById(parentId)) throw new NotFoundError("Destination folder not found");
    if (parentId === folder.parent_id && name === folder.name) return { folder, files: [] };
    const siblings = await folderModel.getSubFolders(parentId);
    if (siblings.some((row) => row.id !== id && row.name === name)) throw new ValidationError(DUPLICATE_FOLDER_NAME);

    const from = toAbsolutePath(await folderModel.getFolderPath(id));
    const destination = path.join(await folderModel.getFolderPath(parentId), name);
    const to = toAbsolutePath(destination);
    const files = await planPathChanges(destination, paths);
    if (await directoryExists(to)) throw new ValidationError(DUPLICATE_FOLDER_NAME);

    const missingDirectory = !await directoryExists(from);
    const undoDirectory = missingDirectory ? undefined : await prepareMoveDirectory(path.dirname(to));
    let moved = false;
    let staged: string[] = [];
    try {
      if (!missingDirectory) {
        await fs.rename(from, to);
        moved = true;
        staged = await stagedTransfers(to);
      }
      await withTransaction(audioPool, async (connection) => {
        const updated = await refuseDuplicateName(() => folderModel.updateFolder(id, name, parentId, connection));
        if (!updated) throw new NotFoundError("Folder not found");
        await writeFileMoves(files, connection);
      });
    } catch (error) {
      if (moved) await fs.rename(to, from);
      await undoDirectory?.();
      if (isDuplicateEntryError(error)) throw new ValidationError("A file with that name already exists");
      throw error;
    }
    // The transfer's finally block knows only the old path. Wait until commit so a rollback
    // leaves the transfer free to publish in the original folder.
    for (const pending of staged) {
      await fs.unlink(pending).catch((error) => console.error("Unable to remove moved transfer", error));
    }
    return { folder: { ...folder, name, parent_id: parentId }, files, missingDirectory };
  });
}

export default {
  getAllFolders,
  getFolderById,
  getSubFolders,
  createFolder,
  getFolderUsage,
  deleteFolders,
  updateFolder
};
