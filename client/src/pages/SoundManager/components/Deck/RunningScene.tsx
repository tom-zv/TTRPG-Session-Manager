import React from "react";
import { PiStopFill } from "react-icons/pi";
import { Button } from "src/components/Button/Button.js";
import { useAmbienceAudio, useAudioItemControls } from "../../services/AudioService/AudioContext.js";
import type { AudioCollection } from "../../types/AudioItem.js";
import { Equalizer } from "../Equalizer/Equalizer.js";
import styles from "./Deck.module.css";

type RunningSceneProps = {
  collections: readonly AudioCollection[];
  selectedId: number | undefined;
  onSelect: (collectionId: number) => void;
  className?: string;
};

/**
 * The running scene while another one is on show: its name goes back to it and Stop ends it. Without
 * this the deck would read "Off" over ambience that is playing.
 */
export const RunningScene: React.FC<RunningSceneProps> = ({ collections, selectedId, onSelect, className }) => {
  const { playingCollectionId, playingFileIds } = useAmbienceAudio();
  const { toggleAudioItem } = useAudioItemControls();
  const running = collections.find((collection) => collection.id === playingCollectionId);
  if (!running || running.id === selectedId) return null;

  return (
    <div className={[styles.live, className].filter(Boolean).join(" ")} role="group" aria-label="Running scene">
      <Equalizer paused={playingFileIds.length === 0} className={styles.liveMark} />
      <button
        type="button"
        className={styles.liveName}
        title={`Show ${running.name}`}
        onClick={() => onSelect(running.id)}
      >
        {running.name}
      </button>
      <Button
        size="sm"
        icon={<PiStopFill aria-hidden="true" className={styles.stopIcon} />}
        aria-label={`Stop ${running.name}`}
        onClick={() => toggleAudioItem(running)}
      >
        Stop
      </Button>
    </div>
  );
};
