import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { usePanelRef } from "react-resizable-panels";

/** How long the divider slides when the ambience panel is collapsed or expanded. */
export const TOGGLE_MS = 260;
/** The slide starts a frame or two after the toggle, so its end is given a little longer. */
const SETTLE_MS = 80;

/**
 * Collapses and expands the ambience panel. The library changes the layout at once; while
 * `isToggling`, CSS slides the panels to it, both views of the ambience are mounted, and the deck
 * keeps `deckHeight`, its full open height, so the divider uncovers it instead of squeezing it.
 */
export function useAmbienceToggle() {
  const panelRef = usePanelRef();
  const groupElementRef = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isToggling, setIsToggling] = useState(false);
  const [deckHeight, setDeckHeight] = useState(0);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Dragging the divider past the panel's minimum collapses it too, so the panel tells.
  const onResize = useCallback(() => setIsCollapsed(panelRef.current?.isCollapsed() ?? false), [panelRef]);

  const toggle = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    // From the layout, not the element: a toggle can interrupt the previous slide.
    const layoutHeight = () => {
      const group = groupElementRef.current;
      const divider = group?.querySelector<HTMLElement>(":scope > [data-separator]");
      return (panel.getSize().asPercentage / 100) * ((group?.offsetHeight ?? 0) - (divider?.offsetHeight ?? 0));
    };

    window.clearTimeout(timer.current);
    // Committed first, so the new layout already meets the transition.
    flushSync(() => setIsToggling(true));
    if (panel.isCollapsed()) {
      panel.expand();
      setDeckHeight(layoutHeight());
    } else {
      setDeckHeight(layoutHeight());
      panel.collapse();
    }
    onResize();
    timer.current = window.setTimeout(() => setIsToggling(false), TOGGLE_MS + SETTLE_MS);
  }, [panelRef, onResize]);

  return { panelRef, groupElementRef, isCollapsed, isToggling, deckHeight, onResize, toggle };
}
