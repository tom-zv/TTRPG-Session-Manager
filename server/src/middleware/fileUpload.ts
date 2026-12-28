import type { RequestHandler } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { serverConfig } from '../config/server-config.js';
import { randomUUID } from 'crypto';
import { getFolderById, getFolderPath } from '../api/audio/folders/folderModel.js';
import { ValidationError } from '../api/HttpErrors.js';
import { FOLDERS } from '../api/audio/folders/constants.js';

/**
 * Creates multer middleware for file uploads
 * @param fileTypes - Accepted MIME type prefixes (e.g., ['audio/', 'image/'])
 * @param maxSize - Maximum file size in bytes (default: 1GB)
 */
export function createUploadMiddleware(
  fileTypes: string[] = ['audio/'],
  maxSize: number = 1024 * 1024 * 1024
) {
  // Each file is staged under a non-audio name in its target folder. The controller publishes it
  // under a unique final name, so an upload can never replace a file that is already there.
  const storage = multer.diskStorage({
    destination: async (req, _file, cb) => {
      try {
        const folderId = req.body && req.body.folder_id
          ? parseInt(req.body.folder_id)
          : FOLDERS.UPLOAD;
        const folder = Number.isInteger(folderId) ? await getFolderById(folderId) : null;
        if (!folder) {
          cb(new ValidationError("Upload folder does not exist"), "");
          return;
        }

        // Read per request: the library root is serverConfig.publicDir (TTRPG_PUBLIC_DIR when set).
        const folderDir = path.join(serverConfig.publicDir, await getFolderPath(folderId));
        await fs.promises.mkdir(folderDir, { recursive: true });
        cb(null, folderDir);
      } catch (error) {
        cb(error instanceof Error ? error : new Error(String(error)), "");
      }
    },
    filename: (_req, _file, cb) => {
      cb(null, `.upload-${randomUUID()}.part`);
    }
  });

  // File type filter
  const fileFilter = (_req: Express.Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
    const isAcceptedType = fileTypes.some(type => file.mimetype.startsWith(type));
    cb(null, isAcceptedType);
  };

  const upload = multer({ 
    storage, 
    fileFilter,
    limits: {
      fileSize: maxSize,
    }
  });

  return {
    single: (fieldName: string = 'file') => unlessGone(upload.single(fieldName)),
    array: (fieldName: string = 'files', maxCount: number = 100) => unlessGone(upload.array(fieldName, maxCount)),
    fields: (fields: { name: string; maxCount: number }[]) => unlessGone(upload.fields(fields)),
    none: () => unlessGone(upload.none())
  };
}

/** Multer never answers for a request whose browser left before it began to read, so that one ends here. */
function unlessGone(upload: RequestHandler): RequestHandler {
  return (req, res, next) => {
    if (req.destroyed) next(new ValidationError("The upload was broken off"));
    else upload(req, res, next);
  };
}

// Pre-configured middleware for audio uploads
export const audioUpload = createUploadMiddleware(['audio/']);
