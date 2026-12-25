import React, { useId, useImperativeHandle, useRef, useState, type RefObject } from "react";
import { MdMoreVert } from "react-icons/md";
import type { PopoverAnchor } from "src/components/Popover/Popover.js";
import { modalContainer } from "src/components/Popover/modalContainer.js";
import { leavesContextMenu, menuPointOf, type ContextMenuEvent, type MenuPoint } from "./contextMenu.js";
import { MenuPanel, type ActionMenuItem, type ActionMenuLook } from "./MenuPanel.js";
import { CONTEXT_MENU_LOOK } from "./useContextMenu.js";
import styles from "./ActionMenu.module.css";

export type { ActionMenuItem, ActionMenuLook } from "./MenuPanel.js";

export interface ActionMenuHandle {
  /** Opens the menu at the pointer: for `onContextMenu` of the row the button belongs to. */
  openAt: (event: ContextMenuEvent) => void;
  /** The same for a right click that was made elsewhere, on a point it noted. */
  openFrom: (point: MenuPoint) => void;
}

type ActionMenuProps = {
  /** Accessible name of the trigger, for example "Actions for Mara". */
  label: string;
  items: readonly ActionMenuItem[];
  /** What a right click opens instead, where the button's menu leaves out what stands beside it. */
  itemsAtPointer?: readonly ActionMenuItem[];
  /** Settles any open editor on activation. False keeps the menu closed. */
  beforeOpen?: () => boolean;
  /** The trigger's icon; "⋮" by default. */
  icon?: React.ReactNode;
  /** The trigger button, for a caller that has to focus it again after an action. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
  /** Replaces the trigger's round icon-button look. */
  triggerClassName?: string;
  /** The menu's edge that lines up with the trigger's; "end" (right) by default. */
  align?: "start" | "end";
  /** Anchor a portaled menu so a scroll container cannot clip its actions. Inside a modal it portals into the modal. */
  floating?: boolean;
  /** Id of text that describes the trigger, e.g. its keyboard shortcuts. */
  describedBy?: string;
  /** Keys on the closed trigger, before it opens the menu; e.g. shortcuts for the items. */
  onTriggerKeyDown?: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
  onTriggerPointerDown?: (event: React.PointerEvent<HTMLButtonElement>) => void;
  /**
   * Whether a primary press keeps focus where it is until the click (so `beforeOpen` settles an
   * editor on activation). By default it does whenever there is a `beforeOpen`. Keeping focus
   * cancels the press, which also keeps it from starting a drag.
   */
  keepFocusOnPress?: () => boolean;
  /** Replaces the floating menu's panel, entries, rules and heading with the caller's classes. */
  look?: ActionMenuLook;
  ref?: React.Ref<ActionMenuHandle>;
};

/**
 * A "⋮" button that opens a short list of actions under it, aligned to its right edge.
 * Closes on a choice, Escape (focus returns to the trigger), Tab, or a press outside it.
 * Arrow keys, Home and End move between the items. An item with its own items ("Move to
 * section ▸") shows them in the same place, after a Back item; Escape or Left Arrow goes back.
 * `openAt` opens the same menu at the pointer, for a right click on what the button is about.
 */
export const ActionMenu: React.FC<ActionMenuProps> = ({
  label, items, itemsAtPointer = items, beforeOpen, icon, triggerRef: givenTriggerRef, triggerClassName, align = "end", floating = false, describedBy, onTriggerKeyDown, onTriggerPointerDown, keepFocusOnPress, look, ref,
}) => {
  const menuId = useId();
  // Under the button, or at the pointer after a right click.
  const [opened, setOpened] = useState<"button" | MenuPoint | null>(null);
  const open = opened !== null;
  // A floating menu inside a modal portals into it: in the page body the modal's overlay covers it.
  const [container, setContainer] = useState<HTMLElement>();
  const rootRef = useRef<HTMLDivElement>(null);
  const pointRef = useRef<PopoverAnchor>(null);
  const ownTriggerRef = useRef<HTMLButtonElement>(null);
  const triggerRef = givenTriggerRef ?? ownTriggerRef;

  useImperativeHandle(ref, () => {
    const openFrom = (point: MenuPoint) => {
      if (beforeOpen?.() === false) return;
      pointRef.current = point.anchor;
      setOpened(point);
    };
    return {
      openFrom,
      openAt: event => {
        if (leavesContextMenu(event)) return;
        event.preventDefault();
        openFrom(menuPointOf(event, { fallback: triggerRef.current }));
      },
    };
  }, [beforeOpen, triggerRef]);

  const close = (returnFocus: boolean) => {
    setOpened(null);
    if (!returnFocus) return;
    if (opened === null || opened === "button") triggerRef.current?.focus();
    else opened.anchor.focus();
  };

  const panel = { id: menuId, label, items, onClose: close };

  return (
    <div ref={rootRef} className={styles.root}>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName ?? styles.trigger}
        aria-label={label}
        aria-describedby={describedBy}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onPointerDown={onTriggerPointerDown}
        onKeyDown={event => {
          if (!open) onTriggerKeyDown?.(event);
        }}
        onMouseDown={event => {
          // Moving focus can settle an editor and move the trigger before the click lands.
          // Keep focus through the press so beforeOpen can settle it on click.
          if (!open && event.button === 0 && (keepFocusOnPress ? keepFocusOnPress() : beforeOpen !== undefined)) event.preventDefault();
        }}
        onClick={() => {
          if (!open && beforeOpen?.() === false) return;
          if (!open && floating) setContainer(modalContainer(triggerRef.current));
          setOpened(open ? null : "button");
        }}
      >
        {icon ?? <MdMoreVert aria-hidden="true" />}
      </button>
      {opened !== null && (opened !== "button" ? (
        <MenuPanel {...panel} items={itemsAtPointer} look={look ?? CONTEXT_MENU_LOOK} anchorRef={pointRef} portalContainer={opened.container} atPointer />
      ) : floating ? (
        <MenuPanel {...panel} look={look} anchorRef={triggerRef} portalContainer={container} />
      ) : (
        <MenuPanel {...panel} look={look} rootRef={rootRef} align={align} />
      ))}
    </div>
  );
};
