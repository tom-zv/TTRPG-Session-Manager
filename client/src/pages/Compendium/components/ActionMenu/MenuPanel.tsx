import React, { useEffect, useRef, useState, type RefObject } from "react";
import { Popover, type PopoverAnchor } from "src/components/Popover/Popover.js";
import { useOutsidePress } from "src/hooks/useOutsidePress.js";
import { useCloseOnWheel } from "./contextMenu.js";
import styles from "./ActionMenu.module.css";

export type ActionMenuItem = {
  label: string;
  /** Tells apart entries whose labels can be the same, such as playlists by name. */
  id?: string | number;
  icon?: React.ReactNode;
  /** A visible heading before the first item in a section. */
  sectionLabel?: string;
  /** Runs the action; an item with `items` opens them instead. */
  onSelect?: () => void;
  /** Listed but not available, for example Move up on the first entry. */
  disabled?: boolean;
  /** A submenu: choosing the item shows these in place of the menu, after a Back item. */
  items?: readonly ActionMenuItem[];
  /** A destructive entry; styled only where the menu is given `look`. */
  danger?: boolean;
  /** A thin rule before this entry; drawn only where the menu is given `look`. */
  ruleBefore?: boolean;
};

/** A caller's own styling of a floating menu, so other callers keep the default look. */
export type ActionMenuLook = {
  menu: string;
  item: string;
  itemIcon: string;
  danger: string;
  rule: string;
  /** What the menu is about, over its entries. */
  header?: React.ReactNode;
};

type MenuPanelProps = {
  id: string;
  /** Accessible name; a submenu goes by its own item's label. */
  label: string;
  items: readonly ActionMenuItem[];
  /** `returnFocus` is true unless the menu lost to a press elsewhere or Tab. */
  onClose: (returnFocus: boolean) => void;
  look?: ActionMenuLook;
} & (
  | { anchorRef: RefObject<PopoverAnchor | null>; portalContainer?: HTMLElement; atPointer?: boolean }
  /** Not portaled: under its trigger, inside `rootRef`. */
  | { anchorRef?: undefined; rootRef: RefObject<HTMLElement | null>; align: "start" | "end" }
);

const stop = (event: React.SyntheticEvent) => event.stopPropagation();

/** The open list of an `ActionMenu` or of a right-click menu. Mounted only while it is open. */
export const MenuPanel: React.FC<MenuPanelProps> = ({ id, label, items, onClose, look, ...host }) => {
  // The submenu shown in place of the items, by its parent's index.
  const [submenu, setSubmenu] = useState<number | null>(null);
  // The item focus returns to when a submenu closes.
  const returnTo = useRef<number | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const parent = submenu === null ? undefined : items[submenu];
  const shown = parent?.items ?? items;
  const atPointer = host.anchorRef !== undefined && host.atPointer === true;

  useEffect(() => {
    itemRefs.current[returnTo.current ?? 0]?.focus();
    returnTo.current = null;
  }, [submenu]);

  const noRoot = useRef<HTMLElement>(null);
  useOutsidePress([host.anchorRef ? noRoot : host.rootRef], () => onClose(false), host.anchorRef === undefined);

  useCloseOnWheel(id, () => onClose(false), atPointer);

  const back = () => {
    returnTo.current = submenu;
    setSubmenu(null);
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    // React bubbles the keys of a portaled menu to the row that was clicked, which has its own.
    if (atPointer) event.stopPropagation();
    const buttons = itemRefs.current.filter((button): button is HTMLButtonElement => button !== null);
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const move = (index: number) => buttons[(index + buttons.length) % buttons.length]?.focus();
    switch (event.key) {
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        if (submenu !== null) back();
        else onClose(true);
        break;
      case "Tab":
        onClose(false);
        break;
      case "ArrowDown":
        event.preventDefault();
        move(current + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        move(current - 1);
        break;
      case "ArrowRight": {
        // In a submenu the Back item comes first.
        const item = submenu === null ? items[current] : undefined;
        if (!item?.items || item.disabled) break;
        event.preventDefault();
        returnTo.current = 1;
        setSubmenu(current);
        break;
      }
      case "ArrowLeft":
        if (submenu === null) break;
        event.preventDefault();
        back();
        break;
      case "Home":
        event.preventDefault();
        move(0);
        break;
      case "End":
        event.preventDefault();
        move(buttons.length - 1);
        break;
    }
  };

  const choose = (item: ActionMenuItem, index: number) => {
    if (item.disabled) return;
    if (item.items && submenu === null) {
      // Focus the first choice, after Back.
      returnTo.current = 1;
      setSubmenu(index);
      return;
    }
    onClose(true);
    item.onSelect?.();
  };

  // In a submenu the refs start after the Back item.
  const offset = parent ? 1 : 0;
  const itemClass = (item?: ActionMenuItem) => (look ? `${look.item}${item?.danger ? ` ${look.danger}` : ""}` : styles.item);

  const menuLabel = parent ? parent.label.replace(/\s*▸$/, "") : label;
  const menuItems = (
    <>
      {look?.header}
      {parent && (
        <button
          ref={element => {
            itemRefs.current[0] = element;
          }}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={itemClass()}
          onClick={event => {
            if (atPointer) event.stopPropagation();
            back();
          }}
        >
          ‹ Back
        </button>
      )}
      {shown.map((item, index) => (
        <React.Fragment key={item.id ?? item.label}>
          {look && item.ruleBefore && <hr className={look.rule} />}
          {item.sectionLabel && <div className={styles.sectionLabel} aria-hidden="true">{item.sectionLabel}</div>}
          <button
            ref={element => {
              itemRefs.current[index + offset] = element;
            }}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={itemClass(item)}
            aria-disabled={item.disabled || undefined}
            aria-haspopup={item.items ? "menu" : undefined}
            onClick={event => {
              // As with the keys: a click in the menu is not one on the row under it.
              if (atPointer) event.stopPropagation();
              choose(item, index);
            }}
          >
            {item.icon && <span className={look ? look.itemIcon : styles.icon} aria-hidden="true">{item.icon}</span>}
            {item.label}
          </button>
        </React.Fragment>
      ))}
    </>
  );

  if (host.anchorRef) {
    return (
      <Popover
        id={id}
        label={menuLabel}
        anchorRef={host.anchorRef}
        portalContainer={host.portalContainer}
        role="menu"
        className={look ? look.menu : styles.floatingMenu}
        onClose={onClose}
        onKeyDown={handleKeyDown}
      >
        {host.atPointer ? (
          // Nor is a press in it one on the text or the drag handle under it.
          <div role="presentation" onPointerDown={stop} onMouseDown={stop} onMouseUp={stop}>{menuItems}</div>
        ) : menuItems}
      </Popover>
    );
  }
  return (
    // tabIndex -1: focus sits on the items; the menu itself is reachable only by script.
    <div
      id={id}
      role="menu"
      aria-label={menuLabel}
      tabIndex={-1}
      className={styles.menu}
      data-align={host.align}
      onKeyDown={handleKeyDown}
    >
      {menuItems}
    </div>
  );
};
