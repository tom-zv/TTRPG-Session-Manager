import { useCallback, useEffect, useRef, useState } from "react";
import { allowDrop, takeDrop } from "src/utils/dragDropUtils.js";
import { acceptsDrag, type DragType } from "src/utils/dragPayload.js";

interface DropTargetOptions<T> {
  acceptedTypes: readonly DragType<T>[];
  onDrop: (payload: T, index?: number) => void | Promise<void>;
  calculateDropIndex?: (event: React.DragEvent) => number | undefined;
}

export function useDropTarget<T>({ acceptedTypes, onDrop, calculateDropIndex }: DropTargetOptions<T>) {
  const [isDraggingOver, setDraggingOver] = useState(false);
  const [dropIndex, setDropIndex] = useState<number>();
  const depth = useRef(0);
  const index = useRef<number | undefined>(undefined);
  const pending = useRef<React.DragEvent | null>(null);
  const frame = useRef<number | undefined>(undefined);

  const cancelFrame = useCallback(() => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    pending.current = null;
  }, []);

  const reset = useCallback(() => {
    cancelFrame();
    depth.current = 0;
    index.current = undefined;
    setDraggingOver(false);
    setDropIndex(undefined);
  }, [cancelFrame]);

  useEffect(() => cancelFrame, [cancelFrame]);
  useEffect(() => {
    if (!isDraggingOver) return;
    // A nested target may consume the drop. Let it finish reading its index first.
    let timer: number | undefined;
    const afterDrop = () => { timer = window.setTimeout(reset, 0); };
    document.addEventListener("dragend", reset, true);
    document.addEventListener("drop", afterDrop, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("dragend", reset, true);
      document.removeEventListener("drop", afterDrop, true);
    };
  }, [isDraggingOver, reset]);

  const dropAreaProps = {
    onDragEnter(event: React.DragEvent) {
      if (!allowDrop(event, acceptedTypes)) return;
      depth.current++;
      setDraggingOver(true);
    },
    onDragLeave(event: React.DragEvent) {
      if (!acceptsDrag(event.dataTransfer, acceptedTypes)) return;
      event.stopPropagation();
      if (--depth.current <= 0) reset();
    },
    onDragOver(event: React.DragEvent) {
      if (!allowDrop(event, acceptedTypes)) return;
      setDraggingOver(true);
      if (!calculateDropIndex) return;
      pending.current = event;
      if (frame.current !== undefined) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined;
        if (!pending.current) return;
        index.current = calculateDropIndex(pending.current);
        pending.current = null;
        setDropIndex(index.current);
      });
    },
    async onDrop(event: React.DragEvent) {
      const payload = takeDrop(event, acceptedTypes);
      if (payload === null) return;
      // A quick drop can beat the frame. Consume its last pointer once, synchronously.
      const at = pending.current ? calculateDropIndex?.(pending.current) : index.current;
      reset();
      try {
        await onDrop(payload, at);
      } catch (error) {
        console.error("Error processing drop:", error);
      }
    },
    className: isDraggingOver ? "drop-target active" : "",
  };
  return { isDraggingOver, dropIndex, dropAreaProps };
}
