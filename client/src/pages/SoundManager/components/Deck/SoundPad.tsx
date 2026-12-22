import React, { useEffect, useState } from "react";
import { PiStopFill } from "react-icons/pi";
import { Badge } from "src/components/Badge/Badge.js";
import {
  useAudioItemControls,
  useSfxAudio,
} from "../../services/AudioService/AudioContext.js";
import {
  isAudioFile,
  isAudioMacro,
  type AudioCollection,
  type AudioItem,
} from "../../types/AudioItem.js";
import { padIcon } from "../../utils/soundIcon.js";
import { SoundIcon } from "../SoundIcon/SoundIcon.js";
import ItemActions from "../CollectionItemsDisplay/components/ItemActions.js";
import { RangeSlider } from "../RangeSlider/RangeSlider.js";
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
  /** When the collection was last fetched: a refetch ends the volume draft (see `useVolumeDraft`). */
  syncedAt: number;
};

/**
 * One sound (file or macro) of the soundboard. The whole pad is a play/stop button: a real
 * `<button>` laid over the pad. The volume slider and the actions menu sit above it, as siblings,
 * never inside it. `data-drop-item` marks the pad for `calculateGridDropIndex`.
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
  syncedAt,
}) => {
  const { updateAudioItemVolume } = useAudioItemControls();
  const { getFilePosition } = useSfxAudio();
  const isMacro = isAudioMacro(item);
  const playable = isAudioFile(item) || isAudioMacro(item) ? item : undefined;
  const duration = playable?.duration;
  const [shownVolume, setVolumeDraft] = useVolumeDraft(playable?.volume ?? 1, syncedAt);
  const [position, setPosition] = useState(0);

  // Only files report a position; a macro has several members.
  const tracksProgress = isPlaying && isAudioFile(item);
  useEffect(() => {
    if (!tracksProgress) return undefined;
    const interval = window.setInterval(() => setPosition(getFilePosition(item.id) ?? 0), 100);
    return () => {
      window.clearInterval(interval);
      setPosition(0);
    };
  }, [tracksProgress, item.id, getFilePosition]);

  const fraction = tracksProgress && duration ? Math.min(position / duration, 1) : 0;
  const time =
    duration === undefined
      ? ""
      : tracksProgress
        ? `${formatDuration(position)} / ${formatDuration(duration)}`
        : formatDuration(duration);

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
      <span
        className={styles.progress}
        aria-hidden="true"
        style={{ "--pad-progress": fraction } as React.CSSProperties}
      />
      <button
        type="button"
        className={styles.trigger}
        aria-pressed={isPlaying}
        aria-label={`${action} ${item.name}${isSelected ? ", selected" : ""}`}
        onClick={(event) => onActivate(event, item)}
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
          onEditClick={() => onEdit(item)}
          isSmall
        />
      </div>

      <div className={styles.bottom}>
        <span className={styles.time}>{time}</span>
        {isMacro && <Badge className={styles.macroBadge}>Macro</Badge>}
        {playable && (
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
