import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { FiX } from "react-icons/fi";
import { useHistoryButtons } from "src/hooks/useHistoryButtons.js";
import { Button } from "../Button/Button.js";
import { isDetached, Popover, type PopoverAnchor } from "../Popover/Popover.js";
import styles from "./Picker.module.css";

const MAX_HEIGHT = 520;
const PRESS_EVENTS = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick"] as const;
const FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]";

/** Gives focus back, unless something else has taken it already. */
function returnFocus(anchorRef: RefObject<PopoverAnchor | null>, fallbackRef?: RefObject<HTMLElement | null>) {
  if (document.activeElement && document.activeElement !== document.body) return;
  const anchor = anchorRef.current;
  (anchor && !isDetached(anchor) ? anchor : fallbackRef?.current)?.focus({ preventScroll: true });
}

interface PickerPopupProps {
  /** The accessible name, and the header's text unless `heading` replaces it. */
  title: string;
  heading?: ReactNode;
  subtitle?: string;
  /** At the end of the header, before Close. */
  headerEnd?: ReactNode;
  hideHeader?: boolean;
  anchorRef: RefObject<PopoverAnchor | null>;
  align?: "start" | "end";
  /** Takes focus on close when the anchor has left the page. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** Focused before the next keystroke, so typing goes on into the popup. */
  initialFocusRef: RefObject<HTMLElement | null>;
  className?: string;
  /**
   * What closing would lose, for example "This action is not saved yet." While set, a press
   * anywhere else does nothing to the page: it asks here first, as do Escape and Close.
   */
  unsaved?: string | null;
  /** Escape steps back inside the popup first; return true when it did. */
  onEscape?: () => boolean;
  onClose: () => void;
  children: ReactNode;
}

/**
 * The popup around a picker: anchored, not modal, and the page behind it stays visible and
 * scrollable. A press outside or Escape closes it. Tab stays inside, and the page's own keyboard
 * shortcuts do not see keys typed here.
 */
export function PickerPopup({
  title,
  heading,
  subtitle,
  headerEnd,
  hideHeader = false,
  anchorRef,
  align,
  returnFocusRef,
  initialFocusRef,
  className = "",
  unsaved = null,
  onEscape,
  onClose,
  children,
}: PickerPopupProps) {
  const popupId = useId();
  const messageId = useId();
  const shellRef = useRef<HTMLDivElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const focusBeforeAsking = useRef<HTMLElement | null>(null);
  const pressedOutside = useRef(false);
  const [asking, setAsking] = useState(false);
  const isAsking = asking && unsaved !== null;

  const ask = useCallback(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== keepRef.current) focusBeforeAsking.current = focused;
    setAsking(true);
    keepRef.current?.focus();
  }, []);
  const keepEditing = () => {
    setAsking(false);
    const previous = focusBeforeAsking.current;
    (previous?.isConnected ? previous : initialFocusRef.current)?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (isAsking) keepRef.current?.focus();
  }, [isAsking]);

  // Focus goes to the popup at once and back to the anchor afterwards, unless a press elsewhere
  // closed it: that press decides where focus goes.
  useLayoutEffect(() => {
    const shell = shellRef.current;
    initialFocusRef.current?.focus({ preventScroll: true });
    return () => queueMicrotask(() => {
      if (!shell?.isConnected && !pressedOutside.current) returnFocus(anchorRef, returnFocusRef);
    });
  }, [anchorRef, initialFocusRef, returnFocusRef]);

  // Window capture runs before the Popover's own listeners and before anything on the page.
  const guarded = unsaved !== null;
  useEffect(() => {
    if (!guarded) return;
    const holdPress = (event: Event) => {
      const panel = shellRef.current?.parentElement;
      if (event.target instanceof Node && panel?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "pointerdown") ask();
    };
    PRESS_EVENTS.forEach(type => window.addEventListener(type, holdPress, true));
    return () => PRESS_EVENTS.forEach(type => window.removeEventListener(type, holdPress, true));
  }, [ask, guarded]);

  const handleEscape = useRef<() => boolean>(() => false);
  useEffect(() => {
    handleEscape.current = () => {
      if (isAsking) keepEditing();
      else if (onEscape?.()) return true;
      else if (guarded) ask();
      else return false;
      return true;
    };
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !handleEscape.current()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // Registered after the Popover's own, so it is asked first, and what it declines closes the popup.
  useHistoryButtons("overlay", direction => direction === "back" && handleEscape.current());

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.key !== "Tab") return;
    const stops = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)]
      .filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0);
    const [from, to] = event.shiftKey ? [stops[0], stops.at(-1)] : [stops.at(-1), stops[0]];
    if (!to || document.activeElement !== from) return;
    event.preventDefault();
    to.focus();
  };

  return (
    <Popover
      id={popupId}
      label={title}
      anchorRef={anchorRef}
      align={align}
      maxHeight={MAX_HEIGHT}
      className={`${styles.popup} ${className}`}
      onKeyDown={handleKeyDown}
      onClose={byKeyboard => {
        pressedOutside.current = !byKeyboard;
        onClose();
      }}
    >
      {/* Focusable, so a press on plain text inside does not hand the keyboard to the page. */}
      <div ref={shellRef} className={styles.shell} tabIndex={-1} data-picker-unsaved={guarded || undefined}>
        {!hideHeader && (
          <div className={styles.header}>
            <div className={styles.headerText}>
              <h2 className={styles.title}>{heading ?? title}</h2>
              {subtitle && <p className={styles.subtitle} title={subtitle}>{subtitle}</p>}
            </div>
            {headerEnd}
            <button
              type="button"
              className={styles.closeButton}
              onClick={guarded ? ask : onClose}
              aria-label="Close"
            >
              <FiX aria-hidden="true" />
            </button>
          </div>
        )}
        {/* Going back to the content answers the question below it. */}
        <div className={styles.shell} onFocus={() => setAsking(false)}>{children}</div>
        {isAsking && (
          <div className={styles.discardBar} role="group" aria-labelledby={messageId}>
            <p id={messageId}>{unsaved}</p>
            <Button ref={keepRef} size="sm" aria-describedby={messageId} onClick={keepEditing}>Keep editing</Button>
            <Button size="sm" variant="danger" onClick={onClose}>Discard</Button>
          </div>
        )}
      </div>
    </Popover>
  );
}
