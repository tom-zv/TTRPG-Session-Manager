import { useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { PopoverAnchor } from "src/components/Popover/Popover.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { leavesContextMenu, menuPointOf, type MenuPoint } from "./contextMenu.js";
import { MenuPanel, type ActionMenuItem, type ActionMenuLook } from "./MenuPanel.js";
import styles from "./ContextMenu.module.css";

/** How a menu opened by right click looks, unless its owner has a look of its own. */
export const CONTEXT_MENU_LOOK: ActionMenuLook = {
  menu: styles.menu!, item: styles.item!, itemIcon: styles.itemIcon!, danger: styles.danger!, rule: styles.rule!,
};

export interface ContextMenuContent {
  /** Accessible name, for example "Actions for Mara". */
  label: string;
  items: readonly ActionMenuItem[];
}

interface ContextMenuOptions {
  look?: ActionMenuLook;
  /** Also over real links, where the browser's menu is kept otherwise; for menus that can open the link elsewhere. */
  overLinks?: boolean;
}

export interface ContextMenu<T> {
  /** For `onContextMenu` of the row or of a container that finds the row itself. Its identity never changes. */
  open: (event: MouseEvent, target: T) => void;
  /** The open menu. Render it outside the rows, once. */
  menu: ReactNode;
  /** What the open menu is about, to mark it in the list. */
  target: T | null;
}

/**
 * A right-click menu for things without a "⋮" button; those with one open that menu with
 * `ActionMenuHandle.openAt`. One menu serves a whole list: `contentFor` answers for the thing that
 * was clicked, again on each render, so an open menu follows the data. Null leaves the browser's menu.
 * The menu key and Shift+F10 open it too, on whatever has focus.
 */
export function useContextMenu<T>(
  contentFor: (target: T) => ContextMenuContent | null,
  { look = CONTEXT_MENU_LOOK, overLinks = false }: ContextMenuOptions = {},
): ContextMenu<T> {
  const id = useId();
  const [opened, setOpened] = useState<{ target: T; point: MenuPoint; key: number } | null>(null);
  const anchorRef = useRef<PopoverAnchor>(null);

  const open = useStableCallback((event: MouseEvent, target: T) => {
    if (leavesContextMenu(event, { overLinks }) || !contentFor(target)?.items.length) return;
    event.preventDefault();
    const point = menuPointOf(event);
    anchorRef.current = point.anchor;
    setOpened(last => ({ target, point, key: (last?.key ?? 0) + 1 }));
  });

  const content = opened && contentFor(opened.target);
  // What it was about is gone, or nothing can be done with it any more.
  if (opened && !content?.items.length) setOpened(null);

  return {
    open,
    target: opened?.target ?? null,
    menu: opened && content && content.items.length > 0 ? (
      <MenuPanel
        key={opened.key}
        id={id}
        {...content}
        look={look}
        anchorRef={anchorRef}
        portalContainer={opened.point.container}
        atPointer
        onClose={returnFocus => {
          setOpened(null);
          if (returnFocus) opened.point.anchor.focus();
        }}
      />
    ) : null,
  };
}
