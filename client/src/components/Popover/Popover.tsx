import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useOutsidePress } from "src/hooks/useOutsidePress.js";
import styles from "./Popover.module.css";

/** Between a popover and what it points at. */
export const GAP = 6;
const VIEWPORT_MARGIN = 8;

/** The least height a `maxHeight` popover keeps, even where its anchor leaves less room. */
const MIN_CAPPED_HEIGHT = 320;

type Placement = "below" | "above" | "left" | "right";
type Position = { placement: Placement; left: number } & (
  | { top: number; maxHeight?: number }
  /** Capped and above: the height is fixed, so the panel's top does not move with its content. */
  | { bottom: number; height: number }
);

/** What a popover points at: an element, or a virtual anchor such as a text caret. */
export interface PopoverAnchor {
  getBoundingClientRect: () => Pick<DOMRect, "left" | "right" | "top" | "bottom">;
  contains: (node: Node | null) => boolean;
  focus: (options?: FocusOptions) => void;
}

/** An element that was removed from the page; a virtual anchor never is. */
export const isDetached = (anchor: PopoverAnchor) => anchor instanceof Element && !anchor.isConnected;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

/** An open overlay whose trigger is inside this panel, e.g. a rules preview. It is portaled elsewhere. */
export const nestedOverlay = (panel: HTMLElement | null): HTMLElement | undefined => {
  for (const trigger of panel?.querySelectorAll('[aria-expanded="true"][aria-controls]') ?? []) {
    const overlay = document.getElementById(trigger.getAttribute("aria-controls") ?? "");
    if (overlay && !panel?.contains(overlay)) return overlay;
  }
  return undefined;
};

type PopoverProps = {
  id: string;
  /** Accessible name, for example the spell's name. */
  label: string;
  /** What the popover points at. Clicks on it are not "outside". If it leaves the page, the popover stays put. */
  anchorRef: RefObject<PopoverAnchor | null>;
  /** Align below or above the anchor's end edge when space allows. */
  align?: "start" | "end";
  /** A popup inside a modal may stay in its focus scope. */
  portalContainer?: HTMLElement;
  /** Prefer placing beside the anchor's row (left or right) when space allows, keeping the column unobstructed. */
  preferSide?: boolean;
  /**
   * For a panel whose content changes while open: caps its height to this and to the room beside
   * the anchor, and keeps the side it opened on.
   */
  maxHeight?: number;
  className?: string;
  /** `returnFocus` is true when the user closed it from the keyboard (Escape). */
  onClose: (returnFocus: boolean, outsideTarget?: Node) => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
  role?: "dialog" | "menu";
  /** Shown by hover alone: the mouse's Back and Forward close it and still move the page. */
  isPassing?: boolean;
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  children: React.ReactNode;
};

/**
 * A panel anchored to an inline element (a word in a sentence), for previews such as spell
 * tooltips. Rendered in the provided container or at the end of <body>. Prefers the space
 * below the anchor, flips above when that does not fit, and stays inside the viewport. Follows the
 * anchor while anything scrolls.
 *
 * Closing: Escape or the mouse's Back button (focus returns to the anchor), or a pointer press outside it and the anchor.
 * An overlay opened from inside it takes both first: a press in it or Escape leaves this one open.
 * RowTray solves the same problem for entity rows; this one is not tied to rows.
 */
