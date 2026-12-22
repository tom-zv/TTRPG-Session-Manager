import { useLayoutEffect, useState, type RefObject } from "react";
import { fitPads, type PadLayout } from "./padLayout.js";

/** Room kept beside the pads, so a scrollbar never changes the layout that made it appear. */
const SCROLLBAR_WIDTH = 12;

/** Lays out a board's pads for the current size of `areaRef`, its scrolling area. */
export function usePadLayout(areaRef: RefObject<HTMLElement | null>, count: number): PadLayout {
  const [area, setArea] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const element = areaRef.current;
    if (!element) return undefined;
    // The outer box less the padding: unlike clientWidth it does not shrink with a scrollbar.
    const measure = () => {
      const style = getComputedStyle(element);
      const inset = (...sides: string[]) => sides.reduce((sum, side) => sum + (parseFloat(side) || 0), 0);
      const width = element.offsetWidth - inset(style.paddingLeft, style.paddingRight) - SCROLLBAR_WIDTH;
      const height = element.offsetHeight - inset(style.paddingTop, style.paddingBottom);
      setArea((current) => (current.width === width && current.height === height ? current : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [areaRef]);

  return fitPads(count, area.width, area.height);
}
