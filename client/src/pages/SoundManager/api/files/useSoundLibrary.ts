import type { AudioFileUI, Folder } from "../../components/FolderTree/types.js";
import { useQuery, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { getAllFolders } from "../folderApi.js";
import { getAllAudioFiles } from "./fileApi.js";

export const soundLibraryKeys = {
  all: ["soundLibrary"] as const,
  files: () => [...soundLibraryKeys.all, "files"] as const,
  folders: () => [...soundLibraryKeys.all, "folders"] as const,
};

export function useSoundLibrary({ enabled = true } = {}) {
  const files = useQuery({ queryKey: soundLibraryKeys.files(), queryFn: getAllAudioFiles, enabled });
  const folders = useQuery({ queryKey: soundLibraryKeys.folders(), queryFn: getAllFolders, enabled });
  return {
    files: files.data,
    folders: folders.data,
    loading: files.isLoading || folders.isLoading,
    error: files.error ?? folders.error,
  };
}

export async function refreshSoundLibrary(client: QueryClient) {
  const filters = { queryKey: soundLibraryKeys.all };
  await client.cancelQueries(filters);
  await client.invalidateQueries(filters);
}

/** A write overtaking a scan must both win over the old response and pick up unrelated
 * scan changes. Restart that read after patching. Never seed an incomplete or cleared list. */
function updateList<T>(client: QueryClient, queryKey: QueryKey, update: (list: T[]) => T[]) {
  const state = client.getQueryState<T[]>(queryKey);
  if (!state) return;
  const pending = state.fetchStatus !== "idle";
  if (pending) void client.cancelQueries({ queryKey });
  client.setQueryData<T[]>(queryKey, current => current && update(current));
  if (pending || state.isInvalidated || !state.data) void client.invalidateQueries({ queryKey });
}

/** Replaces entries with the same id and appends new ones. Answers are whole DTOs. */
function upsert<T extends { id: number }>(list: T[], items: readonly T[]): T[] {
  const next = [...list];
  for (const item of items) {
    const index = next.findIndex(entry => entry.id === item.id);
    if (index < 0) next.push(item);
    else next[index] = item;
  }
  return next;
}

export function patchLibraryFiles(client: QueryClient, files: readonly AudioFileUI[]) {
  if (files.length) updateList<AudioFileUI>(client, soundLibraryKeys.files(), list => upsert(list, files));
}

export function patchLibraryFile(client: QueryClient, file: AudioFileUI) {
  patchLibraryFiles(client, [file]);
}

export function patchLibraryFolder(client: QueryClient, folder: Folder) {
  updateList<Folder>(client, soundLibraryKeys.folders(), list => upsert(list, [folder]));
}

export function removeLibraryFiles(client: QueryClient, ids: readonly number[]) {
  const gone = new Set(ids);
  updateList<AudioFileUI>(client, soundLibraryKeys.files(), list => list.filter(file => !gone.has(file.id)));
}

/** Drops a folder, every folder below it and their files, as found in the cached lists. Returns the
 * ids of those files. */
export function removeLibrarySubtree(client: QueryClient, folderId: number): number[] {
  const folders = client.getQueryData<Folder[]>(soundLibraryKeys.folders()) ?? [];
  const gone = new Set([folderId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const folder of folders) {
      if (folder.parentId !== null && gone.has(folder.parentId) && !gone.has(folder.id)) {
        gone.add(folder.id);
        grew = true;
      }
    }
  }
  const files = client.getQueryData<AudioFileUI[]>(soundLibraryKeys.files()) ?? [];
  const goneFileIds = files.filter(file => gone.has(file.folderId)).map(file => file.id);
  updateList<Folder>(client, soundLibraryKeys.folders(), list => list.filter(folder => !gone.has(folder.id)));
  updateList<AudioFileUI>(client, soundLibraryKeys.files(), list => list.filter(file => !gone.has(file.folderId)));
  return goneFileIds;
}
