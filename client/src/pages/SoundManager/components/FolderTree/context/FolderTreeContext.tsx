import React, { createContext, useCallback, useContext, useMemo, useRef, useState, ReactNode } from "react";
import { Folder, AudioFileUI } from "../types.js";
import { useFolderTreeData } from "../hooks/useFolderTreeData.js";
import { useSelection } from "src/hooks/useSelection.js";
import { libraryRows, type LibraryRow } from "../utils/libraryRows.js";
import { useFolderTreeDragDrop } from "../hooks/useFolderTreeDragDrop.js";
import { NestedProgressMap } from "../hooks/useDownloadProgress.js";
import { folderDownloadMarkers, type FolderDownloadMarker } from "../utils/downloadMarkers.js";
import type { AudioUrlDownloadData } from "../../../api/files/fileApi.js";
import { getFolderUsage } from "../../../api/folderApi.js";
import { useMoveFiles, useUpdateFolder } from "../../../api/files/useFileMutations.js";
import type { AudioDrag } from "../../../services/audioDrag.js";
import { canDropOnFolder, type DragSubject } from "../utils/folderRules.js";
import type { ScanResult } from "shared/DTO/audio/files.js";
import type { FolderUsageDTO } from "shared/DTO/audio/folders.js";

type AskAboutMissing = (missing: NonNullable<ScanResult["missing"]>, remove: () => void) => void;

