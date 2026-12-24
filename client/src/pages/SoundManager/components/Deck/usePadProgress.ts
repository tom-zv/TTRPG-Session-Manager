import { useEffect, useRef, useState } from "react";
import { useSfxAudio } from "../../services/AudioService/AudioContext.js";

/** The fill follows its own clock and is moved only when the sound is further off than this. */
const MAX_DRIFT_MS = 120;

/**
 * The progress fill of a playing pad: one linear animation over the sound's length, so it moves
 * evenly on every screen refresh. Reported positions step and jitter, so they only start the
 * animation and correct it after a real jump, such as a stalled stream. `elapsed` is in whole seconds.
 */
export function usePadProgress(fileId: number, isTracking: boolean) {
  const { getFileProgress } = useSfxAudio();
  const fillRef = useRef<HTMLSpanElement>(null);
  const run = useRef<Animation | null>(null);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const fill = fillRef.current;
    if (!isTracking || !fill) return undefined;
    // The previous run's fill was left in place to fade out.
    run.current?.cancel();
    run.current = null;
    let frame = 0;

    const follow = () => {
      frame = requestAnimationFrame(follow);
      const progress = getFileProgress(fileId);
      if (!progress) return;
      const position = progress.position * 1000;
      if (!run.current) {
        run.current = fill.animate(
          { transform: ["scaleX(0)", "scaleX(1)"] },
          { duration: progress.duration * 1000, fill: "both" }
        );
        run.current.currentTime = position;
      } else if (Math.abs(Number(run.current.currentTime) - position) > MAX_DRIFT_MS) {
        run.current.currentTime = position;
      }
      setElapsed(Math.floor(progress.position));
    };
    follow();

    return () => {
      cancelAnimationFrame(frame);
      run.current?.pause();
      setElapsed(0);
    };
  }, [isTracking, fileId, getFileProgress]);

  return { fillRef, elapsed };
}
