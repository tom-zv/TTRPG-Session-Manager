// src/pages/SoundManager/components/CollectionItemsDisplay/hooks/useItemDragDrop.ts
import { useRef, useState, useCallback, useEffect } from "react";
import { useDragSource } from "src/hooks/useDragSource.js";
import { useDropTarget } from "src/hooks/useDropTarget.js";
import { useDropTargetContext } from "src/hooks/useDropTargetContext.js";
import { blockMove } from "shared/domain/audio/blockMove.js";
import { AudioItem, AudioItemActions } from "../types.js";
import { DropContext } from 'src/utils/dragDropUtils.js';
import { DragDropProps } from "src/types/dragDropProps.js";

interface UseItemDragDropProps extends DragDropProps {
  collectionId?: number;
  items: AudioItem[];
  selectedItemIds: number[];
  contentType: string;
  containerRef?: React.RefObject<HTMLElement | null>;
  addItems?: (items: AudioItem[], position?: number, isMacro?: boolean) => void;
  updateItemPosition?: AudioItemActions["updateItemPosition"];
}

export function useItemDragDrop({
  collectionId,
  items,
  selectedItemIds = [],
  contentType,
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
  
  const [targetIndex, setTargetIndex] = useState<number | undefined>(undefined);
  const internalRef = useRef<HTMLDivElement | null>(null);
  const effectiveRef = containerRef || internalRef;


  const {
    registerDropHandler,
    unregisterDropHandler,
    setDropZoneActiveStatus,
    acceptedTypes,
  } = useDropTargetContext();

  const calculateDropIndex = useCallback((e: React.DragEvent) => {
    if (!calculateDropTarget) return undefined;
    const index = calculateDropTarget(e, effectiveRef.current);
    if (index !== undefined) setTargetIndex(index);
    return index;
  }, [calculateDropTarget, effectiveRef]);

  // The insertion marker belongs to the drag in progress. A drag that started elsewhere (the
  // library) never reaches this list's own drag-end handler, so every drag's end clears it:
  // a cancelled drag, a rejected drop or a drop on another target.
  useEffect(() => {
    if (targetIndex === undefined) return;
    const clear = () => setTargetIndex(undefined);
    document.addEventListener("dragend", clear, true);
    document.addEventListener("drop", clear, true);
    return () => {
      document.removeEventListener("dragend", clear, true);
      document.removeEventListener("drop", clear, true);
    };
  }, [targetIndex]);

  const dragSourceResult = useDragSource<AudioItem>({
    contentType: contentType,
    mode: isReorderable ? "reorder" : "file-transfer",
    getItemId: (item) => item.id,
    getItemName: (item) => item.name,
    onDragStart: () => {
      if (isDragSource && dropZoneId && items.length > 0 && 
          acceptedTypes(dropZoneId).includes(contentType)) {
        setDropZoneActiveStatus(dropZoneId, true);
      }
    },
    onDragEnd: () => {
      if (isDragSource && dropZoneId) {
        setDropZoneActiveStatus(dropZoneId, false);
      }
      setTargetIndex(undefined);
    },
  });

  const itemDragSource = isDragSource ? dragSourceResult : null;

  const handleDragStart = useCallback(
    (e: React.DragEvent, item: AudioItem) => {
      if (item.isCreateButton || !isDragSource || !itemDragSource) return;
      
      e.stopPropagation();
      
      // If clicked item is selected, drag all selected items; otherwise drag just this item
      const isItemSelected = selectedItemIds.includes(item.id);
      const itemsToDrag = isItemSelected
        ? items.filter(item => selectedItemIds.includes(item.id))
        : [item];
        
      // The shared drop parser forwards only items and mode from the payload.
      const payload = isReorderable
        ? itemsToDrag.map(row => ({ ...row, sourceCollectionId: collectionId }))
        : itemsToDrag;
      itemDragSource.handleDragStart(e, payload);
    },
    [collectionId, isDragSource, isReorderable, itemDragSource, items, selectedItemIds]
  );

  const handleDragEnd = useCallback(
    (e: React.DragEvent) => {
      e.stopPropagation();
      
      if (isDragSource && itemDragSource) {
        itemDragSource.handleDragEnd(e);
      }
    },
    [isDragSource, itemDragSource]
  );

  const handleDrop = useCallback(
    async (dragged: AudioItem[], { index, mode, isMacro }: DropContext) => {
      setTargetIndex(undefined);
      if (!isDropTarget || !dragged.length) return;
      const first = dragged[0];
      if (mode !== "reorder" || !("sourceCollectionId" in first) ||
          first.sourceCollectionId !== collectionId) {
        addItems?.(dragged, index, isMacro);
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
    },
    [addItems, collectionId, isDropTarget, isReorderable, items, updateItemPosition]
  );

  const dropTargetResult = useDropTarget<AudioItem>({
    acceptedTypes: acceptedDropTypes,
    onItemsDropped: handleDrop,
    calculateDropIndex,
  });

  const dropAreaProps = isDropTarget ? dropTargetResult.dropAreaProps : {};

  // The zone is registered once per zone id and reads the latest callbacks through a ref.
  // Registering again on every callback change would reset the zone's state in the middle of a
  // drag and re-render every consumer of the drop target context.
  const latestZoneCallbacks = useRef({ handleDrop, calculateDropIndex });
  useEffect(() => {
    latestZoneCallbacks.current = { handleDrop, calculateDropIndex };
  });
  const acceptedDropTypesKey = acceptedDropTypes.join("|");

  useEffect(() => {
    if (!isDropTarget || !dropZoneId) return;
    registerDropHandler<AudioItem>(
      dropZoneId,
      acceptedDropTypesKey ? acceptedDropTypesKey.split("|") : [],
      (items, context) => latestZoneCallbacks.current.handleDrop(items, context),
      { calculateDropIndex: (e) => latestZoneCallbacks.current.calculateDropIndex(e) }
    );
    return () => unregisterDropHandler(dropZoneId);
  }, [isDropTarget, dropZoneId, acceptedDropTypesKey, registerDropHandler, unregisterDropHandler]);

  return {
    targetIndex,
    handleDragStart,
    handleDragEnd,
    isInsertionPoint: (index: number) => targetIndex === index,
    dropAreaProps,
    dragItemProps: (item: AudioItem, className = '') => ({
      className: `${className} ${selectedItemIds.includes(item.id) ? 'selected' : ''}`,
      draggable: !item.isCreateButton && isDragSource,
      onDragStart: (e: React.DragEvent) => handleDragStart(e, item),
      onDragEnd: handleDragEnd,
    })
  };
}
