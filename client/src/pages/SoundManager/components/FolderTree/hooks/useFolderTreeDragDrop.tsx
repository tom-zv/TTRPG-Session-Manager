import { useEffect, useState } from "react";
import type { Folder, AudioFileUI } from "../types.js";
import { useDragSource } from "src/hooks/useDragSource.js";
import { audioFiles, dragFile } from "../../../services/audioDrag.js";
import type { DragSubject } from "../utils/folderRules.js";

export function useFolderTreeDragDrop({ selectedFileIds, selectedItems, targets }: {
  selectedFileIds: number[];
  selectedItems: AudioFileUI[];
  targets: readonly { ancestors: number[]; file: AudioFileUI }[];
}) {
  // Only the type is readable while hovering, so the tree keeps what it is dragging itself.
  const [subject, setSubject] = useState<DragSubject | null>(null);
  const { handleDragStart, handleDragEnd } = useDragSource({
    type: audioFiles,
    onDragEnd: () => setSubject(null),
  });
  // A row that moves away mid-drag never reports its own dragend.
  const dragging = subject !== null;
  useEffect(() => {
    if (!dragging) return undefined;
    const clear = () => setSubject(null);
    document.addEventListener("dragend", clear, true);
    document.addEventListener("drop", clear, true);
    return () => {
      document.removeEventListener("dragend", clear, true);
      document.removeEventListener("drop", clear, true);
    };
  }, [dragging]);

  return {
    subject,
    handleFolderDragStart(event: React.DragEvent, folder: Folder) {
      // Include collapsed descendants, even when no child row is mounted.
      const items = targets.filter(target => target.ancestors.includes(folder.id)).map(target => dragFile(target.file));
      handleDragStart(event, { source: { kind: "library", folderId: folder.id }, items });
      setSubject({ folderId: folder.id });
    },
    handleFolderDragEnd: handleDragEnd,
    handleFileDragStart(event: React.DragEvent, file: AudioFileUI) {
      const files = selectedFileIds.includes(file.id) ? selectedItems : [file];
      handleDragStart(event, { source: { kind: "library" }, items: files.map(dragFile) }, files.map(f => f.name));
      setSubject({ fileIds: files.map(f => f.id) });
    },
    handleFileDragEnd: handleDragEnd,
  };
}
