/**
 * Sends the text of an edit session, for Ctrl+S, the Save button and autosave alike. It works on the
 * session, not on its editor, so a save ends the same way when its tab is hidden or its view is gone.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { Dispatch, SetStateAction } from "react";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { isNoteChangedError, isUnanswered, putNote } from "../api/query/useNoteQueries.js";
import { NotesApi, NotesApiError } from "../api/notesApi.js";
import { writeInTurn } from "./noteWrites.js";
import { isNoteDraftDirty } from "../hooks/useNoteDraft.js";
import { NOTHING_PENDING, withDraft, type NoteEditSession } from "./noteTabSession.js";

/** One edit session. `read` gives its latest state, or null once it is over. */
export interface EditHandle {
  read: () => NoteEditSession | null;
  update: Dispatch<SetStateAction<NoteEditSession>>;
}

/**
 * The handle of the session that `update` changes. `update` has to run a change at once, and to leave it
 * out once that session is over: whether it ran is what tells the two apart, here and nowhere else.
 */
export function editHandle(update: EditHandle["update"]): EditHandle {
  return {
    read: () => {
      let latest = null as NoteEditSession | null;
      update(current => {
        latest = current;
        return current;
      });
      return latest;
    },
    update,
  };
}

export type SaveOutcome =
  | { kind: "saved"; text: string }
  /** The file changed, the note is gone or the server refuses the text. The GM decides what happens. */
  | { kind: "stopped" }
  /** Files are being moved, or no answer came. Worth another try. */
  | { kind: "busy" | "failed"; reason: string }
  /** Nothing was sent. */
  | { kind: "skipped" };

/** What a save needs of the workspace. */
export interface SaverRecovery {
  /** The vault the workspace shows now, or null while it is unknown. */
  currentVaultId: string | null;
  beginSave: (draftId: string) => (savedRevision: number) => void;
}

const NOT_SAVED = "Your changes were not saved: ";
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Failed to save the note");

/** Why `edit` cannot be sent to the vault shown now, by anybody. */
export function vaultProblem(edit: NoteEditSession, vaultId: string | null): string | null {
  if (edit.vaultId === null || edit.vaultId === vaultId) return null;
  return vaultId === null ? "the vault cannot be verified" : "another vault is connected";
}

/** Why autosave leaves this draft to the GM, or null when it may send it. */
export function autosaveProblem(edit: NoteEditSession, vaultId: string | null, cached: NoteDTO | undefined): string | null {
  if (edit.restoreChecking) return "the file is being checked";
  // Unlike the GM, it saves only to a vault that is known.
  const problem = edit.vaultId === null ? "the vault is not known" : vaultProblem(edit, vaultId);
  if (problem) return problem;
  if (edit.restoreWarning === "missing") return "the note is no longer in the vault";
  if (edit.changedOnDisk || edit.restoreWarning === "changed" || isChangedOnDisk(edit, cached)) return "the file changed on disk";
  if (edit.refused !== null) return edit.refused;
  if (edit.unconfirmed) return "this text waits for your first save";
  if (edit.templateText !== null && edit.templateText === edit.draft.draft) return "nothing was typed in the template yet";
  return null;
}

/**
 * Whether somebody else changed the file since the draft started from it, as far as it was read. A save
 * under way decides that first, and a text whose answer was lost is the GM's own: the next save finds it.
 */
export const isChangedOnDisk = (edit: NoteEditSession, cached: NoteDTO | undefined): boolean =>
  cached !== undefined && cached.path === edit.path && cached.hash !== edit.draft.baseHash
  && !edit.autosaving && edit.busy === null
  && !edit.unanswered.some(({ text }) => text === cached.content);

/** After the first try that found no answer the file is read, and only this often more is a text sent again. */
const MAX_SENDS = 3;

