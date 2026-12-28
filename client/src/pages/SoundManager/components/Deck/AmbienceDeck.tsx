import { audioFiles } from "src/pages/SoundManager/services/audioDrag.js";
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { MdClose, MdEdit } from "react-icons/md";
import { PiPlayFill, PiSpeakerHighFill, PiStopFill } from "react-icons/pi";
import { Badge } from "src/components/Badge/Badge.js";
import { DROP_ZONES } from "src/components/DropTargetContext/dropZones.js";
import { useContextMenu } from "src/pages/Compendium/components/ActionMenu/useContextMenu.js";
import { calculateStackDropIndex } from "src/utils/gridDropUtils.js";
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
import { useDeleteFilesDialog } from "../CollectionItemsDisplay/hooks/useDeleteFilesDialog.js";
import { useItemDragDrop } from "../CollectionItemsDisplay/hooks/useItemDragDrop.js";
import { Equalizer } from "../Equalizer/Equalizer.js";
import { PlayPauseButton } from "../PlayPauseButton/PlayPauseButton.js";
import { RangeSlider } from "../RangeSlider/RangeSlider.js";
import { AddSoundsButton } from "../SoundPicker/AddSoundsButton.js";
import { useAddSounds, type AddSounds } from "../SoundPicker/useAddSounds.js";
import { CollectionActions } from "./CollectionActions.js";
import { CollectionIndex, collectionTabId } from "./CollectionIndex.js";
import { dropPosition, isSameItem, newMembers, useItemSelection } from "./deckItems.js";
import { EmptyCollection, LoadError, LayerSkeletons, NoCollections, SceneSkeleton } from "./DeckStates.js";
import { AmbienceLayer } from "./AmbienceLayer.js";
import { RunningScene } from "./RunningScene.js";
import { SceneArt } from "./SceneArt.js";
import { useAppendToCollection } from "./useAppendToCollection.js";
import { useCollectionDialogs } from "./useCollectionDialogs.js";
import type { DeckCollections } from "./useDeckCollections.js";
import styles from "./Deck.module.css";
import ambienceStyles from "./Ambience.module.css";

/** Only files can be layers of an ambience scene. */
const AMBIENCE_DROP_TYPES = [audioFiles];

/** The expanded ambience panel: a list of scenes beside the selected scene, its picture, play control and layers. */
export const AmbienceDeck: React.FC<DeckCollections> = ({
  collections,
  isLoading,
  error,
  refetch,
  selected,
  onSelect,
  revealRequest,
}) => {
  const idPrefix = useId();
  const { playingCollectionId, playingFileIds } = useAmbienceAudio();
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const { createCollection } = useCollectionMutations(-1, "ambience");
  const openCreate = () => setIsCreateOpen(true);
  const addSounds = useAddSounds("ambience", selected);

  const { mutate: append } = useAppendToCollection("ambience");
  const { toggleAudioItem } = useAudioItemControls();
  const { edit, askToDelete, dialogs } = useCollectionDialogs("ambience");
  const sceneMenu = useContextMenu<AudioCollection>((scene) => ({
    label: `Actions for ${scene.name}`,
    items: [
      scene.id === playingCollectionId
        ? { label: "Stop", icon: <PiStopFill />, onSelect: () => toggleAudioItem(scene) }
        : { label: "Play", icon: <PiPlayFill />, onSelect: () => toggleAudioItem(scene) },
      { label: "Edit", icon: <MdEdit />, onSelect: () => edit(scene) },
      { label: "Delete collection", icon: <MdClose />, danger: true, ruleBefore: true, onSelect: () => askToDelete(scene) },
    ],
  }));

  return (
    <>
      <div className={styles.body}>
        <CollectionIndex
          idPrefix={idPrefix}
          label="Ambience collections"
          collections={collections}
          selectedId={selected?.id ?? null}
          revealRequest={revealRequest}
          onSelect={onSelect}
          findLabel="Find a scene"
          renderLead={(scene) => <SceneArt scene={scene} />}
          renderMeta={(scene) =>
            scene.id === playingCollectionId && (
              <>
                <Equalizer paused={playingFileIds.length === 0} />
                <span className="visually-hidden">, on</span>
              </>
            )
          }
          playingId={playingCollectionId}
          acceptedDropTypes={AMBIENCE_DROP_TYPES}
          onDropItems={(collection, items) => append({ collectionId: collection.id, items })}
          onContextMenu={sceneMenu.open}
          status={
            <RunningScene
              collections={collections}
              selectedId={selected?.id}
              onSelect={onSelect}
              className={ambienceStyles.running}
            />
          }
          createLabel="New scene"
          onCreate={openCreate}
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
                <SceneSkeleton />
              ) : error ? (
                <LoadError what="ambience" onRetry={refetch} />
              ) : (
                <NoCollections noun="ambience" onCreate={openCreate} />
              )}
            </div>
          </div>
        )}
      </div>

      {addSounds.picker}
      {sceneMenu.menu}
      {dialogs}

      {createCollection && (
        <CreateCollectionDialog
          isOpen={isCreateOpen}
          onClose={() => setIsCreateOpen(false)}
          collectionType="ambience"
          createCollection={createCollection}
        />
      )}
    </>
  );
};

