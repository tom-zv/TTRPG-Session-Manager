import React, { useCallback, useMemo } from "react";
import { useSelection } from "src/hooks/useSelection.js";
import type { AudioItem } from "../../types/AudioItem.js";

type ItemRef = Pick<AudioItem, "type" | "id">;

/**
 * A collection member's identity. A file and a macro can share a numeric id, so the id alone does
 * not tell two pads apart. Only "macro" is compared: files dragged from the library carry the
 * file API's own `type`, not "file".
 */
export const itemKey = (item: ItemRef) => `${item.type === "macro" ? "macro" : "file"}:${item.id}`;

export const isSameItem = (a: ItemRef, b: ItemRef) => itemKey(a) === itemKey(b);

/** The dropped items that are not members of the collection yet. */
export const newMembers = (dropped: readonly AudioItem[], members: readonly AudioItem[]) => {
  const present = new Set(members.map(itemKey));
  return dropped.filter((item) => !present.has(itemKey(item)));
};

/**
 * The server position for a drop at a visual index (`undefined`: append). The server inserts at
 * that position and shifts the members at or after it, and stored positions need not start at 0
 * or be contiguous, so the index is translated through the members' own positions.
 */
export const dropPosition = (members: readonly AudioItem[], index: number | undefined) => {
  const at = index === undefined ? members.length : Math.min(Math.max(index, 0), members.length);
  if (at < members.length) return members[at].position ?? at;
  const last = members[members.length - 1];
  return last ? (last.position ?? members.length - 1) + 1 : 0;
};

const selectionOptions = { getItemId: itemKey };

/** Ctrl/Cmd-click and Shift-click selection over a deck's items, keyed by type and id. */
export function useItemSelection(items: AudioItem[]) {
  const { selectedItems: selection, handleSelect, clearSelection } = useSelection<AudioItem>(selectionOptions);

  // Only current members: a removed item drops out of the selection.
  const selectedKeys = useMemo(() => {
    const current = new Set(items.map(itemKey));
    return new Set(selection.map(itemKey).filter((key) => current.has(key)));
  }, [items, selection]);
  const selectedItems = useMemo(
    () => items.filter((item) => selectedKeys.has(itemKey(item))),
    [items, selectedKeys]
  );

  /** Selects on Ctrl/Cmd or Shift and returns true; a plain click returns false. */
  const selectWithModifiers = useCallback(
    (event: React.MouseEvent, item: AudioItem) => {
      const isMulti = event.ctrlKey || event.metaKey;
      if (!isMulti && !event.shiftKey) return false;
      handleSelect(item, items, isMulti, event.shiftKey);
      return true;
    },
    [handleSelect, items]
  );

  const isSelected = useCallback((item: AudioItem) => selectedKeys.has(itemKey(item)), [selectedKeys]);

  return { selectedItems, isSelected, selectWithModifiers, clearSelection };
}
