import React from "react";
import styles from "./Equalizer.module.css";

interface EqualizerProps {
  /** Bars hold still at staggered heights, for a loaded track that is paused. */
  paused?: boolean;
  className?: string;
}

/** Three decorative bars that indicate playback. The caller provides the accessible label. */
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
