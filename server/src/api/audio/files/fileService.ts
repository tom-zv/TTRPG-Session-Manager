import { serverConfig } from "src/config/server-config.js";
import { audioPool, withTransaction, isDuplicateEntryError } from "src/db.js";
import type { LibraryDeleteResponseDTO } from "shared/DTO/audio/files.js";
import fileModel, { FileInsertData } from "./fileModel.js";
import folderModel, { getFolderType } from "../folders/folderModel.js";
import { AudioFileDB } from "../types.js";
import fs from "fs/promises";
import path from "path";
import { toAbsolutePath, toRelativePath } from "../../../utils/path-utils.js";
import { NotFoundError, ValidationError } from "src/api/HttpErrors.js";
import { PoolConnection } from "mysql2/promise";
import { sanitizeName } from "../../../utils/file-utils.js";
import libraryLockModel from "../libraryLockModel.js";

export async function getAllAudioFiles(): Promise<AudioFileDB[]> {
  return await fileModel.getAllAudioFiles();
}

export async function getAudioFile(id: number): Promise<AudioFileDB> {
  return await fileModel.getAudioFile(id);
}

type AudioFileInsertRequest = Omit<FileInsertData, 'audio_type'> & {
  audio_type?: string;
};

export async function insertAudioFiles(
  filesData: AudioFileInsertRequest[],
  connection?: PoolConnection
): Promise<{ insertId: number; affectedRows: number }> {
  if (filesData.length === 0) {
    return { insertId: 0, affectedRows: 0 };
  }

  // Process each file to get its folder type
  const processedFiles = await Promise.all(
    filesData.map(async (fileData) => {
      let audio_type: string;

      if (!fileData.audio_type) {
        const folderType = await getFolderType(fileData.folder_id);
        if (!folderType) {
          throw new ValidationError(`Folder with id ${fileData.folder_id} does not exist`);
        }
        audio_type = folderType;
        if (audio_type == 'root') audio_type ='any';
        
      } else {
        audio_type = fileData.audio_type;
      }
      return {
        name: fileData.name,
        audio_type,
        rel_path: fileData.rel_path,
        url: fileData.url,
        folder_id: fileData.folder_id,
        duration: fileData.duration,
      };
    })
  );

  const result = await fileModel.insertAudioFiles(processedFiles, connection);

  return {
    insertId: result.insertId,
    affectedRows: result.affectedRows,
  };
}

type AudioFileUpdate = {
  name?: string;
  /** Null goes back to the icon the name picks. */
  icon?: string | null;
  rel_path?: string;
  url?: string;
};

/** A rename moves the file on disk, so the whole edit runs under the library lock. */
export async function updateAudioFile(fileId: number, params: AudioFileUpdate): Promise<AudioFileDB> {
  return libraryLockModel.withLibraryLock(() => updateAudioFileLocked(fileId, params));
}

