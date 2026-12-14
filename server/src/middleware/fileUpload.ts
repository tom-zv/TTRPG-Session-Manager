import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { rootDir } from '../config/server-config.js';
import { randomUUID } from 'crypto';
import { getFolderById, getFolderPath } from '../api/audio/folders/folderModel.js';
import { ValidationError } from '../api/HttpErrors.js';
import { FOLDERS } from '../api/audio/folders/constants.js';

/**
 * Creates multer middleware for file uploads
 * @param uploadPath - Relative path from base directory for file storage
 * @param fileTypes - Accepted MIME type prefixes (e.g., ['audio/', 'image/'])
 * @param maxSize - Maximum file size in bytes (default: 1GB)
 */
export function createUploadMiddleware(
  uploadPath: string,
  fileTypes: string[] = ['audio/'],
  maxSize: number = 1024 * 1024 * 1024
) {
  const uploadDir = path.join(rootDir, uploadPath);

  // Ensure upload directory exists
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }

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
          cb(new ValidationError("Upload folder does not exist"), uploadDir);
          return;
        }

        const folderDir = path.join(uploadDir, await getFolderPath(folderId));
        await fs.promises.mkdir(folderDir, { recursive: true });
        cb(null, folderDir);
      } catch (error) {
        cb(error instanceof Error ? error : new Error(String(error)), uploadDir);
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
    single: (fieldName: string = 'file') => upload.single(fieldName),
    array: (fieldName: string = 'files', maxCount: number = 100) => upload.array(fieldName, maxCount),
    fields: (fields: { name: string; maxCount: number }[]) => upload.fields(fields),
    none: () => upload.none()
  };
}

// Pre-configured middleware for audio uploads
export const audioUpload = createUploadMiddleware('public', ['audio/']);
