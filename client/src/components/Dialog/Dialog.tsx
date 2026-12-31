// Dialog.tsx
import React, {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useSyncExternalStore,
} from "react";
import ReactDOM, { flushSync } from "react-dom";
import { addHistoryButtonHandler, type HistoryButtonHandler } from "src/services/historyButtons.js";
import "./Dialog.css";

interface DialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** if true, use the side-panel cutout style; otherwise full-screen overlay */
  sidePanel?: boolean;
  contentRef?: React.RefObject<HTMLDivElement | null>;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  /** Returning focus must not scroll the page behind (a reader whose scroll position is kept). */
  keepScrollOnReturn?: boolean;
  className?: string;
  style?: React.CSSProperties;
  noOverlay?: boolean;
  hideHeader?: boolean;
  historyButtons?: DialogHistoryButtons;
}

/**
 * The mouse's Back and Forward buttons while the dialog is on top. `close`: Back closes it, as Escape
 * does. `hold`: neither does anything, for a question that answers a move through history itself.
 * `pass`: they move the page, for a dialog whose content the address names.
 */
export type DialogHistoryButtons = "close" | "hold" | "pass";

const DRAG_EVENTS = ["dragenter", "dragover", "drop", "dragstart"] as const;

type DialogStackEntry = {
  id: string;
  parentId: string | null;
  getPortalElement: () => HTMLElement | null;
  getDialogElement: () => HTMLElement | null;
  focusDefault: () => void;
  close: () => void;
  onMouseDown: (event: MouseEvent) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onHistoryButton: HistoryButtonHandler;
};

const DialogParentContext = createContext<string | null>(null);

// Module-level stack of currently open dialogs so only the topmost dialog handles
// outside presses, Escape, Tab focus trapping, background inertness, and drag blocking.
const openDialogStack: DialogStackEntry[] = [];
let documentListenersAttached = false;
let savedBodyOverflow: string | null = null;
const hiddenElementState = new Map<
  HTMLElement,
  { ariaHidden: string | null; inert: boolean }
>();

const topDialog = (): DialogStackEntry | undefined =>
  openDialogStack[openDialogStack.length - 1];

const isTopmostDialog = (id: string): boolean => topDialog()?.id === id;

const isDescendantOf = (candidate: DialogStackEntry, ancestorId: string): boolean => {
  let parentId = candidate.parentId;
  const seen = new Set<string>();
  while (parentId) {
    if (parentId === ancestorId) return true;
    if (seen.has(parentId)) return false;
    seen.add(parentId);
    parentId = openDialogStack.find((entry) => entry.id === parentId)?.parentId ?? null;
  }
  return false;
};

const removeDialog = (id: string) => {
  const index = openDialogStack.findIndex((entry) => entry.id === id);
  if (index !== -1) openDialogStack.splice(index, 1);
};

const pushDialog = (entry: DialogStackEntry) => {
  removeDialog(entry.id);
  // If a parent and child dialog mount in the same commit, child effects run first;
  // insert the parent before any already-registered descendant so the inner dialog stays on top.
  const descendantIndex = openDialogStack.findIndex((existing) =>
    isDescendantOf(existing, entry.id)
  );
  if (descendantIndex !== -1) {
    openDialogStack.splice(descendantIndex, 0, entry);
  } else {
    openDialogStack.push(entry);
  }
};

const handleDocumentMouseDown = (event: MouseEvent) => {
  topDialog()?.onMouseDown(event);
};

const handleDocumentKeyDown = (event: KeyboardEvent) => {
  topDialog()?.onKeyDown(event);
};

const restoreHiddenElement = (element: HTMLElement) => {
  const saved = hiddenElementState.get(element);
  if (!saved) return;
  if (saved.ariaHidden == null) {
    element.removeAttribute("aria-hidden");
  } else {
    element.setAttribute("aria-hidden", saved.ariaHidden);
  }
  (element as HTMLElement & { inert?: boolean }).inert = saved.inert;
  hiddenElementState.delete(element);
};

const stackListeners = new Set<() => void>();
function subscribeStack(listener: () => void) {
  stackListeners.add(listener);
  return () => { stackListeners.delete(listener); };
}

/** Notices with interactive controls must be inside the top focus and outside-press boundary. */
export function useNoticeContainer() {
  return useSyncExternalStore(subscribeStack, () => topDialog()?.getDialogElement() ?? document.body);
}

/**
 * Closes every open dialog, the topmost first, for a control that leads to another page: pages stay
 * mounted, so their dialogs would cover it. False when one stays open, for example to ask about
 * unsaved work. Call it from an event handler.
 */
export function closeOpenDialogs(): boolean {
  while (openDialogStack.length > 0) {
    const open = openDialogStack.length;
    flushSync(() => topDialog()?.close());
    if (openDialogStack.length >= open) return false;
  }
  return true;
}

