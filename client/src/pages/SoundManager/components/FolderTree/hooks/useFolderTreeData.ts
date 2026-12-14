import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { patchLibraryFile, patchLibraryFolder, refreshSoundLibrary, useSoundLibrary } from "../../../api/files/useSoundLibrary.js";
import type { AudioFileUI, Folder } from "../types.js";
import { buildFolderTree } from "../utils/FolderTree.js";
import { useDownloadProgress } from "./useDownloadProgress.js";

const noFiles: AudioFileUI[] = [];
const noFolders: Folder[] = [];

export function useFolderTreeData() {
  const client = useQueryClient();
  const { files = noFiles, folders = noFolders, loading, error } = useSoundLibrary();
  const reload = useCallback(() => refreshSoundLibrary(client), [client]);
  const handleFolderCreated = useCallback((folder: Folder) => patchLibraryFolder(client, folder), [client]);
  const handleFileUpdated = useCallback((file: AudioFileUI) => patchLibraryFile(client, file), [client]);
  const downloads = useDownloadProgress({ onFileCreated: handleFileUpdated });
  const folderTree = useMemo(() => buildFolderTree(folders, files), [folders, files]);

  return {
    flatAudioFiles: files,
    flatFolders: folders,
    folderTree,
    loading,
    error: error?.message ?? null,
    reload,
    handleFolderCreated,
    handleFileCreated: handleFileUpdated,
    handleFileUpdated,
    ...downloads,
  };
}
