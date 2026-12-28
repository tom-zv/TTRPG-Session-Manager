import { droppedItems, type AudioDrag } from "../../services/audioDrag.js";
import { acceptsDrag, type DragType } from "src/utils/dragPayload.js";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { PiPlusBold } from "react-icons/pi";
import { allowDrop, takeDrop } from "src/utils/dragDropUtils.js";
import type { AudioCollection, AudioItem } from "../../types/AudioItem.js";
import styles from "./CollectionIndex.module.css";

/** How long a drag must rest on a row before it opens, so the drop can land in its body. */
const SPRING_LOAD_MS = 500;
/** Keep a neighbouring row in sight when scrolling the selected one into view. */
const SCROLL_MARGIN_PX = 32;

export const collectionTabId = (idPrefix: string, collectionId: number) => `${idPrefix}-tab-${collectionId}`;

type CollectionIndexProps = {
  /** Prefix of the tab ids; the deck body names its tabpanel after the selected tab. */
  idPrefix: string;
  /** Accessible name of the tablist, e.g. "Soundboard collections". */
  label: string;
  collections: readonly AudioCollection[];
  revealRequest?: number;
  selectedId: number | null;
  onSelect: (collectionId: number) => void;
  /** Placeholder and name of a search field above the rows; none without it. */
  findLabel?: string;
  /** Before a row's name: a scene's picture. */
  renderLead?: (collection: AudioCollection) => React.ReactNode;
  /** After a row's name: an item count or a playing indicator. */
  renderMeta?: (collection: AudioCollection) => React.ReactNode;
  /** The collection that is playing; its name takes the deck's colour. */
  playingId?: number;
  /** Drag payload types (`file`, `macro`) a drop on a row adds to that collection. */
  acceptedDropTypes: readonly DragType<AudioDrag>[];
  onDropItems: (collection: AudioCollection, items: AudioItem[]) => void;
  /** The right-click menu of a row. */
  onContextMenu?: (event: React.MouseEvent, collection: AudioCollection) => void;
  /** Between the rows and the create command: what is playing out of sight. */
  status?: React.ReactNode;
  /** The command under the rows, e.g. "New board". */
  createLabel: string;
  onCreate: () => void;
};

/**
 * A deck's collections as a vertical tab list, so every name is in reach however many there are.
 * Selection follows focus (Up/Down/Home/End). The rows scroll between a search field and the create
 * command, which stay put; the selected row is kept in view. A drag resting on a row selects it
 * after SPRING_LOAD_MS; a drop on a row appends to that collection.
 */
