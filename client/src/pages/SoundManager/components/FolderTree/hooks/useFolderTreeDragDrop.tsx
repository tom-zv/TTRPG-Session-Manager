import type { Folder, AudioFileUI } from "../types.js";
import { useDragSource } from "src/hooks/useDragSource.js";
import { audioFiles, dragFile } from "../../../services/audioDrag.js";

export function useFolderTreeDragDrop({ selectedFileIds, selectedItems, targets }: {
  selectedFileIds: number[];
  selectedItems: AudioFileUI[];
  targets: readonly { ancestors: number[]; file: AudioFileUI }[];
}) {
  const { handleDragStart, handleDragEnd } = useDragSource({ type: audioFiles });

  return {
    handleFolderDragStart(event: React.DragEvent, folder: Folder) {
      // Include collapsed descendants, even when no child row is mounted.
      const items = targets.filter(target => target.ancestors.includes(folder.id)).map(target => dragFile(target.file));
      handleDragStart(event, { source: { kind: "library", folderId: folder.id }, items });
    },
    handleFolderDragEnd: handleDragEnd,
    handleFileDragStart(event: React.DragEvent, file: AudioFileUI) {
      const files = selectedFileIds.includes(file.id) ? selectedItems : [file];
      handleDragStart(event, { source: { kind: "library" }, items: files.map(dragFile) }, files.map(f => f.name));
    },
    handleFileDragEnd: handleDragEnd,
  };
}