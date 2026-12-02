import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { NoteEffect } from "shared/domain/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import { useGetCollectionById } from "src/pages/SoundManager/api/collections/useCollectionQueries.js";
import { isAudioFile, type AudioFile } from "src/pages/SoundManager/types/AudioItem.js";
import styles from "./ActionDialog.module.css";

export function useActionTracks(type: "playlist" | "ambience", id: number) {
  const query = useGetCollectionById(type, id);
  // The runner uses this same order and filters out anything that isn't a track.
  const tracks = query.data ? (query.data.items ?? []).filter(isAudioFile) : undefined;
  return { tracks, loading: query.isLoading, error: query.error };
}

function mixTracks(tracks: AudioFile[] | undefined, selected: number[]) {
  const members = new Map(tracks?.map(track => [track.id, track.name]));
  return selected.map(id => ({
    id,
    name: members.get(id) ?? `Track #${id}${tracks ? " (not found)" : ""}`,
  }));
}

export function CollectionChoice({ effect }: { effect: Extract<NoteEffect, { type: "playlist" | "ambience" }> }) {
  const { tracks, error } = useActionTracks(effect.type, effect.id);
  if (effect.type === "playlist") {
    if (effect.trackIndex === undefined) return "Usual start";
    const track = tracks?.[effect.trackIndex];
    const number = `Track ${effect.trackIndex + 1}`;
    return track ? `${number} · ${track.name}` : `${number}${tracks || error ? " (unavailable)" : ""}`;
  }
  return effect.fileIds ? mixTracks(tracks, effect.fileIds).map(track => track.name).join(", ") : "Collection defaults";
}

interface MixOptionsProps {
  tracks?: AudioFile[];
  loading: boolean;
  error: Error | null;
  selected?: number[];
  onChoose: (fileIds?: number[]) => void;
}

export function MixOptions({ tracks, loading, error, selected, onChoose }: MixOptionsProps) {
  const [custom, setCustom] = useState(selected !== undefined);
  const [files, setFiles] = useState(selected ?? []);
  const defaults = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => defaults.current?.focus({ preventScroll: true }), []);

  const missing = tracks ? files.filter(id => !tracks.some(track => track.id === id)) : [];
  const options = [...(tracks ?? []), ...mixTracks(tracks, missing)];
  const selection = mixTracks(tracks, files).map(track => track.name).join(", ");

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const controls = [...event.currentTarget.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")]
      .filter(control => !control.disabled);
    const index = controls.findIndex(control => control === event.target);
    if (index < 0) return;
    event.preventDefault();
    const next = (index + (event.key === "ArrowDown" ? 1 : controls.length - 1)) % controls.length;
    controls[next]?.focus();
  };

  return (
    // The listener moves focus between the controls for the mix.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div className={styles.mix} onKeyDown={moveFocus}>
      <div className={styles.choices}>
        <Button size="sm" ref={defaults} onClick={() => onChoose()}>Use collection defaults</Button>
        <Button size="sm" aria-expanded={custom} onClick={() => setCustom(!custom)}>Custom mix</Button>
      </div>
      {custom && (
        <>
          <fieldset className={styles.mixTracks}>
            <legend>Tracks in the mix</legend>
            {options.map(track => (
              <label key={track.id} className={styles.checkbox}>
                <input
                  type="checkbox"
                  checked={files.includes(track.id)}
                  onChange={event => {
                    const checked = event.target.checked;
                    setFiles(current => checked ? [...current, track.id] : current.filter(id => id !== track.id));
                  }}
                />
                {track.name}
              </label>
            ))}
            {loading && <p className={styles.status} role="status">Loading tracks…</p>}
            {error && <p className={styles.status} role="status">Could not load tracks.</p>}
            {tracks?.length === 0 && <p className={styles.status}>This collection has no tracks.</p>}
          </fieldset>
          <p className={styles.status} role="status">{selection || "Select at least one track."}</p>
          <Button size="sm" variant="primary" disabled={files.length === 0 || missing.length > 0 || !tracks} onClick={() => onChoose(files)}>
            Use this mix
          </Button>
        </>
      )}
    </div>
  );
}
