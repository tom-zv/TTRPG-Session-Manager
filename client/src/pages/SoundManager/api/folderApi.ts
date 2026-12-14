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

export default {
  getAllFolders,
  createFolder,
};
