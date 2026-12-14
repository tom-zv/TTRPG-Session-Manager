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

type RawAudioFileUpdate = Partial<AudioFileUI> & {
  audio_type?: AudioFileUI["audioType"];
  folder_id?: number;
  rel_path?: string | null;
  added_at?: string | null;
};

const normalizeAudioFileUpdate = (
  file: AudioFileUI,
  existing?: AudioFileUI
): AudioFileUI => {
  const raw = file as RawAudioFileUpdate;
  const hasPath = "path" in raw || "rel_path" in raw;
  const rawPath = raw.path !== undefined ? raw.path : raw.rel_path;
  const hasUrl = "url" in raw;
  const hasDuration = "duration" in raw;
  const hasAddedAt = "addedAt" in raw || "added_at" in raw;
  const rawAddedAt = raw.addedAt !== undefined ? raw.addedAt : raw.added_at;

  return {
    ...existing,
    id: typeof raw.id === "number" ? raw.id : existing?.id ?? file.id,
    name: typeof raw.name === "string" ? raw.name : existing?.name ?? file.name,
    audioType: raw.audioType ?? raw.audio_type ?? existing?.audioType ?? "any",
    folderId:
      typeof raw.folderId === "number"
        ? raw.folderId
        : typeof raw.folder_id === "number"
          ? raw.folder_id
          : existing?.folderId ?? 0,
    path: hasPath ? (rawPath ?? undefined) : existing?.path,
    url: hasUrl ? (raw.url ?? undefined) : existing?.url,
    duration: hasDuration ? (raw.duration ?? undefined) : existing?.duration,
    addedAt: hasAddedAt ? (rawAddedAt ?? undefined) : existing?.addedAt,
  };
};

export async function refreshSoundLibrary(client: QueryClient) {
  const filters = { queryKey: soundLibraryKeys.all };
  await client.cancelQueries(filters);
  await client.invalidateQueries(filters);
}

/** A write overtaking a scan must both win over the old response and pick up unrelated
 * scan changes. Restart that read after patching. Never seed an incomplete or cleared list. */
function patchList<T extends { id: number }>(
  client: QueryClient, queryKey: QueryKey, item: T, merge: (item: T, previous?: T) => T,
) {
  const state = client.getQueryState<T[]>(queryKey);
  if (!state) return;
  const pending = state.fetchStatus !== "idle";
  if (pending) void client.cancelQueries({ queryKey });
  client.setQueryData<T[]>(queryKey, current => {
    if (!current) return;
    const index = current.findIndex(entry => entry.id === item.id);
    if (index < 0) return [...current, merge(item)];
    return current.with(index, merge(item, current[index]));
  });
  if (pending || state.isInvalidated || !state.data) void client.invalidateQueries({ queryKey });
}

export function patchLibraryFile(client: QueryClient, file: AudioFileUI) {
  patchList(client, soundLibraryKeys.files(), file, normalizeAudioFileUpdate);
}

export function patchLibraryFolder(client: QueryClient, folder: Folder) {
  patchList(client, soundLibraryKeys.folders(), folder, item => item);
}
