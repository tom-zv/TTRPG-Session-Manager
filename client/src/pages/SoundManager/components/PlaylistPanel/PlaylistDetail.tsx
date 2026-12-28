import { audioFiles } from "src/pages/SoundManager/services/audioDrag.js";
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { PiCaretLeft, PiFolderOpenBold, PiMagnifyingGlass, PiMusicNotesPlus, PiX } from "react-icons/pi";

import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { Button } from "src/components/Button/Button.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import { KeyHint } from "src/components/KeyboardShortcuts/KeyHint.js";
import { DROP_ZONES } from "src/components/DropTargetContext/dropZones.js";
import { useGetCollectionById } from "../../api/collections/useCollectionQueries.js";
import { usePlaylistAudio } from "../../services/AudioService/AudioContext.js";
import { removeTrackNumberPrefix } from "../../utils/trackName.js";
import { CollectionItemsDisplay } from "../CollectionItemsDisplay/CollectionItemsDisplay.js";
import { isAudioFile, type AudioCollection, type AudioItem } from "../CollectionItemsDisplay/types.js";
import { useItemDrawer } from "../ItemDrawer/ItemDrawerContext.js";
import { PlayPauseButton } from "../PlayPauseButton/PlayPauseButton.js";
import { PlaylistArt, playlistArtHue } from "../PlaylistArt/PlaylistArt.js";
import { AddSoundsButton } from "../SoundPicker/AddSoundsButton.js";
import { useAddSounds } from "../SoundPicker/useAddSounds.js";
import { usePlaylistPanel } from "./PlaylistPanelContext.js";
import styles from "./PlaylistPanel.module.css";