const syncDialogDocumentState = () => {
  for (const listener of stackListeners) listener();
  if (openDialogStack.length === 0) {
    if (documentListenersAttached) {
      document.removeEventListener("mousedown", handleDocumentMouseDown);
      document.removeEventListener("keydown", handleDocumentKeyDown);
      documentListenersAttached = false;
    }
    if (savedBodyOverflow !== null) {
      document.body.style.overflow = savedBodyOverflow;
      savedBodyOverflow = null;
    }
    Array.from(hiddenElementState.keys()).forEach(restoreHiddenElement);
    return;
  }

  if (!documentListenersAttached) {
    document.addEventListener("mousedown", handleDocumentMouseDown);
    document.addEventListener("keydown", handleDocumentKeyDown);
    documentListenersAttached = true;
  }

  if (savedBodyOverflow === null) {
    savedBodyOverflow = document.body.style.overflow;
  }
  document.body.style.overflow = "hidden";

  const topPortal = topDialog()?.getPortalElement() ?? null;
  Array.from(document.body.children).forEach((child) => {
    if (!(child instanceof HTMLElement)) return;
    if (child === topPortal) {
      restoreHiddenElement(child);
      return;
    }
    if (!hiddenElementState.has(child)) {
      hiddenElementState.set(child, {
        ariaHidden: child.getAttribute("aria-hidden"),
        inert: Boolean((child as HTMLElement & { inert?: boolean }).inert),
      });
    }
    child.setAttribute("aria-hidden", "true");
    (child as HTMLElement & { inert?: boolean }).inert = true;
  });
};

