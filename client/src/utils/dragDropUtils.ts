import type { DragEvent } from "react";
import { acceptsDrag, readDrag, type DragType } from "./dragPayload.js";

export function allowDrop(event: DragEvent, types: readonly DragType<unknown>[]) {
  if (!acceptsDrag(event.dataTransfer, types)) return false;
  event.preventDefault();
  event.stopPropagation();
  event.dataTransfer.dropEffect = "copy";
  return true;
}

export function takeDrop<T>(event: DragEvent, types: readonly DragType<T>[]) {
  const payload = readDrag(event.dataTransfer, types);
  if (payload === null) return null;
  event.preventDefault();
  event.stopPropagation();
  return payload;
}
