import React, { useEffect, useCallback, useMemo, useRef } from 'react';
import {
  useAudioItemControls,
  usePlaylistAudio,
} from '../../services/AudioService/AudioContext.js';
import { useGetCollectionById } from '../../api/collections/useCollectionQueries.js';
import { PiSkipBackFill, PiSkipForwardFill, PiSpeakerHigh, PiSpeakerSlash } from 'react-icons/pi';
import { PlayPauseButton } from '../PlayPauseButton/PlayPauseButton.js';
import type { AudioFile } from 'src/pages/SoundManager/types/AudioItem.js';
import { removeTrackNumberPrefix } from '../../utils/trackName.js';
import styles from './PlayBar.module.css';

interface PlayBarProps {
  className?: string;
}

// Helper function for formatting time
const formatTime = (seconds: number): string => {
  if (isNaN(seconds) || seconds < 0) return "0:00"; 
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
};

const PlayBar: React.FC<PlayBarProps> = React.memo(({ className = '' }) => {
  const {
    currentPlaylistId,
    currentIndex,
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
  
  // Fetch the current collection data using React Query
  const { data: currentCollection } = useGetCollectionById(
    'playlist', 
    currentPlaylistId || 0
  );

  const currentTrack = useMemo<AudioFile | undefined>(() => {
    return currentCollection?.items?.[currentIndex] as AudioFile | undefined;
  }, [currentCollection, currentIndex]);

  const displayName = currentTrack
    ? removeTrackNumberPrefix(currentTrack.name)
    : "No track selected";

  // Memoize formatted time values to prevent recalculations
  const formattedPosition = useMemo(() => formatTime(position), [position]);
  const formattedDuration = useMemo(() => formatTime(duration), [duration]);

  // Ref for the seek bar element
  const seekBarRef = useRef<HTMLInputElement>(null);
  
  // Update progress indicator whenever position or duration changes
  useEffect(() => {
    const progressPercent = duration > 0 ? (position / duration) * 100 : 0;
    seekBarRef.current?.style.setProperty('--seek-progress', `${progressPercent}%`);
  }, [position, duration]);

  // Handle play/pause toggle
  const handleTogglePlay = useCallback(() => {
    if (currentTrack && currentCollection) { 
      toggleAudioItem(currentTrack, currentCollection);
    } else if (currentCollection) {
      toggleAudioItem(currentCollection);
    }
  }, [currentTrack, currentCollection, toggleAudioItem]);

  // Handle volume change
  const handleVolumeChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setVolume(parseFloat(e.target.value));
  }, [setVolume]);

  // Handle seek
  const handleSeek = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    seekToPosition(parseFloat(e.target.value));
  }, [seekToPosition]);

  return (
    <div className={[styles.playBar, className].filter(Boolean).join(' ')}>
      <div className={styles.transportRow}>
        <div className={styles.trackInfo}>
          <span className={styles.trackName} title={displayName}>
            {displayName}
          </span>
          {currentTrack && currentCollection && (
            <span className={styles.collectionName} title={currentCollection.name}>
              {currentCollection.name}
            </span>
          )}
        </div>

        <div className={styles.controls}>
          <button
            className={`icon-button ${styles.controlButton}`}
            onClick={previousTrack}
            disabled={!currentTrack}
            aria-label="Previous track"
          >
            <PiSkipBackFill aria-hidden />
          </button>

          <PlayPauseButton
            isPlaying={isPlaying}
            onClick={handleTogglePlay}
            disabled={!currentCollection}
            subject="track"
          />

          <button
            className={`icon-button ${styles.controlButton}`}
            onClick={nextTrack}
            disabled={!currentTrack}
            aria-label="Next track"
          >
            <PiSkipForwardFill aria-hidden />
          </button>
        </div>
      </div>

      <div className={styles.sliderRow}>
        <div className={styles.seekContainer}>
          <span className={styles.timeDisplay}>{formattedPosition}</span>
          <input
            ref={seekBarRef}
            type="range"
            min="0"
            max={duration || 0}
            step="0.01"
            value={position}
            onChange={handleSeek}
            className={styles.seekBar}
            disabled={!currentTrack || duration <= 0}
            aria-label="Seek"
            aria-valuetext={`${formattedPosition} of ${formattedDuration}`}
          />
          <span className={styles.timeDisplay}>{formattedDuration}</span>
        </div>
        <div className={styles.volume}>
          {playlistVolume === 0 ? <PiSpeakerSlash aria-hidden /> : <PiSpeakerHigh aria-hidden />}
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={playlistVolume}
            onChange={handleVolumeChange}
            className={styles.volumeSlider}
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
