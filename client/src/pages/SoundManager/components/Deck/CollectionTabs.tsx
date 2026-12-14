import { droppedItems, type AudioDrag } from "../../services/audioDrag.js";
import { acceptsDrag, type DragType } from "src/utils/dragPayload.js";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { PiPlusBold } from "react-icons/pi";
import { allowDrop, takeDrop } from "src/utils/dragDropUtils.js";
import type { AudioCollection, AudioItem } from "../../types/AudioItem.js";
import deckStyles from "./Deck.module.css";
import styles from "./CollectionTabs.module.css";

/** How long a drag must rest on a tab before the tab opens, so the drop can land in its body. */
const SPRING_LOAD_MS = 500;
/** Keep a tab clear of the edge fades when scrolling it into view. */
const SCROLL_MARGIN_PX = 24;

export const collectionTabId = (idPrefix: string, collectionId: number) => `${idPrefix}-tab-${collectionId}`;

type CollectionTabsProps = {
  /** Prefix of the tab ids; the deck body names its tabpanel after the selected tab. */
  idPrefix: string;
  /** Accessible name of the tablist, e.g. "Soundboard collections". */
  label: string;
  collections: readonly AudioCollection[];
  selectedId: number | null;
  onSelect: (collectionId: number) => void;
  /** Extra content after a tab's name: an item count or a playing indicator. */
  renderMeta?: (collection: AudioCollection) => React.ReactNode;
  /** Drag payload types (`file`, `macro`) a drop on a tab adds to that collection. */
  acceptedDropTypes: readonly DragType<AudioDrag>[];
  onDropItems: (collection: AudioCollection, items: AudioItem[]) => void;
  /** Accessible name of the "+" button, e.g. "New soundboard collection". */
  createLabel: string;
  onCreate: () => void;
};

/**
 * One row of pill tabs, one per collection, with a "+" to create one. Selection follows focus
 * (Left/Right/Home/End). The row scrolls sideways when it overflows (wheel too), fades the edge
 * that has more tabs, and keeps the selected tab in view. A drag resting on a tab selects it after
 * SPRING_LOAD_MS; a drop on a tab appends to that collection.
 */
export const CollectionTabs: React.FC<CollectionTabsProps> = ({
  idPrefix,
  label,
  collections,
  selectedId,
  onSelect,
  renderMeta,
  acceptedDropTypes,
  onDropItems,
  createLabel,
  onCreate,
}) => {
  const stripRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<number, HTMLButtonElement>());
  const springTimer = useRef<number | undefined>(undefined);
  const [dragOverId, setDragOverId] = useState<number | null>(null);

  // Scroll only the strip (not the page) so the selected tab is fully visible.
  useEffect(() => {
    const strip = stripRef.current;
    const tab = selectedId === null ? undefined : tabRefs.current.get(selectedId);
    if (!strip || !tab) return;
    const start = tab.offsetLeft - SCROLL_MARGIN_PX;
    const end = tab.offsetLeft + tab.offsetWidth + SCROLL_MARGIN_PX;
    if (start < strip.scrollLeft) strip.scrollLeft = start;
    else if (end > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = end - strip.clientWidth;
  }, [selectedId, collections.length]);

  const selectAndFocus = (index: number) => {
    const collection = collections[(index + collections.length) % collections.length];
    if (!collection) return;
    onSelect(collection.id);
    tabRefs.current.get(collection.id)?.focus();
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    const current = collections.findIndex((collection) => collection.id === selectedId);
    switch (event.key) {
      case "ArrowRight":
        selectAndFocus(current + 1);
        break;
      case "ArrowLeft":
        selectAndFocus(current - 1);
        break;
      case "Home":
        selectAndFocus(0);
        break;
      case "End":
        selectAndFocus(collections.length - 1);
        break;
      default:
        return;
    }
    event.preventDefault();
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
    // Moving onto the tab's own label is not leaving it.
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    cancelSpring();
  };

  const handleDrop = (event: React.DragEvent, collection: AudioCollection) => {
    const payload = takeDrop(event, acceptedDropTypes);
    if (payload?.items.length) onDropItems(collection, droppedItems(payload));
  };

  return (
    <div
      ref={stripRef}
      className={`${deckStyles.fadeStrip} ${styles.strip}`}
      onWheel={(event) => {
        // A vertical wheel scrolls the row sideways; the row itself never scrolls vertically.
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY;
      }}
    >
      {collections.length > 0 && (
        <div role="tablist" aria-label={label} className={styles.tablist} onKeyDown={handleKeyDown}>
          {collections.map((collection) => {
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
                tabIndex={isSelected ? 0 : -1}
                className={styles.tab}
                data-drag-over={dragOverId === collection.id || undefined}
                onClick={() => onSelect(collection.id)}
                onDragEnter={(event) => handleDragEnter(event, collection)}
                onDragOver={event => allowDrop(event, acceptedDropTypes)}
                onDragLeave={handleDragLeave}
                onDrop={(event) => handleDrop(event, collection)}
              >
                <span className={styles.tabLabel} data-label={collection.name}>
                  <span>{collection.name}</span>
                </span>
                {renderMeta?.(collection)}
              </button>
            );
          })}
        </div>
      )}
      <button type="button" className={styles.addTab} aria-label={createLabel} onClick={onCreate}>
        <PiPlusBold aria-hidden="true" />
      </button>
    </div>
  );
};
