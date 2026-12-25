import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { LibraryDeleteResponseDTO } from "shared/DTO/audio/files.js";
import type { UpdateFolderRequestDTO } from "shared/DTO/audio/folders.js";
import { ambienceModule } from "../../services/AudioService/playback.js";
import { refreshCollectionQueries } from "../collections/refreshCollections.js";
import { collectionKeys } from "../collections/useCollectionQueries.js";
import { deleteFolder, updateFolder } from "../folderApi.js";
import { deleteAudioFiles, moveAudioFiles, updateAudioFile } from "./fileApi.js";
import {
  patchLibraryFile,
  patchLibraryFiles,
  patchLibraryFolder,
  refreshSoundLibrary,
  removeLibraryFiles,
  removeLibrarySubtree,
} from "./useSoundLibrary.js";

/** Playlists, ambience and macros list files with their paths and may lose members. */
const refreshCollections = (client: QueryClient) =>
  void refreshCollectionQueries(client, { queryKey: collectionKeys.all });

/** A 200 with `success: false` means the rows are gone but cleanup on disk failed. */
function reportCleanup(client: QueryClient, result: LibraryDeleteResponseDTO) {
  if (result.success) return;
  void refreshSoundLibrary(client);
  throw new Error(result.errors?.join(" ") || "Deleted from the library, but cleanup on disk failed.");
}

export const useUpdateFile = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (vars: {
      id: number;
      name?: string;
      url?: string;
    }) => {
      const { id, ...fileParams } = vars;
      return await updateAudioFile(id, fileParams);
    },
    onSuccess: (file) => {
      patchLibraryFile(queryClient, file);
      refreshCollections(queryClient);
    }
  });
};

/** Nothing changes in the cache until the server answers, so a refusal leaves the tree as it was. */
export const useMoveFiles = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { fileIds: number[]; folderId: number }) => moveAudioFiles(vars),
    onSuccess: ({ files }) => {
      patchLibraryFiles(queryClient, files);
      refreshCollections(queryClient);
    },
  });
};

export const useUpdateFolder = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...change }: { id: number } & UpdateFolderRequestDTO) => updateFolder(id, change),
    onSuccess: ({ folder, files }) => {
      patchLibraryFolder(queryClient, folder);
      patchLibraryFiles(queryClient, files);
      refreshCollections(queryClient);
    },
  });
};

export const useDeleteFiles = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { fileIds: number[] }) => deleteAudioFiles(vars),
    onSuccess: (result, { fileIds }) => {
      removeLibraryFiles(queryClient, fileIds);
      // A layer loops until stopped, and its switch goes away with the file.
      ambienceModule.stopDeletedFiles(fileIds);
      refreshCollections(queryClient);
      reportCleanup(queryClient, result);
    },
  });
};

export const useDeleteFolder = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: number; contents?: boolean }) => deleteFolder(vars.id, vars.contents),
    onSuccess: (result, { id }) => {
      ambienceModule.stopDeletedFiles(removeLibrarySubtree(queryClient, id));
      refreshCollections(queryClient);
      reportCleanup(queryClient, result);
    },
  });
};
