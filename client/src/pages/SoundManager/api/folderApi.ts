import type { LibraryDeleteResponseDTO } from "shared/DTO/audio/files.js";
import type { FolderUsageDTO, UpdateFolderRequestDTO, UpdateFolderResponseDTO } from "shared/DTO/audio/folders.js";
import { Folder } from 'src/pages/SoundManager/components/FolderTree/types.js';
import { requestJson } from 'src/api/request.js';

const API_URL = '/api/audio';

export function getAllFolders(): Promise<Folder[]> {
  return requestJson<Folder[]>(`${API_URL}/folders`, "Failed to load folders");
}

export function createFolder(name: string, parentFolderId: number, folderType: string): Promise<Folder> {
  return requestJson<Folder>(`${API_URL}/folders`, "Failed to create folder", {
    method: 'POST',
    body: JSON.stringify({ name, parentFolderId, folderType }),
  });
}

export function updateFolder(id: number, change: UpdateFolderRequestDTO): Promise<UpdateFolderResponseDTO> {
  return requestJson(`${API_URL}/folders/${id}`, "Failed to update folder", {
    method: "PATCH",
    body: JSON.stringify(change),
  });
}

export function getFolderUsage(id: number): Promise<FolderUsageDTO> {
  return requestJson(`${API_URL}/folders/${id}/usage`, "Failed to read folder usage");
}

export function deleteFolder(id: number, contents = false): Promise<LibraryDeleteResponseDTO> {
  const query = contents ? "?contents=true" : "";
  return requestJson(`${API_URL}/folders/${id}${query}`, "Failed to delete folder", { method: "DELETE" });
}

export default {
  updateFolder,
  getFolderUsage,
  deleteFolder,
  getAllFolders,
  createFolder,
};
