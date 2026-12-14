import React, { createContext, useCallback, useContext, useMemo, useRef, useState, ReactNode } from "react";
import { Folder, AudioFileUI } from "../types.js";
import { useFolderTreeData } from "../hooks/useFolderTreeData.js";
import { useSelection } from "src/hooks/useSelection.js";
import { libraryRows, type LibraryRow } from "../utils/libraryRows.js";
import { useFolderTreeDragDrop } from "../hooks/useFolderTreeDragDrop.js";
import { NestedProgressMap } from "../hooks/useDownloadProgress.js";
import { folderDownloadMarkers, type FolderDownloadMarker } from "../utils/downloadMarkers.js";
import type { AudioUrlDownloadData } from "../../../api/files/fileApi.js";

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
  foldersById: ReadonlyMap<number, Folder>;
  rows: LibraryRow[];
  search: string;
  setSearch: (query: string) => void;
  setExpanded: (id: number, open: boolean) => void;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;

  // Selection state and handlers
  selectedFileIds: number[];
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
  initializeDownloadProgress: (jobId: string, folderId: number, request?: AudioUrlDownloadData) => void;
  /** Starts the downloads and tracks them. Resolves to the reason one could not start, or null. */
  startDownloads: (requests: AudioUrlDownloadData[]) => Promise<string | null>;
  handleFileDownloadError: ( jobId: string, folderId: number, error: string) => void;
  dismissDownloadProgress: (jobId: string, folderId: number) => void;
  /** Re-post a failed job's request. Resolves to the reason it could not start, or null. */
  retryDownload: (jobId: string, folderId: number) => Promise<string | null>;
  /** Download one failed playlist item again, by itself. */
  retryDownloadItem: (jobId: string, folderId: number, errorIndex: number) => Promise<string | null>;
  folderDownloadProgress: NestedProgressMap;
  /** Folders that have a running or failed download, or a folder below them that does. */
  downloadMarkers: ReadonlyMap<number, FolderDownloadMarker>;

  /** A short message for the GM, shown above the tree: for example a scan result. */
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

const FolderTreeContext = createContext<FolderTreeContextValue | undefined>(undefined);

export const FolderTreeProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const {
    flatAudioFiles,
    flatFolders,
    library,
    foldersById,
    folderDownloadProgress,
    loading,
    error,
    reload,
    handleFolderCreated,
    handleFileCreated,
    handleFileUpdated,
    initializeDownloadProgress,
    startDownloads,
    handleFileDownloadError,
    dismissDownloadProgress,
    retryDownload,
    retryDownloadItem
  } = useFolderTreeData();
  const downloadMarkers = useMemo(
    () => folderDownloadMarkers(folderDownloadProgress, foldersById),
    [folderDownloadProgress, foldersById]
  );


  const [notice, setNotice] = useState<FolderTreeNotice | null>(null);
  const showNotice = useCallback(
    (text: string, isError = false) => setNotice({ text, isError }),
    []
  );
  const clearNotice = useCallback(() => setNotice(null), []);

  const [search, setSearch] = useState("");
  // Top-level folders start open, including roots first seen on a later scan.
  const [expansion, setExpansion] = useState(new Map<number, boolean>());
  const setExpanded = useCallback((id: number, open: boolean) => {
    setExpansion(previous => new Map(previous).set(id, open));
  }, []);
  const rows = useMemo(() => libraryRows(library, expansion, search), [library, expansion, search]);

  const selection = useSelection<number>({ getItemId: id => id });
  const filesById = useMemo(() => new Map(flatAudioFiles.map(file => [file.id, file])), [flatAudioFiles]);
  const selectedFiles = selection.selectedItems.flatMap(id => filesById.get(id) ?? []);
  const selectedFileIds = selectedFiles.map(file => file.id);
  const handleFileSelect = (file: AudioFileUI, multi = false, shift = false) => {
    const range = shift ? rows.flatMap(row =>
      row.kind === "file" && (search.trim() || row.target.file.folderId === file.folderId)
        ? [row.target.id] : []
    ) : [];
    selection.handleSelect(file.id, range, multi, shift);
  };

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

  // Combine all values for the context
  const contextValue: FolderTreeContextValue = {
    flatAudioFiles,
    flatFolders,
    foldersById,
    rows,
    search,
    setSearch,
    setExpanded,
    folderDownloadProgress,
    loading,
    error,
    reload,
    selectedFileIds,
    handleFileSelect,
    fileSelection: { selectedItems: selectedFiles, clearSelection: selection.clearSelection },
    handleFolderDragStart: (event, folder) => {
      const files = library.targets.filter(target => target.ancestors.includes(folder.id)).map(target => target.file);
      handleFolderDragStart(event, { ...folder, files });
    },
    handleFolderDragEnd,
    handleFileDragStart,
    handleFileDragEnd,
    handleFolderCreated,
    handleFileCreated,
    handleFileUpdated,
    initializeDownloadProgress,
    startDownloads,
    handleFileDownloadError,
    dismissDownloadProgress,
    retryDownload,
    retryDownloadItem,
    downloadMarkers,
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