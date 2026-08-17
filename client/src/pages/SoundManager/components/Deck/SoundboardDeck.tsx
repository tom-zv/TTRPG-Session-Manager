import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { DROP_ZONES } from "src/components/DropTargetContext/dropZones.js";
import { calculateGridDropIndex } from "src/utils/gridDropUtils.js";
import { useCollectionQuery } from "../../api/collections/useCollectionQueries.js";
import {
  useAudioItemControls,
  useAudioItemState,
  useSfxAudio,
} from "../../services/AudioService/AudioContext.js";
import type { AudioCollection, AudioItem } from "../../types/AudioItem.js";
import AudioItemEditDialog from "../AudioItemEditDialog/AudioItemEditDialog.js";
import CreateCollectionDialog from "../CreateCollectionDialog/CreateCollectionDialog.js";
import { useCollectionMutations } from "../CollectionItemsDisplay/hooks/useCollectionActions.js";
import { useItemDragDrop } from "../CollectionItemsDisplay/hooks/useItemDragDrop.js";
import { AddSoundsButton } from "../SoundPicker/AddSoundsButton.js";
import { useAddSounds, type AddSounds } from "../SoundPicker/useAddSounds.js";
import { collectionTabId } from "./CollectionTabs.js";
import { dropPosition, isSameItem, newMembers, useItemSelection } from "./deckItems.js";
import { DeckHeader } from "./DeckHeader.js";
import { EmptyCollection, LoadError, NoCollections, PadSkeletons } from "./DeckStates.js";
import { SoundPad } from "./SoundPad.js";
import { useDeckCollections, useDeckSelection } from "./useDeckCollections.js";
import styles from "./Deck.module.css";

/** Files and macros can be dropped into a soundboard collection. */
const SFX_DROP_TYPES: string[] = ["file", "macro"];

/** The soundboard: tabs of sfx collections over a grid of pads for the selected one. */
export const SoundboardDeck: React.FC = () => {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const { collections, isLoading, error, refetch } = useDeckCollections("sfx");
  const [selectedId, select] = useDeckSelection("sfx", collections);
  const selected = collections.find((collection) => collection.id === selectedId);
  const { volume, setVolume } = useSfxAudio();
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const { createCollection } = useCollectionMutations(-1, "sfx");
  const openCreate = () => setIsCreateOpen(true);
  const addSounds = useAddSounds("sfx", selected);

  return (
    <section className={styles.deck} data-type="sfx" aria-labelledby={titleId}>
      <DeckHeader
        type="sfx"
        title="Soundboard"
        titleId={titleId}
        idPrefix={idPrefix}
        collections={collections}
        selected={selected}
        onSelect={select}
        renderTabMeta={renderSoundCount}
        acceptedDropTypes={SFX_DROP_TYPES}
        onCreate={openCreate}
        volume={volume}
        onVolumeChange={setVolume}
      />

      {selected ? (
        <SoundboardBody
          key={selected.id}
          collection={selected}
          tabId={collectionTabId(idPrefix, selected.id)}
          addSounds={addSounds}
        />
      ) : (
        <div className={styles.bodyFrame}>
          <div className={styles.bodyScroll}>
            {isLoading ? (
              <PadSkeletons />
            ) : error ? (
              <LoadError what="the soundboard" onRetry={() => void refetch()} />
            ) : (
              <NoCollections noun="soundboard" onCreate={openCreate} />
            )}
          </div>
        </div>
      )}

      {addSounds.picker}

      {createCollection && (
        <CreateCollectionDialog
          isOpen={isCreateOpen}
          onClose={() => setIsCreateOpen(false)}
          collectionType="sfx"
          createCollection={createCollection}
        />
      )}
    </section>
  );
};

const renderSoundCount = (collection: AudioCollection) => {
  const count = collection.items?.length ?? collection.itemCount ?? 0;
  return (
    <span className={styles.tabCount}>
      <span aria-hidden="true">{count}</span>
      <span className="visually-hidden">{`${count} ${count === 1 ? "sound" : "sounds"}`}</span>
    </span>
  );
};

type SoundboardBodyProps = {
  collection: AudioCollection;
  /** The selected tab, which names this tab panel. */
  tabId: string;
  addSounds: AddSounds;
};

