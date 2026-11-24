import React, { memo, useContext, useEffect, useMemo, useRef } from "react";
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

/**
 * A single-select listbox. The list owns focus and the keyboard (aria-activedescendant);
 * options only take the pointer.
 *
 * Lists hold thousands of rows and stay mounted while hidden, so every URL change in the app renders
 * this component. The rows are memoized as a whole, and one by one for a change of selection.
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

  useEffect(() => {
    if (selectedOptionId === null) return;
    listRef.current?.querySelector(`#${selectedOptionId}`)?.scrollIntoView({ block: "nearest" });
  }, [selectedOptionId]);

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
  const rows = useMemo(() => items.map(item => {
    const id = getId(item);
    return (
      <BrowserRow
        key={id}
        item={item}
        id={id}
        optionId={`${idPrefix}-${id}`}
        selected={id === selectedId}
        renderRow={renderRow}
        onPick={pick}
      />
    );
  }), [items, getId, idPrefix, selectedId, renderRow, pick]);

  const selectedVisible = items.some(item => getId(item) === selectedId);

  return (
    <div
      ref={listRef}
      className={styles.list}
      role="listbox"
      aria-label={label}
      tabIndex={0}
      aria-activedescendant={selectedVisible && selectedOptionId !== null ? selectedOptionId : undefined}
      onKeyDown={handleKeyDown}
    >
      {rows}
    </div>
  );
};
