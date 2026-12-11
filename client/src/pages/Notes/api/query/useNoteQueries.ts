import { type QueryClient, queryOptions, skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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

async function refreshSearches(queryClient: QueryClient) {
  const filter = { queryKey: NOTE_KEYS.searches() };
  // Invalidation alone can reuse an initial search that started before the write.
  await queryClient.cancelQueries(filter);
  await queryClient.invalidateQueries(filter);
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
      void refreshSearches(queryClient);
    },
  });
}

/** True when a save was refused because the file changed since it was read. */
export function isNoteChangedError(error: unknown): boolean {
  return error instanceof NotesApiError && error.status === 412;
}

/**
 * Creates an empty note. The returned note goes straight into its cache entry, so it opens without
 * a read, and the tree is refetched to list it. Never retried: a repeat would only answer 409.
 */
export function useCreateNote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (path: string) => NotesApi.createNote(path),
    retry: false,
    onSuccess: (created) => {
      queryClient.setQueryData(NOTE_KEYS.note(created.path), created);
      void refreshSearches(queryClient);
      void queryClient.invalidateQueries({ queryKey: NOTE_KEYS.tree(), exact: true });
    },
  });
}

export const MIN_SEARCH_LENGTH = 2;
export const MAX_SEARCH_LENGTH = 200;

/** The query the server would search for, or null when it is too short or too long to send. */
export function searchableQuery(text: string): string | null {
  const query = text.trim();
  return query.length >= MIN_SEARCH_LENGTH && query.length <= MAX_SEARCH_LENGTH ? query : null;
}

/**
 * Searches the saved notes. Nothing is sent for a query the server would refuse. Each query has its
 * own cache entry and its request is aborted once a newer query replaces it, so a slow older answer
 * never shows under a newer query.
 */
export function useNoteSearch(text: string, { enabled }: QueryControl) {
  const query = searchableQuery(text);
  return useQuery({
    queryKey: NOTE_KEYS.search(query ?? ""),
    queryFn: query === null ? skipToken : ({ signal }) => NotesApi.searchNotes(query, signal),
    enabled: enabled && query !== null,
    // Results reflect the files at the time of the search; repeating a query searches again.
    staleTime: 0,
    gcTime: 30_000,
    retry: false,
  });
}

/** Results that may miss matches: the vault listing or the result list was cut, or notes could not be read. */
export function isPartialSearch(result: { truncated: boolean; skipped: number }): boolean {
  return result.truncated || result.skipped > 0;
}
