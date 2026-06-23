import { queryOptions, skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { NotesApi, NotesApiError } from "../notesApi.js";
import { NOTE_KEYS } from "./keys.js";

type QueryControl = { enabled: boolean };

const noteQuery = (path: string | null) => queryOptions({
  queryKey: path === null ? [...NOTE_KEYS.all, "note", null] as const : NOTE_KEYS.note(path),
  queryFn: path === null ? skipToken : ({ signal }) => NotesApi.getNote(path, signal),
  staleTime: 0,
});

export function useNoteTree({ enabled }: QueryControl) {
  return useQuery({
    queryKey: NOTE_KEYS.tree(),
    queryFn: ({ signal }) => NotesApi.getTree(signal),
    staleTime: Infinity,
    enabled,
  });
}

export function useNote(path: string | null, { enabled }: QueryControl) {
  return useQuery({ ...noteQuery(path), enabled: enabled && path !== null });
}

/** The query key stays the same when the GM clicks the open note. Check its freshness explicitly. */
export function useOpenNote() {
  const queryClient = useQueryClient();
  return (path: string) => queryClient.fetchQuery(noteQuery(path)).catch(() => {});
}

export function useRefreshNotes() {
  const queryClient = useQueryClient();
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: NOTE_KEYS.all }, { cancelRefetch: false }),
    [queryClient],
  );
}

/** The file as it is now, replacing the cached note. */
export function useReloadNote() {
  const queryClient = useQueryClient();
  return async (path: string) => {
    // A read already on its way may be older than this request.
    await queryClient.cancelQueries({ queryKey: NOTE_KEYS.note(path), exact: true });
    return queryClient.fetchQuery(noteQuery(path));
  };
}

export function useSaveNote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ path, content, baseHash }: { path: string; content: string; baseHash: string }) => {
      const filter = { queryKey: NOTE_KEYS.note(path), exact: true };
      // A read already on its way would put the older text and hash back after the save.
      await queryClient.cancelQueries(filter);
      const saved = await NotesApi.saveNote(path, content, baseHash);
      // The same for a read started while saving; cancelling it restores what it started from.
      await queryClient.cancelQueries(filter);
      return saved;
    },
    // The tree holds only paths, which a save does not change.
    onSuccess: (note) => {
      queryClient.setQueryData(NOTE_KEYS.note(note.path), note);
    },
  });
}

/** True when a save was refused because the file changed since it was read. */
export function isNoteChangedError(error: unknown): boolean {
  return error instanceof NotesApiError && error.status === 412;
}
