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

export function useSaveNote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ path, content, baseHash }: { path: string; content: string; baseHash: string }) =>
      NotesApi.saveNote(path, content, baseHash),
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
