import React, { createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode } from "react";
import { Folder, AudioFileUI } from "../types.js";
import { useFolderTreeData } from "../hooks/useFolderTreeData.js";
import { useFolderTreeSelection } from "../hooks/useFolderTreeSelection.js";
import { useFolderTreeDragDrop } from "../hooks/useFolderTreeDragDrop.js";
import { NestedProgressMap } from "../hooks/useDownloadProgress.js";

/** The one dialog the tree has open, if any. Mounted once by the tree, not by each row. */
type FolderTreeDialog = { id: number } & (
  | { kind: "createFolder"; folder: Folder; onCreated?: (folder: Folder) => void }
  | { kind: "createFile"; folder: Folder }
  | { kind: "editFile"; file: AudioFileUI }
);

export interface FolderTreeNotice {
  text: string;
  isError: boolean;
}

interface FolderTreeContextValue {
  // Data and loading state
  flatAudioFiles: AudioFileUI[];
  flatFolders: Folder[];
  folderTree: Folder[];
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;

  // Selection state and handlers
  selectedFolderIds: number[];
  selectedFileIds: number[];
  handleFolderSelect: (
    folder: Folder,
    isMultiSelect?: boolean,
    isShiftSelect?: boolean
  ) => void;
  handleFileSelect: (
    file: AudioFileUI,
    isMultiSelect?: boolean,
    isShiftSelect?: boolean
  ) => void;
  fileSelection: {
    selectedItems: AudioFileUI[];
    clearSelection: () => void;
  };

  // Drag and drop handlers
  handleFolderDragStart: (e: React.DragEvent, folder: Folder) => void;
  handleFolderDragEnd: (e: React.DragEvent) => void;
  handleFileDragStart: (e: React.DragEvent, file: AudioFileUI) => void;
  handleFileDragEnd: (e: React.DragEvent) => void;

  // Folder management
  handleFolderCreated: (folder: Folder) => void;

  // File management
  handleFileCreated: (file: AudioFileUI) => void;
  handleFileUpdated: (file: AudioFileUI) => void;
  initializeDownloadProgress: (jobId: string, folderId: number) => void;
  handleFileDownloadError: ( jobId: string, folderId: number, error: string) => void;
  dismissDownloadProgress: (jobId: string, folderId: number) => void;
  folderDownloadProgress: NestedProgressMap;

  /** A short message for the GM, shown above the tree: a scan's result, a refused selection. */
  notice: FolderTreeNotice | null;
  showNotice: (text: string, isError?: boolean) => void;
  clearNotice: () => void;

  // Dialogs
  dialog: FolderTreeDialog | null;
  openCreateFolder: (folder: Folder, onCreated?: (folder: Folder) => void) => void;
  openCreateFile: (folder: Folder) => void;
  openEditFile: (file: AudioFileUI) => void;
  /** Closes the dialog with this id; a late call from a dialog that was already dismissed does nothing. */
  closeDialog: (id: number) => void;
}

type RawAudioFileUpdate = Partial<AudioFileUI> & {
  audio_type?: AudioFileUI["audioType"];
  folder_id?: number;
  rel_path?: string | null;
  added_at?: string | null;
};

const normalizeAudioFileUpdate = (
  file: AudioFileUI,
  existing?: AudioFileUI
): AudioFileUI => {
  const raw = file as RawAudioFileUpdate;
  const hasPath = "path" in raw || "rel_path" in raw;
  const rawPath = raw.path !== undefined ? raw.path : raw.rel_path;
  const hasUrl = "url" in raw;
  const hasDuration = "duration" in raw;
  const hasAddedAt = "addedAt" in raw || "added_at" in raw;
  const rawAddedAt = raw.addedAt !== undefined ? raw.addedAt : raw.added_at;

  return {
    ...existing,
    id: typeof raw.id === "number" ? raw.id : existing?.id ?? file.id,
    name: typeof raw.name === "string" ? raw.name : existing?.name ?? file.name,
    audioType: raw.audioType ?? raw.audio_type ?? existing?.audioType ?? "any",
    folderId:
      typeof raw.folderId === "number"
        ? raw.folderId
        : typeof raw.folder_id === "number"
          ? raw.folder_id
          : existing?.folderId ?? 0,
    path: hasPath ? (rawPath ?? undefined) : existing?.path,
    url: hasUrl ? (raw.url ?? undefined) : existing?.url,
    duration: hasDuration ? (raw.duration ?? undefined) : existing?.duration,
    addedAt: hasAddedAt ? (rawAddedAt ?? undefined) : existing?.addedAt,
  };
};

