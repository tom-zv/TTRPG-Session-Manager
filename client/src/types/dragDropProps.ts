import type { DragType } from "src/utils/dragPayload.js";

export interface DragDropProps<T> {
  isDragSource?: boolean;
  isReorderable?: boolean;
  isDropTarget?: boolean;
  dropZoneId?: string | null;
  acceptedDropTypes?: readonly DragType<T>[];

  calculateDropTarget?: (
    e: React.DragEvent,
    containerRef: HTMLElement | null
  ) => number | undefined;
}