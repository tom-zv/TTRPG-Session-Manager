import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { PiCaretDownBold } from "react-icons/pi";
import { Badge } from "src/components/Badge/Badge.js";
import { DROP_ZONES } from "src/components/DropTargetContext/dropZones.js";
import { calculateGridDropIndex } from "src/utils/gridDropUtils.js";
import { useCollectionQuery } from "../../api/collections/useCollectionQueries.js";
import {
  useAmbienceAudio,
  useAudioItemControls,
  useAudioItemState,
  type AudioItemPlayState,
} from "../../services/AudioService/AudioContext.js";
import { isAudioFile, type AudioCollection, type AudioItem } from "../../types/AudioItem.js";
import AudioItemEditDialog from "../AudioItemEditDialog/AudioItemEditDialog.js";
import CreateCollectionDialog from "../CreateCollectionDialog/CreateCollectionDialog.js";
import { useCollectionMutations } from "../CollectionItemsDisplay/hooks/useCollectionActions.js";
import { useItemDragDrop } from "../CollectionItemsDisplay/hooks/useItemDragDrop.js";
import { Equalizer } from "../Equalizer/Equalizer.js";
import { PlayPauseButton } from "../PlayPauseButton/PlayPauseButton.js";
import { AddSoundsButton } from "../SoundPicker/AddSoundsButton.js";
import { useAddSounds, type AddSounds } from "../SoundPicker/useAddSounds.js";
import { collectionTabId } from "./CollectionTabs.js";
import { dropPosition, isSameItem, newMembers, useItemSelection } from "./deckItems.js";
import { DeckHeader } from "./DeckHeader.js";
import { EmptyCollection, LoadError, NoCollections, SceneSkeleton } from "./DeckStates.js";
import { AmbienceLayer } from "./AmbienceLayer.js";
import type { AmbienceScenes } from "./useDeckCollections.js";
import styles from "./Deck.module.css";
import ambienceStyles from "./Ambience.module.css";

/** Only files can be layers of an ambience scene. */
export const AMBIENCE_DROP_TYPES: string[] = ["file"];

type AmbienceDeckProps = AmbienceScenes & {
  onCollapse: () => void;
};

/** The ambience deck: tabs of scenes over the selected scene's play control and layer mixer. */
export const AmbienceDeck: React.FC<AmbienceDeckProps> = ({
  collections,
  isLoading,
  error,
  refetch,
  selected,
  onSelect,
  onCollapse,
}) => {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const { volume, setMasterVolume, playingCollectionId, playingFileIds } = useAmbienceAudio();
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const { createCollection } = useCollectionMutations(-1, "ambience");
  const openCreate = () => setIsCreateOpen(true);
  const addSounds = useAddSounds("ambience", selected);

  const renderRunningMark = (collection: AudioCollection) =>
    collection.id === playingCollectionId && (
      <span className={ambienceStyles.tabMark}>
        <Equalizer paused={playingFileIds.length === 0} />
        <span className="visually-hidden">, on</span>
      </span>
    );

  return (
    <section className={styles.deck} data-type="ambience" aria-labelledby={titleId}>
      <DeckHeader
        type="ambience"
        title="Ambience"
        titleId={titleId}
        idPrefix={idPrefix}
        collections={collections}
        selected={selected}
        onSelect={onSelect}
        renderTabMeta={renderRunningMark}
        acceptedDropTypes={AMBIENCE_DROP_TYPES}
        onCreate={openCreate}
        volume={volume}
        onVolumeChange={setMasterVolume}
        trailing={
          <button
            type="button"
            className={styles.iconButton}
            aria-label="Collapse ambience"
            aria-expanded="true"
            aria-keyshortcuts="a"
            title="Collapse ambience (a)"
            onClick={onCollapse}
          >
            <PiCaretDownBold aria-hidden="true" />
          </button>
        }
      />

      {selected ? (
        <AmbienceBody
          key={selected.id}
          collection={selected}
          tabId={collectionTabId(idPrefix, selected.id)}
          addSounds={addSounds}
        />
      ) : (
        <div className={styles.bodyFrame}>
          <div className={styles.bodyScroll}>
            {isLoading ? (
              <SceneSkeleton gridClassName={ambienceStyles.layerGrid} />
            ) : error ? (
              <LoadError what="ambience" onRetry={refetch} />
            ) : (
              <NoCollections noun="ambience" onCreate={openCreate} />
            )}
          </div>
        </div>
      )}

      {addSounds.picker}

      {createCollection && (
        <CreateCollectionDialog
          isOpen={isCreateOpen}
          onClose={() => setIsCreateOpen(false)}
          collectionType="ambience"
          createCollection={createCollection}
        />
      )}
    </section>
  );
};

