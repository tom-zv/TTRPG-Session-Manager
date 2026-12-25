import { audioFiles, audioMacros } from "src/pages/SoundManager/services/audioDrag.js";
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { MdClose, MdEdit } from "react-icons/md";
import { PiStopFill } from "react-icons/pi";
import { Button } from "src/components/Button/Button.js";
import { DROP_ZONES } from "src/components/DropTargetContext/dropZones.js";
import { useContextMenu } from "src/pages/Compendium/components/ActionMenu/useContextMenu.js";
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
import { useDeleteFilesDialog } from "../CollectionItemsDisplay/hooks/useDeleteFilesDialog.js";
import { useItemDragDrop } from "../CollectionItemsDisplay/hooks/useItemDragDrop.js";
import { AddSoundsButton } from "../SoundPicker/AddSoundsButton.js";
import { useAddSounds, type AddSounds } from "../SoundPicker/useAddSounds.js";
import { CollectionActions } from "./CollectionActions.js";
import { CollectionIndex, collectionTabId } from "./CollectionIndex.js";
import { dropPosition, isSameItem, newMembers, useItemSelection } from "./deckItems.js";
import { DeckHeader } from "./DeckHeader.js";
import { EmptyCollection, LoadError, NoCollections, PadSkeletons } from "./DeckStates.js";
import { PAD_GAP } from "./padLayout.js";
import { SoundPad } from "./SoundPad.js";
import { useAppendToCollection } from "./useAppendToCollection.js";
import { useCollectionDialogs } from "./useCollectionDialogs.js";
import { useDeckCollections, useDeckSelection } from "./useDeckCollections.js";
import { usePadLayout } from "./usePadLayout.js";
import styles from "./Deck.module.css";

/** Files and macros can be dropped into a soundboard collection. */
const SFX_DROP_TYPES = [audioFiles, audioMacros];

/** The soundboard: a list of sfx collections beside the pads of the selected one. */
export const SoundboardDeck: React.FC = () => {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const { collections, isLoading, error, refetch } = useDeckCollections("sfx");
  const [selectedId, select] = useDeckSelection("sfx", collections);
  const selected = collections.find((collection) => collection.id === selectedId);
  const { volume, setVolume, playingSoundIds, playingMacroIds, stopAll } = useSfxAudio();
  // Counted across boards: a long sound keeps playing after its board is left.
  const playingCount = playingSoundIds.length + playingMacroIds.length;
  const { mutate: append } = useAppendToCollection("sfx");
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const { createCollection } = useCollectionMutations(-1, "sfx");
  const openCreate = () => setIsCreateOpen(true);
  const addSounds = useAddSounds("sfx", selected);
  const { edit, askToDelete, dialogs } = useCollectionDialogs("sfx");
  const boardMenu = useContextMenu<AudioCollection>((board) => ({
    label: `Actions for ${board.name}`,
    items: [
      { label: "Edit", icon: <MdEdit />, onSelect: () => edit(board) },
      { label: "Delete collection", icon: <MdClose />, danger: true, ruleBefore: true, onSelect: () => askToDelete(board) },
    ],
  }));

  return (
    <section className={styles.deck} data-type="sfx" aria-labelledby={titleId}>
      <DeckHeader
        title="Soundboard"
        titleId={titleId}
        live={playingCount > 0 && (
          <Button size="sm" icon={<PiStopFill aria-hidden="true" className={styles.stopIcon} />} onClick={(event) => {
              // This button goes away; a keyboard press hands its focus to the slider beside it.
              if (event.detail === 0) {
                event.currentTarget.closest("header")?.querySelector<HTMLInputElement>('input[type="range"]')?.focus();
              }
              stopAll();
            }}
          >
            {`Stop ${playingCount} ${playingCount === 1 ? "sound" : "sounds"}`}
          </Button>
        )}
        volume={volume}
        onVolumeChange={setVolume}
      />

      <div className={styles.body}>
        <CollectionIndex
          idPrefix={idPrefix}
          label="Soundboard collections"
          collections={collections}
          selectedId={selected?.id ?? null}
          onSelect={select}
          renderMeta={renderSoundCount}
          acceptedDropTypes={SFX_DROP_TYPES}
          onDropItems={(collection, items) => append({ collectionId: collection.id, items })}
          onContextMenu={boardMenu.open}
          createLabel="New board"
          onCreate={openCreate}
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
      </div>

      {addSounds.picker}
      {boardMenu.menu}
      {dialogs}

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
 * The pads of one sfx collection; remounted per collection (keyed) so switching boards eases the new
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
  const { askToDelete, deleteDialogs } = useDeleteFilesDialog(clearSelection);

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

  const areaRef = useRef<HTMLDivElement>(null);
  const layout = usePadLayout(areaRef, items.length);
  const gridRef = useRef<HTMLDivElement>(null);
  const { dropAreaProps } = useItemDragDrop({
    items,
    selectedItemIds: [],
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
      <div className={styles.titleRow}>
        <h3 className={styles.title}>{detail.name}</h3>
        <CollectionActions type="sfx" collection={collection} />
        <p className={styles.description}>{detail.description}</p>
        {items.length > 0 && <AddSoundsButton addSounds={addSounds} />}
      </div>

      <div ref={areaRef} className={styles.bank}>
        <div className={styles.bodyContent}>
          {isLoading ? (
            <PadSkeletons count={Math.min(Math.max(collection.items?.length ?? 0, 4), 16)} />
          ) : error ? (
            <LoadError what="this collection" onRetry={() => void refetch()} />
          ) : items.length === 0 ? (
            <EmptyCollection
              body="Pick files and macros, or drag them here from the Library."
              addSounds={addSounds}
            />
          ) : (
            <div
              ref={gridRef}
              className={styles.pads}
              style={{
                "--pad-width": `${layout.width}px`,
                "--pad-height": `${layout.height}px`,
                gap: PAD_GAP,
                inlineSize: layout.columns * (layout.width + PAD_GAP) - PAD_GAP,
              } as React.CSSProperties}
            >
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
                  onDeleteFiles={askToDelete}
                  syncedAt={dataUpdatedAt}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {editingItem && (
        <AudioItemEditDialog
          isOpen
          onClose={() => setEditing(null)}
          item={editingItem}
          parentCollectionId={detail.id}
          parentCollectionType="sfx"
        />
      )}

      {deleteDialogs}
    </div>
  );
};
