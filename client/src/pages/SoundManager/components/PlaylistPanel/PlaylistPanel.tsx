import React, { useState, useMemo, useCallback, useEffect, useRef } from "react";

import { useGetCollectionsOfType } from "../../api/collections/useCollectionQueries.js";
import { CollectionItemsDisplay } from "../CollectionItemsDisplay/CollectionItemsDisplay.js";
import { PiArrowLeft, PiMusicNotesPlus } from "react-icons/pi";
import { Button } from "src/components/Button/Button.js";
import {
  useAudioItemState,
  usePlaylistAudio,
} from "../../services/AudioService/AudioContext.js";
import CreateCollectionDialog from "../../components/CollectionView/components/CreateCollectionDialog.js";
import { useCollectionMutations } from "../CollectionItemsDisplay/hooks/useCollectionActions.js";
import { DROP_ZONES } from "src/components/DropTargetContext/dropZones.js";
import { PlayPauseButton } from "../PlayPauseButton/PlayPauseButton.js";
import styles from "./PlaylistPanel.module.css";
import { isAudioCollection, type AudioItem } from "../CollectionItemsDisplay/types.js";

const PlaylistPanel: React.FC = React.memo(
  function PlaylistPanel() {
    // Get audio context functionality
    const { getAudioItemPlayState } = useAudioItemState();
    const { togglePlaylist, currentPlaylistId, currentIndex } =
      usePlaylistAudio();
    const [selectedPlaylistId, setSelectedPlaylistId] = useState<number | null>(
      null
    );
    const [createDialogOpen, setCreateDialogOpen] = useState(false);
    const panelRef = useRef<HTMLDivElement>(null);
    const backRef = useRef<HTMLButtonElement>(null);
    const openedPlaylistId = useRef<number | null>(null);

    const { data: playlistCollection } = useGetCollectionsOfType("playlist");
    const playlists = useMemo(
      () => playlistCollection?.items || [],
      [playlistCollection]
    );

    const { createCollection } = useCollectionMutations(
      -1, // Virtual collection ID
      "playlist",
      {
        onAddSuccess: () => {
          setCreateDialogOpen(false);
        },
      }
    );

    // Memoize the selected playlist to prevent unnecessary lookups
    const selectedItem = playlists.find((playlist) => playlist.id === selectedPlaylistId);
    const selectedPlaylist = selectedItem && isAudioCollection(selectedItem) ? selectedItem : undefined;
    const displayedPlaylistId = selectedPlaylist?.id;

    const handleTogglePlay = useCallback((playlist: AudioItem) => {
      const startIndex = playlist.id === currentPlaylistId ? currentIndex : 0;
      togglePlaylist(playlist.id, startIndex);
    }, [togglePlaylist, currentPlaylistId, currentIndex]);

    const handlePlaylistSelect = useCallback((itemId: number) => {
      setSelectedPlaylistId(itemId);
    }, []);

    useEffect(() => {
      if (displayedPlaylistId !== undefined) {
        openedPlaylistId.current = displayedPlaylistId;
        backRef.current?.focus();
      } else if (openedPlaylistId.current !== null) {
        panelRef.current
          ?.querySelector<HTMLButtonElement>(`[data-open-playlist="${openedPlaylistId.current}"]`)
          ?.focus();
        openedPlaylistId.current = null;
      }
    }, [displayedPlaylistId]);

    const listViewProps = {
      collectionType: "playlist" as const,
      collectionId: -1,
      view: "list" as const,
      showToggle: false,
      showHeaders: false,
      showPlayButton: true,
      showActions: true,
      onItemClick: handlePlaylistSelect,
      onPlayItem: handleTogglePlay,
      isDragSource: true,
      isReorderable: true,
      isDropTarget: true,
    };

    const detailViewProps = {
      collectionType: "playlist" as const,
      collectionId: selectedPlaylist?.id ?? 0,
      view: "list" as const,
      showToggle: false,
      showHeaders: false,
      showActions: true,
      isDragSource: true,
      isReorderable: true,
      isDropTarget: true,
      dropZoneId: DROP_ZONES.SOUND_MANAGER_PLAYLIST,
      acceptedDropTypes: ["file"],
    };

    const selectedPlaylistPlayState = selectedPlaylist
      ? getAudioItemPlayState(selectedPlaylist)
      : "off";
    const isSelectedPlaylistPlaying = selectedPlaylistPlayState === "playing";

    return (
      <div className={styles.playlistPanel} ref={panelRef}>
        {!selectedPlaylist ? (
          <>
            <div className={styles.header}>
              <h3>Playlists</h3>
              <Button
                variant="ghost"
                iconOnly
                icon={<PiMusicNotesPlus aria-hidden />}
                onClick={() => setCreateDialogOpen(true)}
                aria-label="Create playlist"
                title="Create playlist"
              />
            </div>

            <CollectionItemsDisplay {...listViewProps} />

            {createDialogOpen && (
              <CreateCollectionDialog
                isOpen={createDialogOpen}
                onClose={() => setCreateDialogOpen(false)}
                collectionType="playlist"
                createCollection={createCollection!}
              />
            )}
          </>
        ) : (
          <>
            <div className={styles.header}>
              <Button
                ref={backRef}
                variant="ghost"
                iconOnly
                icon={<PiArrowLeft aria-hidden />}
                aria-label="Back to playlists"
                title="Back to playlists"
                onClick={() => setSelectedPlaylistId(null)}
              />
              <h3 title={selectedPlaylist.name}>{selectedPlaylist.name}</h3>
              <PlayPauseButton
                size="md"
                isPlaying={isSelectedPlaylistPlaying}
                onClick={() => handleTogglePlay(selectedPlaylist)}
                subject="playlist"
              />
            </div>
            <CollectionItemsDisplay {...detailViewProps} />
          </>
        )}
      </div>
    );
  }
);

PlaylistPanel.displayName = "PlaylistPanel";

export default PlaylistPanel;
