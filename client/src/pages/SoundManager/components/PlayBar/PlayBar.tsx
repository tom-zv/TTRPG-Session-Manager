import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  useAudioItemControls,
  usePlaylistAudio,
} from '../../services/AudioService/AudioContext.js';
import { useGetCollectionById } from '../../api/collections/useCollectionQueries.js';
import {
  PiSkipBackFill,
  PiSkipForwardFill,
  PiSpeakerHighFill,
  PiSpeakerLowFill,
  PiSpeakerSlashFill,
} from 'react-icons/pi';
import { PlayPauseButton } from '../PlayPauseButton/PlayPauseButton.js';
import { PlaylistArt, playlistArtHue } from '../PlaylistArt/PlaylistArt.js';
import { usePlaylistPanel } from '../PlaylistPanel/PlaylistPanelContext.js';
import { isAudioFile, type AudioFile } from 'src/pages/SoundManager/types/AudioItem.js';
import { removeTrackNumberPrefix } from '../../utils/trackName.js';
import styles from './PlayBar.module.css';

interface PlayBarProps {
  className?: string;
}

const formatTime = (seconds: number): string => {
  if (isNaN(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
};

/** Fill of a range input, read by its track gradient. */
const rangeStyle = (fraction: number) =>
  ({ '--range-progress': `${Math.min(Math.max(fraction, 0), 1) * 100}%` }) as React.CSSProperties;

const PlayBar: React.FC<PlayBarProps> = React.memo(({ className = '' }) => {
  const {
    currentPlaylistId,
    currentTrackId,
    isPlaying,
    playlistVolume,
    nextTrack,
    previousTrack,
    setVolume,
    duration,
    position,
    seekToPosition,
  } = usePlaylistAudio();
  const { toggleAudioItem } = useAudioItemControls();
  const { revealCurrentTrack } = usePlaylistPanel();
  const [showRemaining, setShowRemaining] = useState(false);
  // The level to return to on unmute; a drag to 0 does not overwrite it.
  const volumeBeforeMute = useRef(1);

  // Fetch the current collection data using React Query
  const { data: currentCollection } = useGetCollectionById(
    'playlist',
    currentPlaylistId || 0
  );

  // The track is identified by id; its number follows the playlist's current order.
  const currentIndex = currentCollection?.items?.findIndex((item) => item.id === currentTrackId) ?? -1;
  const currentTrack = useMemo<AudioFile | undefined>(() => {
    const item = currentIndex >= 0 ? currentCollection?.items?.[currentIndex] : undefined;
    return item && isAudioFile(item) ? item : undefined;
  }, [currentCollection, currentIndex]);

  const trackCount = currentCollection?.items?.length ?? 0;
  const hasTimeline = Boolean(currentTrack) && duration > 0;
  const formattedPosition = formatTime(position);
  const formattedDuration = formatTime(duration);
  const formattedRemaining = `-${formatTime(Math.max(duration - position, 0))}`;

  // Pauses or resumes the loaded playlist at its current track.
  const handleTogglePlay = useCallback(() => {
    if (currentCollection) toggleAudioItem(currentCollection);
  }, [currentCollection, toggleAudioItem]);

  const handleVolumeChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const volume = parseFloat(e.target.value);
    if (volume > 0) volumeBeforeMute.current = volume;
    setVolume(volume);
  }, [setVolume]);

  const isMuted = playlistVolume === 0;
  const toggleMute = useCallback(() => {
    if (isMuted) {
      setVolume(volumeBeforeMute.current || 1);
    } else {
      volumeBeforeMute.current = playlistVolume;
      setVolume(0);
    }
  }, [isMuted, playlistVolume, setVolume]);

  const handleSeek = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    seekToPosition(parseFloat(e.target.value));
  }, [seekToPosition]);

  const VolumeIcon = isMuted
    ? PiSpeakerSlashFill
    : playlistVolume < 0.5
      ? PiSpeakerLowFill
      : PiSpeakerHighFill;

  const barStyle = currentCollection
    ? ({ '--play-bar-hue': playlistArtHue(currentCollection.id) } as React.CSSProperties)
    : undefined;

  return (
    <div
      className={[styles.playBar, className].filter(Boolean).join(' ')}
      data-idle={currentTrack ? undefined : ''}
      style={barStyle}
    >
      <div className={styles.nowPlaying}>
        <PlaylistArt playlist={currentCollection} className={styles.art} />

        <div className={styles.trackInfo}>
          {currentTrack && currentCollection ? (
            <>
              <button
                type="button"
                className={styles.trackName}
                onClick={() => revealCurrentTrack(currentCollection.id)}
                title={`Show ${removeTrackNumberPrefix(currentTrack.name)} in ${currentCollection.name}`}
              >
                {removeTrackNumberPrefix(currentTrack.name)}
              </button>
              <span className={styles.trackMeta}>
                <span className={styles.collectionName}>{currentCollection.name}</span>
                <span aria-hidden> · </span>
                <span className={styles.trackPosition}>
                  {currentIndex + 1} of {trackCount}
                </span>
              </span>
            </>
          ) : (
            <>
              <span className={styles.trackName}>Nothing playing</span>
              <span className={styles.trackMeta}>Pick a playlist to start</span>
            </>
          )}
        </div>

        <div className={styles.controls}>
          <button
            type="button"
            className={styles.controlButton}
            onClick={previousTrack}
            disabled={!currentTrack}
            aria-label="Previous track"
            title="Previous track"
          >
            <PiSkipBackFill aria-hidden />
          </button>

          <PlayPauseButton
            size="md"
            appearance="solid"
            isPlaying={isPlaying}
            onClick={handleTogglePlay}
            disabled={!currentCollection}
            subject="track"
          />

          <button
            type="button"
            className={styles.controlButton}
            onClick={nextTrack}
            disabled={!currentTrack}
            aria-label="Next track"
            title="Next track"
          >
            <PiSkipForwardFill aria-hidden />
          </button>
        </div>
      </div>

      <div className={styles.timeline}>
        <span className={styles.time}>{formattedPosition}</span>
        <input
          type="range"
          min="0"
          max={duration || 0}
          step="0.01"
          value={position}
          onChange={handleSeek}
          className={`${styles.range} ${styles.seekBar}`}
          style={rangeStyle(duration > 0 ? position / duration : 0)}
          disabled={!hasTimeline}
          aria-label="Seek"
          aria-valuetext={`${formattedPosition} of ${formattedDuration}`}
        />
        <button
          type="button"
          className={`${styles.time} ${styles.timeToggle}`}
          onClick={() => setShowRemaining((current) => !current)}
          disabled={!hasTimeline}
          aria-label={showRemaining ? 'Show track length' : 'Show time remaining'}
          title={showRemaining ? 'Show track length' : 'Show time remaining'}
        >
          {showRemaining && hasTimeline ? formattedRemaining : formattedDuration}
        </button>

        <div className={styles.volume}>
          <button
            type="button"
            className={styles.muteButton}
            onClick={toggleMute}
            aria-label="Mute playlist"
            aria-pressed={isMuted}
            title={isMuted ? 'Unmute' : 'Mute'}
          >
            <VolumeIcon aria-hidden />
          </button>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={playlistVolume}
            onChange={handleVolumeChange}
            className={`${styles.range} ${styles.volumeSlider}`}
            style={rangeStyle(playlistVolume)}
            aria-label="Playlist volume"
            aria-valuetext={`${Math.round(playlistVolume * 100)}%`}
          />
        </div>
      </div>
    </div>
  );
}, (prevProps, nextProps) => {
  return prevProps.className === nextProps.className;
});

PlayBar.displayName = 'PlayBar';

export default PlayBar;
