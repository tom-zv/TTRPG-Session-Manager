import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { MAX_OPEN_NOTES, type NoteChangesDTO, type NoteDTO } from "shared/DTO/notes/types.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { NotesApi, NotesApiError } from "../api/notesApi.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { isUnanswered, refreshTextQueries, reloadNote } from "../api/query/useNoteQueries.js";
import { isEditDirty, type NoteTabSession } from "../services/noteTabSession.js";

const LOOK_EVERY_MS = 5000;
const LONGEST_PAUSE_MS = 60_000;
/** The tabs take a new path a turn after the tree and the last operation were read. */
const TABS_FOLLOW_MS = 50;

interface VaultChangesOptions {
  /** The page is shown to the GM and its vault is known. */
  enabled: boolean;
  vaultId: string | null;
  tabSessions: ReadonlyMap<string, NoteTabSession>;
  /** The notes of the open tabs, those in sight first. */
  openPaths: () => string[];
  /** After the notes were read again. */
  onApplied: () => void;
}

/** Reads the note behind every place that shows it, and ends or marks the edits of one that is gone. */
async function readOpenNote(queryClient: QueryClient, path: string, sessions: Iterable<NoteTabSession>): Promise<boolean> {
  const known = queryClient.getQueryData<NoteDTO>(NOTE_KEYS.note(path))?.hash;
  let disk: NoteDTO | null = null;
  try {
    disk = await reloadNote(queryClient, path);
  } catch (error) {
    if (isUnanswered(error)) throw error;
    if (!(error instanceof NotesApiError && error.status === 404)) return true;
  }
  for (const session of sessions) {
    session.updateEdit(edit => {
      if (edit?.path !== path) return edit;
      if (disk) {
        // It is back. Its draft waits for the GM all the same, who was told it could not be saved.
        return edit.restoreWarning === "missing" ? { ...edit, restoreWarning: null } : edit;
      }
      // Without changes the view says that there is no such note.
      return isEditDirty(edit) ? { ...edit, restoreWarning: "missing", unconfirmed: true } : null;
    });
  }
  return disk?.hash !== known;
}

/**
 * Answers a function that asks at once, for whoever knows that something was just written.
 *
 * Asks every few seconds what changed in the vault, the app's own saves included, and reads again what
 * the page shows of it. One for the whole page: it stops while the page or the browser tab is hidden.
 */
export function useVaultChanges({ enabled, vaultId, tabSessions, openPaths, onApplied }: VaultChangesOptions): () => void {
  const queryClient = useQueryClient();
  const cursor = useRef<string | undefined>(undefined);
  // Tabs open, close and follow moves while an answer is being worked through.
  const latestSessions = useRef(tabSessions);
  useLayoutEffect(() => { latestSessions.current = tabSessions; });
  const readOpen = (path: string) => readOpenNote(queryClient, path, latestSessions.current.values());

  const apply = async ({ vaultId: answered, changed, added, removed, rescan }: NoteChangesDTO) => {
    if (rescan || answered !== vaultId) {
      await queryClient.cancelQueries({ queryKey: NOTE_KEYS.allReferences() });
      await queryClient.invalidateQueries({ queryKey: NOTE_KEYS.all });
      // The note of a draft is not read by its own view.
      const edited = [...latestSessions.current.values()].flatMap(session => session.getSnapshot().edit?.path ?? []);
      await Promise.all([...new Set(edited)].map(readOpen));
      onApplied();
      return;
    }
    if (changed.length + added.length + removed.length === 0) return;
    const isListChanged = added.length + removed.length > 0;
    if (isListChanged) {
      // After a move the tabs follow first, so that no note is looked for under its old name.
      await Promise.all([NOTE_KEYS.operations(), NOTE_KEYS.tree()].map(queryKey => queryClient.invalidateQueries({ queryKey, exact: true })));
      await new Promise(resolve => { setTimeout(resolve, TABS_FOLLOW_MS); });
    }
    let isTextChanged = isListChanged;
    await Promise.all([...new Set([...changed, ...added, ...removed])].map(async path => {
      const query = queryClient.getQueryCache().find({ queryKey: NOTE_KEYS.note(path), exact: true });
      if (query && query.getObserversCount() > 0) {
        // The app's own save comes back with the text it knows, and nothing is out of date.
        if (await readOpen(path)) isTextChanged = true;
      } else {
        isTextChanged = true;
        if (query) await queryClient.invalidateQueries({ queryKey: NOTE_KEYS.note(path), exact: true });
      }
    }));
    if (isTextChanged) refreshTextQueries(queryClient);
    onApplied();
  };

  const look = useStableCallback(async (signal: AbortSignal) => {
    const open = [...new Set(openPaths())].slice(0, MAX_OPEN_NOTES);
    const answer = await NotesApi.checkChanges({ ...(cursor.current !== undefined && { cursor: cursor.current }), open }, signal);
    if (signal.aborted) return;
    await apply(answer);
    // Kept only now: what could not be read is named again by the next answer.
    cursor.current = answer.cursor;
  });

  const askNow = useRef(() => {});
  useEffect(() => {
    if (!enabled) return;
    const ended = new AbortController();
    const { signal } = ended;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isLooking = false;
    let isAskedAgain = false;
    let failures = 0;
    const start = async () => {
      clearTimeout(timer);
      if (signal.aborted || document.visibilityState === "hidden") return;
      if (isLooking) {
        isAskedAgain = true;
        return;
      }
      isLooking = true;
      try {
        await look(signal);
        failures = 0;
      } catch {
        failures += 1;
      }
      isLooking = false;
      if (signal.aborted) return;
      const pause = isAskedAgain ? 0 : Math.min(LOOK_EVERY_MS * 2 ** failures, LONGEST_PAUSE_MS);
      isAskedAgain = false;
      timer = setTimeout(() => void start(), pause);
    };
    const comeBack = () => {
      failures = 0;
      void start();
    };
    askNow.current = comeBack;
    void start();
    window.addEventListener("focus", comeBack);
    document.addEventListener("visibilitychange", comeBack);
    return () => {
      ended.abort();
      askNow.current = () => {};
      clearTimeout(timer);
      window.removeEventListener("focus", comeBack);
      document.removeEventListener("visibilitychange", comeBack);
    };
  }, [enabled, look]);
  return useCallback(() => askNow.current(), []);
}