const FolderTreeContext = createContext<FolderTreeContextValue | undefined>(undefined);

export const FolderTreeProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const {
    flatAudioFiles,
    flatFolders,
    folderTree,
    folderDownloadProgress,
    loading,
    error,
    reload,
    handleFolderCreated,
    handleFileCreated,
    handleFileUpdated,
    initializeDownloadProgress,
    handleFileDownloadError,
    dismissDownloadProgress
  } = useFolderTreeData();


  const [notice, setNotice] = useState<FolderTreeNotice | null>(null);
  const showNotice = useCallback(
    (text: string, isError = false) => setNotice({ text, isError }),
    []
  );
  const clearNotice = useCallback(() => setNotice(null), []);

  const {
    selectedFolderIds,
    selectedFileIds,
    handleFolderSelect,
    handleFileSelect,
    fileSelection,
    selectedFiles
  } = useFolderTreeSelection({
    flatAudioFiles,
    flatFolders,
    onRefused: showNotice
  });

  const {
    handleFolderDragStart,
    handleFolderDragEnd,
    handleFileDragStart,
    handleFileDragEnd
  } = useFolderTreeDragDrop({
    selectedFileIds,
    selectedItems: selectedFiles
  });

  const [dialog, setDialog] = useState<FolderTreeDialog | null>(null);
  const nextDialogId = useRef(0);
  const openCreateFolder = useCallback(
    (folder: Folder, onCreated?: (created: Folder) => void) =>
      setDialog({ id: ++nextDialogId.current, kind: "createFolder", folder, onCreated }),
    []
  );
  const openCreateFile = useCallback(
    (folder: Folder) => setDialog({ id: ++nextDialogId.current, kind: "createFile", folder }),
    []
  );
  const openEditFile = useCallback(
    (file: AudioFileUI) => setDialog({ id: ++nextDialogId.current, kind: "editFile", file }),
    []
  );
  // A request that finishes after its dialog was dismissed must not close the dialog now open.
  const closeDialog = useCallback(
    (id: number) => setDialog((current) => (current?.id === id ? null : current)),
    []
  );

  const flatAudioFilesRef = useRef(flatAudioFiles);
  useEffect(() => {
    flatAudioFilesRef.current = flatAudioFiles;
  }, [flatAudioFiles]);

  const handleNormalizedFileUpdated = useCallback(
    (file: AudioFileUI) => {
      const existing = flatAudioFilesRef.current.find((entry) => entry.id === file.id);
      handleFileUpdated(normalizeAudioFileUpdate(file, existing));
    },
    [handleFileUpdated]
  );

  // Combine all values for the context
  const contextValue: FolderTreeContextValue = {
    flatAudioFiles,
    flatFolders,
    folderTree,
    folderDownloadProgress,
    loading,
    error,
    reload,
    selectedFolderIds,
    selectedFileIds,
    handleFolderSelect,
    handleFileSelect,
    fileSelection,
    handleFolderDragStart,
    handleFolderDragEnd,
    handleFileDragStart,
    handleFileDragEnd,
    handleFolderCreated,
    handleFileCreated,
    handleFileUpdated: handleNormalizedFileUpdated,
    initializeDownloadProgress,
    handleFileDownloadError,
    dismissDownloadProgress,
    notice,
    showNotice,
    clearNotice,
    dialog,
    openCreateFolder,
    openCreateFile,
    openEditFile,
    closeDialog
  };

  return (
    <FolderTreeContext.Provider value={contextValue}>
      {children}
    </FolderTreeContext.Provider>
  );
};

export const useOptionalFolderTree = (): FolderTreeContextValue | undefined =>
  useContext(FolderTreeContext);

// Custom hook for consuming the context
export const useFolderTree = (): FolderTreeContextValue => {
  const context = useContext(FolderTreeContext);
  if (context === undefined) {
    throw new Error("useFolderTree must be used within a FolderTreeProvider");
  }
  return context;
};