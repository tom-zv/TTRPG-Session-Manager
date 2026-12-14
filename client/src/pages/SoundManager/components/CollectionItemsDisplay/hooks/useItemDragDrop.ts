import type { CollectionType } from "shared/audio/types.js";
import { audioFiles, audioMacros, dragFile, droppedItems, type AudioDrag } from "../../../services/audioDrag.js";
import { useDragSource } from "src/hooks/useDragSource.js";
import { useDropTarget } from "src/hooks/useDropTarget.js";
import { useDropTargetContext } from "src/hooks/useDropTargetContext.js";
import { blockMove } from "shared/domain/audio/blockMove.js";
import { isAudioFile, type AudioItem, type AudioItemActions } from "../types.js";
import { DragDropProps } from "src/types/dragDropProps.js";

interface UseItemDragDropProps extends DragDropProps<AudioDrag> {
  collectionId?: number;
  items: AudioItem[];
  selectedItemIds: number[];
  collectionType?: CollectionType;
  containerRef?: React.RefObject<HTMLElement | null>;
  addItems?: AudioItemActions["addItems"];
  updateItemPosition?: AudioItemActions["updateItemPosition"];
}

export function useItemDragDrop({
  collectionId,
  collectionType,
  items,
  selectedItemIds,
  isDragSource = false,
  isReorderable = false,
  isDropTarget = false,
  dropZoneId = null,
  acceptedDropTypes = [],
  containerRef,
  addItems,
  updateItemPosition,
  calculateDropTarget,
}: UseItemDragDropProps) {
  const macroList = collectionId === -1 && collectionType === "macro";
  const drag = useDragSource({ type: macroList ? audioMacros : audioFiles });

  function handleDragStart(event: React.DragEvent, item: AudioItem) {
    const rows = selectedItemIds.includes(item.id)
      ? items.filter(row => selectedItemIds.includes(row.id))
      : [item];
    const names = rows.map(row => row.name);
    if (macroList) {
      drag.handleDragStart(event, {
        source: { kind: "library" },
        items: rows.map(({ id, name }) => ({ kind: "macro", id, name })),
      }, names);
    } else if (collectionType && collectionId && collectionId > 0) {
      drag.handleDragStart(event, {
        source: { kind: "collection", type: collectionType, id: collectionId, reorder: isReorderable },
        items: rows.filter(isAudioFile).map(dragFile),
      }, names);
    }
  }

  function handleDrop(payload: AudioDrag, index?: number) {
    const { source, items: dragged } = payload;
    if (!dragged.length) return;
    if (source.kind !== "collection" || !source.reorder ||
        source.type !== collectionType || source.id !== collectionId) {
      addItems?.(droppedItems(payload), index);
      return;
    }
    if (!isReorderable || !updateItemPosition || index === undefined) return;
    const fileIds = dragged.map(item => item.id);
    const selected = new Set(fileIds);
    const beforeFileId = items.slice(index).find(item => !selected.has(item.id))?.id ?? null;
    const move = { fileIds, beforeFileId };
    const ordered = blockMove(items, move);
    if (ordered?.every((item, i) => item === items[i])) return;
    updateItemPosition(move);
  }

  const target = useDropTarget({
    acceptedTypes: acceptedDropTypes,
    onDrop: handleDrop,
    calculateDropIndex: calculateDropTarget
      ? event => calculateDropTarget(event, containerRef?.current ?? null)
      : undefined,
  });
  useDropTargetContext(isDropTarget ? dropZoneId : null, target.dropAreaProps, target.isDraggingOver);

  return {
    targetIndex: target.dropIndex,
    isInsertionPoint: (index: number) => target.dropIndex === index,
    dropAreaProps: isDropTarget ? target.dropAreaProps : {},
    dragItemProps: (item: AudioItem) => {
      // Virtual playlists are collections, never files with the same numeric id.
      const draggable = isDragSource && !item.isCreateButton && (macroList || isAudioFile(item));
      return {
        className: selectedItemIds.includes(item.id) ? "selected" : "",
        draggable,
        onDragStart: draggable ? (event: React.DragEvent) => handleDragStart(event, item) : undefined,
        onDragEnd: draggable ? drag.handleDragEnd : undefined,
      };
    },
  };
}
