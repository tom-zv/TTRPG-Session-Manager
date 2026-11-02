import type { SystemType } from "../encounters/coreEncounter.js";

export type NoteEffect =
  | { type: "playlist"; id: number; trackIndex?: number }
  | { type: "ambience"; id: number }
  | { type: "sfx"; id: number }
  | { type: "macro"; id: number }
  | { type: "encounter"; system: SystemType; id: number };

export type NoteEffectType = NoteEffect["type"];

/** What one marker says. `label` is "" only for a link marker that uses the wrapped text. */
export interface NoteAction {
  label: string;
  effects: NoteEffect[];
}

/** Where a marker sits: alone on a line, inside a line, or wrapped around a phrase. */
export type NoteActionForm = "block" | "inline" | "link";

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };
