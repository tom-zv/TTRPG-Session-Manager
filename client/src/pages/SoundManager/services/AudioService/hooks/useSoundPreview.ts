import { useCallback, useEffect, useSyncExternalStore } from "react";
import { AudioEventTypes, off, on } from "../events.js";
import { previewModule } from "../playback.js";

const subscribe = (onChange: () => void) => {
  on(AudioEventTypes.PREVIEW_CHANGE, onChange);
  return () => off(AudioEventTypes.PREVIEW_CHANGE, onChange);
};

/** Play a sound to hear it, beside whatever the table is listening to. Stops on unmount. */
export function useSoundPreview() {
  const playingKey = useSyncExternalStore(subscribe, () => previewModule.playingKey);
  const failedKey = useSyncExternalStore(subscribe, () => previewModule.failedKey);
  const toggle = useCallback(
    (...args: Parameters<typeof previewModule.toggle>) => previewModule.toggle(...args),
    [],
  );
  const stop = useCallback(() => previewModule.stop(), []);
  useEffect(() => stop, [stop]);
  return { playingKey, failedKey, toggle, stop };
}
