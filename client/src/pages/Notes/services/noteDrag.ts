import type { DragEvent } from "react";

export const NOTE_PATH_MIME = "application/x-ttrpg-note-path";
/** A note, image or folder dragged in the vault tree, to be moved there. Its value is the path. */
export const VAULT_ENTRY_MIME = "application/x-ttrpg-vault-entry";
export const NOTE_TAB_MIME = "application/x-ttrpg-note-tab";

export type NoteDragPayload =
  | { kind: "note"; path: string }
  | { kind: "tab"; tabId: string; paneId: string; path: string | null };

export type PaneDropZone = "split-left" | "split-right" | "center";

export function hasNoteDragPayload(dataTransfer: DataTransfer): boolean {
  return dataTransfer.types.includes(NOTE_TAB_MIME) || dataTransfer.types.includes(NOTE_PATH_MIME);
}

export function allowNoteDrop(event: DragEvent<HTMLElement>): boolean {
  if (!hasNoteDragPayload(event.dataTransfer)) return false;
  event.preventDefault();
  event.dataTransfer.dropEffect = event.dataTransfer.types.includes(NOTE_TAB_MIME) ? "move" : "copy";
  return true;
}

export function readNoteDragPayload(dataTransfer: DataTransfer): NoteDragPayload | null {
  if (dataTransfer.types.includes(NOTE_TAB_MIME)) {
    try {
      const tab: unknown = JSON.parse(dataTransfer.getData(NOTE_TAB_MIME));
      if (tab && typeof tab === "object" &&
        "tabId" in tab && typeof tab.tabId === "string" && tab.tabId &&
        "paneId" in tab && typeof tab.paneId === "string" && tab.paneId &&
        "path" in tab && (typeof tab.path === "string" || tab.path === null)
      ) {
        return { kind: "tab", tabId: tab.tabId, paneId: tab.paneId, path: tab.path };
      }
    } catch {
      // The payload may be malformed or unavailable outside the drop event.
    }
    return null;
  }
  const path = dataTransfer.getData(NOTE_PATH_MIME);
  return path ? { kind: "note", path } : null;
}

export function computePaneDropZone(
  clientX: number,
  rect: Pick<DOMRect, "left" | "width">,
  canSplit: boolean,
): PaneDropZone {
  if (!canSplit || rect.width <= 0) return "center";
  const fraction = (clientX - rect.left) / rect.width;
  if (fraction < 0.25) return "split-left";
  if (fraction > 0.75) return "split-right";
  return "center";
}
