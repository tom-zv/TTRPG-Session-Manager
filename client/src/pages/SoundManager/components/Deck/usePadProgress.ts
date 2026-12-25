import { useEffect, useRef, useState } from "react";
import { useSfxAudio } from "../../services/AudioService/AudioContext.js";

/** The fill follows its own clock and is moved only when the sound is further off than this. */
const MAX_DRIFT_MS = 120;

/**
 * The progress fill of a playing pad: one linear animation over the sound's length, so it moves
 * evenly on every screen refresh. Reported positions step and jitter, so they only start the
 * animation and correct it after a real jump, such as a stalled stream or a macro started again.
 * File and macro ids can collide, so `kind` says which to follow; null follows nothing. `elapsed`
 * is in whole seconds, and `length` is the followed sound's own, null until it reports one.
 */
export function usePadProgress(id: number, kind: "file" | "macro" | null) {
  const { getFileProgress, getMacroProgress } = useSfxAudio();
  const fillRef = useRef<HTMLSpanElement>(null);
  const run = useRef<Animation | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [length, setLength] = useState<number | null>(null);

  useEffect(() => {
    const fill = fillRef.current;
    if (!kind || !fill) return undefined;
    const getProgress = kind === "macro" ? getMacroProgress : getFileProgress;
    // The previous run's fill was left in place to fade out.
    run.current?.cancel();
    run.current = null;
    let animatedSeconds = 0;
    let frame = 0;

    const follow = () => {
      frame = requestAnimationFrame(follow);
      const progress = getProgress(id);
      if (!progress) return;
      const position = progress.position * 1000;
      if (!run.current || animatedSeconds !== progress.duration) {
        run.current?.cancel();
        animatedSeconds = progress.duration;
        run.current = fill.animate(
          { transform: ["scaleX(0)", "scaleX(1)"] },
          { duration: progress.duration * 1000, fill: "both" }
        );
        run.current.currentTime = position;
      } else if (Math.abs(Number(run.current.currentTime) - position) > MAX_DRIFT_MS) {
        run.current.currentTime = position;
      }
      setElapsed(Math.floor(progress.position));
      setLength(progress.duration);
    };
    follow();

    return () => {
      cancelAnimationFrame(frame);
      run.current?.pause();
      setElapsed(0);
      setLength(null);
    };
  }, [kind, id, getFileProgress, getMacroProgress]);

  return { fillRef, elapsed, length };
}
