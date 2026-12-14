import folderService from "./folderService.js";
import type { UpdateFolderResponseDTO } from "shared/DTO/audio/folders.js";
import { audioFileToDTO, folderToDTO } from "../audioTransformer.js";
import { Request, Response, NextFunction } from 'express';
import { ValidationError, NotFoundError } from "src/api/HttpErrors.js";

export const getAllFolders = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const dbFolders = await folderService.getAllFolders();
    const foldersDTO = dbFolders.map(folder => folderToDTO(folder));
    res.status(200).json(foldersDTO);
  } catch (error) {
    next(error);
  }
};

export const getFolderById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = parseInt(String(req.params.id));
    if (isNaN(id)) {
      throw new ValidationError("Invalid folder ID format");
    }

    const dbFolder = await folderService.getFolderById(id);
    
    if (!dbFolder) {
      throw new NotFoundError();
    }

    const folderDTO = folderToDTO(dbFolder);
    res.status(200).json(folderDTO);
  } catch (error) {
    next(error);
  }
};

export const getSubFolders = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parentId = parseInt(String(req.params.parentId));
    if (isNaN(parentId)) {
      throw new ValidationError("Invalid parent folder ID format");
    }

    const dbFolders = await folderService.getSubFolders(parentId);
    const foldersDTO = dbFolders.map(folder => folderToDTO(folder));
    
    res.status(200).json(foldersDTO);
  } catch (error) {
    next(error);
  }
};

export const createFolder = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name, parentFolderId, folderType } = req.body;
    if (!name || typeof name !== 'string' || name.trim() === '') {
      throw new ValidationError("Folder name is required and must be a non-empty string");
    }

    if (parentFolderId !== undefined && (typeof parentFolderId !== 'number' || !Number.isInteger(parentFolderId))) {
      throw new ValidationError("Invalid parentFolderId format");
    }

    const validFolderTypes = ['music', 'sfx', 'ambience', 'root', 'any'];
    if (folderType !== undefined && (typeof folderType !== 'string' || !validFolderTypes.includes(folderType))) {
      throw new ValidationError(`Invalid folderType`);
    }

    const dbFolder = await folderService.createFolder(name, parentFolderId, folderType);
    if (!dbFolder) {
      throw new Error("Failed to create folder");
    }
    
    const folderDTO = folderToDTO(dbFolder);
    res.status(201).json(folderDTO);
  } catch (error) {
    // Handle specific database errors
    if (error instanceof Error && 'code' in error && error.code === 'ER_NO_REFERENCED_ROW_2') {
      next(new ValidationError("Invalid parentFolderId"));
    } 
    // Handle filesystem errors
    else if (error instanceof Error && 'code' in error) {
      const fsErrorCode = error.code;
      if (fsErrorCode === 'EEXIST') {
        next(new ValidationError("A folder with this name already exists"));
      } else {
        next(error);
      }
    } else {
      next(error);
    }
  }
};

function readFolderId(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new ValidationError("Invalid folder ID");
  return id;
}

export const getFolderUsage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.status(200).json(await folderService.getFolderUsage(readFolderId(req)));
  } catch (error) {
    next(error);
  }
};

export const deleteFolder = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = readFolderId(req);
    const result = await folderService.deleteFolders([id], req.query.contents === "true");
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

export const deleteFolders = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { folderIds } = req.body;
    
    if (!Array.isArray(folderIds) || folderIds.length === 0) {
      throw new ValidationError("folderIds must be a non-empty array");
    }
    
    // Validate that all IDs are numbers
    if (!folderIds.every(id => typeof id === 'number' && Number.isInteger(id))) {
      throw new ValidationError("All folder IDs must be integers");
    }

    const result = await folderService.deleteFolders(folderIds);
    
    res.status(200).json({ 
      success: result.success,
      deletedCount: result.deletedCount,
      errors: result.errors
    });
  } catch (error) {
    next(error);
  }
};

export const updateFolder = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = readFolderId(req);
    const { name, parentId } = req.body ?? {};
    if (name === undefined && parentId === undefined) throw new ValidationError("Provide a name or parentId");
    if (name !== undefined && typeof name !== "string") throw new ValidationError("Invalid folder name");
    if (parentId !== undefined && (!Number.isSafeInteger(parentId) || parentId <= 0)) {
      throw new ValidationError("Invalid parent folder ID");
    }
    const { folder, files, missingDirectory } = await folderService.updateFolder(id, { name, parentId });
    res.status(200).json({
      folder: folderToDTO(folder),
      files: files.map(audioFileToDTO),
      missingDirectory: missingDirectory || undefined,
    } satisfies UpdateFolderResponseDTO);
  } catch (error) {
    next(error);
  }
};

export default {
  getAllFolders,
  getFolderById,
  getSubFolders,
  createFolder,
  getFolderUsage,
  deleteFolder,
  deleteFolders,
  updateFolder
};