/**
 * The pads of one sfx collection; remounted per collection (keyed) so switching tabs eases the new
 * content in and resets the selection. It is the drop target of the deck's zone: a file or macro
 * dropped between pads is inserted at that index.
 */
const SoundboardBody: React.FC<SoundboardBodyProps> = ({ collection, tabId, addSounds }) => {
  const { data, isLoading, error, refetch, dataUpdatedAt } = useCollectionQuery("sfx", collection.id);
  const detail = data ?? collection;
  const items = useMemo(() => data?.items ?? [], [data]);
  const { toggleAudioItem } = useAudioItemControls();
  const { getAudioItemPlayState } = useAudioItemState();
  const { selectedItems, isSelected, selectWithModifiers, clearSelection } = useItemSelection(items);
  const [editing, setEditing] = useState<AudioItem | null>(null);

  // This component re-renders on every drop-zone update (it uses the drop target context), and
  // the mutation wrappers are new on each render. Stable callbacks keep the zone's handler from
  // being re-registered, which would update the context again.
  const mutations = useCollectionMutations(collection.id, "sfx", { onRemoveSuccess: clearSelection });
  const latestMutations = useRef(mutations);
  const latestItems = useRef<AudioItem[] | undefined>(data?.items);
  useEffect(() => {
    latestMutations.current = mutations;
    latestItems.current = data?.items;
  });
  // The drop index is visual and 0-based; an empty grid has none, which means "append".
  const addItems = useCallback((dropped: AudioItem[], index?: number) => {
    const members = latestItems.current;
    if (!members) return latestMutations.current.addItemsMutation(dropped);
    const added = newMembers(dropped, members);
    if (added.length > 0) latestMutations.current.addItemsMutation(added, dropPosition(members, index));
  }, []);
  const removeItems = useCallback(
    (removed: AudioItem[]) => latestMutations.current.removeItemsMutation(removed),
    []
  );

  const gridRef = useRef<HTMLDivElement>(null);
  const { dropAreaProps } = useItemDragDrop({
    items,
    selectedItemIds: [],
    contentType: "file",
    isDropTarget: true,
    dropZoneId: DROP_ZONES.SOUND_MANAGER_SFX,
    acceptedDropTypes: SFX_DROP_TYPES,
    containerRef: gridRef,
    addItems,
    calculateDropTarget: calculateGridDropIndex,
  });
  const { className: dropClassName, ...dropProps } = dropAreaProps as React.HTMLAttributes<HTMLDivElement>;

  const handleActivate = (event: React.MouseEvent<HTMLButtonElement>, item: AudioItem) => {
    if (selectWithModifiers(event, item)) return;
    if (selectedItems.length > 0) clearSelection();
    toggleAudioItem(item, detail);
  };

  // The edited item as it is now in the collection (it closes if the item is removed).
  const editingItem = editing ? items.find((item) => isSameItem(item, editing)) : undefined;

  return (
    <div
      role="tabpanel"
      aria-labelledby={tabId}
      className={[styles.bodyFrame, dropClassName].filter(Boolean).join(" ")}
      {...dropProps}
    >
      <div className={styles.bodyScroll}>
        <div className={styles.bodyContent}>
          {isLoading ? (
            <PadSkeletons count={Math.min(Math.max(collection.items?.length ?? 0, 4), 12)} />
          ) : error ? (
            <LoadError what="this collection" onRetry={() => void refetch()} />
          ) : items.length === 0 ? (
            <EmptyCollection
                body="Pick files and macros, or drag them here from the Library."
                addSounds={addSounds}
              />
          ) : (
            <div ref={gridRef} className={styles.padGrid}>
              {items.map((item) => (
                <SoundPad
                  key={`${item.type}-${item.id}`}
                  item={item}
                  collection={detail}
                  isSelected={isSelected(item)}
                  isPlaying={getAudioItemPlayState(item, detail) === "playing"}
                  selectedItems={selectedItems}
                  onActivate={handleActivate}
                  onEdit={setEditing}
                  removeItems={removeItems}
                  syncedAt={dataUpdatedAt}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {items.length > 0 && <AddSoundsButton addSounds={addSounds} className={styles.addCorner} />}

      {editingItem && (
        <AudioItemEditDialog
          isOpen
          onClose={() => setEditing(null)}
          item={editingItem}
          parentCollectionId={detail.id}
          parentCollectionType="sfx"
        />
      )}
    </div>
  );
};
