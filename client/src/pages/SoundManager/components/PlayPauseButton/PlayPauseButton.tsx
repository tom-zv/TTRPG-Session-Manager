import React from "react";
import { PiPauseFill, PiPlayFill } from "react-icons/pi";
import styles from "./PlayPauseButton.module.css";

interface PlayPauseButtonProps {
  isPlaying: boolean;
  onClick: () => void;
  disabled?: boolean;
  /** md (36px) or lg (44px) hit area; the glyph scales with it. */
  size?: "md" | "lg";
  /** bare: glyph only. solid: light disc, for the play bar. tinted: rounded square in the
   *  inherited --play-pause-hue, for a playlist header. */
  appearance?: "bare" | "solid" | "tinted";
  /** What plays, for the accessible name: "Play {subject}" / "Pause {subject}". */
  subject?: string;
  className?: string;
}

/** The Sound Manager's play/pause toggle. */
export const PlayPauseButton: React.FC<PlayPauseButtonProps> = ({
  isPlaying,
  onClick,
  disabled = false,
  size = "lg",
  appearance = "bare",
  subject,
  className,
}) => {
  const action = isPlaying ? "Pause" : "Play";
  const label = subject ? `${action} ${subject}` : action;
  return (
    <button
      type="button"
      className={[styles.playPause, styles[size], styles[appearance], className].filter(Boolean).join(" ")}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      data-playing={isPlaying || undefined}
      title={label}
    >
      {isPlaying ? (
        <PiPauseFill aria-hidden />
      ) : (
        <PiPlayFill aria-hidden className={styles.playIcon} />
      )}
    </button>
  );
};
