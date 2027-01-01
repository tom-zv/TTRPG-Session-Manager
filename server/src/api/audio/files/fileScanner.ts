import type { ScanResult } from "shared/DTO/audio/files.js";
import {
  getAllAudioFiles,
  insertAudioFiles,
} from "src/api/audio/files/fileService.js";
import fs from "fs/promises";
import { Dirent } from "fs";
import path from "path";
import type { AudioFileDB } from "src/api/audio/types.js";
import { serverConfig } from "src/config/server-config.js";
import {
  buildPathToFolderMap,
  FolderInfo,
} from "src/api/audio/folders/folderPathMap.js";
import { FolderType } from "shared/audio/types.js";
import { audioPool, withTransaction } from "src/db.js";

import { toRelativePath } from "src/utils/path-utils.js";
import * as mm from "music-metadata";
import fileModel, { FileInsertData } from "src/api/audio/files/fileModel.js";
import folderModel from "src/api/audio/folders/folderModel.js";
import { isBaseFolder } from "src/api/audio/folders/constants.js";
import { ConflictError } from "src/api/HttpErrors.js";
import libraryLockModel from "src/api/audio/libraryLockModel.js";
import { PoolConnection } from "mysql2/promise";

const SCAN_EXAMPLE_LIMIT = 3;

interface ExistingFileInfo extends AudioFileDB {
  found?: boolean;
}

/**
 * List of supported audio file extensions
 */
const AUDIO_EXTENSIONS = [
  ".mp3",
  ".mpeg",
  ".opus",
  ".m4a",
  ".ogg",
  ".oga",
  ".wav",
  ".aac",
  ".caf",
  ".mp4",
  ".weba",
  ".webm",
  ".dolby",
  ".flac",
];

/**
 * Checks if a file has an audio extension
 */
export function isAudioFile(filename: string): boolean {
  const ext = path.extname(filename).toLowerCase();
  return AUDIO_EXTENSIONS.includes(ext);
}

/**
 * Scans the audio library directory for new audio files and updates the database accordingly.
 * Runs under the library lock, so an upload, rename or download cannot change the library between
 * the scan's reads and its writes, and a second scan waits and then sees this one's result.
 * @returns A summary of operations performed
 */
export async function syncAudioLibrary(removeMissingFileIds?: number[]): Promise<ScanResult> {
  return libraryLockModel.withLibraryLock(() => scanLibrary(removeMissingFileIds));
}

async function scanLibrary(removeMissingFileIds?: number[]): Promise<ScanResult> {
  // Build maps of the folders and files the database already has
  const pathToExistingFolderMap = await buildPathToFolderMap();

  // Every row per path: a library from before `uq_files_rel_path` can hold two rows for one path.
  // Keeping only one would hide the other from pairing, and the kept row could take the move alone.
  const pathToExistingFileMap = new Map<string, ExistingFileInfo[]>();
  for (const file of await getAllAudioFiles()) {
    if (file.rel_path === null) continue;
    const rows = pathToExistingFileMap.get(file.rel_path) ?? [];
    rows.push({ ...file, found: false });
    pathToExistingFileMap.set(file.rel_path, rows);
  }

  // Inserts, moves and deletes share one transaction: a failed scan changes nothing.
  return withTransaction(audioPool, async (connection) => {
    const { fileInsertArray: fileArray, foldersAdded, skipped } = await scanFsAndBuildInsertArray(
      serverConfig.audioDir,
      pathToExistingFolderMap,
      pathToExistingFileMap,
      connection
    );

    // A missing base folder is an unavailable part of the library, not a removal: uploads use its
    // id, and everything below it would lose its rows. Throwing also undoes the folders added above.
    const missingBaseFolders = Array.from(pathToExistingFolderMap)
      .filter(([, folder]) => !folder.found && isBaseFolder(folder.id))
      .map(([relPath]) => relPath);
    if (missingBaseFolders.length > 0) throw missingBaseFoldersError(missingBaseFolders);

    const newFiles = fileArray.length > 0 ? await fetchFileDurations(fileArray) : [];
    const missingFiles = Array.from(pathToExistingFileMap.values()).flat().filter((file) => !file.found);

    // A missing row and a new file that are the same file keep the row (see pairMovedFiles).
    const moves = pairMovedFiles(missingFiles, newFiles);
    const movedRows = new Set(moves.map(({ file }) => file));
    const movedTargets = new Set(moves.map(({ target }) => target));

    // A batch add can span both a move and a deletion. Lock the entire set in id order
    // before the first move, or it could wait on a lower id while holding a higher one.
    // A membership add that committed while we waited must be visible to the usage check.
    await fileModel.lockLibraryFiles(missingFiles.map(file => file.id), connection);

    let filesAdded = 0;
    const fileInsertArray = newFiles.filter((file) => !movedTargets.has(file));
    if (fileInsertArray.length > 0) {
      filesAdded = (await insertAudioFiles(fileInsertArray, connection)).affectedRows;
    }

    // Before the deletes: a moved row may leave a folder that is deleted below.
    for (const { file, target } of moves) {
      await fileModel.moveAudioFile(file.id, target.rel_path!, target.folder_id, connection);
    }

    const confirmed = new Set(removeMissingFileIds);
    const kept = missingFiles.filter(file => !movedRows.has(file) && !confirmed.has(file.id));
    const filesToDelete = missingFiles.filter(file => !movedRows.has(file) && confirmed.has(file.id));
    const fileIds = kept.map(file => file.id);
    const usage = await fileModel.getFileUsage(fileIds, connection);

    // Folder deletion cascades to children. Protect every missing ancestor of a retained row.
    const missingFolders = new Map(Array.from(pathToExistingFolderMap.values())
      .filter(folder => !folder.found).map(folder => [folder.id, folder]));
    for (const file of kept) {
      let folder = missingFolders.get(file.folder_id);
      while (folder) {
        missingFolders.delete(folder.id);
        folder = folder.parent_id === null ? undefined : missingFolders.get(folder.parent_id);
      }
    }

    const { deletedCount: filesDeleted, deletedFileIds } = await fileModel.deleteLibraryFiles(
      filesToDelete.map(file => file.id), connection,
    );
    const { deletedCount: foldersDeleted } = await folderModel.deleteFolders([...missingFolders.keys()], connection);

    return {
      filesAdded, filesDeleted, deletedFileIds, filesMoved: moves.length, foldersAdded, foldersDeleted, skipped,
      ...(moves.length && {
        movedExamples: moves.slice(0, SCAN_EXAMPLE_LIMIT).map(({ file, target }) => ({
          name: file.name, from: file.rel_path!, to: target.rel_path!,
        })),
      }),
      ...(kept.length && {
        missing: {
          fileIds, ...usage,
          examples: kept.slice(0, SCAN_EXAMPLE_LIMIT).map(file => ({ name: file.name, path: file.rel_path! })),
        },
      }),
    };
  }, "READ COMMITTED");
}

