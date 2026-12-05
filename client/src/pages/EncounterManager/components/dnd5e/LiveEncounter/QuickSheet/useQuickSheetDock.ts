import { useLayoutEffect, useState } from "react";

/** Below this side-panel width the docked sheet would be cramped, so the bottom sheet is used. */
export const MIN_DOCK_WIDTH = 320;
const WIDE_BOARD = "(min-width: 900px)";

export type QuickSheetDock =
  | { placement: "dock"; left: number; width: number }
  | { placement: "sheet" };

type Measured = { wide: boolean; left: number; width: number };

/**
 * Where the open quick sheet sits (surfaces U7, amendment A11-3). On a wide board it docks over the
 * side `Panel`'s measured box, relative to the board area, and follows separator drags and window
 * resizes; when that box is narrower than `MIN_DOCK_WIDTH`, or the board is narrow, it is a bottom
 * sheet. Measures only while open; while the panel group is not mounted (the board reloading) the
 * last measurement is kept.
 */
export function useQuickSheetDock(area: HTMLElement | null, side: HTMLElement | null, open: boolean): QuickSheetDock {
  const [measured, setMeasured] = useState<Measured>();

  useLayoutEffect(() => {
    if (!open || !area || !side) return;
    const media = typeof window.matchMedia === "function" ? window.matchMedia(WIDE_BOARD) : undefined;
    const measure = () => {
      const areaBox = area.getBoundingClientRect();
      const sideBox = side.getBoundingClientRect();
      const next = {
        wide: media?.matches ?? false,
        left: Math.round(sideBox.left - areaBox.left),
        width: Math.round(sideBox.width),
      };
      setMeasured(previous => previous?.wide === next.wide && previous.left === next.left && previous.width === next.width
        ? previous : next);
    };
    measure();
    // A separator drag resizes the side panel; a window resize resizes the board area. Either moves the box.
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    observer.observe(side);
    media?.addEventListener("change", measure);
    return () => {
      observer.disconnect();
      media?.removeEventListener("change", measure);
    };
  }, [area, side, open]);

  return measured?.wide && measured.width >= MIN_DOCK_WIDTH
    ? { placement: "dock", left: measured.left, width: measured.width }
    : { placement: "sheet" };
}
