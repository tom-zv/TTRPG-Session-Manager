import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import styles from "./Popover.module.css";

const GAP = 6;
const VIEWPORT_MARGIN = 8;

type Placement = "below" | "above" | "left" | "right";
type Position = { placement: Placement; top: number; left: number };

/** An open overlay whose trigger is inside this panel, e.g. a rules preview. It is portaled elsewhere. */
const nestedOverlay = (panel: HTMLElement | null): HTMLElement | undefined => {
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
  /** The element the popover points at. Clicks on it are not "outside". */
  anchorRef: RefObject<HTMLElement | null>;
  /** Align below or above the anchor's end edge when space allows. */
  align?: "start" | "end";
  /** A popup inside a modal may stay in its focus scope. */
  portalContainer?: HTMLElement;
  /** Prefer placing beside the anchor's row (left or right) when space allows, keeping the column unobstructed. */
  preferSide?: boolean;
  className?: string;
  /** `returnFocus` is true when the user closed it from the keyboard (Escape). */
  onClose: (returnFocus: boolean, outsideTarget?: Node) => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
  role?: "dialog" | "menu";
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  children: React.ReactNode;
};

/**
 * A panel anchored to an inline element (a word in a sentence), for previews such as spell
 * tooltips. Rendered in the provided container or at the end of <body>. Prefers the space
 * below the anchor, flips above when that does not fit, and stays inside the viewport. Follows the
 * anchor while anything scrolls.
 *
 * Closing: Escape (focus returns to the anchor) or a pointer press outside it and the anchor.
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
  className,
  onClose,
  onPointerEnter,
  onPointerLeave,
  role = "dialog",
  onKeyDown,
  children,
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<Position | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  const place = useCallback(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;

    const rect = anchor.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = panel;
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight;

    if (preferSide) {
      const rowRect = anchor.closest("li, [data-popover-row]")?.getBoundingClientRect() ?? rect;
      const sideGap = GAP + 4;
      const fitsLeft = rowRect.left - sideGap - width >= VIEWPORT_MARGIN;
      const fitsRight = rowRect.right + sideGap + width <= viewportWidth - VIEWPORT_MARGIN;
      const preferLeft = (rowRect.left + rowRect.right) / 2 > viewportWidth / 2;
      const side: "left" | "right" | null = preferLeft
        ? (fitsLeft ? "left" : fitsRight ? "right" : null)
        : (fitsRight ? "right" : fitsLeft ? "left" : null);
      if (side) {
        const left = side === "left" ? rowRect.left - sideGap - width : rowRect.right + sideGap;
        const maxTop = viewportHeight - height - VIEWPORT_MARGIN;
        const top = Math.max(VIEWPORT_MARGIN, Math.min(rowRect.top - 6, maxTop));
        setPosition({ placement: side, top, left });
        return;
      }
    }

    const fitsBelow = rect.bottom + GAP + height <= viewportHeight - VIEWPORT_MARGIN;
    const fitsAbove = rect.top - GAP - height >= VIEWPORT_MARGIN;
    const placement: Placement = fitsBelow || !fitsAbove ? "below" : "above";
    const top = placement === "below"
      ? Math.min(rect.bottom + GAP, viewportHeight - height - VIEWPORT_MARGIN)
      : rect.top - GAP - height;
    const maxLeft = viewportWidth - width - VIEWPORT_MARGIN;
    const alignedLeft = align === "end" ? rect.right - width : rect.left;
    const left = Math.max(VIEWPORT_MARGIN, Math.min(alignedLeft, maxLeft));

    setPosition({ placement, top: Math.max(VIEWPORT_MARGIN, top), left });
  }, [align, anchorRef, preferSide]);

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
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    const observer = new ResizeObserver(schedule);
    if (panelRef.current) observer.observe(panelRef.current);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
    };
  }, [place]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      if (nestedOverlay(panelRef.current)?.contains(target)) return;
      onCloseRef.current(false, target);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (role === "menu" || event.key !== "Escape" || nestedOverlay(panelRef.current)) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current(true);
      anchorRef.current?.focus();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [anchorRef, role]);

  return createPortal(
    <div
      ref={panelRef}
      id={id}
      role={role}
      aria-label={label}
      className={className ? `${styles.popover} ${className}` : styles.popover}
      data-placement={position?.placement ?? "below"}
      style={{ top: position?.top ?? 0, left: position?.left ?? 0, opacity: position ? undefined : 0, pointerEvents: position ? undefined : "none" }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>,
    portalContainer
  );
};
