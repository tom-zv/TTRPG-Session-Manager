import { useEffect } from "react";
import { addHistoryButtonHandler, type HistoryButtonHandler, type HistoryButtonLayer } from "src/services/historyButtons.js";
import { useStableCallback } from "./useStableCallback.js";

/**
 * What the mouse's Back and Forward buttons do here, while `active`. Pages stay mounted while hidden,
 * so a view passes whether it is the one shown.
 */
export function useHistoryButtons(layer: HistoryButtonLayer, handler: HistoryButtonHandler, active = true): void {
  const latest = useStableCallback(handler);
  useEffect(() => {
    if (!active) return;
    // A function of its own per registration, so removing one never removes another.
    return addHistoryButtonHandler(layer, (direction, target) => latest(direction, target));
  }, [layer, latest, active]);
}

/** Back closes what is open on top, and Forward does nothing under it. */
export function useCloseOnHistoryBack(onBack: () => void, active = true): void {
  useHistoryButtons("overlay", direction => {
    if (direction === "back") onBack();
    return true;
  }, active);
}
