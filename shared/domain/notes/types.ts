import type { SystemType } from "../encounters/coreEncounter.js";

export type NoteEffect =
  | { type: "playlist"; id: number; trackIndex?: number }
  /** `fileIds` is an exact mix of member files; without it the collection plays its saved defaults. */
  | { type: "ambience"; id: number; fileIds?: number[] }
  | { type: "sfx"; id: number }
  | { type: "macro"; id: number }
  | { type: "encounter"; system: SystemType; id: number };

export type NoteEffectType = NoteEffect["type"];

/** What one marker says. `label` is "" only for a link marker that uses the wrapped text. */
export interface NoteAction {
  label: string;
  effects: NoteEffect[];
}

/**
 * Where a marker sits: alone on a line, inside a line, wrapped around a phrase, inside a line but
 * shown in the margin beside it, or on the note's shelf (kept with the note, outside its text).
 */
export type NoteActionForm = "block" | "inline" | "link" | "side" | "shelf";

/** Where an action can be put, as offsets in the note's source text. */
export type ActionPlacement =
  /** The phrase becomes the action's link. */
  | { at: "phrase"; start: number; end: number }
  /** Between two words. */
  | { at: "text"; offset: number }
  /** In the margin, level with the line of the word that ends at `offset`. */
  | { at: "side"; offset: number }
  /** A paragraph of its own, before the line that starts at `offset`. */
  | { at: "row"; offset: number }
  /** In the same row as the block action before or after `offset` (a line start). */
  | { at: "beside"; offset: number }
  | { at: "shelf" };

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };
