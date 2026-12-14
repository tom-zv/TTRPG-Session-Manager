import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { patchLibraryFile, patchLibraryFolder, refreshSoundLibrary, useSoundLibrary } from "../../../api/files/useSoundLibrary.js";
import type { AudioFileUI, Folder } from "../types.js";
import { buildSoundLibrary } from "src/components/Picker/soundTree.js";
import { useDownloadProgress } from "./useDownloadProgress.js";

const noFiles: AudioFileUI[] = [];
const noFolders: Folder[] = [];

export function useFolderTreeData() {
  const client = useQueryClient();
  const { files = noFiles, folders = noFolders, loading, error } = useSoundLibrary();
  const reload = useCallback(() => refreshSoundLibrary(client), [client]);
  const handleFolderCreated = useCallback((folder: Folder) => patchLibraryFolder(client, folder), [client]);
  const handleFileUpdated = useCallback((file: AudioFileUI) => patchLibraryFile(client, file), [client]);
  const downloads = useDownloadProgress({ onFileCreated: handleFileUpdated, onLibraryStale: reload });
  const library = useMemo(() => buildSoundLibrary(folders, files, { includeAllFolders: true }), [folders, files]);
  const foldersById = useMemo(() => new Map(folders.map(folder => [folder.id, folder])), [folders]);

  return {
    flatAudioFiles: files,
    flatFolders: folders,
    library,
    foldersById,
    loading,
    error: error?.message ?? null,
    reload,
    handleFolderCreated,
    handleFileCreated: handleFileUpdated,
    handleFileUpdated,
    ...downloads,
  };
}
