import { isSoundIconChoice } from "../soundIcon.js";
import fileService from "./fileService.js";
import { Request, Response, NextFunction } from "express";
import { isAudioFile, syncAudioLibrary } from "./fileScanner.js";
import { publishStagedAudio } from "./publishAudioFile.js";
import libraryLockModel from "../libraryLockModel.js";
import { toRelativePath } from "../../../utils/path-utils.js";
import { audioFileToDTO } from "../audioTransformer.js";
import fs from "fs";
import path from "path";
import { downloadAudioFile } from "src/services/fileDownload/fileDownload.js";
import { FOLDERS } from "../folders/constants.js";
import * as mm from "music-metadata";
import { ValidationError, NotFoundError } from "src/api/HttpErrors.js";
import { AudioType } from "shared/audio/types.js";
import type { MoveAudioFilesResponseDTO, DownloadStartFailureDTO, DownloadUrlsResponseDTO } from "shared/DTO/audio/files.js";

const AUDIO_TYPES: AudioType[] = ["music", "sfx", "ambience", "any"];

/**
 * Get all audio files from the database
 * @route GET /api/audio/files
 * 
 * @returns {Object[]} 200 - Array of audio file objects
 * @throws {Error} 500 - Server error
 */
export const getAllAudioFiles = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const dbAudioFiles = await fileService.getAllAudioFiles();
    const audioFilesDTO = dbAudioFiles.map((file) =>
      audioFileToDTO(file)
    );
    res.status(200).json(audioFilesDTO);
  } catch (error) {
    next(error);
  }
};

/**
 * Get a single audio file by ID
 * @route GET /api/audio/files/{id}
 * @param {number} req.params.id - The audio file ID
 * 
 * @returns {Object} 200 - Audio file object
 * @throws {ValidationError} 400 - Invalid ID format
 * @throws {NotFoundError} 404 - Audio file not found
 */
export const getAudioFile = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const id = parseInt(String(req.params.id));
    if (isNaN(id)) {
      throw new ValidationError("Invalid ID format");
    }

    const audioFile = await fileService.getAudioFile(id);
    if (!audioFile) {
      throw new NotFoundError();
    }

    // Transform to frontend format
    const audioFileDTO = audioFileToDTO(audioFile);
    res.status(200).json(audioFileDTO);
  } catch (error) {
    next(error);
  }
};

/**
 * Upload audio files to the server
 * @route POST /api/audio/files
 * 
 * @param {Express.Multer.File[]} req.files - Uploaded audio files
 * @param {string} [req.body.name] - Custom name; several files get ` (1)`, ` (2)` … suffixes
 * @param {string} [req.body.audioType] - music | sfx | ambience | any; default: the folder's type
 * @param {number|string} [req.body.folder_id] - Folder ID to store the files in
 * @param {string} [req.body.url] - URL for the audio file
 * 
 * @returns {Object} 201 
 * @throws {ValidationError} 400 - Invalid file format or URL
 */
export const uploadAudioFiles = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  // Multer staged each file in its target folder as `.upload-<uuid>.part`.
  const files = (req.files ?? []) as Express.Multer.File[];
  const published: string[] = [];
  // These names belong to this request alone; files that were already there stay intact.
  const removePublished = () => removeFiles(published.splice(0), "published upload");
  // Before answering: a client that lists or rescans the folder right away sees no staged file.
  const removeStaged = () => removeFiles(files.map((file) => file.path), "staged upload");
  try {
    if (files.length === 0) {
      throw new ValidationError("No audio files uploaded");
    }

    const { folder_id: folderIdRaw, url, name: customName, audioType } = req.body;
    const folder_id = folderIdRaw ? parseInt(folderIdRaw) : FOLDERS.UPLOAD;

    if (url && !isValidAudioUrl(url)) {
      throw new ValidationError("Invalid URL");
    }
    if (audioType !== undefined && !AUDIO_TYPES.includes(audioType)) {
      throw new ValidationError("Invalid audio type");
    }
    // A scan deletes rows whose file it does not recognise, so refuse those up front.
    const unsupported = files.find((file) => !isAudioFile(file.originalname));
    if (unsupported) {
      throw new ValidationError(`Unsupported audio file extension: ${unsupported.originalname}`);
    }

    // Publish and insert (or remove what was published) under the library lock, so a scan never
    // sees a published file without its row and inserts a second row for it.
    await libraryLockModel.withLibraryLock(async () => {
      try {
        const filesData = [];
        for (const file of files) {
          const { filepath, storedName } = await publishStagedAudio(
            file.path,
            folder_id,
            customName || path.parse(file.originalname).name,
            path.extname(file.originalname).toLowerCase()
          );
          published.push(filepath);

          // A file without readable metadata is still stored; its length stays unknown.
          const duration = await mm.parseFile(filepath)
            .then((meta) => meta.format?.duration ?? null)
            .catch(() => null);

          filesData.push({
            name: storedName,
            rel_path: toRelativePath(filepath),
            url: url ?? null,
            folder_id,
            duration,
            // Left out, the file takes its folder's type.
            audio_type: audioType,
          });
        }

        await fileService.insertAudioFiles(filesData);
      } catch (error) {
        await removePublished();
        throw error;
      }
    });
  } catch (error) {
    await removePublished();
    await removeStaged();
    return next(error);
  }
  await removeStaged();
  return res.status(201).json();
};