export const CollectionIndex: React.FC<CollectionIndexProps> = ({
  idPrefix,
  label,
  collections,
  selectedId,
  revealRequest = 0,
  onSelect,
  findLabel,
  renderLead,
  renderMeta,
  playingId,
  acceptedDropTypes,
  onDropItems,
  onContextMenu,
  status,
  createLabel,
  onCreate,
}) => {
  const listRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<number, HTMLButtonElement>());
  const springTimer = useRef<number | undefined>(undefined);
  const [dragOverId, setDragOverId] = useState<number | null>(null);
  const [filter, setFilter] = useState({ term: "", revealRequest });
  const term = filter.revealRequest === revealRequest ? filter.term : "";
  const setTerm = (term: string) => setFilter({ term, revealRequest });

  const needle = term.trim().toLowerCase();
  const shown = needle
    ? collections.filter((collection) => collection.name.toLowerCase().includes(needle))
    : collections;
  // The one tab stop: the selected row, or the first while a search hides it.
  const tabStopId = shown.some((collection) => collection.id === selectedId) ? selectedId : shown[0]?.id;

  // Scroll only the list (not the page) so the selected row is fully visible.
  useEffect(() => {
    const list = listRef.current;
    const tab = selectedId === null ? undefined : tabRefs.current.get(selectedId);
    if (!list || !tab) return;
    const start = tab.offsetTop - SCROLL_MARGIN_PX;
    const end = tab.offsetTop + tab.offsetHeight + SCROLL_MARGIN_PX;
    if (start < list.scrollTop) list.scrollTop = start;
    else if (end > list.scrollTop + list.clientHeight) list.scrollTop = end - list.clientHeight;
  }, [selectedId, shown.length, revealRequest]);

  const selectAndFocus = (index: number) => {
    const collection = shown[(index + shown.length) % shown.length];
    if (!collection) return;
    onSelect(collection.id);
    tabRefs.current.get(collection.id)?.focus();
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const current = shown.findIndex((collection) => collection.id === tabStopId);
    switch (event.key) {
      case "ArrowDown":
        selectAndFocus(current + 1);
        break;
      case "ArrowUp":
        selectAndFocus(current - 1);
        break;
      case "Home":
        selectAndFocus(0);
        break;
      case "End":
        selectAndFocus(shown.length - 1);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  /** Enter opens the first match, Down moves into the rows, Escape clears the search. */
  const handleFindKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Enter" && needle && shown[0]) onSelect(shown[0].id);
    else if (event.key === "ArrowDown" && tabStopId != null) tabRefs.current.get(tabStopId)?.focus();
    else if (event.key === "Escape" && term) setTerm("");
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const cancelSpring = useCallback(() => {
    window.clearTimeout(springTimer.current);
    springTimer.current = undefined;
    setDragOverId(null);
  }, []);

  useEffect(() => {
    document.addEventListener("dragend", cancelSpring, true);
    document.addEventListener("drop", cancelSpring, true);
    return () => {
      window.clearTimeout(springTimer.current);
      document.removeEventListener("dragend", cancelSpring, true);
      document.removeEventListener("drop", cancelSpring, true);
    };
  }, [cancelSpring]);

  const handleDragEnter = (event: React.DragEvent, collection: AudioCollection) => {
    if (!allowDrop(event, acceptedDropTypes) || dragOverId === collection.id) return;
    window.clearTimeout(springTimer.current);
    setDragOverId(collection.id);
    if (collection.id === selectedId) return;
    springTimer.current = window.setTimeout(() => onSelect(collection.id), SPRING_LOAD_MS);
  };

  const handleDragLeave = (event: React.DragEvent) => {
    if (!acceptsDrag(event.dataTransfer, acceptedDropTypes)) return;
    event.stopPropagation();
    // Moving onto the row's own label is not leaving it.
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    cancelSpring();
  };

  const handleDrop = (event: React.DragEvent, collection: AudioCollection) => {
    const payload = takeDrop(event, acceptedDropTypes);
    if (payload?.items.length) onDropItems(collection, droppedItems(payload));
  };

  return (
    <div className={styles.index}>
      {findLabel && (
        <input
          type="search"
          className={styles.find}
          value={term}
          placeholder={findLabel}
          aria-label={findLabel}
          autoComplete="off"
          onChange={(event) => setTerm(event.target.value)}
          onKeyDown={handleFindKeyDown}
        />
      )}

      <div ref={listRef} className={styles.rows}>
        {shown.length > 0 ? (
          <div role="tablist" aria-label={label} aria-orientation="vertical" onKeyDown={handleKeyDown}>
            {shown.map((collection) => {
              const isSelected = collection.id === selectedId;
              return (
                <button
                  key={collection.id}
                  ref={(element) => {
                    if (element) tabRefs.current.set(collection.id, element);
                    else tabRefs.current.delete(collection.id);
                  }}
                  type="button"
                  role="tab"
                  id={collectionTabId(idPrefix, collection.id)}
                  aria-selected={isSelected}
                  tabIndex={collection.id === tabStopId ? 0 : -1}
                  className={styles.row}
                  data-playing={collection.id === playingId || undefined}
                  data-drag-over={dragOverId === collection.id || undefined}
                  title={collection.name}
                  onClick={() => onSelect(collection.id)}
                  onContextMenu={(event) => onContextMenu?.(event, collection)}
                  onDragEnter={(event) => handleDragEnter(event, collection)}
                  onDragOver={(event) => allowDrop(event, acceptedDropTypes)}
                  onDragLeave={handleDragLeave}
                  onDrop={(event) => handleDrop(event, collection)}
                >
                  {renderLead && <span className={styles.lead}>{renderLead(collection)}</span>}
                  <span className={styles.name}>{collection.name}</span>
                  {renderMeta?.(collection)}
                </button>
              );
            })}
          </div>
        ) : (
          needle && <p className={styles.noMatch}>No match</p>
        )}
      </div>

      {status}

      <button type="button" className={styles.create} onClick={onCreate}>
        <PiPlusBold aria-hidden="true" />
        {createLabel}
      </button>
    </div>
  );
};
