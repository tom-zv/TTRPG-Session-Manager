import folderModel from "./folderModel.js";
import type { FolderDB } from "../types.js";
import fs from "fs/promises";
import { toAbsolutePath } from "../../../utils/path-utils.js";
import { ValidationError } from "src/api/HttpErrors.js";
import { FOLDERS } from "./constants.js";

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
  if (name === "." || name === "..") {
    throw new ValidationError("Folder name is not allowed");
  }
}

export async function createFolder(
  name: string,
  parentFolderId?: number,
  folderType?: string
): Promise<FolderDB | null> {
  assertFolderName(name);

  const type = folderType || "any";
  const parent_id = parentFolderId === undefined ? FOLDERS.ROOT : parentFolderId;

  // Two rows with one name under one parent would both stand for the same directory.
  const siblings = await folderModel.getSubFolders(parent_id);
  if (siblings.some((sibling) => sibling.name === name)) {
    throw new ValidationError("A folder with this name already exists");
  }

  // Create database record
  const insertId = await folderModel.createFolder({ name, type, parent_id });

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

export async function deleteFolders(
  folderIds: number[]
): Promise<{ success: boolean; deletedCount: number; errors?: string[] }> {
  const seedIds: number[] = Object.values(FOLDERS);
  if (folderIds.some((id) => seedIds.includes(id))) {
    throw new ValidationError("The base library folders cannot be deleted");
  }

  const errors: string[] = [];

  // Resolve the directories while the rows still exist. Child folders live inside them.
  const directories: string[] = [];
  const allFolderIds = new Set<number>();
  for (const folderId of folderIds) {
    if (!(await getFolderById(folderId))) {
      errors.push(`Folder with ID ${folderId} not found`);
      continue;
    }
    directories.push(toAbsolutePath(await folderModel.getFolderPath(folderId)));
    allFolderIds.add(folderId);
    const childFolders = await getAllChildFolders(folderId);
    childFolders.forEach((folder) => allFolderIds.add(folder.id));
  }

  // Rows first. A folder that still holds file rows is refused by the database (error 1451, see
  // library.md), and then nothing on disk has been touched.
  let deletedCount: number;
  try {
    ({ deletedCount } = await folderModel.deleteFolders(Array.from(allFolderIds)));
  } catch (error) {
    if ((error as { errno?: number }).errno === 1451) {
      throw new ValidationError("A folder that still contains files cannot be deleted");
    }
    throw error;
  }

  for (const directory of directories) {
    await fs.rm(directory, { recursive: true, force: true }).catch((error) => {
      errors.push(`Error deleting ${directory}: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  return {
    success: errors.length === 0,
    deletedCount,
    errors: errors.length > 0 ? errors : undefined,
  };
}

/**
 * Recursively retrieves all child folders of a given parent folder
 */
async function getAllChildFolders(folderId: number): Promise<FolderDB[]> {
  const result: FolderDB[] = [];
  const queue: number[] = [folderId];

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const children = await getSubFolders(currentId);

    for (const child of children) {
      result.push(child);
      queue.push(child.id);
    }
  }

  return result;
}

export async function updateFolder(id: number, name: string): Promise<FolderDB | null> {
  assertFolderName(name);
  // Only update the name, not parent or type
  const updated = await folderModel.updateFolder(id, name);
  if (!updated) return null;
  return await folderModel.getFolderById(id);
}

export default {
  getAllFolders,
  getFolderById,
  getSubFolders,
  createFolder,
  deleteFolders,
  updateFolder
};
