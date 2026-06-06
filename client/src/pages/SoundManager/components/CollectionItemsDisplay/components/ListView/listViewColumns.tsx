import {
  AudioItem,
  AudioCollection,
  isAudioCollection,
  isPlaylistCollection,
} from "../../../../types/AudioItem.js";
import ItemActions from "../ItemActions.js";
import { isAudioFile, isAudioMacro } from "../../../../types/AudioItem.js";
import { getItemIcon } from "../../utils/getItemIcon.js";
import { PiMusicNotesFill, PiPauseFill, PiPlayFill } from "react-icons/pi";
import { removeTrackNumberPrefix } from "../../../../utils/trackName.js";
import styles from "./ListView.module.css";

export function getColumns(collection: AudioCollection) {
  switch (collection.audioType) {
    case "playlist":
      return collection.id < 0
        ? ["play", "name", "actions"]
        : ["position", "name", "duration", "actions"];

    case "macro":
      return ["name", "actions"];

    default:
      return ["position", "name", "duration", "actions"];
  }
}

function TrackPlayButton({
  item,
  playing,
  current,
  onPlay,
}: {
  item: AudioItem;
  playing: boolean;
  current: boolean;
  onPlay: (item: AudioItem) => void;
}) {
  const name = removeTrackNumberPrefix(item.name);
  const label = `${playing ? "Pause" : "Play"} ${name}`;
  const Icon = playing ? PiPauseFill : PiPlayFill;

  return (
    <button
      type="button"
      className={styles.playlistControl}
      data-current={playing || current ? "" : undefined}
      aria-current={current || undefined}
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        onPlay(item);
      }}
    >
      <span className={styles.trackNumber} aria-hidden>{(item.position ?? 0) + 1}</span>
      <Icon className={styles.playlistPlayIcon} aria-hidden />
    </button>
  );
}

export function renderCell(
  column: string,
  item: AudioItem,
  collection: AudioCollection,
  showActions: boolean,
  selectedItemIds: number[],
  items: AudioItem[],
  removeItems: ((items: AudioItem[]) => void) | undefined,
  onEditItem: ((itemId: number) => void) | undefined,
  handlePlayItem: (item: AudioItem) => void,
  playing: boolean,
  isCurrentTrack: boolean
) {
  switch (column) {
    case "id":
      return <td key={column}>{item.id}</td>;

    case "icon": {
      const IconComponent = getItemIcon(item);
      return (
        <td key={column} className="icon-cell">
          <IconComponent />
        </td>
      );
    }
    case "play": {
      // A playlist's artwork (or a placeholder) that turns into its play/pause control.
      const label = `${playing ? "Pause" : "Play"} ${item.name}`;
      const imageUrl = isPlaylistCollection(item) ? item.imageUrl : undefined;
      const Icon = playing ? PiPauseFill : PiPlayFill;
      return (
        <td key={column} className="control-cell">
          <button
            type="button"
            className={styles.playlistArt}
            data-playing={playing || undefined}
            aria-label={label}
            title={label}
            onClick={(event) => {
              event.stopPropagation();
              handlePlayItem(item);
            }}
          >
            {imageUrl ? (
              <img src={imageUrl} alt="" />
            ) : (
              <PiMusicNotesFill aria-hidden />
            )}
            <span className={styles.playlistArtOverlay} aria-hidden>
              <Icon />
            </span>
          </button>
        </td>
      );
    }

    case "position":
      if (collection.audioType === "playlist") {
        return (
          <td key={column} className="control-cell">
            <TrackPlayButton
              item={item}
              playing={playing}
              current={isCurrentTrack}
              onPlay={handlePlayItem}
            />
          </td>
        );
      }
      return (
        <td key={column} className="control-cell">
          <div className="position-cell">
            <span className="position-number">{item.position! + 1}</span>
            <button
              className="row-play-button"
              onClick={(e) => {
                e.stopPropagation();
                handlePlayItem(item);
              }}
              aria-label="Play"
            >
              ▶
            </button>
          </div>
        </td>
      );

    case "name":
      if (collection.id < 0 && isAudioCollection(item) && isPlaylistCollection(item)) {
        return (
          <td key={column}>
            <button
              type="button"
              className={styles.playlistName}
              data-open-playlist={item.id}
              title={item.name}
            >
              <span className="item-name-text">{item.name}</span>
              {item.itemCount !== undefined && (
                <span className={styles.playlistMeta}>
                  {item.itemCount} {item.itemCount === 1 ? "track" : "tracks"}
                </span>
              )}
            </button>
          </td>
        );
      }
      return (
        <td key={column}>
          <div className="item-name-cell">
            <span className="item-name-text" title={item.name}>
              {removeTrackNumberPrefix(item.name)}
            </span>
            {collection.type !== "macro" && item.type === "macro" && (
              <span className="macro-indicator">Macro</span>
            )}
          </div>
        </td>
      );

    case "duration":
      return (
        <td key={column} className="duration-cell">
          {(isAudioFile(item) || isAudioMacro(item)) && item.duration
            ? new Date(item.duration * 1000)
                .toISOString()
                .slice(11, 19)
                .replace(/^00:/, "")
                .replace(/^0/, "")
            : ""}
        </td>
      );

    case "actions":
      return showActions ? (
        <td
          key={column}
          className="actions-cell"
          onClick={(e) => e.stopPropagation()}
        >
          <ItemActions
            collectionId={collection.id}
            item={item}
            selectedItems={items.filter((i) => selectedItemIds.includes(i.id))}
            removeItems={removeItems}
            onEditClick={onEditItem}
            isSmall
          />
        </td>
      ) : null;

    default:
      return <td key={column}>{item[column as keyof AudioItem]}</td>;
  }
}
