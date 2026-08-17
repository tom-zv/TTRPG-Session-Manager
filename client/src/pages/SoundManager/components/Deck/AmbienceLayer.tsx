import React, { useId } from "react";
import {
  useAmbienceAudio,
  useAudioItemControls,
  type AudioItemPlayState,
} from "../../services/AudioService/AudioContext.js";
import type { AudioCollection, AudioFile, AudioItem } from "../../types/AudioItem.js";
import ItemActions from "../CollectionItemsDisplay/components/ItemActions.js";
import { Equalizer } from "../Equalizer/Equalizer.js";
import { RangeSlider } from "../RangeSlider/RangeSlider.js";
import { useVolumeDraft } from "./useVolumeDraft.js";
import styles from "./Ambience.module.css";

type AmbienceLayerProps = {
  file: AudioFile;
  collection: AudioCollection;
  /** `active` or `playing` when the layer is on (its saved flag, or the running custom mix). */
  playState: AudioItemPlayState;
  isSelected: boolean;
  /** The selection, so Remove on a selected layer removes all of it. */
  selectedItems: AudioItem[];
  /** Ctrl/Cmd or Shift click on the tile: select instead of toggling. Returns whether it selected. */
  onSelect: (event: React.MouseEvent, file: AudioFile) => boolean;
  onEdit: (file: AudioFile) => void;
  removeItems: (items: AudioItem[]) => void;
  /** When the scene was last fetched: a refetch ends the volume draft (see `useVolumeDraft`). */
  syncedAt: number;
};

/**
 * One layer of an ambience scene: a switch for whether it plays with the scene, its volume, and
 * its actions. A click anywhere else on the tile flips the switch too (a pointer convenience; the
 * switch is the keyboard control); Ctrl/Cmd or Shift click selects the layer for bulk removal.
 * `data-drop-item` marks the tile for the drop index.
 */
export const AmbienceLayer: React.FC<AmbienceLayerProps> = ({
  file,
  collection,
  playState,
  isSelected,
  selectedItems,
  onSelect,
  onEdit,
  removeItems,
  syncedAt,
}) => {
  const nameId = useId();
  const selectedId = useId();
  const { toggleFileActivation } = useAmbienceAudio();
  const { updateAudioItemVolume } = useAudioItemControls();
  const [shownVolume, setVolumeDraft] = useVolumeDraft(file.volume ?? 1, syncedAt);
  const isOn = playState !== "off";
  const toggle = () => toggleFileActivation(collection, file);

  return (
    // The tile click mirrors the switch, which carries the role, state and keyboard access.
    <div
      className={styles.layer}
      data-active={isOn || undefined}
      data-selected={isSelected || undefined}
      data-drop-item=""
      data-actions-reveal=""
      onClick={(event) => {
        // Controls inside the tile, and its portaled menu, act on their own.
        if (event.target instanceof Element && event.target.closest("button, input, [role='menu']")) return;
        if (!onSelect(event, file)) toggle();
      }}
    >
      <div className={styles.layerTop}>
        <button
          type="button"
          role="switch"
          aria-checked={isOn}
          aria-labelledby={nameId}
          aria-describedby={isSelected ? selectedId : undefined}
          className={styles.switch}
          onClick={toggle}
        >
          <span className={styles.switchThumb} />
        </button>
        <span id={nameId} className={styles.layerName}>
          {file.name}
        </span>
        {isSelected && (
          <span id={selectedId} className="visually-hidden">
            Selected
          </span>
        )}
        {playState === "playing" && (
          <span className={styles.playing}>
            <Equalizer />
            <span className="visually-hidden">Playing</span>
          </span>
        )}
        <ItemActions
          item={file}
          collectionId={collection.id}
          selectedItems={selectedItems}
          removeItems={removeItems}
          onEditClick={() => onEdit(file)}
          isSmall
        />
      </div>
      <RangeSlider
        thumb="always"
        className={styles.layerVolume}
        value={shownVolume}
        onChange={(event) => {
          const volume = event.currentTarget.valueAsNumber;
          setVolumeDraft(volume);
          updateAudioItemVolume(file, volume, collection);
        }}
        aria-label={`${file.name} volume`}
      />
    </div>
  );
};
