import { useCallback } from "react";
import { Folder, AudioFileUI } from "../types.js";
import { useDragSource } from "../../../../../hooks/useDragSource.js";
import { getNestedFiles } from "../utils/DragUtils.js";

/**
 * Custom hook to manage folder tree drag and drop functionality
 */
export function useFolderTreeDragDrop({
  selectedFileIds,
  selectedItems,
}: {
  selectedFileIds: number[];
  selectedItems: AudioFileUI[];
}) {
  // Drag source for folders
  const folderDragSource = useDragSource<Folder>({
    contentType: "folder",
    mode: "file-transfer",
    getItemId: (folder) => folder.id,
  });

  // Drag source for individual files
  const fileDragSource = useDragSource<AudioFileUI>({
    contentType: "file",
    mode: "file-transfer",
    getItemId: (file) => file.id,
    getItemName: (file) => file.name,
  });

  // Folder drag handler
  const handleFolderDragStart = useCallback(
    (e: React.DragEvent, folder: Folder) => {
      // The payload is a copy: `folder` is the tree's own node, and writing the nested files into
      // it would make the tree show every subfolder's files directly under this folder.
      folderDragSource.handleDragStart(e, [
        { ...folder, children: undefined, files: getNestedFiles(folder) },
      ]);
    },
    [folderDragSource]
  );

  const handleFolderDragEnd = useCallback(
    (e: React.DragEvent) => {
      folderDragSource.handleDragEnd(e);
    },
    [folderDragSource]
  );

  // File drag handler - handles both single files and selections
  const handleFileDragStart = useCallback(
    (e: React.DragEvent, file: AudioFileUI) => {
      // If clicking on a file that's not in the current selection,
      // drag just that file. Otherwise, drag all selected files.
      if (!selectedFileIds.includes(file.id)) {
        fileDragSource.handleDragStart(e, [file]);
      } else {
        fileDragSource.handleDragStart(e, selectedItems);
      }
    },
    [fileDragSource, selectedItems, selectedFileIds]
  );

  const handleFileDragEnd = useCallback(
    (e: React.DragEvent) => {
      fileDragSource.handleDragEnd(e);
    },
    [fileDragSource]
  );

  return {
    handleFolderDragStart,
    handleFolderDragEnd,
    handleFileDragStart,
    handleFileDragEnd
  };
}