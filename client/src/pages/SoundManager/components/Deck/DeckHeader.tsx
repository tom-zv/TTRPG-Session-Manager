import React from "react";
import { PiSpeakerHighFill } from "react-icons/pi";
import { PanelTitle } from "../PanelTitle/PanelTitle.js";
import { RangeSlider } from "../RangeSlider/RangeSlider.js";
import styles from "./Deck.module.css";

type DeckHeaderProps = {
  /** "Soundboard" or "Ambience": the deck's heading. */
  title: string;
  titleId: string;
  /** What is playing out of sight, with its Stop. */
  live?: React.ReactNode;
  /** The category master volume (0..1). */
  volume: number;
  onVolumeChange: (volume: number) => void;
  /** At the end of the row, e.g. the ambience collapse button. */
  trailing?: React.ReactNode;
};

/** A deck's one-row header: title, what is playing, master volume. */
export const DeckHeader: React.FC<DeckHeaderProps> = ({ title, titleId, live, volume, onVolumeChange, trailing }) => (
  <header className={styles.header}>
    <PanelTitle id={titleId} dot={false}>{title}</PanelTitle>
    {live}
    <div className={styles.controls}>
      <MasterVolume title={title} volume={volume} onVolumeChange={onVolumeChange} />
      {trailing}
    </div>
  </header>
);

type MasterVolumeProps = Pick<DeckHeaderProps, "title" | "volume" | "onVolumeChange">;

export const MasterVolume: React.FC<MasterVolumeProps> = ({ title, volume, onVolumeChange }) => (
  <div className={styles.volume}>
    <PiSpeakerHighFill aria-hidden="true" />
    <RangeSlider
      value={volume}
      onChange={(event) => onVolumeChange(event.currentTarget.valueAsNumber)}
      aria-label={`${title} master volume`}
    />
  </div>
);
