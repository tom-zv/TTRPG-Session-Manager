import { useCallback, useMemo, useSyncExternalStore } from "react";
import { pendingVolumeSaves, sfxModule, VOLUME_SAVE_DELAY_MS } from "../playback.js";
import { AudioEventTypes, on, off } from "../events.js";
import { useUpdateFileVolume } from "src/pages/SoundManager/api/collections/mutations/useCollectionItemMutations.js";
import { useUpdateMacroVolume } from "src/pages/SoundManager/api/collections/useSfxMutations.js";
import type { AudioFile, AudioMacro } from "../../../types/AudioItem.js";

type SfxSnapshot = {
  volume: number;
  playingSoundIds: number[];
  playingMacroIds: number[];
};

let cachedSfxSnapshot: SfxSnapshot | null = null;

const areNumberArraysEqual = (a: number[], b: number[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const getSfxSnapshot = (): SfxSnapshot => {
  const nextSnapshot: SfxSnapshot = {
    volume: sfxModule.volume,
    playingSoundIds: sfxModule.playingSoundIds,
    playingMacroIds: sfxModule.playingMacroIds,
  };

  if (
    cachedSfxSnapshot &&
    cachedSfxSnapshot.volume === nextSnapshot.volume &&
    areNumberArraysEqual(
      cachedSfxSnapshot.playingSoundIds,
      nextSnapshot.playingSoundIds
    ) &&
    areNumberArraysEqual(
      cachedSfxSnapshot.playingMacroIds,
      nextSnapshot.playingMacroIds
    )
  ) {
    return cachedSfxSnapshot;
  }

  cachedSfxSnapshot = nextSnapshot;
  return nextSnapshot;
};

const subscribeToSfxSnapshot = (onStoreChange: () => void) => {
  on(AudioEventTypes.VOLUME_CHANGE, onStoreChange);
  on(AudioEventTypes.SFX_FILE_CHANGE, onStoreChange);
  on(AudioEventTypes.SFX_MACRO_CHANGE, onStoreChange);

  return () => {
    off(AudioEventTypes.VOLUME_CHANGE, onStoreChange);
    off(AudioEventTypes.SFX_FILE_CHANGE, onStoreChange);
    off(AudioEventTypes.SFX_MACRO_CHANGE, onStoreChange);
  };
};

/** Called once, by `AudioProvider`. Components read it through `useSfxAudio`. */
export function useSfxModule() {
  const {
    volume: masterVolume,
    playingSoundIds,
    playingMacroIds,
  } = useSyncExternalStore(
    subscribeToSfxSnapshot,
    getSfxSnapshot,
    getSfxSnapshot
  );

  const { mutate: saveFileVolume } = useUpdateFileVolume("sfx");
  const { mutate: saveMacroVolume } = useUpdateMacroVolume();

  // A second toggle stops the file or macro, also while it is still loading.
  const toggleFile = useCallback((sound: AudioFile) => {
    void sfxModule.toggleFile(sound);
  }, []);

  const toggleMacro = useCallback((macro: AudioMacro) => {
    void sfxModule.toggleMacro(macro);
  }, []);

  /** Stops every running file and macro, whichever board they were started from. */
  const stopAll = useCallback(() => {
    sfxModule.reset();
  }, []);

  const setMasterVolume = useCallback((volume: number) => {
    sfxModule.setMasterVolume(volume);
  }, []);

  // Volumes apply at once and save per target after its last change.
  const setSoundVolume = useCallback(
    (parentCollectionId: number, id: number, volume: number) => {
      sfxModule.setSfxFileVolume(id, volume);
      pendingVolumeSaves.schedule(`sfx:${parentCollectionId}:${id}`, VOLUME_SAVE_DELAY_MS, () =>
        saveFileVolume({ collectionId: parentCollectionId, fileId: id, volume })
      );
    },
    [saveFileVolume]
  );

  const setMacroVolume = useCallback(
    (id: number, volume: number) => {
      sfxModule.setMacroVolume(id, volume);
      pendingVolumeSaves.schedule(`macro:${id}`, VOLUME_SAVE_DELAY_MS, () =>
        saveMacroVolume({ macroId: id, volume })
      );
    },
    [saveMacroVolume]
  );

  const getFileProgress = useCallback((id: number) => sfxModule.getFileProgress(id), []);
  const getMacroProgress = useCallback((id: number) => sfxModule.getMacroProgress(id), []);

  return useMemo(
    () => ({
      // State
      volume: masterVolume,
      playingSoundIds,
      playingMacroIds,

      // Methods
      toggleFile,
      toggleMacro,
      stopAll,
      setVolume: setMasterVolume,
      setSoundVolume,
      setMacroVolume,
      getFileProgress,
      getMacroProgress,
    }),
    [
      masterVolume,
      playingSoundIds,
      playingMacroIds,
      toggleFile,
      toggleMacro,
      stopAll,
      setMasterVolume,
      setSoundVolume,
      setMacroVolume,
      getFileProgress,
      getMacroProgress,
    ]
  );
}
