import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AudioEventTypes, on, off } from "../events.js";
import { ambienceModule, pendingVolumeSaves, VOLUME_SAVE_DELAY_MS } from "../playback.js";
import { getVolume } from "../volumeStore.js";
import type { AudioCollection, AudioFile } from "../../../types/AudioItem.js";
import { collectionKeys } from "../../../api/collections/useCollectionQueries.js";
import {
  getCachedAmbienceActive,
  useSetAmbienceFileActive,
  type SetAmbienceFileActiveVars,
} from "../../../api/collections/mutations/useAmbienceMutations.js";
import { useUpdateFileVolume } from "src/pages/SoundManager/api/collections/mutations/useCollectionItemMutations.js";

type AmbienceSnapshot = {
  playingCollectionId: number | undefined;
  playingFileIds: number[];
  /** The custom mix a Notes cue applied to the running collection; null on its saved defaults. */
  mixFileIds: number[] | null;
  volume: number;
};

let cachedAmbienceSnapshot: AmbienceSnapshot | null = null;

const areNumberArraysEqual = (a: number[], b: number[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const getAmbienceSnapshot = (): AmbienceSnapshot => {
  const nextSnapshot: AmbienceSnapshot = {
    playingCollectionId: ambienceModule.currentCollectionId,
    playingFileIds: ambienceModule.playingFileIds,
    mixFileIds: ambienceModule.mixFileIds,
    volume: getVolume("ambience"),
  };

  if (
    cachedAmbienceSnapshot &&
    cachedAmbienceSnapshot.playingCollectionId === nextSnapshot.playingCollectionId &&
    cachedAmbienceSnapshot.volume === nextSnapshot.volume &&
    areNumberArraysEqual(
      cachedAmbienceSnapshot.playingFileIds,
      nextSnapshot.playingFileIds
    ) &&
    (cachedAmbienceSnapshot.mixFileIds === null
      ? nextSnapshot.mixFileIds === null
      : nextSnapshot.mixFileIds !== null &&
        areNumberArraysEqual(cachedAmbienceSnapshot.mixFileIds, nextSnapshot.mixFileIds))
  ) {
    return cachedAmbienceSnapshot;
  }

  cachedAmbienceSnapshot = nextSnapshot;
  return nextSnapshot;
};

const subscribeToAmbienceSnapshot = (onStoreChange: () => void) => {
  on(AudioEventTypes.VOLUME_CHANGE, onStoreChange);
  on(AudioEventTypes.AMBIENCE_COLLECTION_CHANGE, onStoreChange);
  on(AudioEventTypes.AMBIENCE_FILE_CHANGE, onStoreChange);

  return () => {
    off(AudioEventTypes.VOLUME_CHANGE, onStoreChange);
    off(AudioEventTypes.AMBIENCE_COLLECTION_CHANGE, onStoreChange);
    off(AudioEventTypes.AMBIENCE_FILE_CHANGE, onStoreChange);
  };
};

/** Start or stop a file of the running collection to match its saved `active` flag. */
const applyActivation = (collectionId: number, file: AudioFile, active: boolean) => {
  if (active) void ambienceModule.activateAmbienceFile(collectionId, file);
  else ambienceModule.deactivateAmbienceFile(collectionId, file.id);
};

const reconcileReverted = ({ collectionId, file }: SetAmbienceFileActiveVars, active: boolean) =>
  applyActivation(collectionId, file, active);

/** Called once, by `AudioProvider`. Components read it through `useAmbienceAudio`. */
export function useAmbienceModule() {
  const { playingCollectionId, playingFileIds, mixFileIds, volume } = useSyncExternalStore(
    subscribeToAmbienceSnapshot,
    getAmbienceSnapshot,
    getAmbienceSnapshot
  );

  const queryClient = useQueryClient();
  const setFileActive = useSetAmbienceFileActive({ onReverted: reconcileReverted });
  const { mutate: saveFileVolume } = useUpdateFileVolume("ambience");

  // Start or stop a collection. The detail copy is the freshest record of which files are active.
  const toggleCollection = useCallback(
    (collection: AudioCollection) => {
      const detail = queryClient.getQueryData<AudioCollection>(collectionKeys.collection("ambience", collection.id));
      void ambienceModule.toggleCollection(detail ?? collection);
    },
    [queryClient]
  );

  // Flip whether a file plays when its collection runs, and save it.
  const toggleFileActivation = useCallback(
    (collection: AudioCollection, file: AudioFile) => {
      const mix = ambienceModule.currentCollectionId === collection.id ? ambienceModule.mixFileIds : null;
      const current = mix ? mix.includes(file.id) : getCachedAmbienceActive(queryClient, collection.id, file.id) ?? !!file.active;
      const active = !current;
      applyActivation(collection.id, file, active);
      setFileActive({ collectionId: collection.id, file, active });
    },
    [queryClient, setFileActive]
  );

  // Volume applies at once and saves per membership after the last change.
  const setFileVolume = useCallback(
    (collectionId: number, fileId: number, volume: number) => {
      ambienceModule.setFileVolume(collectionId, fileId, volume);
      pendingVolumeSaves.schedule(`ambience:${collectionId}:${fileId}`, VOLUME_SAVE_DELAY_MS, () =>
        saveFileVolume({ collectionId, fileId, volume })
      );
    },
    [saveFileVolume]
  );

  const setMasterVolume = useCallback((volume: number) => {
    ambienceModule.setMasterVolume(volume);
  }, []);

  return useMemo(
    () => ({
      // State
      playingCollectionId,
      playingFileIds,
      mixFileIds,
      volume,
      // Methods
      toggleCollection,
      toggleFileActivation,
      setFileVolume,
      setMasterVolume,
    }),
    [
      playingCollectionId,
      playingFileIds,
      mixFileIds,
      volume,
      toggleCollection,
      toggleFileActivation,
      setFileVolume,
      setMasterVolume,
    ]
  );
}
