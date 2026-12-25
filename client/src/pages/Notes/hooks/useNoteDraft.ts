import { useLayoutEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { NoteDTO } from "shared/DTO/notes/types.js";

export const bomLength = (text: string) => Number(text.startsWith("\uFEFF"));

export type LineEnding = "\r\n" | "\n";

const firstLineEnding = (text: string): LineEnding | null => {
  const match = /\r\n|\r|\n/.exec(text)?.[0];
  if (!match) return null;
  return match === "\r\n" ? "\r\n" : "\n";
};

/** What the editor shows for a note: no leading BOM, and every line break as "\n". */
export const textareaValue = (text: string) => text.slice(bomLength(text)).replace(/\r\n?/g, "\n");

/**
 * Turns offsets in `text`'s `textareaValue` into offsets in `text`. The offsets have to come in
 * ascending order, which lets several of them share one walk over the line breaks.
 */
export function sourceLocator(text: string): (position: number) => number {
  let shown = 0;
  let at = bomLength(text);
  let next = text.indexOf("\r\n", at);
  return position => {
    while (next >= 0 && shown + next - at < position) {
      shown += next - at + 1;
      at = next + 2;
      next = text.indexOf("\r\n", at);
    }
    return Math.min(at + position - shown, text.length);
  };
}

/** The offset in `text` of an offset in its `textareaValue`. */
export const sourceOffset = (text: string, position: number) => sourceLocator(text)(position);

export interface DraftState {
  draft: string;
  /** The text last loaded or saved. */
  saved: string;
  baseHash: string;
  /** The last `note` taken into account; null takes the next one as seen without adopting it. */
  seen: NoteDTO | null;
}

const loaded = (note: NoteDTO, seen: NoteDTO | null): DraftState =>
  ({ draft: note.content, saved: note.content, baseHash: note.hash, seen });

export const createNoteDraft = (note: NoteDTO) => loaded(note, note);

/** A recovered draft. The next fetched note is only marked as seen, so the draft keeps its own base. */
export const restoredNoteDraft = ({ draft, saved, baseHash }: Pick<DraftState, "draft" | "saved" | "baseHash">): DraftState =>
  ({ draft, saved, baseHash, seen: null });
export const isNoteDraftDirty = (state: DraftState) => state.draft !== state.saved;

function reconcileDraft(state: DraftState, note: NoteDTO): DraftState {
  // A completed save or reload can run before the query prop catches up.
  if (state.seen === null) return { ...state, seen: note };
  if (!isNoteDraftDirty(state) && note !== state.seen) return createNoteDraft(note);
  return state;
}

/**
 * The editor's text for one open note. An untouched draft follows the fetched note; a changed one
 * keeps its text and the hash it started from, so a save over another writer's change is refused.
 */
export function useNoteDraft(note: NoteDTO) {
  const [state, update] = useState(() => createNoteDraft(note));
  return useStoredNoteDraft(note, state, update);
}

/** A pane may be remounted before its cached note has been fetched again. */
export function useStoredNoteDraft(
  note: NoteDTO | undefined,
  stored: DraftState,
  update: Dispatch<SetStateAction<DraftState>>,
) {
  const state = note ? reconcileDraft(stored, note) : stored;

  useLayoutEffect(() => {
    if (state !== stored) update(current => current === stored ? state : current);
  }, [state, stored, update]);

  return {
    draft: state.draft,
    baseHash: state.baseHash,
    eol: firstLineEnding(state.saved) ?? firstLineEnding(state.draft) ?? "\n",
    isDirty: isNoteDraftDirty(state),
    setDraft: (draft: string) => update(current => ({ ...current, draft })),
    reset: (next: NoteDTO) => update(loaded(next, null)),
    markSaved: (next: NoteDTO) =>
      update(current => ({ ...current, saved: next.content, baseHash: next.hash, seen: null })),
  };
}