const Dialog: React.FC<DialogProps> = ({
  isOpen,
  onClose,
  title,
  children,
  contentRef: externalContentRef,
  initialFocusRef,
  returnFocusRef,
  keepScrollOnReturn = false,
  className = "",
  style,
  noOverlay = false,
  hideHeader = false,
  historyButtons = "close",
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const parentDialogId = useContext(DialogParentContext);
  const openedAt = useRef(0);

  // close on outside click
  const handleOutside = useCallback(
    (e: MouseEvent) => {
      // Only the primary button dismisses. Middle and right presses leave the dialog open, and so
      // must not take focus out of it either: preventing their default stops the browser moving
      // focus to the body. Back and Forward never get here (services/historyButtons.ts).
      if (e.button !== 0) {
        if (!dialogRef.current?.contains(e.target as Node)) e.preventDefault();
        return;
      }
      if (noOverlay) return;
      // The press that opened the dialog (e.g. a list row's mousedown) is still bubbling to
      // the document when React flushes the opening effect; it must not count as outside.
      if (e.timeStamp < openedAt.current) return;
      const tgt = e.target as Node;
      if (dialogRef.current?.contains(tgt)) return;
      onClose();
    },
    [onClose, noOverlay]
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        // A held key closes one thing, not whatever that leaves on top.
        if (!event.repeat) onClose();
        return;
      }

      if (event.key !== "Tab") return;

      const focusableElements = getFocusableElements(dialogRef.current);
      if (focusableElements.length === 0) {
        event.preventDefault();
        dialogRef.current?.focus();
        return;
      }

      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];
      const activeElement = document.activeElement;

      if (event.shiftKey && activeElement === firstElement) {
        event.preventDefault();
        lastElement.focus();
        return;
      }

      if (!event.shiftKey && activeElement === lastElement) {
        event.preventDefault();
        firstElement.focus();
      }
    },
    [onClose]
  );

  const handlersRef = useRef<{
    onMouseDown: (event: MouseEvent) => void;
    onKeyDown: (event: KeyboardEvent) => void;
    onHistoryButton: HistoryButtonHandler;
    getPortalElement: () => HTMLElement | null;
    getDialogElement: () => HTMLElement | null;
    focusDefault: () => void;
    close: () => void;
    parentId: string | null;
  } | null>(null);

  const focusIntoDialog = useCallback(
    (previousActiveElement: HTMLElement | null) => {
      const dialog = dialogRef.current;
      const focusTarget =
        initialFocusRef?.current ??
        (previousActiveElement && dialog?.contains(previousActiveElement)
          ? previousActiveElement
          : null) ??
        getFocusableElements(getDialogContent(dialog)).find((element) =>
          isFormControl(element)
        ) ??
        getFocusableElements(dialog)[0] ??
        dialog;
      focusTarget?.focus();
    },
    [initialFocusRef]
  );

  useEffect(() => {
    handlersRef.current = {
      onMouseDown: handleOutside,
      onKeyDown: handleKeyDown,
      onHistoryButton: (direction) => {
        if (historyButtons === "pass") return false;
        if (direction === "back" && historyButtons === "close") onClose();
        return true;
      },
      getPortalElement: () =>
        (noOverlay ? dialogRef.current : dialogRef.current?.parentElement) ?? null,
      getDialogElement: () => dialogRef.current,
      close: onClose,
      focusDefault: () =>
        focusIntoDialog(
          document.activeElement instanceof HTMLElement ? document.activeElement : null
        ),
      parentId: parentDialogId,
    };
  }, [focusIntoDialog, handleKeyDown, handleOutside, historyButtons, noOverlay, onClose, parentDialogId]);

  useEffect(() => {
    if (!isOpen) return;
    openedAt.current = performance.now();
    pushDialog({
      id: titleId,
      parentId: handlersRef.current?.parentId ?? null,
      getPortalElement: () => handlersRef.current?.getPortalElement() ?? null,
      getDialogElement: () => handlersRef.current?.getDialogElement() ?? null,
      focusDefault: () => handlersRef.current?.focusDefault(),
      close: () => handlersRef.current?.close(),
      onMouseDown: (event) => handlersRef.current?.onMouseDown(event),
      onKeyDown: (event) => handlersRef.current?.onKeyDown(event),
      onHistoryButton: (direction, target) =>
        handlersRef.current?.onHistoryButton(direction, target) ?? false,
    });
    syncDialogDocumentState();
    // One per open dialog, so it takes its turn among the popovers opened before and after it.
    const removeHistoryHandler = addHistoryButtonHandler("overlay", (direction, target) =>
      topDialog()?.onHistoryButton(direction, target) ?? false
    );

    return () => {
      removeHistoryHandler();
      removeDialog(titleId);
      syncDialogDocumentState();
    };
  }, [isOpen, titleId]);

  useEffect(() => {
    if (isOpen) syncDialogDocumentState();
  }, [isOpen, noOverlay]);

  useEffect(() => {
    if (!isOpen) return;

    const previousActiveElement =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const returnFocusElement = returnFocusRef?.current ?? null;

    window.requestAnimationFrame(() => {
      if (isTopmostDialog(titleId)) {
        focusIntoDialog(previousActiveElement);
      }
    });

    return () => {
      window.setTimeout(() => {
        // The element asked for can be gone by now, with the page the dialog was asked about.
        const candidate = returnFocusElement?.isConnected ? returnFocusElement : previousActiveElement;
        const activeTop = topDialog();
        if (activeTop) {
          if (
            candidate &&
            candidate.isConnected &&
            activeTop.getDialogElement()?.contains(candidate)
          ) {
            candidate.focus({ preventScroll: keepScrollOnReturn });
          } else {
            activeTop.focusDefault();
          }
          return;
        }
        if (candidate?.isConnected) {
          candidate.focus({ preventScroll: keepScrollOnReturn });
        }
      }, 0);
    };
  }, [focusIntoDialog, isOpen, keepScrollOnReturn, returnFocusRef, titleId]);

  // block all drag/drop outside, allow inside
  useEffect(() => {
    if (!isOpen || noOverlay) return;

    const blocker = (e: Event) => {
      if (!isTopmostDialog(titleId)) return;
      const d = e as DragEvent;
      // Allow events inside dialog
      if (dialogRef.current?.contains(d.target as Node)) return;

      // Block all other drag events
      e.preventDefault();
      e.stopPropagation();
      if (d.dataTransfer) d.dataTransfer.dropEffect = "none";
    };
    DRAG_EVENTS.forEach((n) => document.addEventListener(n, blocker, true));

    const stopper = (e: DragEvent) => e.stopPropagation();
    const cnt = dialogRef.current;
    if (cnt) DRAG_EVENTS.forEach((n) => cnt.addEventListener(n, stopper));

    return () => {
      DRAG_EVENTS.forEach((n) =>
        document.removeEventListener(n, blocker, true)
      );
      if (cnt) DRAG_EVENTS.forEach((n) => cnt.removeEventListener(n, stopper));
    };
  }, [isOpen, noOverlay, titleId]);

  if (!isOpen) return null;

  const dialogWindow = (
    <div
      className={`dialog-container ${noOverlay ? "standalone " : ""}${className}`.trim()}
      ref={dialogRef}
      style={style}
      role="dialog"
      aria-modal="true"
      aria-labelledby={hideHeader ? undefined : titleId}
      aria-label={hideHeader ? title : undefined}
      tabIndex={-1}
    >
      {!hideHeader && (
        <header className="dialog-header">
          <h2 id={titleId}>{title}</h2>
          <button
            className="close-button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            aria-label="Close"
          >
            ×
          </button>
        </header>
      )}
      <div className="dialog-content" ref={externalContentRef}>
        <DialogParentContext.Provider value={titleId}>
          {children}
        </DialogParentContext.Provider>
      </div>
    </div>
  );

  return ReactDOM.createPortal(
    noOverlay ? (
      dialogWindow
    ) : (
      <div
        className="dialog-overlay"
        draggable={false}
        aria-label="Dialog overlay"
      >
        {dialogWindow}
      </div>
    ),
    document.body
  );
};

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

const getFocusableElements = (container: HTMLElement | null): HTMLElement[] => {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      !element.hasAttribute("disabled") &&
      element.getAttribute("aria-hidden") !== "true" &&
      element.offsetParent !== null
  );
};

const getDialogContent = (dialog: HTMLElement | null): HTMLElement | null =>
  dialog?.querySelector<HTMLElement>(".dialog-content") ?? null;

const isFormControl = (element: HTMLElement): boolean =>
  ["INPUT", "SELECT", "TEXTAREA"].includes(element.tagName);

export default Dialog;
