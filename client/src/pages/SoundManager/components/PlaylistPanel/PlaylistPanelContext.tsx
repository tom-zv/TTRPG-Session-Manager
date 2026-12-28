import React, { createContext, useCallback, useContext, useMemo, useState } from "react";

interface PlaylistPanelContextValue {
  /** The playlist whose tracks the panel lists, or null for the list of playlists. */
  openPlaylistId: number | null;
  openPlaylist: (playlistId: number | null) => void;
  /** Opens a playlist and asks the panel to scroll its current track into view. */
  revealCurrentTrack: (playlistId: number) => void;
  /** Bumped by every reveal request; the panel scrolls when it changes. */
  revealRequest: number;
  clearFilter: () => void;
  filterReset: number;
}

const PlaylistPanelContext = createContext<PlaylistPanelContextValue | null>(null);

/** Lets the play bar drive the playlist panel beside it. */
export const PlaylistPanelProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [openPlaylistId, setOpenPlaylistId] = useState<number | null>(null);
  const [filterReset, setFilterReset] = useState(0);
  const [revealRequest, setRevealRequest] = useState(0);

  const revealCurrentTrack = useCallback((playlistId: number) => {
    setOpenPlaylistId(playlistId);
    setRevealRequest((request) => request + 1);
  }, []);

  const value = useMemo(
    () => ({
      openPlaylistId,
      openPlaylist: setOpenPlaylistId,
      revealCurrentTrack,
      revealRequest,
      clearFilter: () => setFilterReset((value) => value + 1),
      filterReset,
    }),
    [openPlaylistId, revealCurrentTrack, revealRequest, filterReset]
  );

  return <PlaylistPanelContext.Provider value={value}>{children}</PlaylistPanelContext.Provider>;
};

export const usePlaylistPanel = () => {
  const context = useContext(PlaylistPanelContext);
  if (!context) {
    throw new Error("usePlaylistPanel must be used within a PlaylistPanelProvider");
  }
  return context;
};
