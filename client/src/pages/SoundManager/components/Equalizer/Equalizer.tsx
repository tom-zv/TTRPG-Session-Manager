import React from "react";
import styles from "./Equalizer.module.css";

interface EqualizerProps {
  /** Bars hold still at staggered heights, for a loaded track that is paused. */
  paused?: boolean;
  className?: string;
}

/** Three bouncing bars that mark what is sounding. Decorative: the caller names the state. */
export const Equalizer: React.FC<EqualizerProps> = ({ paused = false, className }) => (
  <span
    className={[styles.equalizer, className].filter(Boolean).join(" ")}
    data-paused={paused || undefined}
    aria-hidden
  >
    <span />
    <span />
    <span />
  </span>
);
