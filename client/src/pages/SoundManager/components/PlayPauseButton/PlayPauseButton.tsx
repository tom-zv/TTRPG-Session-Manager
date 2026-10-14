import React from "react";
import { PiPauseFill, PiPlayFill } from "react-icons/pi";
import styles from "./PlayPauseButton.module.css";

interface PlayPauseButtonProps {
  isPlaying: boolean;
  onClick: () => void;
  disabled?: boolean;
  /** lg for the play bar's transport, md for panel headers. */
  size?: "md" | "lg";
  /** What plays, for the accessible name: "Play {subject}" / "Pause {subject}". */
  subject?: string;
  className?: string;
}

/** The Sound Manager's round accent play/pause toggle. */
export const PlayPauseButton: React.FC<PlayPauseButtonProps> = ({
  isPlaying,
  onClick,
  disabled = false,
  size = "lg",
  subject,
  className,
}) => {
  const action = isPlaying ? "Pause" : "Play";
  const label = subject ? `${action} ${subject}` : action;
  return (
    <button
      type="button"
      className={[styles.playPause, styles[size], className].filter(Boolean).join(" ")}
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