/** The one dialog the tree has open, if any. Mounted once by the tree, not by each row. */
type FolderTreeDialog = { id: number } & (
  | { kind: "createFolder"; folder: Folder; onCreated?: (folder: Folder) => void }
  | { kind: "createFile"; folder: Folder }
  | { kind: "editFile"; file: AudioFileUI }
  | { kind: "renameFolder"; folder: Folder }
  | { kind: "missingFiles"; missing: NonNullable<ScanResult["missing"]>; remove: () => void }
  | { kind: "deleteFiles"; files: AudioFileUI[] }
  | { kind: "deleteFolder"; folder: Folder; usage: FolderUsageDTO }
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
  /** Whether the drag that started in this tree could do anything on `folder`. Drives hover feedback. */
  canDropOn: (folder: Folder) => boolean;
  /** Moves the dropped files, or the dropped folder, into `folder`. Refusals become the notice. */
  dropOnFolder: (folder: Folder, drag: AudioDrag) => Promise<void>;

  // Folder management
  handleFolderCreated: (folder: Folder) => void;

  // File management
  handleFileUpdated: (file: AudioFileUI) => void;
  /** Starts the downloads and tracks them. Resolves to the reason one could not start, or null. */
  startDownloads: (requests: AudioUrlDownloadData[]) => Promise<string | null>;
  dismissDownloadProgress: (jobId: string, folderId: number) => void;
  /** Re-post a failed job's request. Resolves to the reason it could not start, or null. */
  retryDownload: (jobId: string, folderId: number) => Promise<string | null>;
  /** Download one failed playlist item again, by itself. */
  retryDownloadItem: (jobId: string, folderId: number, errorIndex: number) => Promise<string | null>;
  /** Drops the download progress and failures of these folders (they were deleted). */
  cleanupFolderDownloads: (folderIds: number[]) => void;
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
  openRenameFolder: (folder: Folder) => void;
  /** Asks how much a folder holds, then opens the confirmation. A failed read becomes the notice. */
  requestDeleteFolder: (folder: Folder) => Promise<void>;
  /** A slow scan must not replace a newer question or file editor. */
  reserveScanDialog: () => AskAboutMissing;
  /** Confirms deleting these files, or the selection when none are given. */
  requestDeleteFiles: (files?: AudioFileUI[]) => void;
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
    handleFileUpdated,
    startDownloads,
    dismissDownloadProgress,
    retryDownload,
    retryDownloadItem,
    cleanupFolderDownloads
  } = useFolderTreeData();
  const downloadMarkers = useMemo(
    () => folderDownloadMarkers(folderDownloadProgress, foldersById),
    [folderDownloadProgress, foldersById]
  );


  const [notice, setNotice] = useState<FolderTreeNotice | null>(null);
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

  const drag = useFolderTreeDragDrop({
    selectedFileIds,
    selectedItems: selectedFiles,
    targets: library.targets,
  });
  const dragSubject = drag.subject;
  const canDropOn = useCallback(
    (folder: Folder) => dragSubject !== null && canDropOnFolder(dragSubject, folder, foldersById, filesById),
    [dragSubject, foldersById, filesById],
  );

  const moveFiles = useMoveFiles();
  const updateFolder = useUpdateFolder();
  const showNotice = useCallback(
    (text: string, isError = false) => setNotice({ text, isError }),
    []
  );
  const dropOnFolder = useCallback(async (folder: Folder, payload: AudioDrag) => {
    if (payload.source.kind !== "library") return;
    // The drop recheck reads the payload and the current library, not the hover state.
    const subject: DragSubject = payload.source.folderId !== undefined
      ? { folderId: payload.source.folderId }
      : { fileIds: payload.items.map(item => item.id) };
    if (!canDropOnFolder(subject, folder, foldersById, filesById)) return;
    try {
      if ("folderId" in subject) {
        const answer = await updateFolder.mutateAsync({ id: subject.folderId, parentId: folder.id });
        setExpansion(previous => new Map(previous).set(folder.id, true));
        if (answer.missingDirectory) showNotice(`Moved “${answer.folder.name}”, but its directory was missing on disk.`);
      } else {
        const fileIds = subject.fileIds.filter(id => filesById.get(id)?.folderId !== folder.id);
        await moveFiles.mutateAsync({ fileIds, folderId: folder.id });
        setExpansion(previous => new Map(previous).set(folder.id, true));
      }
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Could not move.", true);
    }
  }, [foldersById, filesById, updateFolder, moveFiles, showNotice]);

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
  const openRenameFolder = useCallback(
    (folder: Folder) => setDialog({ id: ++nextDialogId.current, kind: "renameFolder", folder }),
    []
  );
  const reserveScanDialog = useCallback((): AskAboutMissing => {
    const id = ++nextDialogId.current;
    return (missing, remove) => {
      if (id === nextDialogId.current) setDialog({ id, kind: "missingFiles", missing, remove });
    };
  }, []);
  const requestDeleteFolder = useCallback(async (folder: Folder) => {
    // Reserve the sequence number first: any dialog opened or dismissed meanwhile supersedes this one.
    const id = ++nextDialogId.current;
    try {
      const usage = await getFolderUsage(folder.id);
      if (id !== nextDialogId.current) return;
      setDialog({ id, kind: "deleteFolder", folder, usage });
    } catch (error) {
      if (id !== nextDialogId.current) return;
      showNotice(error instanceof Error ? error.message : "Could not read the folder.", true);
    }
  }, [showNotice]);
  const requestDeleteFiles = useCallback((files: AudioFileUI[] = selectedFiles) => {
    if (files.length) setDialog({ id: ++nextDialogId.current, kind: "deleteFiles", files });
  }, [selectedFiles]);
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
    handleFolderDragStart: drag.handleFolderDragStart,
    handleFolderDragEnd: drag.handleFolderDragEnd,
    handleFileDragStart: drag.handleFileDragStart,
    handleFileDragEnd: drag.handleFileDragEnd,
    canDropOn,
    dropOnFolder,
    handleFolderCreated,
    handleFileUpdated,
    startDownloads,
    dismissDownloadProgress,
    retryDownload,
    retryDownloadItem,
    cleanupFolderDownloads,
    downloadMarkers,
    notice,
    showNotice,
    clearNotice,
    dialog,
    openCreateFolder,
    openCreateFile,
    openEditFile,
    openRenameFolder,
    requestDeleteFolder,
    reserveScanDialog,
    requestDeleteFiles,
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