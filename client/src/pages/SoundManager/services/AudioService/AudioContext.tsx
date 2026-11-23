import React, {
  createContext,
  useContext,
  useCallback,
  useMemo,
} from "react";
import { usePlaylistModule } from "./hooks/usePlaylistModule.js";
import { useAmbienceModule } from "./hooks/useAmbienceModule.js";
import { useSfxModule } from "./hooks/useSfxModule.js";
import {
  AudioCollection,
  AudioItem,
  isAudioFile,
  isAudioMacro,
  isAudioCollection,
} from "../../types/AudioItem.js";

export type AudioItemPlayState = "unsupported" | "off" | "active" | "playing";

interface AudioItemControlsContextType {
  /** Play, pause or stop by item kind. Components render from subscribed state, not a result. */
  toggleAudioItem: (
    item: AudioItem,
    parentCollection?: AudioCollection
  ) => void;
  updateAudioItemVolume: (
    item: AudioItem,
    volume: number,
    parentCollection?: AudioCollection
  ) => void;
}

interface AudioItemStateContextType {
  getAudioItemPlayState: (
    item: AudioItem,
    parentCollection?: AudioCollection
  ) => AudioItemPlayState;
  isCurrentPlaylistTrack: (
    item: AudioItem,
    parentCollection: AudioCollection
  ) => boolean;
}

type PlaylistAudioContextType = ReturnType<typeof usePlaylistModule>;
type AmbienceAudioContextType = ReturnType<typeof useAmbienceModule>;
type SfxAudioContextType = ReturnType<typeof useSfxModule>;

const AudioItemControlsContext = createContext<
  AudioItemControlsContextType | undefined
>(undefined);
const AudioItemStateContext = createContext<
  AudioItemStateContextType | undefined
>(undefined);
const PlaylistAudioContext = createContext<
  PlaylistAudioContextType | undefined
>(undefined);
const AmbienceAudioContext = createContext<
  AmbienceAudioContextType | undefined
>(undefined);
const SfxAudioContext = createContext<SfxAudioContextType | undefined>(
  undefined
);

function useRequiredAudioContext<T>(
  context: React.Context<T | undefined>,
  hookName: string
) {
  const value = useContext(context);
  if (value === undefined) {
    throw new Error(`${hookName} must be used within an AudioProvider`);
  }
  return value;
}