async function updateAudioFileLocked(fileId: number, params: AudioFileUpdate): Promise<AudioFileDB> {
  const audioFileParams: { name?: string; icon?: string | null; rel_path?: string; url?: string | null } = {};
  let originalPath: string | undefined;
  let renamedPath: string | undefined;

  if (params.icon !== undefined) audioFileParams.icon = params.icon;
  // An empty URL clears it.
  if (params.url !== undefined) audioFileParams.url = params.url || null;

  if (params.name !== undefined || params.rel_path !== undefined) {
    const currentFile = await fileModel.getAudioFile(fileId);
    if (!currentFile) throw new NotFoundError();
    // A scanned display name may contain characters that sanitizeName would strip.
    if (params.name === currentFile.name && (params.rel_path === undefined || params.rel_path === currentFile.rel_path)) {
      if (params.icon === undefined && (params.url === undefined || (params.url || null) === currentFile.url)) return currentFile;
    }
    let newRelativePath: string | undefined;

    if (params.name !== undefined && params.name !== currentFile.name) {
      if (typeof params.name !== "string" || !params.name.trim()) {
        throw new ValidationError("File name is required");
      }

      const extension = currentFile.rel_path ? path.extname(currentFile.rel_path) : "";
      const stem = extension && params.name.toLowerCase().endsWith(extension.toLowerCase())
        ? params.name.slice(0, -extension.length)
        : params.name;
      audioFileParams.name = sanitizeName(stem, 128);

      if (currentFile.rel_path) {
        const currentAbsolutePath = toAbsolutePath(currentFile.rel_path);
        const newAbsolutePath = path.join(path.dirname(currentAbsolutePath),
          audioFileParams.name + extension);
        newRelativePath = toRelativePath(newAbsolutePath);
        if (newAbsolutePath !== currentAbsolutePath) {
          originalPath = currentAbsolutePath;
          renamedPath = newAbsolutePath;
        }
      }
    }

    // The stored path follows the file on disk: only a rename changes it. Edit dialogs send the
    // unchanged old path back, which is fine; any other path would point the row at a file this
    // row does not own, and a later rename or delete would then act on that file.
    if (params.rel_path !== undefined && (params.rel_path || null) !== currentFile.rel_path &&
      params.rel_path !== newRelativePath) {
      throw new ValidationError("A file's path changes only by renaming it");
    }

    if (originalPath && renamedPath) {
      await directoryExists(path.dirname(originalPath));
      await assertAvailablePath(newRelativePath!, fileId);
      try {
        // Keep the original until the DB update succeeds, without overwriting a destination.
        await fs.link(originalPath, renamedPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          throw new ValidationError("A file with that name already exists");
        }
        throw error;
      }
      audioFileParams.rel_path = newRelativePath;
    }
  }

  if (Object.keys(audioFileParams).length === 0) {
    // Only the unchanged path was sent: nothing to write.
    if (params.rel_path !== undefined) return getAudioFile(fileId);
    throw new ValidationError();
  }

  try {
    const affectedRows = await fileModel.updateAudioFile(fileId, audioFileParams);
    if (!affectedRows) throw new NotFoundError();
  } catch (error) {
    if (renamedPath) await removeLinks([renamedPath]);
    if (isDuplicateEntryError(error)) throw new ValidationError("A file with that name already exists");
    throw error;
  }

  if (originalPath) {
    // The committed DB row already points to the complete new file.
    await removeLinks([originalPath]);
  }
  return getAudioFile(fileId);
}

/** Check stored paths even when a row's file is missing from disk. */
export async function assertAvailablePath(relPath: string, fileId: number) {
  if (Array.from(relPath).length > 256) throw new ValidationError("File path is too long");
  if (await fileModel.isRelPathTaken(relPath, fileId)) {
    throw new ValidationError("A file with that name already exists");
  }
}

async function removeLinks(paths: string[]) {
  for (const filename of paths) {
    await fs.unlink(filename).catch((error) => console.error("Unable to remove audio link", error));
  }
}

/** The scanner never enters directory symlinks. A stale row must not move or delete through one
 * if someone replaced an ancestor on disk since the last scan. */
export async function directoryExists(directory: string): Promise<boolean> {
  const relative = path.relative(serverConfig.audioDir, directory);
  const parts = relative.split(path.sep);
  if (parts.includes("..") || path.isAbsolute(relative)) throw new ValidationError("Path outside the audio library");
  let current = serverConfig.audioDir;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (!stat.isDirectory()) throw new ValidationError("The path is not a library directory");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
  return true;
}

async function checkFileDirectories(files: AudioFileDB[]) {
  const directories = new Set<string>();
  for (const { rel_path } of files) {
    if (rel_path) directories.add(path.dirname(toAbsolutePath(rel_path)));
  }
  for (const dir of directories) await directoryExists(dir);
}

/** A folder row can outlive its directory. On failure remove only empty directories we created. */
export async function prepareMoveDirectory(directory: string) {
  const firstCreated = await fs.mkdir(directory, { recursive: true });
  return async () => {
    if (!firstCreated) return;
    for (let dir = directory; ; dir = path.dirname(dir)) {
      try {
        await fs.rmdir(dir);
      } catch (error) {
        // A concurrent transfer may already be staging here.
        console.warn("Unable to remove newly created directory", error);
        break;
      }
      if (dir === firstCreated) break;
    }
  };
}

