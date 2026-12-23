import React, { memo, startTransition, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { useStableCallback } from "src/hooks/useStableCallback.js";
import { BrowserActiveContext } from "./BrowserLayout.js";
import styles from "./Browser.module.css";

export type SelectVia = "pointer" | "keyboard";

type BrowserListProps<Item> = {
  /** Keep `items`, `getId` and `renderRow` stable between renders: rows re-render only when one changes. */
  items: readonly Item[];
  getId: (item: Item) => number;
  /** The row's visible content. Use the shared `rowName` / `rowMeta` classes for the usual two lines. */
  renderRow: (item: Item) => React.ReactNode;
  /** The listbox's accessible name, e.g. "Spells". */
  label: string;
  /** Prefix for option element IDs; unique per browser on the page, e.g. "spell-option". */
  idPrefix: string;
  selectedId: number | null;
  /** "pointer" for a click or tap, "keyboard" for arrow, Page, Home and End keys. */
  onSelect: (id: number, via: SelectVia) => void;
  /** Enter on the list with a selection: open its details. */
  onActivate: () => void;
};

const PAGE_STEP = 10;

/** Rows per group. The browser skips groups out of view, and checks each one on every scroll frame. */
const GROUP_SIZE = 40;
/** Groups drawn at once: more than a tall screen shows. The others follow without holding it up. */
const FIRST_GROUPS = 2;

type BrowserRowProps<Item> = {
  item: Item;
  id: number;
  optionId: string;
  selected: boolean;
  renderRow: (item: Item) => React.ReactNode;
  onPick: (id: number) => void;
};

const BrowserRowView = <Item,>({ item, id, optionId, selected, renderRow, onPick }: BrowserRowProps<Item>) => (
  <div
    id={optionId}
    role="option"
    aria-selected={selected}
    className={`${styles.row} ${selected ? styles.rowSelected : ""}`}
    tabIndex={-1}
    onMouseDown={event => {
      event.preventDefault();
      onPick(id);
    }}
  >
    {renderRow(item)}
  </div>
);

// memo() drops the type parameter; the cast puts it back.
const BrowserRow = memo(BrowserRowView) as typeof BrowserRowView;

type BrowserRowGroupProps<Item> = Pick<BrowserListProps<Item>, "items" | "getId" | "renderRow" | "idPrefix"> & {
  /** null when the selected row is in another group. */
  selectedId: number | null;
  onPick: (id: number) => void;
};

const BrowserRowGroupView = <Item,>({ items, getId, renderRow, idPrefix, selectedId, onPick }: BrowserRowGroupProps<Item>) => (
  <div role="presentation" className={styles.rowGroup} style={{ "--row-count": items.length } as React.CSSProperties}>
    {items.map(item => {
      const id = getId(item);
      return (
        <BrowserRow
          key={id}
          item={item}
          id={id}
          optionId={`${idPrefix}-${id}`}
          selected={id === selectedId}
          renderRow={renderRow}
          onPick={onPick}
        />
      );
    })}
  </div>
);

const BrowserRowGroup = memo(BrowserRowGroupView) as typeof BrowserRowGroupView;

/**
 * A single-select listbox. The list owns focus and the keyboard (aria-activedescendant);
 * options only take the pointer.
 *
 * Lists hold thousands of rows and stay mounted while hidden, so every URL change in the app renders
 * this component. The rows are memoized in groups, and one by one for a change of selection.
 * Every row is in the page, so the browser's own search finds it.
 */
export const BrowserList = <Item,>({
  items,
  getId,
  renderRow,
  label,
  idPrefix,
  selectedId,
  onSelect,
  onActivate,
}: BrowserListProps<Item>) => {
  const listRef = useRef<HTMLDivElement>(null);
  const isActive = useContext(BrowserActiveContext);
  const optionId = (id: number) => `${idPrefix}-${id}`;
  const selectedOptionId = selectedId === null ? null : optionId(selectedId);

  const selectAt = (next: number) => {
    if (items.length === 0) return false;
    onSelect(getId(items[Math.max(0, Math.min(items.length - 1, next))]), "keyboard");
  };

  useKeyboardShortcuts({
    id: `compendium-list-${idPrefix}`,
    title: "Compendium",
    priority: 11,
    enabled: isActive && items.length > 0,
    shortcuts: [
      {
        id: "compendium-next-item",
        bindings: [{ key: "j" }],
        label: "Select next item",
        section: "view",
        action: () => {
          const index = items.findIndex(item => getId(item) === selectedId);
          return selectAt(index < 0 ? 0 : index + 1);
        },
      },
      {
        id: "compendium-prev-item",
        bindings: [{ key: "k" }],
        label: "Select previous item",
        section: "view",
        action: () => {
          const index = items.findIndex(item => getId(item) === selectedId);
          return selectAt(index < 0 ? items.length - 1 : index - 1);
        },
      },
      {
        id: "compendium-open-item",
        bindings: [{ key: "Enter" }],
        label: "Focus / open selected item",
        section: "view",
        action: () => {
          if (selectedId === null) return false;
          onActivate();
        },
      },
    ],
  });

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (items.length === 0) return;
    const index = items.findIndex(item => getId(item) === selectedId);
    const move = (next: number) => {
      event.preventDefault();
      onSelect(getId(items[Math.max(0, Math.min(items.length - 1, next))]), "keyboard");
    };

    switch (event.key) {
      case "ArrowDown": return move(index < 0 ? 0 : index + 1);
      case "ArrowUp": return move(index < 0 ? 0 : index - 1);
      case "PageDown": return move(index + PAGE_STEP);
      case "PageUp": return move(index - PAGE_STEP);
      case "Home": return move(0);
      case "End": return move(items.length - 1);
      case "Enter":
        if (selectedId !== null) {
          event.preventDefault();
          onActivate();
        }
    }
  };

  const pick = useStableCallback((id: number) => {
    listRef.current?.focus();
    onSelect(id, "pointer");
  });
  const groups = useMemo(() => {
    const slices: (readonly Item[])[] = [];
    for (let start = 0; start < items.length; start += GROUP_SIZE) slices.push(items.slice(start, start + GROUP_SIZE));
    return slices;
  }, [items]);
  const [filled, setFilled] = useState(FIRST_GROUPS);
  const drawn = Math.min(groups.length, Math.max(filled, FIRST_GROUPS));
  useEffect(() => {
    startTransition(() => setFilled(groups.length));
  }, [groups.length]);
  const rows = useMemo(() => groups.slice(0, drawn).map((group, index) => (
    <BrowserRowGroup
      key={index}
      items={group}
      getId={getId}
      renderRow={renderRow}
      idPrefix={idPrefix}
      selectedId={group.some(item => getId(item) === selectedId) ? selectedId : null}
      onPick={pick}
    />
  )), [groups, drawn, getId, renderRow, idPrefix, selectedId, pick]);
  const waiting = Math.max(0, items.length - drawn * GROUP_SIZE);

  // Once per selection, when its row is drawn: a later filter change leaves the list where it is.
  const scrolledTo = useRef<string | null>(null);
  useEffect(() => {
    if (scrolledTo.current === selectedOptionId) return;
    const row = selectedOptionId === null ? null : listRef.current?.querySelector(`#${selectedOptionId}`);
    if (selectedOptionId !== null && !row && waiting > 0) return;
    scrolledTo.current = selectedOptionId;
    row?.scrollIntoView({ block: "nearest" });
  }, [selectedOptionId, waiting]);

  const selectedIndex = items.findIndex(item => getId(item) === selectedId);
  const selectedDrawn = selectedIndex >= 0 && selectedIndex < drawn * GROUP_SIZE;

  return (
    <div
      ref={listRef}
      className={styles.list}
      role="listbox"
      aria-label={label}
      tabIndex={0}
      aria-activedescendant={selectedDrawn && selectedOptionId !== null ? selectedOptionId : undefined}
      onKeyDown={handleKeyDown}
    >
      {rows}
      {waiting > 0 && <div role="presentation" className={styles.rowGroup} style={{ "--row-count": waiting } as React.CSSProperties} />}
    </div>
  );
};
