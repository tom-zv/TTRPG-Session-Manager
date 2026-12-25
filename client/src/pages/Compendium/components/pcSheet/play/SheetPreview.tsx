import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { FiX } from "react-icons/fi";
import { nestedOverlay } from "src/components/Popover/Popover.js";
import { modalContainer } from "src/components/Popover/modalContainer.js";
import { useOutsidePress } from "src/hooks/useOutsidePress.js";
import { ReferencePreview, useClosePreview } from "../../RichText/ReferencePreview.js";
import referenceStyles from "../../RichText/ReferencePreview.module.css";
import styles from "./PlayTab.module.css";

/**
 * The popover is `min(22rem, 100vw - 1rem)` wide (Popover.module.css) and keeps 8 px from each
 * viewport edge. A sheet narrower than that shows previews as a bottom panel instead (surfaces U5).
 */
const POPOVER_SPACE = 22 * 16 + 16;

export type PcSheetContainer = { ref: RefObject<HTMLElement | null>; narrow: boolean };

/** The frame's element and whether it is narrower than a preview popover. */
export const PcSheetContainerContext = createContext<PcSheetContainer | null>(null);

/** For the frame: follows its own width, not the viewport's (a sidebar on a wide screen is narrow). */
export function usePcSheetContainer(ref: RefObject<HTMLElement | null>): PcSheetContainer {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(element.getBoundingClientRect().width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  // Before the first measurement (width 0) keep the anchored popover.
  return { ref, narrow: width > 0 && width < POPOVER_SPACE };
}

const PanelClose = createContext<(() => void) | null>(null);

/** Inside a sheet preview, whichever presentation it uses: closes it. */
export function useCloseSheetPreview(): () => void {
  const panel = useContext(PanelClose);
  const popover = useClosePreview();
  return panel ?? popover;
}

type SheetPreviewProps = {
  label: string;
  closeLabel: string;
  prefetch?: () => void;
  preferSide?: boolean;
  children: ReactNode;
  preview: ReactNode;
};

/**
 * A sheet name with a rules preview. In a sheet at least as wide as the popover it is the shared
 * `ReferencePreview`. In a narrower sheet the same content opens as a panel along the bottom of the
 * sheet's visible area, with the same open and close behaviour.
 */
export function SheetPreview({ prefetch = () => {}, preferSide, ...props }: SheetPreviewProps) {
  const container = useContext(PcSheetContainerContext);
  if (container?.narrow) return <PanelPreview {...props} prefetch={prefetch} containerRef={container.ref} />;
  return <ReferencePreview {...props} prefetch={prefetch} preferSide={preferSide} />;
}

// One panel at a time across sheets on the page.
let closeActivePanel: (() => void) | null = null;

type Mode = "closed" | "peek" | "pinned";
type Placement = { left: number; width: number; bottom: number; maxHeight: number };

function PanelPreview({ label, closeLabel, prefetch, children, preview, containerRef }: Required<Omit<SheetPreviewProps, "children" | "preview" | "preferSide">> & {
  children: ReactNode; preview: ReactNode; containerRef: RefObject<HTMLElement | null>;
}) {
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const focusOnPin = useRef(false);
  const [mode, setMode] = useState<Mode>("closed");
  const [container, setContainer] = useState<HTMLElement>();
  const open = (next: "peek" | "pinned") => {
    setContainer(modalContainer(triggerRef.current));
    setMode(next);
  };
  const [placement, setPlacement] = useState<Placement | null>(null);

  const close = useCallback(() => setMode("closed"), []);
  const closeAndReturn = useCallback(() => {
    setMode("closed");
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (mode === "closed") {
      if (closeActivePanel === close) closeActivePanel = null;
      return;
    }
    if (closeActivePanel && closeActivePanel !== close) closeActivePanel();
    closeActivePanel = close;
  }, [mode, close]);

  useEffect(() => () => {
    if (closeActivePanel === close) closeActivePanel = null;
  }, [close]);

  useEffect(() => {
    if (mode === "pinned" && focusOnPin.current) {
      focusOnPin.current = false;
      closeRef.current?.focus();
    }
  }, [mode]);

  // Along the bottom of the part of the sheet that is on screen, as wide as the sheet.
  const place = useCallback(() => {
    const sheet = containerRef.current;
    if (!sheet) return;
    const rect = sheet.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const left = Math.max(0, rect.left);
    const right = Math.min(viewportWidth, rect.right);
    const visibleBottom = Math.min(viewportHeight, rect.bottom);
    const visibleTop = Math.max(0, rect.top);
    setPlacement({
      left,
      width: Math.max(0, right - left),
      bottom: Math.max(0, viewportHeight - visibleBottom),
      maxHeight: Math.max(160, Math.min(viewportHeight * 0.6, visibleBottom - visibleTop)),
    });
  }, [containerRef]);

  useLayoutEffect(() => {
    if (mode !== "closed") place();
  }, [mode, place]);

  // A preview opened from inside the panel takes a press in it and Escape first, as it does over a popover.
  useOutsidePress([panelRef, triggerRef], target => {
    if (!nestedOverlay(panelRef.current)?.contains(target)) close();
  }, mode !== "closed", { onBack: closeAndReturn, isPassing: mode === "peek" });

  useEffect(() => {
    if (mode === "closed") return;
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || nestedOverlay(panelRef.current)) return;
      event.preventDefault();
      event.stopPropagation();
      closeAndReturn();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [mode, place, close, closeAndReturn]);

  const pinned = mode === "pinned";
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={referenceStyles.trigger}
        aria-expanded={mode !== "closed"}
        aria-controls={mode !== "closed" ? panelId : undefined}
        aria-haspopup="dialog"
        onFocus={event => {
          prefetch();
          if (mode === "closed" && event.currentTarget.matches(":focus-visible")) open("peek");
        }}
        onBlur={event => {
          const next = event.relatedTarget;
          if (mode === "peek" && !(next instanceof Node && panelRef.current?.contains(next))) close();
        }}
        onClick={event => {
          if (pinned) {
            close();
            return;
          }
          prefetch();
          focusOnPin.current = event.detail === 0;
          open("pinned");
        }}
      >
        {children}
      </button>
      {mode !== "closed" && createPortal(
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={label}
          data-presentation="panel"
          className={styles.previewPanel}
          style={placement
            ? { left: placement.left, width: placement.width, bottom: placement.bottom, maxHeight: placement.maxHeight }
            : { opacity: 0, pointerEvents: "none" }}
        >
          <div className={`${referenceStyles.preview} ${pinned ? referenceStyles.pinned : ""}`}>
            {pinned && (
              <button ref={closeRef} type="button" className={referenceStyles.closeButton} aria-label={closeLabel} onClick={closeAndReturn}>
                <FiX aria-hidden="true" />
              </button>
            )}
            <PanelClose.Provider value={close}>{preview}</PanelClose.Provider>
          </div>
        </div>,
        container ?? document.body,
      )}
    </>
  );
}
