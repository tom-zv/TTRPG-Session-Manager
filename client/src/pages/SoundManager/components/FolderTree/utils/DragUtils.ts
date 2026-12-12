import { AudioFileUI, Folder } from "src/pages/SoundManager/components/FolderTree/types.js";

// Helper function to get all files from a folder, including from subfolders
export const getNestedFiles = (
  folder: Folder,
  allFolders: Folder[]
): AudioFileUI[] => {
  const result: AudioFileUI[] = [];

  result.push(...(folder.files || []));

  // Get files from subfolders recursively
  if (folder.children && folder.children.length > 0) {
    folder.children.forEach((child) => {
      const childFiles = getNestedFiles(child, allFolders);
      result.push(...childFiles);
    });
  }

  return result;
};