/**
 * Remove files a request created, waiting for every attempt. A failed removal is logged and never
 * thrown: it must neither turn a committed upload into a failure nor replace the original error.
 */
async function removeFiles(filepaths: string[], kind: string): Promise<void> {
  const results = await Promise.allSettled(
    filepaths.map((filepath) => fs.promises.rm(filepath, { force: true }))
  );
  results.forEach((result, index) => {
    if (result.status === "rejected") {
      console.error(`Failed to remove ${kind} file ${filepaths[index]}:`, result.reason);
    }
  });
}

/**
 * Download audio files from URLs
 * @route POST /api/audio/files/download-urls
 * @param {Object[]} req.body.files - Array of files to download
 * @param {string} req.body.files[].name - Name of the file
 * @param {number} [req.body.files[].folder_id] - Folder ID to store the file in
 * @param {string} req.body.files[].url - URL of the audio file to download
 *
 * @returns {Object} 202 - Download jobs queued; returns { jobIds, failed: { index, message }[] }
 * @throws {ValidationError} 400 - Invalid file data, missing required fields, or invalid URL
 */
export const downloadAudioUrls = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    // Define type for file input
    interface AudioFileInput {
      name: string;
      url: string;
      folder_id: number;
      audio_type?: AudioType;
    }

    let filesToProcess: AudioFileInput[] = [];

    if (req.body.files) {
      if (!Array.isArray(req.body.files) || req.body.files.length === 0) {
        throw new ValidationError("files must be a non-empty array");
      }
      filesToProcess = req.body.files as AudioFileInput[];
    } else {
      throw new ValidationError("files property is required in request body");
    }

    // Validate each file entry
    for (const file of filesToProcess) {
      if (!file || typeof file !== "object" ||
        (file.name !== undefined && typeof file.name !== "string")) {
        throw new ValidationError("Each download must have a valid file name");
      }
      if (file.folder_id == null) {
        file.folder_id = FOLDERS.UPLOAD;
      } else {
        const folderId = Number(file.folder_id);
        if (!Number.isSafeInteger(folderId) || folderId <= 0) {
          throw new ValidationError("folder_id must be a positive integer");
        }
        file.folder_id = folderId;
      }

      if (typeof file.url !== "string" || !file.url.trim()) {
        throw new ValidationError(`URL is required for file "${file.name}"`);
      }

      if (!isValidAudioUrl(file.url)) {
        throw new ValidationError(`Invalid URL for file "${file.name}"`);
      }
    }

    // Process downloads. A download that could not start is named by its position in the request.
    const jobIds: string[] = [];
    const failed: DownloadStartFailureDTO[] = [];
    for (const [index, file] of filesToProcess.entries()) {
      try {
        jobIds.push(await downloadAudioFile({ ...file, url: file.url }));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[DOWNLOAD AUDIO URL] Download failed for ${file.name}: ${message}`);
        failed.push({ index, message });
      }
    }

    return res.status(202).json({ jobIds, failed } satisfies DownloadUrlsResponseDTO);
  } catch (error) {
    next(error);
  }
};

/**
 * Update an existing audio file
 * @route PUT /api/audio/files/{id}
 * 
 * @param {number} req.params.id - The audio file ID to update
 * @param {string} [req.body.name] - New name for the audio file
 * @param {string} [req.body.rel_path] - New relative path for the audio file
 * @param {string} [req.body.url] - New URL for the audio file
 * @param {string|null} [req.body.icon] - Soundboard icon key, "none", or null to follow the name
 * 
 * @returns {Object} 200 - Updated audio file information
 * @throws {ValidationError} 400 - Invalid ID format or no update parameters
 * @throws {NotFoundError} 404 - Audio file not found
 */
export const updateAudioFile = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new ValidationError("Invalid ID format");
    }

    const { name, rel_path, url, icon } = req.body ?? {};
    if (icon !== undefined && !isSoundIconChoice(icon)) throw new ValidationError("Invalid icon");

    if (url !== undefined && typeof url !== "string") throw new ValidationError("Invalid URL");
    // Check if any update params provided
    if (!name && rel_path === undefined && url === undefined && icon === undefined) {
      throw new ValidationError("No update parameters provided");
    }

    const response = await fileService.updateAudioFile(id, {
      name,
      rel_path,
      url,
      icon,
    });

    res.status(200).json(audioFileToDTO(response));
  } catch (error) {
    next(error);
  }
};

/**
 * Delete a single audio file by ID
 * @route DELETE /api/audio/files/{id}
 * @param {number} req.params.id - The audio file ID to delete
 * @returns {Object} 200 - { success: true, deletedCount: number }
 * @throws {ValidationError} 400 - Invalid ID format
 * @throws {NotFoundError} 404 - Audio file not found
 */
export const deleteAudioFile = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new ValidationError("Invalid ID format");
    }

    // Use the batch deletion function with a single ID
    const result = await fileService.deleteAudioFiles([id]);

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

function readFileIds(value: unknown): number[] {
  if (!Array.isArray(value) || !value.length || !value.every((id) => Number.isSafeInteger(id) && id > 0)
    || new Set(value).size !== value.length) {
    throw new ValidationError("fileIds must contain distinct positive integers");
  }
  return value;
}

export const moveAudioFiles = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const fileIds = readFileIds(req.body?.fileIds);
    const folderId = req.body?.folderId;
    if (!Number.isSafeInteger(folderId) || folderId <= 0) throw new ValidationError("Invalid folder ID");
    const files = await fileService.moveAudioFiles(fileIds, folderId);
    res.status(200).json({ files: files.map(audioFileToDTO) } satisfies MoveAudioFilesResponseDTO);
  } catch (error) {
    next(error);
  }
};

/**
 * Delete multiple audio files
 * @route DELETE /api/audio/files
 * @param {Request} req - Express request object
 * @param {Response} res - Express response object
 * @param {NextFunction} next - Express next middleware function
 * @param {number[]} req.body.fileIds - Array of audio file IDs to delete
 * @returns {Object} 200 - { success: boolean, deletedCount: number, errors: string[] }
 * @throws {ValidationError} 400 - Invalid or empty fileIds array
 */
export const deleteAudioFiles = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const fileIds = readFileIds(req.body?.fileIds);
    const result = await fileService.deleteAudioFiles(fileIds);

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};


/**
 * Scan the file system to synchronize audio library
 * @route POST /api/audio/files/scan
 * 
 * @param {number[]} [req.body.removeMissingFileIds] - Confirm removal of these still-missing files only.
 * @throws {Error} 500 - Server error during scan
 */
export const scan = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const ids: unknown = req.body?.removeMissingFileIds;
    res.status(200).json(await syncAudioLibrary(ids === undefined ? undefined : readFileIds(ids)));
  } catch (error) {
    next(error);
  }
};


// Helper functions for validation
function isValidAudioUrl(url: string): boolean {
  try {
    // Signed URLs and Content-Disposition downloads need not end in an extension.
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export default {
  getAllAudioFiles,
  getAudioFile,
  uploadAudioFiles,
  downloadAudioUrls, 
  updateAudioFile,
  deleteAudioFile,
  deleteAudioFiles,
  moveAudioFiles,
  scan,
};

