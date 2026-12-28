import React, { useMemo } from "react";
import { PiCaretDownBold } from "react-icons/pi";
import { Popover } from "src/components/Popover/Popover.js";
import { useCollectionQuery } from "../../api/collections/useCollectionQueries.js";
import {
  useAmbienceAudio,
  useAudioItemControls,
  useAudioItemState,
} from "../../services/AudioService/AudioContext.js";
import { isAudioFile } from "../../types/AudioItem.js";
import { useMenuButton } from "../CollectionItemsDisplay/hooks/useMenuButton.js";
import { Equalizer } from "../Equalizer/Equalizer.js";
import { PlayPauseButton } from "../PlayPauseButton/PlayPauseButton.js";
import { AddSoundsButton } from "../SoundPicker/AddSoundsButton.js";
import { useAddSounds } from "../SoundPicker/useAddSounds.js";
import { MasterVolume } from "./DeckHeader.js";
import { RunningScene } from "./RunningScene.js";
import { SceneArt } from "./SceneArt.js";
import type { DeckCollections } from "./useDeckCollections.js";
import deckStyles from "./Deck.module.css";
import styles from "./AmbienceBar.module.css";

/**
 * The collapsed ambience panel: one row to run the selected scene, switch scenes, toggle its
 * layers, add to it and set the ambience master. It shows the same selected scene as the expanded
 * deck, over a strip of the same picture.
 */
export const AmbienceBar: React.FC<DeckCollections> = ({ collections, selected, onSelect }) => {
  const { volume, setMasterVolume, playingCollectionId, playingFileIds, toggleFileActivation } =
    useAmbienceAudio();
  const { toggleAudioItem } = useAudioItemControls();
  const { getAudioItemPlayState } = useAudioItemState();
  // Id 0 keeps the detail query disabled until there is a scene.
  const { data } = useCollectionQuery("ambience", selected?.id ?? 0);
  // The detail copy is the freshest; while it loads, or if it fails, the list copy (fetched with
  // its files) still names the scene and its layers.
  const scene = data ?? selected;
  const layers = useMemo(() => (scene?.items ?? []).filter(isAudioFile), [scene]);
  const picker = useMenuButton();
  const addSounds = useAddSounds("ambience", scene);
  const sceneState = scene ? getAudioItemPlayState(scene) : "off";

  return (
    <div className={styles.bar} data-running={sceneState !== "off" || undefined}>
      {scene && <SceneArt scene={scene} className={styles.backdrop} />}
      {scene ? (
        <>
          <PlayPauseButton
            isPlaying={sceneState !== "off"}
            onClick={() => toggleAudioItem(scene)}
            size="md"
            appearance="solid"
            stops
            subject={scene.name}
            className={styles.play}
          />

          <button {...picker.triggerProps} className={styles.scenePicker} aria-label={`Scene ${scene.name}`}>
            <span className={styles.sceneName}>{scene.name}</span>
            <PiCaretDownBold aria-hidden="true" />
          </button>
          {picker.isOpen && (
            <Popover {...picker.menuProps} label="Ambience scenes" align="start" className={styles.sceneMenu}>
              <div role="group" aria-label="Scenes">
                {collections.map((collection, index) => (
                  <button
                    key={collection.id}
                    {...picker.itemProps(index)}
                    role="menuitemradio"
                    aria-checked={collection.id === scene.id}
                    className={styles.sceneOption}
                    onClick={(event) => {
                      event.stopPropagation();
                      picker.close(true);
                      onSelect(collection.id);
                    }}
                  >
                    <span className={styles.sceneOptionName}>{collection.name}</span>
                    {collection.id === playingCollectionId && (
                      <span className={styles.runningMark}>
                        <Equalizer paused={playingFileIds.length === 0} />
                        <span className="visually-hidden">, on</span>
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </Popover>
          )}

          <RunningScene collections={collections} selectedId={scene.id} onSelect={onSelect} />

          <div
            className={`${deckStyles.fadeStrip} ${styles.layers}`}
            role="group"
            aria-label={`${scene.name} layers`}
            onWheel={(event) => {
              if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY;
            }}
          >
            {layers.map((file) => {
              const playState = getAudioItemPlayState(file, scene);
              return (
                <button
                  key={file.id}
                  type="button"
                  aria-pressed={playState !== "off"}
                  className={styles.layerPill}
                  onClick={() => toggleFileActivation(scene, file)}
                >
                  {playState === "playing" && <Equalizer className={styles.pillEqualizer} />}
                  {file.name}
                </button>
              );
            })}
          </div>
          <AddSoundsButton addSounds={addSounds} />
          {addSounds.picker}
        </>
      ) : (
        <span className={styles.empty}>No ambience scenes</span>
      )}

      <MasterVolume title="Ambience" volume={volume} onVolumeChange={setMasterVolume} />
    </div>
  );
};
