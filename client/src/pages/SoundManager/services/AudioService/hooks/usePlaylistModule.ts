import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { collectionKeys, useGetCollectionById } from '../../../api/collections/useCollectionQueries.js';
import type { AudioCollection } from '../../../types/AudioItem.js';
import { AudioEventTypes, on, off } from '../events.js';
import { playlistModule } from '../playback.js';
import { getVolume } from '../volumeStore.js';

type PlaylistSnapshot = {
  currentPlaylistId: number | null;
  currentTrackId: number | null;
  isPlaying: boolean;
  playlistVolume: number;
  duration: number;
};

let cachedPlaylistSnapshot: PlaylistSnapshot | null = null;

const getPlaylistSnapshot = (): PlaylistSnapshot => {
  const nextSnapshot: PlaylistSnapshot = {
    currentPlaylistId: playlistModule.getCurrentPlaylistId(),
    currentTrackId: playlistModule.getCurrentTrackId(),
    isPlaying: playlistModule.isPlaylistPlaying(),
    playlistVolume: getVolume('playlist'),
    duration: playlistModule.getDuration(),
  };

  if (
    cachedPlaylistSnapshot &&
    cachedPlaylistSnapshot.currentPlaylistId === nextSnapshot.currentPlaylistId &&
    cachedPlaylistSnapshot.currentTrackId === nextSnapshot.currentTrackId &&
    cachedPlaylistSnapshot.isPlaying === nextSnapshot.isPlaying &&
    cachedPlaylistSnapshot.playlistVolume === nextSnapshot.playlistVolume &&
    cachedPlaylistSnapshot.duration === nextSnapshot.duration
  ) {
    return cachedPlaylistSnapshot;
  }

  cachedPlaylistSnapshot = nextSnapshot;
  return nextSnapshot;
};

const subscribeToPlaylistSnapshot = (onStoreChange: () => void) => {
  on(AudioEventTypes.VOLUME_CHANGE, onStoreChange);
  on(AudioEventTypes.PLAYLIST_CHANGE, onStoreChange);
  on(AudioEventTypes.PLAYLIST_TRACK_CHANGE, onStoreChange);
  on(AudioEventTypes.PLAYLIST_STATE_CHANGE, onStoreChange);

  return () => {
    off(AudioEventTypes.VOLUME_CHANGE, onStoreChange);
    off(AudioEventTypes.PLAYLIST_CHANGE, onStoreChange);
    off(AudioEventTypes.PLAYLIST_TRACK_CHANGE, onStoreChange);
    off(AudioEventTypes.PLAYLIST_STATE_CHANGE, onStoreChange);
  };
};

/** Called once, by `AudioProvider`. Components read it through `usePlaylistAudio`. */
export function usePlaylistModule() {
  const queryClient = useQueryClient();
  const {
    currentPlaylistId,
    currentTrackId,
    isPlaying,
    playlistVolume,
    duration,
  } = useSyncExternalStore(
    subscribeToPlaylistSnapshot,
    getPlaylistSnapshot,
    getPlaylistSnapshot
  );
  const [position, setPosition] = useState<number>(() =>
    playlistModule.getCurrentPlaylistPosition()
  );

  // The loaded playlist's detail stays subscribed while it is loaded, wherever the GM navigates;
  // edits to it (remove, reorder, add) reach playback from here.
  const { data: loadedPlaylist } = useGetCollectionById('playlist', currentPlaylistId ?? 0);
  useEffect(() => {
    if (loadedPlaylist) playlistModule.syncPlaylist(loadedPlaylist);
  }, [loadedPlaylist]);

  /* Methods
  ***********/
  /** Another playlist starts at `trackId` or its first track; the loaded one switches track, or pauses and resumes. */
  const togglePlaylist = useCallback((collection: AudioCollection, trackId?: number) => {
    const detail = queryClient.getQueryData<AudioCollection>(collectionKeys.collection('playlist', collection.id));
    void playlistModule.togglePlaylist(detail ?? collection, trackId);
  }, [queryClient]);

  const nextTrack = useCallback(() => {
    void playlistModule.nextTrack();
  }, []);

  const previousTrack = useCallback(() => {
    void playlistModule.previousTrack();
  }, []);

  const setVolume = useCallback((volume: number) => {
    playlistModule.updateVolume(volume);
  }, []);

  const toggleMute = useCallback(() => {
    playlistModule.toggleMute();
  }, []);

  const seekToPosition = useCallback((time: number) => {
    playlistModule.seek(time);
    setPosition(time); // Optimistic UI update
  }, []);

  // Keep time position in sync with playback events and while actively playing.
  useEffect(() => {
    const syncPosition = () => {
      setPosition(playlistModule.getCurrentPlaylistPosition());
    };

    on(AudioEventTypes.PLAYLIST_TRACK_CHANGE, syncPosition);
    on(AudioEventTypes.PLAYLIST_STATE_CHANGE, syncPosition);

    return () => {
      off(AudioEventTypes.PLAYLIST_TRACK_CHANGE, syncPosition);
      off(AudioEventTypes.PLAYLIST_STATE_CHANGE, syncPosition);
    };
  }, []);

  useEffect(() => {
    if (!isPlaying) return undefined;

    const intervalId = window.setInterval(() => {
      setPosition(playlistModule.getCurrentPlaylistPosition());
    }, 1000);

    return () => window.clearInterval(intervalId);
  }, [isPlaying]);

  return useMemo(
    () => ({
      // playlist id and state
      currentPlaylistId,
      currentTrackId,
      isPlaying,
      playlistVolume,
      position,
      duration,
      // Methods
      togglePlaylist,
      nextTrack,
      previousTrack,
      setVolume,
      toggleMute,
      seekToPosition,
    }),
    [
      currentPlaylistId,
      currentTrackId,
      isPlaying,
      playlistVolume,
      position,
      duration,
      togglePlaylist,
      nextTrack,
      previousTrack,
      setVolume,
      toggleMute,
      seekToPosition,
    ]
  );
}
