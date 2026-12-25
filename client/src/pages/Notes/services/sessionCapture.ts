/**
 * Puts a line into the log of a note that need not be open. Without an edit of it the line goes into the
 * file, by the one sender; with one it goes into that text, and never past it into the file.
 */
import type { QueryClient } from "@tanstack/react-query";
import { addToLog, countLogLine } from "shared/domain/notes/sessionLog.js";
import type { ParseResult } from "shared/domain/notes/types.js";
import { loadSurface } from "../components/NoteEditor/surface/loadSurface.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { isNoteChangedError, isUnanswered, putNote } from "../api/query/useNoteQueries.js";
import { NotesApi, NotesApiError } from "../api/notesApi.js";
import { isEditDirty, withText, type NoteEditSession, type NoteTabSession } from "./noteTabSession.js";
import { writeInTurn, writesSettled } from "./noteWrites.js";

/** After so many refusals in a row somebody else is writing all the time. */
const MAX_CONFLICTS = 3;
const MAX_LOST = 2;
/** How long a save or a reload of the edit is waited for. */
const EDIT_WAIT_MS = 3000;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Unknown error");
const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

export type OpenEdit = { kind: "none" } | { kind: "one"; session: NoteTabSession } | { kind: "refused"; reason: string };

/** The edit of the note in the tabs, if any. `rename` gives the name a note has now. */
export function findOpenEdit(
  sessions: Iterable<NoteTabSession>,
  { path, vaultId }: { path: string; vaultId: string },
  rename: ((path: string) => string) | null,
): OpenEdit {
  const edits = [...sessions].flatMap(session => {
    const { edit } = session.getSnapshot();
    return edit && (edit.vaultId === null || edit.vaultId === vaultId) && (edit.path === path || rename?.(edit.path) === path) ? [{ session, edit }] : [];
  });
  const drafts = edits.filter(({ edit }) => isEditDirty(edit));
  if (drafts.some(({ edit }) => edit.path !== path)) {
    return { kind: "refused", reason: "A tab still holds changes to this note under its old name. Copy or discard them first" };
  }
  if (new Set(drafts.map(({ edit }) => edit.draft.draft)).size > 1) {
    return { kind: "refused", reason: "Two tabs hold different changes to this note. Save or discard one of them first" };
  }
  const here = edits.filter(({ edit }) => edit.path === path);
  // The one in sight first, whose place in the text the GM can see kept.
  const found = drafts[0] ?? here.find(({ edit }) => edit.place.surface !== null) ?? here[0];
  return found ? { kind: "one", session: found.session } : { kind: "none" };
}

/** Puts the line into the text of the edit, as an undo step of its own. Answers with the edit as it is then. */
export async function addToEdit(queryClient: QueryClient, session: NoteTabSession, line: string): Promise<ParseResult<NoteEditSession>> {
  const id = session.getSnapshot().edit?.id;
  const read = () => {
    const { edit } = session.getSnapshot();
    return edit && edit.id === id ? edit : null;
  };
  const closed = { ok: false, error: "The edit of this note was closed meanwhile" } as const;
  let edit = read();
  if (!edit) return closed;
  let surfaceCode;
  try {
    surfaceCode = await loadSurface();
  } catch {
    return { ok: false, error: "The editor could not be loaded" };
  }
  const until = Date.now() + EDIT_WAIT_MS;
  while ((edit = read()) && (edit.busy !== null || edit.place.surface?.isComposing())) {
    if (Date.now() > until) return { ok: false, error: "The note is still being saved or reloaded" };
    await Promise.race([writesSettled(queryClient, edit.path), wait(50)]);
    await wait(20);
  }
  if (!edit) return closed;

  const { place } = edit;
  const source = place.surface?.source() ?? edit.draft.draft;
  const added = addToLog(source, line);
  if (!added.ok) return added;
  if (place.surface) {
    place.surface.addLine(added.value);
    if (place.surface.source() !== added.value.source) return { ok: false, error: "The note cannot be changed right now" };
  } else {
    surfaceCode.addLineUnseen(place, source, added.value);
  }
  // An editor in sight has told the session already.
  session.updateEdit(current => (current && current.id === id ? withText(current, added.value.source) : current));
  const now = read();
  return now ? { ok: true, value: now } : closed;
}

export type FileOutcome =
  | { kind: "saved" }
  /** A tab began to edit the note, whose text the line belongs in now. */
  | { kind: "edited" }
  | { kind: "missing" }
  | { kind: "refused"; reason: string }
  /** Whether the line is in the file is not known. `sentOver` is what to look with the next time. */
  | { kind: "unknown"; reason: string; sentOver: readonly string[] };

/**
 * Adds the line to the file. `sentOver` holds the texts it was added to before by a save without an answer:
 * when the file holds the line more often than they did, that save had worked and nothing is sent.
 */
export function addToFile(
  queryClient: QueryClient,
  { path, line, sentOver: sentBefore, isEdited }: { path: string; line: string; sentOver: readonly string[]; isEdited: () => boolean },
): Promise<FileOutcome> {
  return writeInTurn(queryClient, path, async (): Promise<FileOutcome> => {
    const sentOver = [...sentBefore];
    let conflicts = 0;
    let lost = 0;
    const failed = (error: unknown): FileOutcome => {
      if (sentOver.length > 0) return { kind: "unknown", reason: messageOf(error), sentOver };
      if (error instanceof NotesApiError && error.status === 404) return { kind: "missing" };
      return { kind: "refused", reason: messageOf(error) };
    };
    for (;;) {
      let disk;
      try {
        disk = await NotesApi.getNote(path);
      } catch (error) {
        return failed(error);
      }
      const { content, hash } = disk;
      if (sentOver.some(before => countLogLine(content, line) > countLogLine(before, line))) {
        // An older read on its way must not put the text without the line back.
        await queryClient.cancelQueries({ queryKey: NOTE_KEYS.note(path), exact: true });
        queryClient.setQueryData(NOTE_KEYS.note(path), disk);
        return { kind: "saved" };
      }
      if (isEdited()) return { kind: "edited" };
      if (conflicts > MAX_CONFLICTS) return failed(new Error("The note keeps changing on disk"));
      const added = addToLog(content, line);
      if (!added.ok) return failed(new Error(added.error));
      try {
        // Like an autosave it keeps at most one older version every few minutes, however many lines come.
        await putNote(queryClient, { path, content: added.value.source, baseHash: hash, reason: "autosave" });
        return { kind: "saved" };
      } catch (error) {
        if (isNoteChangedError(error)) conflicts += 1;
        else if (isUnanswered(error)) {
          sentOver.push(content);
          lost += 1;
          if (lost >= MAX_LOST) return failed(error);
        } else return failed(error);
      }
    }
  });
}
