import { useLayoutEffect, useState, type RefObject } from "react";
import { fitPads, type PadLayout } from "./padLayout.js";

/** Room kept beside the pads, so a scrollbar never changes the layout that made it appear. */
const SCROLLBAR_WIDTH = 12;

/** Lays out a board's pads for the current size of `areaRef`, its scrolling area. */
export function usePadLayout(areaRef: RefObject<HTMLElement | null>, count: number): PadLayout {
  const [layout, setLayout] = useState<PadLayout>(() => fitPads(count, 0, 0));

  useLayoutEffect(() => {
    const element = areaRef.current;
    if (!element) return undefined;
    // The outer box less the padding: unlike clientWidth it does not shrink with a scrollbar.
    const measure = () => {
      const style = getComputedStyle(element);
      const inset = (...sides: string[]) => sides.reduce((sum, side) => sum + (parseFloat(side) || 0), 0);
      const width = element.offsetWidth - inset(style.paddingLeft, style.paddingRight) - SCROLLBAR_WIDTH;
      const height = element.offsetHeight - inset(style.paddingTop, style.paddingBottom);
      const next = fitPads(count, width, height);
      // Most sizes give the same layout, so a moving divider rarely renders the pads again.
      setLayout((current) =>
        current.columns === next.columns && current.width === next.width && current.height === next.height
          ? current
          : next
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [areaRef, count]);

  return layout;
}
