import React, { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { FiX } from "react-icons/fi";
import { modalContainer } from "src/components/Popover/modalContainer.js";
import { Popover } from "src/components/Popover/Popover.js";
import styles from "./ReferencePreview.module.css";

const OPEN_DELAY = 250;
const CLOSE_DELAY = 150;

// Only one preview is open at a time, spell or item: opening one closes the previous.
let closeActivePreview: (() => void) | null = null;

type Mode = "closed" | "peek" | "pinned";

const ClosePreview = createContext<() => void>(() => {});

/** Inside a preview: closes it, e.g. before following a link out of it. */
export const useClosePreview = () => useContext(ClosePreview);

const KeepFocus = createContext<() => void>(() => {});

type RetryButtonProps = {
  /** The last try failed, or the next one runs. */
  shown: boolean;
  /** A try runs: the button keeps its focus and ignores presses. */
  busy: boolean;
  onRetry: () => void;
  children: React.ReactNode;
};

/**
 * Inside a preview: tries a failed read again. Keep it mounted with `shown` false, so that a focused
 * button which leaves after an answer hands focus to the preview's close button, not to the page.
 */
export const RetryButton: React.FC<RetryButtonProps> = ({ shown, busy, onRetry, children }) => {
  const keepFocus = useContext(KeepFocus);
  const focused = useRef(false);
  useLayoutEffect(() => {
    if (shown || !focused.current) return;
    focused.current = false;
    keepFocus();
  }, [shown, keepFocus]);
  if (!shown) return null;
  return (
    <button
      type="button"
      className={`btn btn-secondary btn-sm ${styles.retry}`}
      aria-disabled={busy}
      onFocus={() => { focused.current = true; }}
      onBlur={() => { focused.current = false; }}
      onClick={() => { if (!busy) onRetry(); }}
    >
      {children}
    </button>
  );
};

type ReferencePreviewProps = {
  /** The popover's accessible name, e.g. the spell's or item's name. */
  label: string;
  /** Accessible name of the pinned preview's close button. */
  closeLabel: string;
  /** Starts loading the details the preview shows. */
  prefetch: () => void;
  /** The mention's text. */
  children: React.ReactNode;
  /** The preview's content, rendered only while it is open; useClosePreview closes it. */
  preview: React.ReactNode;
  /** Prefer opening beside the anchor's row when horizontal space allows. */
  preferSide?: boolean;
};

/**
 * A mention with a preview. Hover (after a short delay) or keyboard focus shows it; click,
 * Enter or a tap pins it until Escape, a click outside or its close button.
 */
export const ReferencePreview: React.FC<ReferencePreviewProps> = ({ label, closeLabel, prefetch, children, preview, preferSide }) => {
  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const openTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const focusOnPin = useRef(false);
  // Set while a preview closed with Escape ignores hover; calling it lets hover open again.
  const releaseDismissal = useRef<(() => void) | null>(null);
  const [mode, setMode] = useState<Mode>("closed");
  const [container, setContainer] = useState<HTMLElement>();
  const open = (next: "peek" | "pinned") => {
    setContainer(modalContainer(triggerRef.current));
    setMode(next);
  };

  const clearTimers = () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
  };

  const close = useCallback(() => {
    clearTimers();
    setMode("closed");
  }, []);

  // A preview shown by hover has no close button; its mention is the nearest place to be.
  const keepFocus = useCallback(() => (closeButtonRef.current ?? triggerRef.current)?.focus({ preventScroll: true }), []);

  const releaseHover = useCallback(() => releaseDismissal.current?.(), []);
  // Closing the popover can uncover the trigger under a resting pointer, which reads as a new hover.
  const dismiss = () => {
    close();
    releaseHover();
    const onMove = (event: PointerEvent) => {
      if (!(event.target instanceof Node && triggerRef.current?.contains(event.target))) releaseHover();
    };
    document.addEventListener("pointermove", onMove, true);
    releaseDismissal.current = () => {
      document.removeEventListener("pointermove", onMove, true);
      releaseDismissal.current = null;
    };
  };

  useEffect(() => {
    if (mode === "closed") {
      if (closeActivePreview === close) closeActivePreview = null;
      return;
    }
    if (closeActivePreview && closeActivePreview !== close) closeActivePreview();
    closeActivePreview = close;
  }, [mode, close]);

  useEffect(() => () => {
    clearTimers();
    releaseHover();
    if (closeActivePreview === close) closeActivePreview = null;
  }, [close, releaseHover]);

  useEffect(() => {
    if (mode === "pinned" && focusOnPin.current) {
      focusOnPin.current = false;
      closeButtonRef.current?.focus();
    }
  }, [mode]);

  const scheduleClose = () => {
    window.clearTimeout(openTimer.current);
    if (mode !== "peek") return;
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(close, CLOSE_DELAY);
  };

  const cancelClose = () => window.clearTimeout(closeTimer.current);
  const pinned = mode === "pinned";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        aria-expanded={mode !== "closed"}
        aria-controls={mode !== "closed" ? popoverId : undefined}
        aria-haspopup="dialog"
        onPointerEnter={event => {
          if (event.pointerType !== "mouse") return;
          cancelClose();
          if (mode === "closed" && !releaseDismissal.current) openTimer.current = window.setTimeout(() => {
            prefetch();
            open("peek");
          }, OPEN_DELAY);
        }}
        onPointerLeave={event => {
          if (event.pointerType !== "mouse") return;
          releaseHover();
          scheduleClose();
        }}
        onFocus={event => {
          prefetch();
          if (mode === "closed" && event.currentTarget.matches(":focus-visible")) open("peek");
        }}
        onBlur={event => {
          const next = event.relatedTarget;
          const intoPopover = next instanceof Node && document.getElementById(popoverId)?.contains(next);
          if (mode === "peek" && !intoPopover) close();
        }}
        onClick={event => {
          clearTimers();
          if (pinned) {
            close();
            return;
          }
          focusOnPin.current = event.detail === 0; // keyboard activation
          open("pinned");
        }}
      >
        {children}
      </button>
      {mode !== "closed" && (
        <Popover
          id={popoverId}
          label={label}
          anchorRef={triggerRef}
          portalContainer={container}
          preferSide={preferSide}
          onClose={escaped => (escaped ? dismiss() : close())}
          onPointerEnter={cancelClose}
          onPointerLeave={scheduleClose}
        >
          <div className={`${styles.preview} ${pinned ? styles.pinned : ""}`}>
            {pinned && (
              <button
                ref={closeButtonRef}
                type="button"
                className={styles.closeButton}
                aria-label={closeLabel}
                onClick={() => {
                  close();
                  triggerRef.current?.focus();
                }}
              >
                <FiX aria-hidden="true" />
              </button>
            )}
            <ClosePreview.Provider value={close}><KeepFocus.Provider value={keepFocus}>{preview}</KeepFocus.Provider></ClosePreview.Provider>
          </div>
        </Popover>
      )}
    </>
  );
};
