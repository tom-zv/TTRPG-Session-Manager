import { useQuery } from "@tanstack/react-query";
import { getAllFolders } from "../folderApi.js";
import { getAllAudioFiles } from "./fileApi.js";

export const soundLibraryKeys = {
  all: ["soundLibrary"] as const,
  files: () => [...soundLibraryKeys.all, "files"] as const,
  folders: () => [...soundLibraryKeys.all, "folders"] as const,
};

/**
 * Every audio file and folder, for the pickers. Always refetched when a picker opens, because the
 * Library's own edits do not touch these keys.
 */
export function useSoundLibrary({ enabled = true } = {}) {
  const files = useQuery({ queryKey: soundLibraryKeys.files(), queryFn: getAllAudioFiles, enabled, staleTime: 0 });
  const folders = useQuery({ queryKey: soundLibraryKeys.folders(), queryFn: getAllFolders, enabled, staleTime: 0 });
  return {
    files: files.data,
    folders: folders.data,
    loading: files.isLoading || folders.isLoading,
    error: files.error ?? folders.error,
  };
}