/** Names the folders by library path; the host path stays out of the answer. */
function missingBaseFoldersError(relPaths: string[]): ConflictError {
  const names = relPaths.map((relPath) => `"${relPath.replaceAll(path.sep, "/")}"`).join(", ");
  const [noun, verb, pronoun] = relPaths.length === 1 ? ["folder", "is", "it"] : ["folders", "are", "them"];
  return new ConflictError(
    `Scan stopped: the library ${noun} ${names} ${verb} missing on disk. Nothing was changed. Restore ${pronoun}, then scan again.`
  );
}

/**
 * Pair rows whose file is missing with new files that are the same file moved on disk: equal file
 * name (basename, exact) and equal duration in whole seconds (the column is an INT), both known.
 * Only one-to-one matches pair; with two candidates on either side nothing is paired, because
 * picking one could give a row (and its collection memberships) to the wrong file.
 */
export function pairMovedFiles(
  missingFiles: AudioFileDB[],
  newFiles: FileInsertData[]
): { file: AudioFileDB; target: FileInsertData }[] {
  const keyOf = (relPath: string | null, duration: number | null | undefined) =>
    relPath && duration != null && Number.isFinite(duration)
      ? `${Math.round(duration)}/${path.posix.basename(relPath.replaceAll(path.sep, "/"))}`
      : null;

  const group = <T>(items: T[], key: (item: T) => string | null) => {
    const groups = new Map<string, T[]>();
    for (const item of items) {
      const itemKey = key(item);
      if (itemKey === null) continue;
      groups.set(itemKey, [...(groups.get(itemKey) ?? []), item]);
    }
    return groups;
  };

  const missingByKey = group(missingFiles, (file) => keyOf(file.rel_path, file.duration));
  const newByKey = group(newFiles, (file) => keyOf(file.rel_path, file.duration));

  const pairs: { file: AudioFileDB; target: FileInsertData }[] = [];
  for (const [key, missing] of missingByKey) {
    const found = newByKey.get(key);
    if (missing.length === 1 && found?.length === 1) {
      pairs.push({ file: missing[0], target: found[0] });
    }
  }
  return pairs;
}

/**
 * BFS traversing the file system
 * Scan and build the DB insertion arrays directly in one pass.
 * Folders are inserted immediately when discovered.
 */
