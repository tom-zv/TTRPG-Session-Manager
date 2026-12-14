import { AudioFileUI, Folder } from "src/pages/SoundManager/components/FolderTree/types.js";

/** Every file of a folder and of its subfolders. */
export const getNestedFiles = (folder: Folder): AudioFileUI[] => [
  ...(folder.files ?? []),
  ...(folder.children ?? []).flatMap(getNestedFiles),
];
