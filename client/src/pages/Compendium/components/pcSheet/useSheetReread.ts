import { useEffect, useLayoutEffect, useRef } from "react";
import { usePcSheetAdapter } from "./adapter.js";
import { usePcCommandGate } from "./useCommand.js";

/**
 * Reads the sheet again when the calling panel is shown and when the page is looked at again, while
 * `enabled`. Some changes made elsewhere send the sheet no signal: a Compendium option edited, an item
 * shown to or hidden from players. Only one tab panel is mounted at a time, so one panel's read serves.
 * Skipped while a write is in flight: its own answer reads the sheet again. A read keeps the newer of
 * each revisioned section and never touches a control's draft.
 */
export function useSheetReread(enabled: boolean) {
  const { refresh } = usePcSheetAdapter();
  const [gate] = usePcCommandGate();
  const reread = useRef(refresh);
  useLayoutEffect(() => {
    reread.current = refresh;
  });
  useEffect(() => {
    if (!enabled) return;
    const read = () => {
      if (gate.getSnapshot().inFlight > 0) return;
      void reread.current().catch(() => {});
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") read();
    };
    read();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [enabled, gate]);
}
