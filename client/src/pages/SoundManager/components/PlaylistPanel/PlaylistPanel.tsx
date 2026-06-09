import React, { useState, useMemo, useCallback, useEffect, useRef } from "react";

import { useGetCollectionsOfType } from "../../api/collections/useCollectionQueries.js";
import { CollectionItemsDisplay } from "../CollectionItemsDisplay/CollectionItemsDisplay.js";
import { PiMusicNotesPlus, PiPlaylist } from "react-icons/pi";
import { Button } from "src/components/Button/Button.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import {
  useAudioItemState,
  usePlaylistAudio,
} from "../../services/AudioService/AudioContext.js";
import CreateCollectionDialog from "../../components/CollectionView/components/CreateCollectionDialog.js";
import { useCollectionMutations } from "../CollectionItemsDisplay/hooks/useCollectionActions.js";
import styles from "./PlaylistPanel.module.css";
import { isAudioCollection, type AudioItem } from "../CollectionItemsDisplay/types.js";
import { usePlaylistPanel } from "./PlaylistPanelContext.js";
import { PlaylistDetail } from "./PlaylistDetail.js";

const PlaylistPanel: React.FC = React.memo(
  function PlaylistPanel() {
    // Get audio context functionality
    const { getAudioItemPlayState } = useAudioItemState();
    const { togglePlaylist, currentPlaylistId, currentIndex } =
      usePlaylistAudio();
    const { openPlaylistId, openPlaylist } = usePlaylistPanel();
    const [createDialogOpen, setCreateDialogOpen] = useState(false);
    const panelRef = useRef<HTMLDivElement>(null);
    const backRef = useRef<HTMLButtonElement>(null);
    const openedPlaylistId = useRef<number | null>(null);

    const { data: playlistCollection, isLoading } = useGetCollectionsOfType("playlist");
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

    const selectedItem = playlists.find((playlist) => playlist.id === openPlaylistId);
    const selectedPlaylist = selectedItem && isAudioCollection(selectedItem) ? selectedItem : undefined;
    const displayedPlaylistId = selectedPlaylist?.id;

    const handleTogglePlay = useCallback((playlist: AudioItem) => {
      const startIndex = playlist.id === currentPlaylistId ? currentIndex : 0;
      togglePlaylist(playlist.id, startIndex);
    }, [togglePlaylist, currentPlaylistId, currentIndex]);

    // Back from a playlist returns focus to its row. Opening one focuses the back button, which
    // PlaylistDetail does on mount.
    useEffect(() => {
      if (displayedPlaylistId !== undefined) {
        openedPlaylistId.current = displayedPlaylistId;
      } else if (openedPlaylistId.current !== null) {
        panelRef.current
          ?.querySelector<HTMLButtonElement>(`[data-open-playlist="${openedPlaylistId.current}"]`)
          ?.focus();
        openedPlaylistId.current = null;
      }
    }, [displayedPlaylistId]);

    const openCreateDialog = () => setCreateDialogOpen(true);
    const playlistCount = playlists.length;

    return (
      <div className={styles.playlistPanel} ref={panelRef}>
        {!selectedPlaylist ? (
          <div className={styles.view}>
            <header className={styles.header}>
              <div className={styles.headerText}>
                <h3>Playlists</h3>
                {playlistCount > 0 && (
                  <span className={styles.headerMeta}>
                    {playlistCount} {playlistCount === 1 ? "playlist" : "playlists"}
                  </span>
                )}
              </div>
              <Button
                variant="ghost"
                iconOnly
                icon={<PiMusicNotesPlus aria-hidden />}
                onClick={openCreateDialog}
                aria-label="Create playlist"
                title="Create playlist"
              />
            </header>

            <div className={styles.list}>
              <CollectionItemsDisplay
                collectionType="playlist"
                collectionId={-1}
                view="list"
                showToggle={false}
                showHeaders={false}
                showPlayButton
                showActions
                onItemClick={openPlaylist}
                onPlayItem={handleTogglePlay}
                isDragSource
                isReorderable
                isDropTarget
              />
              {!isLoading && playlistCount === 0 && (
                <EmptyState
                  compact
                  headingLevel={4}
                  icon={<PiPlaylist />}
                  title="No playlists yet"
                  action={
                    <Button variant="primary" size="sm" onClick={openCreateDialog}>
                      New playlist
                    </Button>
                  }
                >
                  Group music into playlists to play through during a session.
                </EmptyState>
              )}
            </div>

            {createDialogOpen && (
              <CreateCollectionDialog
                isOpen={createDialogOpen}
                onClose={() => setCreateDialogOpen(false)}
                collectionType="playlist"
                createCollection={createCollection!}
              />
            )}
          </div>
        ) : (
          <PlaylistDetail
            key={selectedPlaylist.id}
            playlist={selectedPlaylist}
            isPlaying={getAudioItemPlayState(selectedPlaylist) === "playing"}
            onTogglePlay={handleTogglePlay}
            backRef={backRef}
          />
        )}
      </div>
    );
  }
);

PlaylistPanel.displayName = "PlaylistPanel";

export default PlaylistPanel;