export const Popover: React.FC<PopoverProps> = ({
  id,
  label,
  anchorRef,
  align = "start",
  portalContainer = document.body,
  preferSide = false,
  maxHeight,
  className,
  onClose,
  onPointerEnter,
  onPointerLeave,
  role = "dialog",
  isPassing,
  onKeyDown,
  children,
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<Position | null>(null);
  const cappedSide = useRef<"below" | "above" | null>(null);
  const isPlaced = useRef(false);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel || (isPlaced.current && isDetached(anchor))) return;
    isPlaced.current = true;

    const rect = anchor.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = panel;
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight;

    const maxLeft = viewportWidth - width - VIEWPORT_MARGIN;
    const alignedLeft = align === "end" ? rect.right - width : rect.left;
    const left = Math.max(VIEWPORT_MARGIN, Math.min(alignedLeft, maxLeft));

    if (maxHeight !== undefined) {
      const below = viewportHeight - VIEWPORT_MARGIN - (rect.bottom + GAP);
      const above = rect.top - GAP - VIEWPORT_MARGIN;
      cappedSide.current ??= below < Math.min(maxHeight, 400) && above > below ? "above" : "below";
      const room = cappedSide.current === "below" ? below : above;
      const least = Math.min(MIN_CAPPED_HEIGHT, maxHeight, viewportHeight - 2 * VIEWPORT_MARGIN);
      const cap = clamp(room, least, maxHeight);
      const lastTop = viewportHeight - VIEWPORT_MARGIN - cap;
      if (cappedSide.current === "below") {
        setPosition({ placement: "below", left, top: clamp(rect.bottom + GAP, VIEWPORT_MARGIN, lastTop), maxHeight: cap });
      } else {
        setPosition({ placement: "above", left, bottom: clamp(viewportHeight - rect.top + GAP, VIEWPORT_MARGIN, lastTop), height: cap });
      }
      return;
    }

    if (preferSide) {
      const row = anchor instanceof Element ? anchor.closest("li, [data-popover-row]") : null;
      const rowRect = row?.getBoundingClientRect() ?? rect;
      const sideGap = GAP + 4;
      const fitsLeft = rowRect.left - sideGap - width >= VIEWPORT_MARGIN;
      const fitsRight = rowRect.right + sideGap + width <= viewportWidth - VIEWPORT_MARGIN;
      const preferLeft = (rowRect.left + rowRect.right) / 2 > viewportWidth / 2;
      const side: "left" | "right" | null = preferLeft
        ? (fitsLeft ? "left" : fitsRight ? "right" : null)
        : (fitsRight ? "right" : fitsLeft ? "left" : null);
      if (side) {
        const sideLeft = side === "left" ? rowRect.left - sideGap - width : rowRect.right + sideGap;
        const maxTop = viewportHeight - height - VIEWPORT_MARGIN;
        const top = Math.max(VIEWPORT_MARGIN, Math.min(rowRect.top - 6, maxTop));
        setPosition({ placement: side, top, left: sideLeft });
        return;
      }
    }

    const fitsBelow = rect.bottom + GAP + height <= viewportHeight - VIEWPORT_MARGIN;
    const fitsAbove = rect.top - GAP - height >= VIEWPORT_MARGIN;
    const placement: Placement = fitsBelow || !fitsAbove ? "below" : "above";
    const top = placement === "below"
      ? Math.min(rect.bottom + GAP, viewportHeight - height - VIEWPORT_MARGIN)
      : rect.top - GAP - height;

    setPosition({ placement, top: Math.max(VIEWPORT_MARGIN, top), left });
  }, [align, anchorRef, maxHeight, preferSide]);

  // Measure before the first paint so the panel never flashes in the wrong place. Until then it is
  // transparent rather than `visibility: hidden`, so a control inside can already take focus.
  useLayoutEffect(() => {
    place();
  }, [place]);

  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    const onScroll = (event: Event) => {
      // Scrolling inside the panel does not move the anchor.
      if (!(event.target instanceof Node && panelRef.current?.contains(event.target))) schedule();
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", schedule);
    const observer = new ResizeObserver(schedule);
    if (panelRef.current) observer.observe(panelRef.current);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
    };
  }, [place]);

  useOutsidePress([panelRef, anchorRef], target => {
    if (nestedOverlay(panelRef.current)?.contains(target)) return;
    onCloseRef.current(false, target);
  }, true, {
    isPassing,
    onBack: () => {
      onCloseRef.current(true);
      anchorRef.current?.focus();
    },
  });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (role === "menu" || event.key !== "Escape" || event.isComposing || nestedOverlay(panelRef.current)) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current(true);
      anchorRef.current?.focus();
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [anchorRef, role]);

  const { placement, ...offsets } = position ?? { placement: "below", top: 0, left: 0 };

  return createPortal(
    <div
      ref={panelRef}
      id={id}
      role={role}
      aria-label={label}
      className={className ? `${styles.popover} ${className}` : styles.popover}
      data-placement={placement}
      style={{ ...offsets, opacity: position ? undefined : 0, pointerEvents: position ? undefined : "none" }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onKeyDown={onKeyDown}
      // A menu has none of its own, and the browser's would cover it.
      onContextMenu={role === "menu" ? event => event.preventDefault() : undefined}
    >
      {children}
    </div>,
    portalContainer
  );
};
