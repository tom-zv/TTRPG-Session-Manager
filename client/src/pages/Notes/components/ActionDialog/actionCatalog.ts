import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { NoteEffect, NoteEffectType } from "shared/domain/notes/types.js";
import { useCampaignScope } from "src/app/contexts/CampaignSelectionContext.js";
import { useDnD5eEncounterSummaries } from "src/pages/EncounterManager/api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { useGetCollectionsOfType } from "src/pages/SoundManager/api/collections/useCollectionQueries.js";
import { getAllAudioFiles } from "src/pages/SoundManager/api/files/fileApi.js";
import { getAllFolders } from "src/pages/SoundManager/api/folderApi.js";
import type { AudioFileUI, Folder } from "src/pages/SoundManager/components/FolderTree/types.js";
import { NOTE_KEYS } from "../../api/query/keys.js";

export const effectNames = {
  sfx: "Sound effect",
  playlist: "Playlist",
  ambience: "Ambience",
  macro: "Macro",
  encounter: "Encounter",
} satisfies Record<NoteEffectType, string>;

export const effectTypes = Object.keys(effectNames) as NoteEffectType[];

export interface Target {
  id: number;
  name: string;
  detail?: string;
  folderPath?: string; // " / "-joined folder names, "" for library root
  ancestors?: number[];
  duplicateInFolder?: boolean;
  duration?: number; // from AudioFileUI.duration
}

export interface FolderEntry {
  id: number;
  name: string;
  parentId: number | null;
  path: number[];
  fullPath: string; // " / "-joined folder names including self
  directChildCount: number; // direct non-root subfolders + direct files
}

export interface Catalog {
  targets?: Target[];
  loading: boolean;
  error: Error | null;
  unavailable?: string;
}

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);

function soundLibrary(folders: Folder[], files: AudioFileUI[]) {
  const entries = new Map(folders.filter(folder => folder.type !== "root").map(folder => [folder.id, folder]));
  const paths = new Map<number, number[]>();
  const pathOf = (id: number): number[] => {
    const saved = paths.get(id);
    if (saved) return saved;
    const path: number[] = [];
    const seen = new Set<number>();
    let folder = entries.get(id);
    while (folder && !seen.has(folder.id)) {
      seen.add(folder.id);
      path.push(folder.id);
      folder = entries.get(folder.parentId);
    }
    path.reverse();
    paths.set(id, path);
    return path;
  };
  const directChildCounts = new Map<number, number>();
  for (const folder of entries.values()) {
    const parentId = entries.has(folder.parentId) ? folder.parentId : null;
    if (parentId !== null) {
      directChildCounts.set(parentId, (directChildCounts.get(parentId) ?? 0) + 1);
    }
  }
  for (const file of files) {
    if (entries.has(file.folderId)) {
      directChildCounts.set(file.folderId, (directChildCounts.get(file.folderId) ?? 0) + 1);
    }
  }
  const directory: FolderEntry[] = [...entries.values()].sort(byName).map(folder => {
    const path = pathOf(folder.id);
    return {
      id: folder.id,
      name: folder.name,
      parentId: entries.has(folder.parentId) ? folder.parentId : null,
      path,
      fullPath: path.map(id => entries.get(id)?.name ?? "").filter(Boolean).join(" / "),
      directChildCount: directChildCounts.get(folder.id) ?? 0,
    };
  });
  const namesInFolder = new Map<string, number>();
  const fileKey = (file: AudioFileUI) => `${file.folderId}/${file.name}`;
  for (const file of files) {
    const key = fileKey(file);
    namesInFolder.set(key, (namesInFolder.get(key) ?? 0) + 1);
  }
  const targets: Target[] = [...files].sort(byName).map(file => {
    const ancestors = pathOf(file.folderId);
    const folderPath = ancestors.map(id => entries.get(id)?.name ?? "").filter(Boolean).join(" / ");
    return {
      id: file.id,
      name: file.name,
      ancestors,
      duplicateInFolder: (namesInFolder.get(fileKey(file)) ?? 0) > 1,
      folderPath,
      detail: folderPath || "Library root",
      duration: file.duration,
    };
  });
  return { directory, targets };
}

function namedTargets(items: Target[] | undefined): Target[] | undefined {
  if (!items) return undefined;
  const counts = new Map<string, number>();
  for (const { name } of items) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...items].sort(byName).map(item => ({
    id: item.id,
    name: item.name,
    detail: (counts.get(item.name) ?? 0) > 1 ? `#${item.id}` : undefined,
  }));
}

export function useActionCatalog(types: ReadonlySet<NoteEffectType>) {
  const files = useQuery({
    queryKey: NOTE_KEYS.audioFiles(),
    queryFn: getAllAudioFiles,
    enabled: types.has("sfx"),
    staleTime: 0,
  });
  const folders = useQuery({
    queryKey: NOTE_KEYS.audioFolders(),
    queryFn: getAllFolders,
    enabled: types.has("sfx"),
    staleTime: 0,
  });
  const playlists = useGetCollectionsOfType("playlist", { enabled: types.has("playlist"), refetchOnMount: "always" });
  const ambiences = useGetCollectionsOfType("ambience", { enabled: types.has("ambience"), refetchOnMount: "always" });
  const macros = useGetCollectionsOfType("macro", { enabled: types.has("macro"), refetchOnMount: "always" });
  const { ready, campaignId } = useCampaignScope();
  const encounters = useDnD5eEncounterSummaries(campaignId, { enabled: ready && types.has("encounter") });

  const sounds = useMemo(() => soundLibrary(folders.data ?? [], files.data ?? []), [files.data, folders.data]);
  const playlistTargets = useMemo(() => namedTargets(playlists.data?.items), [playlists.data]);
  const ambienceTargets = useMemo(() => namedTargets(ambiences.data?.items), [ambiences.data]);
  const macroTargets = useMemo(() => namedTargets(macros.data?.items), [macros.data]);
  const encounterTargets = useMemo(() => namedTargets(encounters.data), [encounters.data]);

  const catalogs: Record<NoteEffectType, Catalog> = {
    sfx: { targets: files.data && sounds.targets, loading: files.isLoading || folders.isLoading, error: files.error ?? folders.error },
    playlist: { targets: playlistTargets, loading: playlists.isLoading, error: playlists.error },
    ambience: { targets: ambienceTargets, loading: ambiences.isLoading, error: ambiences.error },
    macro: { targets: macroTargets, loading: macros.isLoading, error: macros.error },
    encounter: {
      targets: encounterTargets,
      loading: !ready || encounters.isLoading,
      error: encounters.error,
      unavailable: ready && campaignId === null ? "Select a campaign to browse its encounters." : undefined,
    },
  };
  return { catalogs, directory: sounds.directory, foldersLoaded: folders.data !== undefined };
}

export function targetName(
  effect: NoteEffect,
  catalogs: ReturnType<typeof useActionCatalog>["catalogs"],
) {
  const catalog = catalogs[effect.type];
  const target = catalog.targets?.find(item => item.id === effect.id);
  if (target) return target.name;
  const missing = catalog.targets ? "not found" : catalog.unavailable || catalog.error ? "unavailable" : "";
  return `#${effect.id}${missing ? ` (${missing})` : ""}`;
}
