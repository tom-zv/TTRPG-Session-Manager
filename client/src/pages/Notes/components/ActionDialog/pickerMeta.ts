import type { NoteEffectType } from "shared/domain/notes/types.js";

export const SINGLETON_TYPES: ReadonlySet<NoteEffectType> = new Set([
  "playlist",
  "ambience",
  "encounter",
]);

export const searchPlaceholders = {
  sfx: "Find a sound…",
  playlist: "Find a playlist…",
  ambience: "Find an ambience…",
  macro: "Find a macro…",
  encounter: "Find an encounter…",
} satisfies Record<NoteEffectType, string>;
