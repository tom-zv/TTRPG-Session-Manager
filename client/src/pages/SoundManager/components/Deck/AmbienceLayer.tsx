import React, { useId } from "react";
import { PiSpeakerHighFill, PiSpeakerSlashFill } from "react-icons/pi";
import {
  useAmbienceAudio,
  useAudioItemControls,
  type AudioItemPlayState,
} from "../../services/AudioService/AudioContext.js";
import type { AudioCollection, AudioFile, AudioItem } from "../../types/AudioItem.js";
import ItemActions from "../CollectionItemsDisplay/components/ItemActions.js";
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
  /** Ctrl/Cmd or Shift click on the switch: select instead of toggling. Returns whether it selected. */
  onSelect: (event: React.MouseEvent, file: AudioFile) => boolean;
  onEdit: (file: AudioFile) => void;
  removeItems: (items: AudioItem[]) => void;
  /** Ctrl/Cmd-click on Remove: asks to delete the files from the library and disk. */
  onDeleteFiles: (files: AudioFile[]) => void;
  /** When the scene was last fetched: a refetch ends the volume draft (see `useVolumeDraft`). */
  syncedAt: number;
};

/**
 * One layer of an ambience scene: a switch, named by the layer, for whether it plays with the scene,
 * then its volume and its actions. Off is hollow, on is white, on and playing is the deck's green.
 * Ctrl/Cmd or Shift click selects the layer for bulk removal. `data-drop-item` marks the row for the
 * drop index.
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
  onDeleteFiles,
  syncedAt,
}) => {
  const stateId = useId();
  const { toggleFileActivation } = useAmbienceAudio();
  const { updateAudioItemVolume } = useAudioItemControls();
  const [shownVolume, setVolumeDraft] = useVolumeDraft(file.volume ?? 1, syncedAt);
  const isOn = playState !== "off";
  const toggle = () => toggleFileActivation(collection, file);

  return (
    <div
      className={styles.layer}
      data-active={isOn || undefined}
      data-playing={playState === "playing" || undefined}
      data-selected={isSelected || undefined}
      data-drop-item=""
      data-actions-reveal=""
    >
      <button
        type="button"
        role="switch"
        aria-checked={isOn}
        aria-describedby={isSelected || playState === "playing" ? stateId : undefined}
        className={styles.toggle}
        title={file.name}
        onClick={(event) => {
          if (!onSelect(event, file)) toggle();
        }}
      >
        <span className={styles.switch} aria-hidden="true" />
        <span className={styles.layerName}>{file.name}</span>
      </button>
      <span id={stateId} className="visually-hidden">
        {[playState === "playing" && "Playing", isSelected && "Selected"].filter(Boolean).join(", ")}
      </span>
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
      <span className={styles.level} aria-hidden="true">{Math.round(shownVolume * 100)}%</span>
      <ItemActions
        item={file}
        collectionId={collection.id}
        selectedItems={selectedItems}
        removeItems={removeItems}
        onDeleteFiles={onDeleteFiles}
        onEditClick={() => onEdit(file)}
        primary={[{
          label: isOn ? "Switch off" : "Switch on",
          icon: isOn ? <PiSpeakerSlashFill /> : <PiSpeakerHighFill />,
          run: toggle,
        }]}
        isSmall
      />
    </div>
  );
};
