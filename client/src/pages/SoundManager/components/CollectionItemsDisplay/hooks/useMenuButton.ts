import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { PopoverAnchor } from "src/components/Popover/Popover.js";
import { modalContainer } from "src/components/Popover/modalContainer.js";
import { leavesContextMenu, menuPointOf, useCloseOnWheel } from "src/pages/Compendium/components/ActionMenu/contextMenu.js";

type FocusTarget = "first" | "last";

const presentItems = (refs: Array<HTMLButtonElement | null>) =>
  refs.filter((button): button is HTMLButtonElement => button !== null);

/** "first" prefers the checked item of a radio menu. */
const focusItem = (refs: Array<HTMLButtonElement | null>, target: FocusTarget) => {
  const buttons = presentItems(refs);
  const checked = buttons.find((button) => button.getAttribute("aria-checked") === "true");
  (target === "first" ? checked ?? buttons[0] : buttons[buttons.length - 1])?.focus();
};

/**
 * Keyboard and focus behaviour of a menu button whose menu is a `Popover` with `role="menu"`.
 * - Opening with Enter, Space or ArrowDown focuses the checked item, else the first; ArrowUp the
 *   last. A pointer open leaves focus on the trigger (arrow keys then enter the menu).
 * - In the menu, ArrowUp/ArrowDown wrap, Home/End jump, Escape closes and refocuses the trigger,
 *   Tab closes and lets focus move on. On the open menu's trigger, Escape closes it and Tab closes
 *   it and moves on from the trigger. A press outside closes it (the Popover reports that).
 * - `openAt` opens it at the pointer instead, for a right click on what the button belongs to.
 * - Hovering an item focuses it, so pointer and keyboard highlight the same item.
 */
export function useMenuButton() {
  const menuId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const focusOnOpen = useRef<FocusTarget | null>(null);
  // Set while the menu is at the pointer rather than under the button.
  const pointRef = useRef<PopoverAnchor | null>(null);
  const [isAtPointer, setIsAtPointer] = useState(false);

  useEffect(() => {
    if (!isOpen || focusOnOpen.current === null) return;
    focusItem(itemRefs.current, focusOnOpen.current);
    focusOnOpen.current = null;
  }, [isOpen]);

  const open = (focus: FocusTarget | null) => {
    focusOnOpen.current = focus;
    setIsAtPointer(false);
    setIsOpen(true);
  };

  const openAt = useCallback((event: MouseEvent) => {
    if (leavesContextMenu(event)) return;
    event.preventDefault();
    pointRef.current = menuPointOf(event, { fallback: triggerRef.current }).anchor;
    focusOnOpen.current = "first";
    setIsAtPointer(true);
    setIsOpen(true);
  }, []);

  const close = useCallback((returnFocus: boolean) => {
    setIsOpen(false);
    if (returnFocus) (isAtPointer ? pointRef : triggerRef).current?.focus();
  }, [isAtPointer]);
  useCloseOnWheel(menuId, () => close(false), isOpen && isAtPointer);

  const handleMenuKeyDown = (event: React.KeyboardEvent) => {
    const buttons = presentItems(itemRefs.current);
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const move = (index: number) => buttons[(index + buttons.length) % buttons.length]?.focus();
    switch (event.key) {
      case "Escape":
        close(true);
        break;
      case "Tab":
        close(false);
        return;
      case "ArrowDown":
        move(current + 1);
        break;
      case "ArrowUp":
        move(current < 0 ? -1 : current - 1);
        break;
      case "Home":
        move(0);
        break;
      case "End":
        move(buttons.length - 1);
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const triggerProps = {
    ref: triggerRef,
    type: "button" as const,
    "aria-haspopup": "menu" as const,
    "aria-expanded": isOpen,
    "aria-controls": isOpen ? menuId : undefined,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      if (isOpen) close(false);
      // detail 0: activated by Enter or Space rather than a pointer.
      else open(event.detail === 0 ? "first" : null);
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
      // A pointer open leaves focus here, so the menu is dismissed from the trigger too.
      if (isOpen && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(false);
        return;
      }
      if (isOpen && event.key === "Tab") {
        close(false);
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      event.stopPropagation();
      if (isOpen) focusItem(itemRefs.current, event.key === "ArrowDown" ? "first" : "last");
      else open(event.key === "ArrowDown" ? "first" : "last");
    },
  };

  const menuProps = {
    id: menuId,
    anchorRef: isAtPointer ? pointRef : triggerRef,
    role: "menu" as const,
    // Inside a modal, the menu must render in it or the modal makes it inert.
    portalContainer: modalContainer(triggerRef.current),
    onClose: (returnFocus: boolean) => close(returnFocus),
    onKeyDown: handleMenuKeyDown,
  };

  const itemProps = (index: number) => ({
    ref: (element: HTMLButtonElement | null) => {
      itemRefs.current[index] = element;
    },
    type: "button" as const,
    tabIndex: -1,
    onPointerMove: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (document.activeElement !== event.currentTarget) event.currentTarget.focus();
    },
  });

  return { isOpen, isAtPointer, openAt, close, triggerRef, triggerProps, menuProps, itemProps };
}
