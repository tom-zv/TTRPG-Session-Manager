import {
  type AudioFile,
  AudioItem,
  AudioCollection,
  isAudioCollection,
  isPlaylistCollection,
} from "../../../../types/AudioItem.js";
import ItemActions, { type PrimaryCommand } from "../ItemActions.js";
import { isAudioFile, isAudioMacro } from "../../../../types/AudioItem.js";
import { getItemIcon } from "../../utils/getItemIcon.js";
import { PiFolderOpenFill, PiPauseFill, PiPlayFill, PiStopFill } from "react-icons/pi";
import { LuAudioLines } from "react-icons/lu";
import { removeTrackNumberPrefix } from "../../../../utils/trackName.js";
import { Equalizer } from "../../../Equalizer/Equalizer.js";
import { PlaylistArt } from "../../../PlaylistArt/PlaylistArt.js";
import styles from "./ListView.module.css";

export function getColumns(collection: AudioCollection) {
  switch (collection.audioType) {
    case "playlist":
      return collection.id < 0
        ? ["play", "name", "actions"]
        : ["position", "name", "duration", "actions"];

    case "macro":
      return ["name", "meta", "actions"];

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

  // At rest the cell shows the track number, or bouncing bars on the track that plays. Hover and
  // keyboard focus swap either for the play or pause glyph.
  return (
    <button
      type="button"
      className={styles.playlistControl}
      data-state={playing ? "playing" : current ? "current" : undefined}
      aria-current={current || undefined}
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        onPlay(item);
      }}
    >
      {playing ? (
        <Equalizer className={styles.trackEqualizer} />
      ) : (
        <span className={styles.trackNumber} aria-hidden>{(item.position ?? 0) + 1}</span>
      )}
      <Icon className={styles.playlistPlayIcon} aria-hidden />
    </button>
  );
}

/** Music pauses; anything else stops. */
function rowCommands(
  item: AudioItem,
  collection: AudioCollection,
  playing: boolean,
  onPlay: (item: AudioItem) => void,
  onOpen: ((itemId: number) => void) | undefined
): PrimaryCommand[] {
  const pauses = collection.audioType === "playlist";
  const play = playing
    ? { label: pauses ? "Pause" : "Stop", icon: pauses ? <PiPauseFill /> : <PiStopFill /> }
    : { label: "Play", icon: <PiPlayFill /> };
  return [
    ...(onOpen ? [{ label: "Open", icon: <PiFolderOpenFill />, run: () => onOpen(item.id) }] : []),
    { ...play, run: () => onPlay(item) },
  ];
}

export function renderCell(
  column: string,
  item: AudioItem,
  collection: AudioCollection,
  showActions: boolean,
  selectedItemIds: number[],
  items: AudioItem[],
  removeItems: ((items: AudioItem[]) => void) | undefined,
  onDeleteFiles: ((files: AudioFile[]) => void) | undefined,
  onEditItem: ((itemId: number) => void) | undefined,
  handlePlayItem: (item: AudioItem) => void,
  playing: boolean,
  isCurrentTrack: boolean,
  onOpenItem?: (itemId: number) => void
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
      // A playlist's cover that turns into its play/pause control: bouncing bars while it plays,
      // the glyph on hover and keyboard focus.
      const label = `${playing ? "Pause" : "Play"} ${item.name}`;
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
            <PlaylistArt playlist={item} className={styles.playlistArtTile} />
            <span className={styles.playlistArtOverlay} aria-hidden>
              {playing && <Equalizer className={styles.playlistArtEqualizer} />}
              <Icon className={styles.playlistArtIcon} />
            </span>
          </button>
        </td>
      );
    }

    case "position":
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
            {collection.audioType === "macro" && (
              <LuAudioLines className={styles.macroIcon} aria-hidden />
            )}
            <span className="item-name-text" title={item.name}>
              {removeTrackNumberPrefix(item.name)}
            </span>
            {collection.audioType !== "macro" && collection.type !== "macro" && item.type === "macro" && (
              <span className="macro-indicator">Macro</span>
            )}
          </div>
        </td>
      );

    case "meta": {
      // Macro rows: how many sounds the macro plays, when the list carries the count.
      const count = isAudioCollection(item) ? (item.items?.length ?? item.itemCount) : undefined;
      return (
        <td key={column} className="meta-cell">
          {count !== undefined && `${count} ${count === 1 ? "sound" : "sounds"}`}
        </td>
      );
    }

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
            onDeleteFiles={onDeleteFiles}
            onEditClick={onEditItem}
            primary={rowCommands(item, collection, playing, handlePlayItem, onOpenItem)}
            isSmall
          />
        </td>
      ) : null;

    default:
      return <td key={column}>{item[column as keyof AudioItem]}</td>;
  }
}
