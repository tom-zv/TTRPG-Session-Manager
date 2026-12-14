import { Folder } from "src/pages/SoundManager/components/FolderTree/types.js";
import { AudioFileUI } from "src/pages/SoundManager/components/FolderTree/types.js";

export const buildFolderTree = (flatFolders: Folder[], audioFiles: AudioFileUI[]): Folder[] => {
  const folderMap = new Map<number, Folder>();

  // Initialize folders with empty children and files arrays
  flatFolders.forEach((folder) => {
    folderMap.set(folder.id, { ...folder, children: [], files: [] });
  });

  // One pass over the files, not one per folder.
  audioFiles.forEach((file) => {
    folderMap.get(file.folderId)?.files?.push(file);
  });

  const rootFolders: Folder[] = [];

  flatFolders.forEach((folder) => {
    const mappedFolder = folderMap.get(folder.id)!;

    if (folder.parentId === null) {
      rootFolders.push(mappedFolder);
    } else {
      const parent = folderMap.get(folder.parentId);
      if (parent) {
        parent.children?.push(mappedFolder);
      }
    }
  });

  return rootFolders;
};