/** "Off", "Playing · 2 of 3 layers", "On · no active layers". */
export const sceneStatus = (state: AudioItemPlayState, playingCount: number, layerCount: number) => {
  switch (state) {
    case "playing":
      return `Playing · ${playingCount} of ${layerCount} ${layerCount === 1 ? "layer" : "layers"}`;
    case "active":
      return "On · no active layers";
    default:
      return "Off";
  }
};

type AmbienceBodyProps = {
  collection: AudioCollection;
  tabId: string;
  addSounds: AddSounds;
};

/**
 * One scene: play/stop, status and the layer tiles. Remounted per scene (keyed). It is the drop
 * target of the ambience zone: a file dropped between tiles is inserted at that index.
 */
const AmbienceBody: React.FC<AmbienceBodyProps> = ({ collection, tabId, addSounds }) => {
  const { data, isLoading, error, refetch, dataUpdatedAt } = useCollectionQuery("ambience", collection.id);
  const detail = data ?? collection;
  const items = useMemo(() => data?.items ?? [], [data]);
  const files = useMemo(() => items.filter(isAudioFile), [items]);
  const { playingCollectionId, playingFileIds, mixFileIds } = useAmbienceAudio();
  const { toggleAudioItem } = useAudioItemControls();
  const { getAudioItemPlayState } = useAudioItemState();
  const [editing, setEditing] = useState<AudioItem | null>(null);
  const { selectedItems, isSelected, selectWithModifiers, clearSelection } = useItemSelection(files);

  // Stable callbacks: see SoundboardBody (the drop-zone context re-renders this component).
  const mutations = useCollectionMutations(collection.id, "ambience", { onRemoveSuccess: clearSelection });
  const latestMutations = useRef(mutations);
  const latestItems = useRef<AudioItem[] | undefined>(data?.items);
  useEffect(() => {
    latestMutations.current = mutations;
    latestItems.current = data?.items;
  });
  // See SoundboardBody: the visual index goes through the members' positions.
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
    dropZoneId: DROP_ZONES.SOUND_MANAGER_AMBIENCE,
    acceptedDropTypes: AMBIENCE_DROP_TYPES,
    containerRef: gridRef,
    addItems,
    calculateDropTarget: calculateGridDropIndex,
  });
  const { className: dropClassName, ...dropProps } = dropAreaProps as React.HTMLAttributes<HTMLDivElement>;

  const state = getAudioItemPlayState(detail);
  const isRunning = state !== "off";
  const isCustomMix = playingCollectionId === detail.id && mixFileIds !== null;
  const editingItem = editing ? items.find((item) => isSameItem(item, editing)) : undefined;

  const handleSelect = (event: React.MouseEvent, file: AudioItem) => {
    if (selectWithModifiers(event, file)) return true;
    if (selectedItems.length > 0) clearSelection();
    return false;
  };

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
            <SceneSkeleton gridClassName={ambienceStyles.layerGrid} />
          ) : error ? (
            <LoadError what="this scene" onRetry={() => void refetch()} />
          ) : (
            <>
              <div className={ambienceStyles.sceneRow}>
                <PlayPauseButton
                  isPlaying={isRunning}
                  onClick={() => toggleAudioItem(detail)}
                  size="lg"
                  appearance="solid"
                  subject={detail.name}
                  className={ambienceStyles.scenePlay}
                />
                <div className={ambienceStyles.sceneText}>
                  <div className={ambienceStyles.sceneTitleRow}>
                    <h3 className={ambienceStyles.sceneName}>{detail.name}</h3>
                    {isCustomMix && (
                      <Badge appearance="outline" title="A Notes cue chose which layers play">
                        Custom mix
                      </Badge>
                    )}
                  </div>
                  <p className={ambienceStyles.sceneStatus} data-state={state} aria-live="polite">
                    {sceneStatus(state, playingFileIds.length, files.length)}
                  </p>
                </div>
              </div>
              {detail.description && <p className={ambienceStyles.description}>{detail.description}</p>}

              {files.length === 0 ? (
                <EmptyCollection
                body="Pick ambience files, or drag them here from the Library."
                addSounds={addSounds}
              />
              ) : (
                <div ref={gridRef} className={ambienceStyles.layerGrid}>
                  {files.map((file) => (
                    <AmbienceLayer
                      key={file.id}
                      file={file}
                      collection={detail}
                      playState={getAudioItemPlayState(file, detail)}
                      isSelected={isSelected(file)}
                      selectedItems={selectedItems}
                      onSelect={handleSelect}
                      onEdit={setEditing}
                      removeItems={removeItems}
                      syncedAt={dataUpdatedAt}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {files.length > 0 && <AddSoundsButton addSounds={addSounds} className={styles.addCorner} />}

      {editingItem && (
        <AudioItemEditDialog
          isOpen
          onClose={() => setEditing(null)}
          item={editingItem}
          parentCollectionId={detail.id}
          parentCollectionType="ambience"
        />
      )}
    </div>
  );
};