/** `recovery` answers null outside the workspace, where no vault is checked. */
export function createNoteSaver(queryClient: QueryClient, recovery: () => SaverRecovery | null) {
  /** Whether `edit` may go to the vault shown now. Asked again before every send, because each wait can change it. */
  const maySend = (edit: NoteEditSession, mayStart: (edit: NoteEditSession) => boolean) => {
    const workspace = recovery();
    return !edit.restoreChecking && !(workspace && vaultProblem(edit, workspace.currentVaultId)) && mayStart(edit);
  };

  async function send(handle: EditHandle, reason: "save" | "autosave", mayStart: (edit: NoteEditSession) => boolean): Promise<SaveOutcome> {
    const first = handle.read();
    if (!first) return { kind: "skipped" };
    const { path } = first;
    const workspace = recovery();
    const vaultId = workspace?.currentVaultId ?? null;
    const removeCopy = workspace?.beginSave(first.draftId);

    /** The file holds `note`, a text of this session that was sent at `revision`. */
    const confirm = (note: NoteDTO, revision: number) => {
      handle.update(current => ({
        ...withDraft(current, { ...current.draft, saved: note.content, baseHash: note.hash, seen: null }),
        ...NOTHING_PENDING,
        // Whatever the GM has not confirmed is still so after an autosave that had started before.
        unconfirmed: reason === "autosave" && current.unconfirmed,
        unanswered: [],
        // An edit begun while the vault was not known belongs to the one the GM saved it to.
        vaultId: current.vaultId ?? (reason === "save" ? vaultId : null),
        // An autosave leaves a message about something else where it is.
        error: reason === "save" || current.error?.startsWith(NOT_SAVED) ? null : current.error,
        copy: null,
        saved: true,
      }));
      removeCopy?.(revision);
    };

    /**
     * Reads the file after a save without an answer. Holds it one of the texts sent, that save had
     * worked. Holds it the text the draft started from, nothing was written, and nothing has to be when
     * the draft is back at that text.
     */
    const lookUp = async (edit: NoteEditSession): Promise<"ours" | "base" | "foreign"> => {
      const disk = await NotesApi.getNote(path);
      queryClient.setQueryData(NOTE_KEYS.note(path), disk);
      const ours = edit.unanswered.findLast(({ text }) => text === disk.content);
      if (ours) {
        confirm(disk, ours.revision);
        return "ours";
      }
      if (disk.hash !== edit.draft.baseHash) return "foreign";
      const now = handle.read();
      if (now && !isNoteDraftDirty(now.draft)) confirm(disk, now.revision);
      return "base";
    };

    try {
      for (let sends = 0; sends < MAX_SENDS; sends++) {
        let edit = handle.read();
        if (!edit) return { kind: "skipped" };
        if (edit.unanswered.length > 0) {
          // The texts sent stay known after a foreign one: what the GM has may be in no file at all.
          if (await lookUp(edit) === "foreign") {
            handle.update(current => ({ ...current, changedOnDisk: true }));
            return { kind: "stopped" };
          }
          // The GM can have discarded or changed the text while the file was read.
          edit = handle.read();
          if (!edit) return { kind: "skipped" };
          if (!isNoteDraftDirty(edit.draft)) return { kind: "saved", text: edit.draft.saved };
        }
        if (!maySend(edit, mayStart)) return { kind: "skipped" };
        const sent = { text: edit.draft.draft, revision: edit.revision };
        try {
          await putNote(
            queryClient,
            { path, content: sent.text, baseHash: edit.draft.baseHash, reason },
            saved => confirm(saved, sent.revision),
          );
          return { kind: "saved", text: sent.text };
        } catch (error) {
          if (isUnanswered(error)) {
            handle.update(current => ({ ...current, unanswered: [...current.unanswered.filter(({ text }) => text !== sent.text), sent] }));
            throw error;
          }
          // A text whose answer was lost can reach the disk after the file was looked at.
          if (!isNoteChangedError(error) || edit.unanswered.length === 0 || await lookUp(edit) !== "ours") throw error;
          const now = handle.read();
          if (now && !isNoteDraftDirty(now.draft)) return { kind: "saved", text: now.draft.saved };
        }
      }
      return { kind: "failed", reason: "the file could not be saved" };
    } catch (error) {
      if (isNoteChangedError(error)) {
        handle.update(current => ({ ...current, changedOnDisk: true }));
        return { kind: "stopped" };
      }
      const message = messageOf(error);
      const tell = () => { if (reason === "save") handle.update(current => ({ ...current, error: NOT_SAVED + message })); };
      if (!isUnanswered(error) && error instanceof NotesApiError) {
        // Moved or deleted elsewhere: saving cannot bring it back, so the text is offered for copying.
        if (error.status === 404) {
          handle.update(current => ({ ...current, restoreWarning: "missing", unconfirmed: true }));
          return { kind: "stopped" };
        }
        if (error.code === "vault-busy") {
          tell();
          return { kind: "busy", reason: "files are being moved" };
        }
        handle.update(current => ({ ...current, refused: message, error: NOT_SAVED + message }));
        return { kind: "stopped" };
      }
      tell();
      return { kind: "failed", reason: "the save failed" };
    }
  }

  return {
    /**
     * Sends the text as it is once the earlier saves of this note are over. `mayStart` is asked before each send.
     * A change made meanwhile stays unsaved: an answer confirms only the text that was sent.
     */
    save(handle: EditHandle, reason: "save" | "autosave", mayStart: (edit: NoteEditSession) => boolean = () => true): Promise<SaveOutcome> {
      const edit = handle.read();
      if (!edit) return Promise.resolve({ kind: "skipped" });
      return writeInTurn(queryClient, edit.path, async () => {
        const now = handle.read();
        if (!now || !maySend(now, mayStart)) return { kind: "skipped" };
        if (reason === "save") return send(handle, reason, mayStart);
        handle.update(current => ({ ...current, autosaving: true }));
        try {
          return await send(handle, reason, mayStart);
        } finally {
          handle.update(current => ({ ...current, autosaving: false }));
        }
      });
    },
  };
}

export type NoteSaver = ReturnType<typeof createNoteSaver>;
