import React, { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { useKeyboardShortcuts } from "src/app/contexts/KeyboardShortcutsContext.js";
import { useHistoryButtons } from "src/hooks/useHistoryButtons.js";

import { useGetCollectionsOfType } from "../../api/collections/useCollectionQueries.js";
import { CollectionItemsDisplay } from "../CollectionItemsDisplay/CollectionItemsDisplay.js";
import { PiPlaylist, PiPlusBold } from "react-icons/pi";
import { Button } from "src/components/Button/Button.js";
import { EmptyState } from "src/components/EmptyState/EmptyState.js";
import {
  useAudioItemState,
  usePlaylistAudio,
} from "../../services/AudioService/AudioContext.js";
import CreateCollectionDialog from "../CreateCollectionDialog/CreateCollectionDialog.js";
import { useCollectionMutations } from "../CollectionItemsDisplay/hooks/useCollectionActions.js";
import { PanelTitle } from "../PanelTitle/PanelTitle.js";
import tabStyles from "../PillTabs/PillTabs.module.css";
import styles from "./PlaylistPanel.module.css";
import { isAudioCollection, type AudioItem } from "../CollectionItemsDisplay/types.js";
import { usePlaylistPanel } from "./PlaylistPanelContext.js";
import { PlaylistDetail } from "./PlaylistDetail.js";

type PlaylistPanelProps = {
  /** Shown at the end of the header row in both views. The page puts its library toggle here. */
  headerEnd?: React.ReactNode;
};

const PlaylistPanel: React.FC<PlaylistPanelProps> = React.memo(
  function PlaylistPanel({ headerEnd }) {
    // Get audio context functionality
    const { getAudioItemPlayState } = useAudioItemState();
    const { togglePlaylist } = usePlaylistAudio();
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

    // Starts another playlist at its first track; pauses or resumes the loaded one.
    const handleTogglePlay = useCallback((playlist: AudioItem) => {
      if (isAudioCollection(playlist)) togglePlaylist(playlist);
    }, [togglePlaylist]);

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
    const { pathname, key: locationKey } = useLocation();
    const isSoundManagerActive = pathname === "/sound-manager";

    // The open playlist is no history entry, so the mouse's Back steps out of it here, and Forward
    // back in. As in a browser, going anywhere else in between gives up the way forward.
    const forwardPlaylistId = useRef<number | null>(null);
    const navigationType = useNavigationType();
    useEffect(() => {
      if (navigationType !== "POP") forwardPlaylistId.current = null;
    }, [locationKey, navigationType]);
    useEffect(() => {
      if (displayedPlaylistId !== undefined) forwardPlaylistId.current = null;
    }, [displayedPlaylistId]);
    useHistoryButtons("view", (direction) => {
      if (direction === "back") {
        if (displayedPlaylistId === undefined) return false;
        openPlaylist(null);
        forwardPlaylistId.current = displayedPlaylistId;
        return true;
      }
      const playlistId = forwardPlaylistId.current;
      if (displayedPlaylistId !== undefined || !playlists.some(({ id }) => id === playlistId)) return false;
      openPlaylist(playlistId);
      return true;
    }, isSoundManagerActive);

    useKeyboardShortcuts({
      id: "sound-manager-playlists",
      title: "Sound Manager",
      priority: 11,
      enabled: isSoundManagerActive && !selectedPlaylist,
      shortcuts: [
        {
          id: "sm-new-playlist",
          bindings: [{ key: "n" }],
          label: "New playlist",
          section: "view",
          action: () => {
            setCreateDialogOpen(true);
          },
        },
      ],
    });

    return (
      <div className={styles.playlistPanel} data-type="playlist" ref={panelRef}>
        {!selectedPlaylist ? (
          <div className={styles.view}>
            <header className={styles.header}>
              <PanelTitle meta={playlistCount > 0 ? playlistCount : undefined}>Playlists</PanelTitle>
              <button
                type="button"
                className={tabStyles.addTab}
                onClick={openCreateDialog}
                aria-label="Create playlist"
                aria-keyshortcuts="n"
                title="Create playlist (n)"
              >
                <PiPlusBold aria-hidden />
              </button>
              <div className={styles.headerEnd}>{headerEnd}</div>
            </header>

            <div className={styles.list}>
              <CollectionItemsDisplay
                collectionType="playlist"
                collectionId={-1}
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
                  headingLevel={3}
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
            headerEnd={headerEnd}
          />
        )}
      </div>
    );
  }
);

PlaylistPanel.displayName = "PlaylistPanel";

export default PlaylistPanel;