export function AudioProvider({ children }: { children: React.ReactNode }) {
  const playlist = usePlaylistModule();
  const ambience = useAmbienceModule();
  const sfx = useSfxModule();

  const {
    currentPlaylistId,
    currentTrackId,
    isPlaying: isPlaylistPlaying,
    togglePlaylist,
    setVolume: setPlaylistVolume,
  } = playlist;
  const {
    playingCollectionId,
    playingFileIds,
    mixFileIds,
    toggleCollection,
    toggleFileActivation,
    setFileVolume,
    setMasterVolume,
  } = ambience;
  const {
    playingSoundIds,
    playingMacroIds,
    toggleFile,
    toggleMacro,
    setVolume: setSfxVolume,
    setSoundVolume,
    setMacroVolume,
  } = sfx;

  const toggleAudioItem = useCallback(
    (item: AudioItem, parentCollection?: AudioCollection): void => {
      if (isAudioMacro(item)) {
        toggleMacro(item);
        return;
      }

      if (isAudioCollection(item)) {
        switch (item.audioType) {
          case "playlist":
            togglePlaylist(item);
            return;
          case "ambience":
            toggleCollection(item);
            return;
          case "sfx":
            return;
        }
      }

      if (isAudioFile(item)) {
        switch (parentCollection?.audioType) {
          case "playlist":
            togglePlaylist(parentCollection, item.id);
            return;
          case "ambience":
            toggleFileActivation(parentCollection, item);
            return;
          default:
            toggleFile(item);
            return;
        }
      }

      console.warn("Invalid audio item type:", item);
    },
    [
      toggleMacro,
      togglePlaylist,
      toggleCollection,
      toggleFile,
      toggleFileActivation,
    ]
  );

  const getAudioItemPlayState = useCallback(
    (item: AudioItem, parentCollection?: AudioCollection): AudioItemPlayState => {
      if (isAudioCollection(item)) {
        if (isAudioMacro(item)) {
          return playingMacroIds.some((macro) => macro === item.id)
            ? "playing"
            : "off";
        }

        switch (item.audioType) {
          case "playlist":
            return currentPlaylistId === item.id && isPlaylistPlaying
              ? "playing"
              : "off";
          case "ambience": {
            const isCollectionRunning = playingCollectionId === item.id;
            if (!isCollectionRunning) {
              return "off";
            }
            return playingFileIds.length > 0 ? "playing" : "active";
          }
          case "sfx":
            return "unsupported";
        }
      }

      if (isAudioFile(item)) {
        if (parentCollection) {
          switch (parentCollection.audioType) {
            case "playlist":
              return currentPlaylistId === parentCollection.id &&
                isPlaylistPlaying &&
                currentTrackId === item.id
                ? "playing"
                : "off";
            case "ambience": {
              const running = playingCollectionId === parentCollection.id;
              const isFilePlaying = running && playingFileIds.includes(item.id);
              if (isFilePlaying) {
                return "playing";
              }
              if (running && mixFileIds ? mixFileIds.includes(item.id) : item.active) {
                return "active";
              }
              return "off";
            }
            case "sfx":
              return playingSoundIds.some((sound) => sound === item.id)
                ? "playing"
                : "off";
          }
        }

        return playingSoundIds.some((sound) => sound === item.id)
          ? "playing"
          : "off";
      }

      return "off";
    },
    [
      currentPlaylistId,
      isPlaylistPlaying,
      currentTrackId,
      playingCollectionId,
      playingFileIds,
      mixFileIds,
      playingSoundIds,
      playingMacroIds,
    ]
  );

  const isCurrentPlaylistTrack = useCallback(
    (item: AudioItem, parentCollection: AudioCollection): boolean => {
      return (
        isAudioFile(item) &&
        parentCollection.audioType === "playlist" &&
        currentPlaylistId === parentCollection.id &&
        currentTrackId === item.id
      );
    },
    [currentPlaylistId, currentTrackId]
  );

  const updateAudioItemVolume = useCallback(
    (item: AudioItem, volume: number, parentCollection?: AudioCollection) => {
      if (isAudioMacro(item)) {
        setMacroVolume(item.id, volume);
        return;
      }

      if (isAudioCollection(item)) {
        switch (item.audioType) {
          case "macro":
            break;
          case "playlist":
            if (item.id === currentPlaylistId) {
              setPlaylistVolume(volume);
            }
            break;
          case "ambience":
            if (item.id === playingCollectionId) {
              setMasterVolume(volume);
            }
            break;
          case "sfx":
            setSfxVolume(volume);
            break;
        }
      } else if (isAudioFile(item)) {
        if (!parentCollection) {
          return;
        }
        switch (parentCollection.audioType) {
          case "playlist":
            if (parentCollection.id === currentPlaylistId) {
              setPlaylistVolume(volume);
            }
            break;
          case "ambience":
            setFileVolume(parentCollection.id, item.id, volume);
            break;
          case "sfx":
            setSoundVolume(parentCollection.id, item.id, volume);
            break;
        }
      }
    },
    [
      currentPlaylistId,
      playingCollectionId,
      setFileVolume,
      setMacroVolume,
      setMasterVolume,
      setPlaylistVolume,
      setSfxVolume,
      setSoundVolume,
    ]
  );

  const audioItemControlsValue: AudioItemControlsContextType = useMemo(
    () => ({
      toggleAudioItem,
      updateAudioItemVolume,
    }),
    [toggleAudioItem, updateAudioItemVolume]
  );

  const audioItemStateValue: AudioItemStateContextType = useMemo(
    () => ({
      getAudioItemPlayState,
      isCurrentPlaylistTrack,
    }),
    [getAudioItemPlayState, isCurrentPlaylistTrack]
  );

  return (
    <PlaylistAudioContext.Provider value={playlist}>
      <AmbienceAudioContext.Provider value={ambience}>
        <SfxAudioContext.Provider value={sfx}>
          <AudioItemControlsContext.Provider value={audioItemControlsValue}>
            <AudioItemStateContext.Provider value={audioItemStateValue}>
              {children}
            </AudioItemStateContext.Provider>
          </AudioItemControlsContext.Provider>
        </SfxAudioContext.Provider>
      </AmbienceAudioContext.Provider>
    </PlaylistAudioContext.Provider>
  );
}

export function useAudioItemControls() {
  return useRequiredAudioContext(
    AudioItemControlsContext,
    "useAudioItemControls"
  );
}

export function useAudioItemState() {
  return useRequiredAudioContext(AudioItemStateContext, "useAudioItemState");
}

export function usePlaylistAudio() {
  return useRequiredAudioContext(PlaylistAudioContext, "usePlaylistAudio");
}

export function useAmbienceAudio() {
  return useRequiredAudioContext(AmbienceAudioContext, "useAmbienceAudio");
}

export function useSfxAudio() {
  return useRequiredAudioContext(SfxAudioContext, "useSfxAudio");
}

export const Audio = {
  usePlaylist: usePlaylistAudio,
  useAmbience: useAmbienceAudio,
  useSfx: useSfxAudio,
  useAudioItemControls,
  useAudioItemState,
};
