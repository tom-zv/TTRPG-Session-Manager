import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Folder, AudioFileUI } from "../types.js";
import { getAllFolders } from "src/pages/SoundManager/api/folderApi.js";
import { getAllAudioFiles } from "src/pages/SoundManager/api/files/fileApi.js";
import { buildFolderTree } from "../utils/FolderTree.js";
import { useDownloadProgress } from "./useDownloadProgress.js";


// Type definitions
type FolderMap = Record<number, Folder>;
type AudioFileMap = Record<number, AudioFileUI>;

export function useFolderTreeData() {
  // --- State ---
  const [audioFilesById, setAudioFilesById] = useState<AudioFileMap>({});
  const [foldersById, setFoldersById] = useState<FolderMap>({});
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  // Monotonic counters order overlapping loads and preserve file patches that commit while a load is in flight.
  const loadRequestIdRef = useRef(0);
  const fileMutationVersionRef = useRef(0);
  const filePatchesRef = useRef<Map<number, { version: number; file: AudioFileUI }>>(new Map());

  // --- Normalization ---
  function normalizeFolders(folders: Folder[]): FolderMap {
    return Object.fromEntries(
      folders.map((f) => [f.id, f] as [number, Folder])
    );
  }

  function normalizeAudioFiles(files: AudioFileUI[]): AudioFileMap {
    return Object.fromEntries(
      files.map((f) => [f.id, f] as [number, AudioFileUI])
    );
  }

  // TODO: introduce folder/file re-ordering
  //  - make sure to handle 'type' changes 
  // --- File operations ---
  const handleFileCreated = useCallback((file: AudioFileUI) => {
    const version = ++fileMutationVersionRef.current;
    filePatchesRef.current.set(file.id, { version, file });
    setAudioFilesById((prev) => ({ ...prev, [file.id]: file }));
  }, []);

  const handleFileUpdated = useCallback((file: AudioFileUI) => {
    const version = ++fileMutationVersionRef.current;
    filePatchesRef.current.set(file.id, { version, file });
    setAudioFilesById((prev) => ({
      ...prev,
      [file.id]: file,
    }));
  }, []);

  // --- Download progress integration ---
  const {
    folderDownloadProgress,
    initializeDownloadProgress,
    handleFileDownloadError,
    dismissDownloadProgress,
    cleanupFolderDownloads,
  } = useDownloadProgress({ onFileCreated: handleFileCreated });

  // --- Derived data ---
  const folderTree = useMemo(
    () =>
      buildFolderTree(
        Object.values(foldersById),
        Object.values(audioFilesById)
      ),
    [foldersById, audioFilesById]
  );

  const flatFolders = useMemo(() => Object.values(foldersById), [foldersById]);
  const flatAudioFiles = useMemo(
    () => Object.values(audioFilesById),
    [audioFilesById]
  );

  // --- Data loading ---
  const loadData = useCallback(async () => { // TODO: implement lazy loading, allowing targeted reloads
    const requestId = ++loadRequestIdRef.current;
    const versionAtStart = fileMutationVersionRef.current;
    try {
      setLoading(true);
      setError(null);

      // Load audio files and folders in parallel
      const [files, allFolders] = await Promise.all([
        getAllAudioFiles(),
        getAllFolders(),
      ]);

      // Ignore stale responses if a newer load has already started
      if (requestId !== loadRequestIdRef.current) return;

      const nextFiles = normalizeAudioFiles(files);
      // Reapply file patches committed after this load started so a delayed load cannot clobber them
      for (const [fileId, patch] of filePatchesRef.current.entries()) {
        if (patch.version > versionAtStart) {
          nextFiles[fileId] = {
            ...nextFiles[fileId],
            ...patch.file,
          };
        } else {
          filePatchesRef.current.delete(fileId);
        }
      }

      setAudioFilesById(nextFiles);
      setFoldersById(normalizeFolders(allFolders));
    } catch (error) {
      if (requestId !== loadRequestIdRef.current) return;
      console.error("Error loading library data:", error);
      setError("Failed to load audio library. Please try again later.");
    } finally {
      if (requestId === loadRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  // Initial data loading
  useEffect(() => {
    void Promise.resolve().then(() => loadData());
  }, [loadData]);

  // --- Folder operations ---
  const handleFolderCreated = useCallback((newFolder: Folder) => {
    setFoldersById((prev) => ({
      ...prev,
      [newFolder.id]: newFolder,
    }));
  }, []);

  const handleFolderDeleted = useCallback(
    (folderId: number) => {
      // First identify all folder IDs that need to be deleted (the folder itself and all its descendants)
      const folderIdsToDelete = new Set<number>([folderId]);

      // Find all descendant folders recursively
      const findDescendants = (parentId: number) => {
        Object.values(foldersById).forEach((folder) => {
          if (folder.parentId === parentId) {
            folderIdsToDelete.add(folder.id);
            findDescendants(folder.id);
          }
        });
      };

      findDescendants(folderId);
      const idsToDelete = Array.from(folderIdsToDelete);

      // Delete the folders
      setFoldersById((prev) => {
        const next = { ...prev };
        idsToDelete.forEach((id) => delete next[id]);
        return next;
      });

      // Delete all files in these folders
      setAudioFilesById((prev) => {
        const next = { ...prev };
        Object.values(next).forEach((file) => {
          if (folderIdsToDelete.has(file.folderId)) {
            delete next[file.id];
          }
        });
        return next;
      });

      // Clean up download progress for deleted folders
      cleanupFolderDownloads(idsToDelete);
    },
    [foldersById, cleanupFolderDownloads]
  );

  // --- Hook API ---
  return {
    // Data
    flatAudioFiles,
    flatFolders,
    folderTree,
    folderDownloadProgress,
    loading,
    error,


    // Operations
    reload: loadData,
    handleFolderCreated,
    handleFolderDeleted,
    handleFileCreated,
    handleFileUpdated,


    // Download management
    initializeDownloadProgress,
    handleFileDownloadError,
    dismissDownloadProgress,
  };
}