/** "Starts with 2 of 3 layers", "Playing 2 of 3 layers", "On, but every layer is off". */
const sceneStatus = (state: AudioItemPlayState, playingCount: number, activeCount: number, layerCount: number) => {
  const layers = `${layerCount} ${layerCount === 1 ? "layer" : "layers"}`;
  if (state === "playing") return `Playing ${playingCount} of ${layers}`;
  if (state === "active") return activeCount > 0 ? "Starting" : "On, but every layer is off";
  if (layerCount === 0) return "No layers yet";
  return activeCount > 0 ? `Starts with ${activeCount} of ${layers}` : "Off, no layer is switched on";
};

type AmbienceBodyProps = {
  collection: AudioCollection;
  tabId: string;
  addSounds: AddSounds;
};

/**
 * One scene over its picture, which is dim until the scene runs: play/stop, status and the layer
 * rows. Remounted per scene (keyed). It is the drop target of the ambience zone: a file dropped
 * between rows is inserted at that index.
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
  const { askToDelete, deleteDialogs } = useDeleteFilesDialog(clearSelection);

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
    isDropTarget: true,
    dropZoneId: DROP_ZONES.SOUND_MANAGER_AMBIENCE,
    acceptedDropTypes: AMBIENCE_DROP_TYPES,
    containerRef: gridRef,
    addItems,
    calculateDropTarget: calculateStackDropIndex,
  });
  const { className: dropClassName, ...dropProps } = dropAreaProps as React.HTMLAttributes<HTMLDivElement>;

  const state = getAudioItemPlayState(detail);
  const isRunning = state !== "off";
  const activeCount = files.filter((file) => getAudioItemPlayState(file, detail) !== "off").length;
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
      <SceneArt scene={detail} className={ambienceStyles.backdrop} />

      <div className={ambienceStyles.scene} data-running={isRunning || undefined}>
        <div className={ambienceStyles.info}>
          <div className={ambienceStyles.titleRow}>
            <h3 className={ambienceStyles.name}>{detail.name}</h3>
            <CollectionActions type="ambience" collection={collection} />
          </div>
          {detail.description && <p className={ambienceStyles.description}>{detail.description}</p>}
          <div className={ambienceStyles.transport}>
            <PlayPauseButton
              isPlaying={isRunning}
              onClick={() => toggleAudioItem(detail)}
              size="lg"
              appearance="solid"
              stops
              subject={detail.name}
              className={ambienceStyles.play}
            />
            <p className={ambienceStyles.status} aria-live="polite">
              {sceneStatus(state, playingFileIds.length, activeCount, files.length)}
            </p>
            {isCustomMix && (
              <Badge appearance="outline" title="A Notes cue chose which layers play">
                Custom mix
              </Badge>
            )}
          </div>
        </div>

        <div className={ambienceStyles.mixer}>
          {isLoading ? (
            <LayerSkeletons count={Math.min(Math.max(collection.items?.length ?? 0, 3), 8)} />
          ) : error ? (
            <LoadError what="this scene" onRetry={() => void refetch()} />
          ) : files.length === 0 ? (
            <EmptyCollection
              body="Pick ambience files, or drag them here from the Library."
              addSounds={addSounds}
            />
          ) : (
            <>
              <div className={ambienceStyles.mixerHead}>
                <h4 className={ambienceStyles.mixerTitle}>Layers</h4>
                <AddSoundsButton addSounds={addSounds} className={ambienceStyles.add} />
              </div>
              <div ref={gridRef} className={ambienceStyles.layers}>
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
                    onDeleteFiles={askToDelete}
                    syncedAt={dataUpdatedAt}
                  />
                ))}
              </div>
            </>
          )}
          <MasterFader />
        </div>
      </div>

      {editingItem && (
        <AudioItemEditDialog
          isOpen
          onClose={() => setEditing(null)}
          item={editingItem}
          parentCollectionId={detail.id}
          parentCollectionType="ambience"
        />
      )}

      {deleteDialogs}
    </div>
  );
};

/** The volume of all ambience, whichever scene runs: the last fader under the scene's own layers. */
const MasterFader: React.FC = () => {
  const { volume, setMasterVolume } = useAmbienceAudio();
  return (
    <div className={ambienceStyles.master} title="Volume of every scene">
      <span className={ambienceStyles.masterName} aria-hidden="true">
        <PiSpeakerHighFill />
        Master
      </span>
      <RangeSlider
        thumb="always"
        className={ambienceStyles.layerVolume}
        value={volume}
        onChange={(event) => setMasterVolume(event.currentTarget.valueAsNumber)}
        aria-label="Ambience master volume"
      />
      <span className={ambienceStyles.level} aria-hidden="true">{Math.round(volume * 100)}%</span>
    </div>
  );
};
