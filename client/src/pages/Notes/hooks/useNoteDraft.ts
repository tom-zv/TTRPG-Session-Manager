import { useLayoutEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { NoteDTO } from "shared/DTO/notes/types.js";

const bomLength = (text: string) => Number(text.startsWith("\uFEFF"));

const firstLineEnding = (text: string): "\r\n" | "\n" | null => {
  const match = /\r\n|\r|\n/.exec(text)?.[0];
  if (!match) return null;
  return match === "\r\n" ? "\r\n" : "\n";
};

/** What a text area shows for a note: no leading BOM, and every line break as "\n". */
export const textareaValue = (text: string) => text.slice(bomLength(text)).replace(/\r\n?/g, "\n");

/** The offset in `text` of an offset in its `textareaValue`. */
export function sourceOffset(text: string, position: number): number {
  let offset = bomLength(text);
  for (let shown = 0; shown < position && offset < text.length; shown++) {
    offset += text.startsWith("\r\n", offset) ? 2 : 1;
  }
  return offset;
}

/**
 * `text` after the text area showing it changed to `value`. A text area loses the BOM and the kind
 * of each line break, so only the changed part is replaced: everything around it keeps its bytes,
 * and added breaks use `preferredEol` (or `text`'s first line ending when omitted).
 */
export function applyTextareaEdit(text: string, value: string, preferredEol?: "\r\n" | "\n"): string {
  const shown = textareaValue(text);
  const shorter = Math.min(shown.length, value.length);
  let head = 0;
  while (head < shorter && shown[head] === value[head]) head++;
  let tail = 0;
  while (tail < shorter - head && shown[shown.length - 1 - tail] === value[value.length - 1 - tail]) tail++;

  const eol = preferredEol ?? firstLineEnding(text) ?? "\n";
  const before = text.slice(0, sourceOffset(text, head));
  let after = value.slice(head, value.length - tail).replaceAll("\n", eol) +
    text.slice(sourceOffset(text, shown.length - tail));
  // A lone "\r" now followed by "\n" would read as one break instead of two.
  if (before.endsWith("\r") && after.startsWith("\n")) after = "\r" + after;
  return before + after;
}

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