/** "1 h 52 min", "38 min", or "" when the length is unknown. */
const formatTotalDuration = (seconds: number): string => {
  if (!(seconds > 0)) return "";
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes} min`;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
};

const prefersReducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface PlaylistDetailProps {
  playlist: AudioCollection;
  isPlaying: boolean;
  onTogglePlay: (playlist: AudioItem) => void;
  backRef: React.RefObject<HTMLButtonElement | null>;
  headerEnd?: React.ReactNode;
}

/** One playlist's tracks under a cover header. Keyed by playlist, so the filter starts empty. */
export const PlaylistDetail: React.FC<PlaylistDetailProps> = ({
  playlist,
  isPlaying,
  onTogglePlay,
  backRef,
  headerEnd,
}) => {
  const { openPlaylist, revealRequest, filterReset } = usePlaylistPanel();
  const { currentPlaylistId } = usePlaylistAudio();
  const { isDrawerVisible, showItemDrawer } = useItemDrawer();
  const isSoundManagerActive = useLocation().pathname === "/sound-manager";
  const listRef = useRef<HTMLDivElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const addSounds = useAddSounds("playlist", playlist);

  const { data: detail, isLoading, isError } = useGetCollectionById("playlist", playlist.id);
  const tracks = useMemo(() => detail?.items ?? [], [detail]);
  // A failed refresh keeps the loaded tracks; only a failed first read leaves them unknown.
  const isUnknown = isError && !detail;
  const trackCount = detail ? tracks.length : playlist.itemCount ?? 0;
  const totalDuration = formatTotalDuration(
    tracks.reduce((sum, item) => sum + (isAudioFile(item) ? item.duration || 0 : 0), 0)
  );

  // A filter typed before the latest reveal request is dropped, so the revealed row is listed.
  const [filter, setFilter] = useState({ text: "", revealRequest, filterReset });
  const filterText = filter.revealRequest === revealRequest && filter.filterReset === filterReset ? filter.text : "";
  const setFilterText = (text: string) => setFilter({ text, revealRequest, filterReset });
  const deferredFilter = useDeferredValue(filterText.trim().toLocaleLowerCase());
  const itemFilter = useMemo(
    () =>
      deferredFilter
        ? (item: AudioItem) =>
            removeTrackNumberPrefix(item.name).toLocaleLowerCase().includes(deferredFilter)
        : undefined,
    [deferredFilter]
  );
  const matchCount = itemFilter ? tracks.filter(itemFilter).length : tracks.length;

  // Scroll the current track into view when this playlist opens while loaded in the player, and on
  // every reveal request from the play bar. Waits for the row to render after the tracks load.
  const pendingReveal = useRef<"open" | "request" | null>(
    currentPlaylistId === playlist.id ? "open" : null
  );
  const lastRevealRequest = useRef(revealRequest);
  useEffect(() => {
    if (lastRevealRequest.current !== revealRequest) {
      lastRevealRequest.current = revealRequest;
      pendingReveal.current = "request";
    }
    if (!pendingReveal.current) return;
    const row = listRef.current?.querySelector(".audio-item-row.current-track");
    if (!row) return;
    row.scrollIntoView({
      block: "center",
      behavior: pendingReveal.current === "request" && !prefersReducedMotion() ? "smooth" : "auto",
    });
    pendingReveal.current = null;
  });

  useEffect(() => {
    backRef.current?.focus();
  }, [backRef]);

  const handleFilterKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      if (event.currentTarget.value) {
        setFilter((current) => ({ ...current, text: "" }));
      } else {
        event.currentTarget.blur();
      }
    }
  }, []);

  useKeyboardShortcuts({
    id: "sound-manager-playlist-detail",
    title: "Sound Manager",
    priority: 15,
    enabled: isSoundManagerActive,
    shortcuts: [
      ...(trackCount > 0
        ? [
            {
              id: "sm-filter-tracks",
              bindings: [{ key: "/" }],
              label: "Filter playlist tracks",
              section: "view" as const,
              action: () => {
                filterInputRef.current?.focus();
                filterInputRef.current?.select();
              },
            },
          ]
        : []),
      {
        id: "sm-back-to-playlists",
        bindings: [{ key: "Escape" }],
        label: "Back to playlists",
        section: "view",
        action: () => {
          openPlaylist(null);
        },
      },
    ],
  });

  const heroStyle = { "--playlist-hue": playlistArtHue(playlist.id) } as React.CSSProperties;
  const isEmpty = !isLoading && !isError && trackCount === 0;
  const meta = [
    `${trackCount} ${trackCount === 1 ? "track" : "tracks"}`,
    totalDuration,
  ].filter(Boolean).join(" · ");

  return (
    <div className={styles.view}>
      <header className={styles.hero} style={heroStyle}>
        <div className={styles.heroNav}>
          <Button
            ref={backRef}
            variant="ghost"
            size="sm"
            className={styles.backButton}
            icon={<PiCaretLeft aria-hidden />}
            onClick={() => openPlaylist(null)}
            aria-label="Back to playlists"
            aria-keyshortcuts="Escape"
            title="Back to playlists (Esc)"
          >
            Playlists
          </Button>
          <div className={styles.headerEnd}>{headerEnd}</div>
        </div>
        <div className={styles.heroBody}>
          <PlaylistArt playlist={playlist} className={styles.heroArt} />
          <div className={styles.heroText}>
            <span className={styles.eyebrow}>Playlist</span>
            <h3 className={styles.heroTitle} title={playlist.name}>{playlist.name}</h3>
            <span className={styles.heroMeta}>{!isUnknown && meta}</span>
          </div>
          <PlayPauseButton
            size="lg"
            appearance="tinted"
            isPlaying={isPlaying}
            onClick={() => onTogglePlay(playlist)}
            disabled={isEmpty}
            subject="playlist"
          />
        </div>
      </header>

      {trackCount > 0 && (
        <div className={styles.toolbar}>
          <label className={styles.filter}>
            <PiMagnifyingGlass className={styles.filterIcon} aria-hidden />
            <input
              ref={filterInputRef}
              type="search"
              className={styles.filterInput}
              placeholder="Filter tracks"
              aria-label="Filter tracks"
              value={filterText}
              onChange={(event) => setFilterText(event.target.value)}
              onKeyDown={handleFilterKeyDown}
            />
            {filterText ? (
              <>
                <span className={styles.filterCount} aria-live="polite">
                  {matchCount}/{trackCount}
                </span>
                <button
                  type="button"
                  className={styles.filterClear}
                  onClick={() => setFilterText("")}
                  aria-label="Clear filter"
                  title="Clear filter"
                >
                  <PiX aria-hidden />
                </button>
              </>
            ) : (
              <KeyHint keys={["/"]} variant="inline" />
            )}
          </label>
          <AddSoundsButton addSounds={addSounds} />
        </div>
      )}
      {addSounds.picker}

      <div className={styles.list} ref={listRef} data-empty={isEmpty || undefined}>
        <CollectionItemsDisplay
          collectionType="playlist"
          collectionId={playlist.id}
          showActions
          isDragSource
          isReorderable
          isDropTarget
          dropZoneId={DROP_ZONES.SOUND_MANAGER_PLAYLIST}
          acceptedDropTypes={[audioFiles]}
          itemFilter={itemFilter}
        />
        {isEmpty && (
          <EmptyState
            compact
            headingLevel={4}
            icon={<PiMusicNotesPlus />}
            title="No tracks yet"
            action={
              <div className={styles.emptyActions}>
                <AddSoundsButton addSounds={addSounds} emptyState />
                {!isDrawerVisible && (
                  <Button size="sm" icon={<PiFolderOpenBold aria-hidden />} onClick={showItemDrawer}>
                    Open Library
                  </Button>
                )}
              </div>
            }
          >
            Pick music files, or drag them here from the Library.
          </EmptyState>
        )}
        {!isUnknown && !isEmpty && itemFilter && matchCount === 0 && (
          <p className={styles.noMatch}>
            No tracks match “{filterText.trim()}”.
          </p>
        )}
      </div>
    </div>
  );
};
