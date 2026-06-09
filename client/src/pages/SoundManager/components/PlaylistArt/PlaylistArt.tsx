import React from "react";
import { PiMusicNotesFill } from "react-icons/pi";
import styles from "./PlaylistArt.module.css";

interface PlaylistArtProps {
  /** The playlist to draw; without one the tile is a neutral placeholder. */
  playlist?: { id: number; imageUrl?: string };
  className?: string;
}

/** A hue per playlist id, spread by the golden angle so neighbouring ids look unlike. */
export const playlistArtHue = (playlistId: number): number =>
  Math.round((playlistId * 137.508) % 360);

/**
 * A playlist's cover: its image, or a gradient in the playlist's own hue with a note glyph.
 * The consumer sets the size with `--playlist-art-size` on `className`.
 */
export const PlaylistArt: React.FC<PlaylistArtProps> = ({ playlist, className }) => {
  const style = playlist
    ? ({ "--playlist-art-hue": playlistArtHue(playlist.id) } as React.CSSProperties)
    : undefined;

  return (
    <span
      className={[styles.art, className].filter(Boolean).join(" ")}
      data-placeholder={playlist ? undefined : ""}
      style={style}
      aria-hidden
    >
      {playlist?.imageUrl ? (
        <img src={playlist.imageUrl} alt="" />
      ) : (
        <PiMusicNotesFill className={styles.glyph} />
      )}
    </span>
  );
};
