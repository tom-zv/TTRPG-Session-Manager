import type { AudioType, CollectionType } from "shared/audio/types.js";
import { jsonDragType } from "src/utils/dragPayload.js";
import type { AudioItem } from "../types/AudioItem.js";

type DragItem =
  | { kind: "file"; id: number; name: string; audioType: AudioType; duration: number }
  | { kind: "macro"; id: number; name: string };

export type AudioDrag = {
  source: { kind: "library"; folderId?: number }
    | { kind: "collection"; type: CollectionType; id: number; reorder: boolean };
  items: DragItem[];
};

const isId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function isSource(source: unknown): source is AudioDrag["source"] {
  if (!source || typeof source !== "object" || !("kind" in source)) return false;
  if (source.kind === "library") return !("folderId" in source) || isId(source.folderId);
  return source.kind === "collection" && "id" in source && isId(source.id) &&
    "type" in source && (source.type === "playlist" || source.type === "sfx" ||
      source.type === "ambience" || source.type === "macro") &&
    "reorder" in source && typeof source.reorder === "boolean";
}

function isItem(item: unknown): item is DragItem {
  if (!item || typeof item !== "object" || !("id" in item) || !isId(item.id) ||
      !("name" in item) || typeof item.name !== "string" || !("kind" in item)) return false;
  return item.kind === "macro" || (item.kind === "file" &&
    "audioType" in item && (item.audioType === "music" || item.audioType === "sfx" ||
      item.audioType === "ambience" || item.audioType === "any") &&
    "duration" in item && typeof item.duration === "number" && Number.isFinite(item.duration));
}

function validDrag(kind: DragItem["kind"]) {
  return (value: unknown): value is AudioDrag => {
    if (!value || typeof value !== "object" || !("source" in value) || !isSource(value.source) ||
        !("items" in value) || !Array.isArray(value.items)) return false;
    const { source, items } = value;
    // An empty folder can still be moved in the tree.
    if (!items.length) return kind === "file" && source.kind === "library" && source.folderId !== undefined;
    if (kind === "macro" && (source.kind !== "library" || source.folderId !== undefined)) return false;
    const ids = new Set<number>();
    for (const item of items) {
      if (!isItem(item) || item.kind !== kind || ids.has(item.id)) return false;
      ids.add(item.id);
    }
    return true;
  };
}

// A single format per drag. The macro parameter lets file-only targets refuse it before drop.
export const audioFiles = jsonDragType("application/x-ttrpg-audio-items", validDrag("file"));
export const audioMacros = jsonDragType(`${audioFiles.mime};kind=macro`, validDrag("macro"));

export function dragFile({ id, name, audioType, duration }: {
  id: number; name: string; audioType: AudioType; duration?: number;
}): DragItem {
  return { kind: "file", id, name, audioType, duration: duration ?? 0 };
}

/** Collection adds take AudioItems and identify members by type and id. */
export function droppedItems({ items }: AudioDrag): AudioItem[] {
  return items.map(item => item.kind === "macro"
    ? { type: "macro", id: item.id, name: item.name, audioType: "sfx" }
    : { type: "file", id: item.id, name: item.name, audioType: item.audioType, duration: item.duration });
}