export async function writeFileMoves(files: AudioFileDB[], connection: PoolConnection) {
  for (const file of files) {
    const updated = await fileModel.moveAudioFile(file.id, file.rel_path, file.folder_id, connection);
    if (!updated) throw new NotFoundError("Audio file not found");
  }
}

export async function moveAudioFiles(fileIds: number[], folderId: number): Promise<AudioFileDB[]> {
  return libraryLockModel.withLibraryLock(async () => {
    if (!await folderModel.getFolderById(folderId)) throw new NotFoundError("Destination folder not found");
    const destination = await folderModel.getFolderPath(folderId);
    const source = new Map((await fileModel.getFilesByIds(fileIds)).map((file) => [file.id, file]));
    await directoryExists(toAbsolutePath(destination));
    await checkFileDirectories([...source.values()]);
    const targets = new Set<string>();
    const files: AudioFileDB[] = [];
    const changed: AudioFileDB[] = [];
    const links: { from: string; to: string }[] = [];
    for (const id of fileIds) {
      const file = source.get(id);
      if (!file) throw new NotFoundError("Audio file not found");
      const relPath = file.rel_path && path.join(destination, path.basename(file.rel_path));
      if (relPath && file.rel_path && relPath !== file.rel_path) {
        if (targets.has(relPath)) throw new ValidationError("Two files have the same destination name");
        targets.add(relPath);
        await assertAvailablePath(relPath, id);
        const to = toAbsolutePath(relPath);
        try {
          await fs.lstat(to);
          throw new ValidationError("A file with that name already exists");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        links.push({ from: toAbsolutePath(file.rel_path), to });
      }
      const moved = { ...file, folder_id: folderId, rel_path: relPath };
      files.push(moved);
      if (folderId !== file.folder_id || relPath !== file.rel_path) changed.push(moved);
    }

    if (!changed.length) return files;
    const created: string[] = [];
    const undoDirectory = links.length ? await prepareMoveDirectory(toAbsolutePath(destination)) : undefined;
    try {
      for (const { from, to } of links) {
        await fs.link(from, to);
        created.push(to);
      }
      await withTransaction(audioPool, (connection) => writeFileMoves(changed, connection));
    } catch (error) {
      await removeLinks(created);
      await undoDirectory?.();
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST" || isDuplicateEntryError(error)) {
        throw new ValidationError("A file with that name already exists");
      }
      if (code === "ENOENT") throw new NotFoundError("An audio file is missing on disk");
      throw error;
    }
    await removeLinks(links.map(({ from }) => from));
    return files;
  });
}

export async function deleteAudioFiles(fileIds: number[]): Promise<LibraryDeleteResponseDTO> {
  return libraryLockModel.withLibraryLock(() => deleteAudioFilesLocked(fileIds));
}

async function deleteAudioFilesLocked(fileIds: number[]): Promise<LibraryDeleteResponseDTO> {
  const files = await fileModel.getFilesByIds(fileIds);
  if (files.length !== fileIds.length) throw new NotFoundError("Audio file not found");
  await checkFileDirectories(files);
  const { deletedCount } = await withTransaction(
    audioPool, (connection) => fileModel.deleteLibraryFiles(fileIds, connection), "READ COMMITTED"
  );
  const errors: string[] = [];
  for (const file of files) {
    if (!file.rel_path) continue;
    await fs.rm(toAbsolutePath(file.rel_path), { force: true }).catch((error) => {
      console.error("Unable to remove deleted audio file", error);
      errors.push(`Could not remove ${file.rel_path} from disk`);
    });
  }
  return { deletedCount, success: !errors.length, errors: errors.length ? errors : undefined };
}

export default {
  getAllAudioFiles,
  getAudioFile,
  insertAudioFiles,
  updateAudioFile,
  moveAudioFiles,
  deleteAudioFiles
};