async function scanFsAndBuildInsertArray(
  rootPath: string,
  pathToExistingFolderMap: Map<string, FolderInfo>,
  pathToExistingFileMap: Map<string, ExistingFileInfo[]>,
  connection: PoolConnection
): Promise<{
  fileInsertArray: FileInsertData[];
  foldersAdded: number;
  /** Paths too long to store. */
  skipped: string[];
}> {
  const fileInsertArray: FileInsertData[] = [];
  const skipped: string[] = [];
  let foldersAdded = 0;

  const queue: {
    dirPath: string;
    parentId: number | null;
    parentAudioType: FolderType;
  }[] = [{ dirPath: rootPath, parentId: null, parentAudioType: "root" }];

  while (queue.length) {
    const { dirPath, parentId, parentAudioType } = queue.shift()!;
    const rel_path = toRelativePath(dirPath);

    let audioType = parentAudioType;

    if (parentAudioType === "root") {
      audioType = audioTypeByName(path.basename(rel_path));
    }

    let folderId: number;

    const existingFolder = pathToExistingFolderMap.get(rel_path);

    if (existingFolder) {
      folderId = existingFolder.id;
      existingFolder.found = true;
      audioType = existingFolder.folder_type;
    } else {
      if (parentId == null) {
        // This means the root folder isn't in the DB, error in the folder structure
        throw new Error(`Root folder ${rootPath} is not in the database!`);
      }

      // Insert the folder immediately and get the insert ID
      const folderData = {
        name: path.basename(rel_path),
        type: audioType!,
        parent_id: parentId,
      };

      const insertId = await folderModel.createFolder(folderData, connection);

      if (!insertId) {
        throw new Error(`Failed to create folder ${rel_path}`);
      }

      folderId = insertId;
      foldersAdded++;
    }

    // A directory that cannot be read aborts the scan. Skipping it would leave everything below
    // it marked as missing, and the scan would delete those rows and their collection memberships.
    const entries: Dirent[] = await fs.readdir(dirPath, { withFileTypes: true }).catch((error: unknown) => {
      // The library root, or a base folder that went away after its parent was listed.
      const isMissing = error instanceof Error && "code" in error && error.code === "ENOENT";
      throw isMissing && isBaseFolder(folderId) ? missingBaseFoldersError([rel_path]) : error;
    });

    for (const entry of entries) {
      const entryPath = path.join(dirPath, entry.name);

      if (entry.isDirectory()) {
        queue.push({
          dirPath: entryPath,
          parentId: folderId,
          parentAudioType: audioType,
        });
      } else if (entry.isFile() && isAudioFile(entry.name)) {
        const relEntryPath = toRelativePath(entryPath);
        const existingFiles = pathToExistingFileMap.get(relEntryPath);

        if (existingFiles) {
          for (const existingFile of existingFiles) existingFile.found = true;
        } else {
          // files.rel_path is VARCHAR(256): one overlong path must not fail the whole insert.
          if (Array.from(relEntryPath).length > 256) {
            skipped.push(relEntryPath);
            continue;
          }
          // new file - put into insert structure; files.name is VARCHAR(128)
          const nameWithoutExt = Array.from(path.parse(entry.name).name).slice(0, 128).join("");

          const file: FileInsertData = {
            folder_id: folderId,
            name: nameWithoutExt,
            rel_path: relEntryPath,
            audio_type: audioType === "root" ? "any" : audioType!,
            url: null,
          };

          fileInsertArray.push(file);
        }
      }
    }
  }

  return { fileInsertArray, foldersAdded, skipped };
}

/**
 * Fetches and updates audio file durations concurrently
 * @param files Array of audio files to process
 * @returns Array of audio files with duration information
 */
async function fetchFileDurations(
  files: FileInsertData[]
): Promise<FileInsertData[]> {
  // Skip files that don't have a relative path (URL-only files)
  const filesToProcess = files.filter((file) => file.rel_path);

  // Process files in batches
  const BATCH_SIZE = 20;
  const result: FileInsertData[] = [];

  for (let i = 0; i < filesToProcess.length; i += BATCH_SIZE) {
    const batch = filesToProcess.slice(i, i + BATCH_SIZE);

    const processedBatch = await Promise.all(
      batch.map(async (file) => {
        try {
          const fullPath = path.join(serverConfig.publicDir, file.rel_path!);
          // Parse metadata to get duration
          const metadata = await mm.parseFile(fullPath, {
            duration: true,
            skipCovers: true,
            skipPostHeaders: true,
          });

          return {
            ...file,
            duration: metadata.format.duration || null,
          };
        } catch (error) {
          console.warn(`Failed to get duration for ${file.name}:`, error);
          // Return the original file if we couldn't get the duration
          return {
            ...file,
            duration: null,
          };
        }
      })
    );

    result.push(...processedBatch);
  }

  return result;
}

function audioTypeByName(name: string): FolderType {
  switch (name) {
    case "music":
      return "music";
    case "sfx":
      return "sfx";
    case "ambience":
      return "ambience";
    case "audio":
      return "root";
    default:
      return "any";
  }
}
