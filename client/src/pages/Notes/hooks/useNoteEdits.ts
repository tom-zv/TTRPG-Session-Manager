import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import {
  deleteAction,
  deleteRange,
  insertBlockAction,
  replaceAction,
  replaceProblem,
} from "shared/domain/notes/actionEdit.js";
import type { FoundAction, MarkerProblem } from "shared/domain/notes/actionScanner.js";
import type { NoteAction, ParseResult } from "shared/domain/notes/types.js";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { isNoteChangedError, useSaveNote } from "../api/query/useNoteQueries.js";

/** `error` is absent after a save, "changed" when the file is not the one that was being edited. */
export interface EditStatus {
  error?: "changed" | (string & {});
  /** The note as it was saved, or as it is when the edit changed nothing. */
  saved?: NoteDTO;
}

/**
 * Action edits of one note, computed from the cached text (never the rendered one) and saved with
 * its hash. `viewedHash` is the version the offsets and targets were read from: if the cache has
 * moved on since, they no longer fit and nothing is sent. A refused save is never retried.
 */
export function useNoteEdits(path: string | null, viewedHash: string | undefined) {
  const queryClient = useQueryClient();
  const saveNote = useSaveNote();
  const [pending, setPending] = useState(false);
  // State lags behind a second call made before the next render.
  const saving = useRef(false);

  const save = async (change: (content: string) => ParseResult<string>): Promise<EditStatus> => {
    if (saving.current) return { error: "Another change is still being saved" };
    const note = path === null ? undefined : queryClient.getQueryData<NoteDTO>(NOTE_KEYS.note(path));
    if (!note) return { error: "The note is not loaded" };
    if (note.hash !== viewedHash) return { error: "changed" };
    const result = change(note.content);
    if (!result.ok) return { error: result.error };
    if (result.value === note.content) return { saved: note };

    saving.current = true;
    setPending(true);
    try {
      return { saved: await saveNote.mutateAsync({ path: note.path, content: result.value, baseHash: note.hash, reason: "cue" }) };
    } catch (error) {
      if (isNoteChangedError(error)) return { error: "changed" };
      return { error: error instanceof Error ? error.message : "Failed to save the note" };
    } finally {
      saving.current = false;
      setPending(false);
    }
  };

  return {
    pending,
    apply: save,
    addBlockAt: (offset: number, action: NoteAction) =>
      save(content => insertBlockAction(content, offset, action)),
    edit: (target: FoundAction | MarkerProblem, action: NoteAction) =>
      save(content =>
        "form" in target ? replaceAction(content, target, action) : replaceProblem(content, target, action),
      ),
    remove: (target: FoundAction | MarkerProblem) =>
      save(content => ("form" in target ? deleteAction(content, target) : deleteRange(content, target.range))),
  };
}
