import React from "react";
import { PiPlayFill, PiStopFill } from "react-icons/pi";
import { Badge } from "src/components/Badge/Badge.js";
import { useAudioItemControls } from "../../services/AudioService/AudioContext.js";
import {
  isAudioFile,
  isAudioMacro,
  type AudioCollection,
  type AudioFile,
  type AudioItem,
} from "../../types/AudioItem.js";
import { padIcon } from "../../utils/soundIcon.js";
import { SoundIcon } from "../SoundIcon/SoundIcon.js";
import ItemActions from "../CollectionItemsDisplay/components/ItemActions.js";
import { RangeSlider } from "../RangeSlider/RangeSlider.js";
import { usePadProgress } from "./usePadProgress.js";
import { useVolumeDraft } from "./useVolumeDraft.js";
import styles from "./SoundPad.module.css";

/** m:ss, or h:mm:ss past an hour. */
const formatDuration = (seconds: number) => {
  const whole = Math.max(0, Math.floor(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
};

type SoundPadProps = {
  item: AudioItem;
  collection: AudioCollection;
  isSelected: boolean;
  isPlaying: boolean;
  /** The selection, so Remove on a selected pad removes all of it. */
  selectedItems: AudioItem[];
  /** A plain click plays or stops; Ctrl/Cmd or Shift click selects. */
  onActivate: (event: React.MouseEvent<HTMLButtonElement>, item: AudioItem) => void;
  onEdit: (item: AudioItem) => void;
  removeItems: (items: AudioItem[]) => void;
  /** Ctrl/Cmd-click on Remove: asks to delete the files from the library and disk. */
  onDeleteFiles: (files: AudioFile[]) => void;
  /** When the collection was last fetched: a refetch ends the volume draft (see `useVolumeDraft`). */
  syncedAt: number;
};

/**
 * One sound (file or macro) of the soundboard. The whole pad is a play/stop button: a real
 * `<button>` laid over the pad. The volume slider and the actions menu sit above it, as siblings,
 * never inside it. `data-drop-item` marks the pad for `calculateGridDropIndex`. A macro with no
 * sounds has nothing to play, so unless it is still running a plain click opens its editor.
 */
export const SoundPad: React.FC<SoundPadProps> = ({
  item,
  collection,
  isSelected,
  isPlaying,
  selectedItems,
  onActivate,
  onEdit,
  removeItems,
  onDeleteFiles,
  syncedAt,
}) => {
  const { toggleAudioItem, updateAudioItemVolume } = useAudioItemControls();
  const isMacro = isAudioMacro(item);
  const playable = isAudioFile(item) || isAudioMacro(item) ? item : undefined;
  const duration = playable?.duration;
  const [shownVolume, setVolumeDraft] = useVolumeDraft(playable?.volume ?? 1, syncedAt);

  // A file reports the position of its sound; a macro counts from its start over its mix length.
  const tracksProgress = isPlaying && playable !== undefined;
  const { fillRef, elapsed, length } = usePadProgress(item.id, tracksProgress ? (isMacro ? "macro" : "file") : null);
  // A running macro shows the length it was started with, which an edit since may have changed.
  const total = (isMacro ? length : null) ?? duration;

  const isEmpty = isMacro && !isPlaying && item.items?.length === 0;
  const icon = padIcon(item);
  const action = isPlaying ? "Stop" : "Play";

  return (
    <div
      className={styles.pad}
      data-type={isMacro ? "macro" : undefined}
      data-drop-item=""
      data-actions-reveal=""
      data-playing={isPlaying || undefined}
      data-selected={isSelected || undefined}
    >
      <span ref={fillRef} className={styles.progress} aria-hidden="true" />
      <button
        type="button"
        className={styles.trigger}
        aria-pressed={isEmpty ? undefined : isPlaying}
        aria-label={`${isEmpty ? "Add sounds to" : action} ${item.name}${isSelected ? ", selected" : ""}`}
        onClick={(event) => {
          // Modified clicks select, so an empty pad can still be removed with others.
          if (isEmpty && !event.ctrlKey && !event.metaKey && !event.shiftKey) onEdit(item);
          else onActivate(event, item);
        }}
      />

      <div className={styles.top}>
        {icon && (
          <span className={styles.icon} aria-hidden="true">
            <SoundIcon id={icon} />
          </span>
        )}
        <span className={styles.name} title={item.name}>{item.name}</span>
        {isPlaying && <PiStopFill className={styles.stopIcon} aria-hidden="true" />}
        <ItemActions
          item={item}
          collectionId={collection.id}
          selectedItems={selectedItems}
          removeItems={removeItems}
          onDeleteFiles={onDeleteFiles}
          onEditClick={() => onEdit(item)}
          primary={isEmpty ? [] : [{
            label: action,
            icon: isPlaying ? <PiStopFill /> : <PiPlayFill />,
            run: () => toggleAudioItem(item, collection),
          }]}
          isSmall
        />
      </div>

      <div className={styles.bottom}>
        <span className={styles.time}>
          {isEmpty ? <span aria-hidden="true">Add sounds</span> : total !== undefined && (tracksProgress
            ? <>{formatDuration(elapsed)}<span className={styles.total}>{` / ${formatDuration(total)}`}</span></>
            : formatDuration(total))}
        </span>
        {isMacro && (
          <Badge className={styles.macroBadge}>
            <span className={styles.badgeFull}>Macro</span>
            <span className={styles.badgeShort} aria-hidden="true">M</span>
          </Badge>
        )}
        {playable && !isEmpty && (
          <RangeSlider
            className={styles.volume}
            value={shownVolume}
            onChange={(event) => {
              const volume = event.currentTarget.valueAsNumber;
              setVolumeDraft(volume);
              updateAudioItemVolume(item, volume, collection);
            }}
            aria-label={`${item.name} volume`}
          />
        )}
      </div>
    </div>
  );
};
