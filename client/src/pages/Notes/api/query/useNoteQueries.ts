import { type QueryClient, queryOptions, skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { NoteBackupDTO, NoteRecoveryDTO } from "shared/DTO/notes/types.js";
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

/**
 * A note shown inside another or in a preview. One request serves every place that shows it, an
 * answer a moment old is reused, and leaving the last of them cancels the read.
 */
export function useEmbeddedNote(path: string, { enabled }: QueryControl) {
  return useQuery({ ...noteQuery(path), enabled, staleTime: 30_000, retry: false });
}

/** The query key stays the same when the GM clicks the open note. Check its freshness explicitly. */
export function useOpenNote() {
  const queryClient = useQueryClient();
  return (path: string) => queryClient.fetchQuery(noteQuery(path)).catch(() => {});
}

export function useRefreshNotes() {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    // A link check already running may have read the files before they changed.
    await queryClient.cancelQueries({ queryKey: NOTE_KEYS.allReferences() });
    await queryClient.invalidateQueries({ queryKey: NOTE_KEYS.all }, { cancelRefetch: false });
  }, [queryClient]);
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

async function restart(queryClient: QueryClient, queryKey: readonly string[]) {
  // Invalidation alone can reuse an initial read that started before the write.
  await queryClient.cancelQueries({ queryKey });
  await queryClient.invalidateQueries({ queryKey });
}

const refreshBackups = (queryClient: QueryClient) => restart(queryClient, NOTE_KEYS.allBackups());

/**
 * For a write made outside these hooks, such as a pasted image: the vault's links are checked again,
 * and the backup list shows the daily backup the write may have started.
 */
export const refreshReferences = (queryClient: QueryClient) =>
  Promise.all([restart(queryClient, NOTE_KEYS.allReferences()), refreshBackups(queryClient)]);

/** Find and the link check read the files' text, so a write makes both out of date. */
function refreshTextQueries(queryClient: QueryClient) {
  void restart(queryClient, NOTE_KEYS.searches());
  void refreshReferences(queryClient);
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
      refreshTextQueries(queryClient);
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
    mutationFn: ({ path, vaultId }: { path: string; vaultId: string }) => NotesApi.createNote(path, vaultId),
    retry: false,
    onSuccess: (created) => {
      queryClient.setQueryData(NOTE_KEYS.note(created.path), created);
      refreshTextQueries(queryClient);
      void queryClient.invalidateQueries({ queryKey: NOTE_KEYS.tree(), exact: true });
    },
    // Someone else made the note, or another vault is open now: the list is out of date.
    onError: (error) => {
      if (error instanceof NotesApiError && (error.status === 409 || error.status === 412)) {
        void queryClient.invalidateQueries({ queryKey: NOTE_KEYS.tree(), exact: true });
      }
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

/**
 * Every link in the saved notes of the vault `vaultId`, read while the panel that shows it is open.
 * Check the answer's own vault ID before showing it.
 */
export function useNoteReferences(vaultId: string, { enabled }: QueryControl) {
  return useQuery({
    queryKey: NOTE_KEYS.references(vaultId),
    queryFn: ({ signal }) => NotesApi.getReferences(signal),
    enabled,
    staleTime: 0,
    gcTime: 30_000,
    retry: false,
  });
}

const BACKUP_POLL_MS = 1000;

/**
 * The backups of the vault, and what the server is doing with them. Asked again every second while
 * something runs or `watching` says an action was just sent. Listing never reads the vault's files.
 */
export function useNoteBackups(vaultId: string | null, { enabled, watching }: QueryControl & { watching: boolean }) {
  return useQuery({
    queryKey: NOTE_KEYS.backups(vaultId),
    queryFn: ({ signal }) => NotesApi.getBackups(signal),
    enabled,
    refetchInterval: ({ state }) => (watching || state.data?.running ? BACKUP_POLL_MS : false),
    retry: false,
  });
}

export type BackupAction =
  | { kind: "backup"; vaultId: string }
  | { kind: "verify" | "recovery"; vaultId: string; backupId: string };

export type BackupOutcome =
  | { kind: "backup" | "verify"; backup: NoteBackupDTO }
  | { kind: "recovery"; recovery: NoteRecoveryDTO };

/** Backs up, verifies or recovers: the server does one at a time. Pending until the list shows the result. */
export function useBackupAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (action: BackupAction): Promise<BackupOutcome> => {
      if (action.kind === "backup") return { kind: action.kind, backup: await NotesApi.createBackup({ vaultId: action.vaultId }) };
      const { kind, vaultId, backupId } = action;
      if (kind === "verify") return { kind, backup: await NotesApi.verifyBackup({ vaultId, backupId }) };
      return { kind, recovery: await NotesApi.recoverBackup({ vaultId, backupId }) };
    },
    retry: false,
    onSettled: () => refreshBackups(queryClient),
  });
}
