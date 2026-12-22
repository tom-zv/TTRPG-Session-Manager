import React from "react";
import type { AudioCollection } from "../../types/AudioItem.js";
import { playlistArtHue } from "../PlaylistArt/PlaylistArt.js";
import styles from "./SceneArt.module.css";

type SceneArtProps = {
  scene: AudioCollection;
  className?: string;
};

/**
 * A scene's picture, or a wash in a hue of its own when it has none. Decorative: the scene's name is
 * always beside it. A picture that cannot load leaves the wash. The consumer sets the size and the look with `className`.
 */
export const SceneArt: React.FC<SceneArtProps> = ({ scene, className }) => (
  <span
    className={[styles.art, className].filter(Boolean).join(" ")}
    style={{ "--scene-art-hue": playlistArtHue(scene.id) } as React.CSSProperties}
    aria-hidden="true"
  >
    {scene.imageUrl && (
      <img
        key={scene.imageUrl}
        src={scene.imageUrl}
        alt=""
        loading="lazy"
        onError={(event) => { event.currentTarget.style.display = "none"; }}
      />
    )}
  </span>
);
