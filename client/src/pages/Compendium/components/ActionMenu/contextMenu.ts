import { useEffect, useRef } from "react";
import { GAP as POPOVER_GAP, type PopoverAnchor } from "src/components/Popover/Popover.js";
import { modalContainer } from "src/components/Popover/modalContainer.js";

/** Where a right-click menu opens. */
export interface MenuPoint {
  anchor: PopoverAnchor;
  /** Inside a modal the menu renders in it, or the modal would cover it and make it inert. */
  container: HTMLElement | undefined;
}

/** A React event or a native one. */
export type ContextMenuEvent = Pick<
  MouseEvent, "target" | "currentTarget" | "defaultPrevented" | "preventDefault" | "shiftKey" | "button" | "clientX" | "clientY"
>;

/** What has a browser menu worth keeping: text to paste into or spell-check, and links to copy or open elsewhere. */
const BROWSER_MENU = [
  "input:not([type='checkbox'], [type='radio'], [type='button'], [type='range'])",
  "textarea",
  "select",
  "[contenteditable]:not([contenteditable='false'])",
  "a[href]:not([href='#'])",
].join(", ");

/**
 * Whether a right click is not for the menu of the row it was made on: something inside took it, it
 * comes from a menu or preview that only React counts as inside, or the browser's own menu is worth
 * more there. Shift + right click always gives the browser's menu.
 */
export function leavesContextMenu(event: ContextMenuEvent, { overLinks = false } = {}): boolean {
  const { target, currentTarget } = event;
  if (event.defaultPrevented || (event.shiftKey && event.button === 2)) return true;
  if (!(target instanceof Element) || !(currentTarget instanceof Element && currentTarget.contains(target))) return true;
  const kept = target.closest(BROWSER_MENU);
  return kept !== null && !(overLinks && kept instanceof HTMLAnchorElement);
}

/**
 * The pointer, or the box of `under` where the menu key was meant for something other than what has
 * focus, as in a list that keeps focus for its rows. Focus goes back to where it was, or to `fallback`
 * when nothing had it.
 */
export function menuPointOf(
  event: ContextMenuEvent, { fallback, under }: { fallback?: HTMLElement | null; under?: HTMLElement } = {},
): MenuPoint {
  const element = event.currentTarget as HTMLElement;
  const { clientX: x, clientY: y } = event;
  // Some browsers give the menu key no point.
  const box = under ?? (x === 0 && y === 0 ? element : null);
  const focused = document.activeElement;
  const returnTo = focused instanceof HTMLElement && focused !== document.body ? focused : fallback;
  return {
    container: modalContainer(element),
    anchor: {
      // The popover keeps a gap to its anchor; a menu's corner belongs at the pointer.
      getBoundingClientRect: () => box
        ? box.getBoundingClientRect()
        : { left: x, right: x, top: y + POPOVER_GAP, bottom: y - POPOVER_GAP },
      contains: () => false,
      focus: () => (returnTo?.isConnected ? returnTo : fallback)?.focus({ preventScroll: true }),
    },
  };
}

/** Closes a menu at the pointer once the page is scrolled: what it was opened on moves away under it. */
export function useCloseOnWheel(menuId: string, close: () => void, active: boolean): void {
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    if (!active) return;
    const onWheel = (event: WheelEvent) => {
      if (!(event.target instanceof Node && document.getElementById(menuId)?.contains(event.target))) latest.current();
    };
    window.addEventListener("wheel", onWheel, { capture: true, passive: true });
    return () => window.removeEventListener("wheel", onWheel, true);
  }, [active, menuId]);
}
