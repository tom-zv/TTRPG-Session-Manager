import { useMemo } from "react";
import type { NoteEffect, NoteEffectType } from "shared/domain/notes/types.js";
import { useCampaignScope } from "src/app/contexts/CampaignSelectionContext.js";
import { buildSoundLibrary, type PickerTarget } from "src/components/Picker/soundTree.js";
import { useDnD5eEncounterSummaries } from "src/pages/EncounterManager/api/dnd5e/encounters/query/useDnD5eEncounterQueries.js";
import { useGetCollectionsOfType } from "src/pages/SoundManager/api/collections/useCollectionQueries.js";
import { useSoundLibrary } from "src/pages/SoundManager/api/files/useSoundLibrary.js";

export const effectNames = {
  sfx: "Sound effect",
  playlist: "Playlist",
  ambience: "Ambience",
  macro: "Macro",
  encounter: "Encounter",
} satisfies Record<NoteEffectType, string>;

export const effectTypes = Object.keys(effectNames) as NoteEffectType[];

export interface Catalog {
  targets?: PickerTarget[];
  loading: boolean;
  error: Error | null;
  unavailable?: string;
}

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);

function namedTargets(items: PickerTarget[] | undefined): PickerTarget[] | undefined {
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
  const library = useSoundLibrary({ enabled: types.has("sfx") });
  const playlists = useGetCollectionsOfType("playlist", { enabled: types.has("playlist"), refetchOnMount: "always" });
  const ambiences = useGetCollectionsOfType("ambience", { enabled: types.has("ambience"), refetchOnMount: "always" });
  const macros = useGetCollectionsOfType("macro", { enabled: types.has("macro"), refetchOnMount: "always" });
  const { ready, campaignId } = useCampaignScope();
  const encounters = useDnD5eEncounterSummaries(campaignId, { enabled: ready && types.has("encounter") });

  const sounds = useMemo(
    () => buildSoundLibrary(library.folders ?? [], library.files ?? []),
    [library.files, library.folders],
  );
  const playlistTargets = useMemo(() => namedTargets(playlists.data?.items), [playlists.data]);
  const ambienceTargets = useMemo(() => namedTargets(ambiences.data?.items), [ambiences.data]);
  const macroTargets = useMemo(() => namedTargets(macros.data?.items), [macros.data]);
  const encounterTargets = useMemo(() => namedTargets(encounters.data), [encounters.data]);

  const catalogs: Record<NoteEffectType, Catalog> = {
    sfx: { targets: library.files && sounds.targets, loading: library.loading, error: library.error },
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
  return { catalogs, directory: sounds.directory, foldersLoaded: library.folders !== undefined };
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
