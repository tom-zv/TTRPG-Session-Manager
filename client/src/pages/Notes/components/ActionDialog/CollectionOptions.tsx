import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { FiCheck, FiX } from "react-icons/fi";
import type { NoteEffect } from "shared/domain/notes/types.js";
import { Button } from "src/components/Button/Button.js";
import { useGetCollectionById } from "src/pages/SoundManager/api/collections/useCollectionQueries.js";
import { isAudioFile, type AudioFile } from "src/pages/SoundManager/types/AudioItem.js";
import { highlightMatch, KeyHintBar, modifierKeyLabel } from "./pickerMeta.js";
import styles from "./ActionDialog.module.css";

export function useActionTracks(type: "playlist" | "ambience", id: number): {
  tracks: AudioFile[] | undefined;
  loading: boolean;
  error: Error | null;
} {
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

export function CollectionChoice({ effect }: { effect: Extract<NoteEffect, { type: "playlist" | "ambience" }> }): ReactNode {
  const { tracks, error } = useActionTracks(effect.type, effect.id);
  if (effect.type === "playlist") {
    if (effect.trackIndex === undefined) return "Usual start";
    const track = tracks?.[effect.trackIndex];
    const number = `Track ${effect.trackIndex + 1}`;
    return track ? `${number} · ${track.name}` : `${number}${tracks || error ? " (unavailable)" : ""}`;
  }
  return effect.fileIds ? mixTracks(tracks, effect.fileIds).map(track => track.name).join(", ") : "Collection defaults";
}

export interface MixOptionsProps {
  tracks?: AudioFile[];
  loading: boolean;
  error: Error | null;
  selected?: number[];
  footerAction?: ReactNode;
  onChoose: (fileIds?: number[]) => void;
}

type MixMode = "defaults" | "custom";

function keepInView(container: HTMLElement, element: Element) {
  const viewport = container.getBoundingClientRect();
  const row = element.getBoundingClientRect();
  if (row.bottom > viewport.bottom) container.scrollTop += row.bottom - viewport.bottom;
  else if (row.top < viewport.top) container.scrollTop += row.top - viewport.top;
}

export function MixOptions({ tracks, loading, error, selected, footerAction, onChoose }: MixOptionsProps) {
  const [mode, setMode] = useState<MixMode>(selected !== undefined ? "custom" : "defaults");
  // Kept while switching modes, so a custom mix survives a look at the defaults.
  const [files, setFiles] = useState<number[]>(selected ?? []);
  const [filter, setFilter] = useState("");
  const [activeId, setActiveId] = useState<number | null>(null);
  const initialMode = useRef(mode);
  const defaultsRadioRef = useRef<HTMLButtonElement>(null);
  const customRadioRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const mixListId = useId();
  const captionId = useId();

  const term = filter.trim().toLowerCase();
  const filtered = (tracks ?? []).filter(track => track.name.toLowerCase().includes(term));
  const foundIndex = filtered.findIndex(track => track.id === activeId);
  const activeIndex = foundIndex >= 0 ? foundIndex : 0;
  const activeTrack = filtered.at(activeIndex);
  const activeOptionDomId = activeTrack ? `${mixListId}-${activeTrack.id}` : undefined;
  const missing = tracks ? files.filter(id => !tracks.some(track => track.id === id)) : [];
  const selection = mixTracks(tracks, files).map(track => track.name).join(", ");
  const canUseMix = files.length > 0 && missing.length === 0 && Boolean(tracks);
  const mod = modifierKeyLabel();

  useLayoutEffect(() => {
    const radio = initialMode.current === "custom" ? customRadioRef.current : defaultsRadioRef.current;
    radio?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || !activeOptionDomId) return;
    const element = document.getElementById(activeOptionDomId);
    if (element && body.contains(element)) keepInView(body, element);
  }, [activeOptionDomId]);

  const toggleTrack = (id: number) => {
    setFiles(current => (current.includes(id) ? current.filter(file => file !== id) : [...current, id]));
    setActiveId(id);
  };
  const removeTrack = (id: number) => setFiles(current => current.filter(file => file !== id));

  /** Moves the active track; Home and End only apply where there is no caret to move. */
  const moveActive = (key: string, withEnds: boolean): boolean => {
    let next: number;
    if (key === "ArrowDown") next = activeIndex + 1;
    else if (key === "ArrowUp") next = activeIndex - 1;
    else if (withEnds && key === "Home") next = 0;
    else if (withEnds && key === "End") next = filtered.length - 1;
    else return false;
    const track = filtered.at(Math.max(0, Math.min(next, filtered.length - 1)));
    if (track) setActiveId(track.id);
    return true;
  };

  const selectMode = (next: MixMode) => {
    setMode(next);
    (next === "custom" ? customRadioRef : defaultsRadioRef).current?.focus();
  };

  const onModeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    selectMode(mode === "defaults" ? "custom" : "defaults");
  };

  const onFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (moveActive(event.key, false)) {
      event.preventDefault();
    } else if (event.key === "Enter" && activeTrack) {
      event.preventDefault();
      toggleTrack(activeTrack.id);
    }
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (moveActive(event.key, true)) {
      event.preventDefault();
    } else if ((event.key === " " || event.key === "Enter") && activeTrack) {
      event.preventDefault();
      toggleTrack(activeTrack.id);
    }
  };

  const onShellKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
    if (mode === "defaults") {
      event.preventDefault();
      onChoose();
    } else if (canUseMix) {
      event.preventDefault();
      onChoose(files);
    }
  };

  let listNotice: string | undefined;
  if (loading) listNotice = "Loading tracks…";
  else if (error) listNotice = "Could not load tracks.";
  else if (tracks?.length === 0) listNotice = "This collection has no tracks.";
  else if (tracks && filtered.length === 0) listNotice = "No tracks match the filter.";

  return (
    // The listener confirms the mix with Ctrl or ⌘ + Enter from any control inside it.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div className={styles.mixShell} onKeyDown={onShellKeyDown}>
      {/* Arrow keys move between the two radios, as in a native radio group. */}
      {/* eslint-disable-next-line jsx-a11y/interactive-supports-focus */}
      <div className={styles.segmentedControl} role="radiogroup" aria-label="Ambience mode" onKeyDown={onModeKeyDown}>
        <button
          ref={defaultsRadioRef}
          type="button"
          role="radio"
          aria-checked={mode === "defaults"}
          aria-label="Collection defaults"
          aria-describedby={`${captionId}-defaults`}
          tabIndex={mode === "defaults" ? 0 : -1}
          className={styles.segment}
          onClick={() => setMode("defaults")}
        >
          <span className={styles.segmentTitle}>Collection defaults</span>
          <span id={`${captionId}-defaults`} className={styles.segmentCaption}>Saved active layers</span>
        </button>
        <button
          ref={customRadioRef}
          type="button"
          role="radio"
          aria-checked={mode === "custom"}
          aria-label="Custom mix"
          aria-describedby={`${captionId}-custom`}
          tabIndex={mode === "custom" ? 0 : -1}
          className={styles.segment}
          onClick={() => setMode("custom")}
        >
          <span className={styles.segmentTitle}>
            Custom mix
            {files.length > 0 && <span className={styles.segmentCount} aria-hidden="true">{files.length}</span>}
          </span>
          <span id={`${captionId}-custom`} className={styles.segmentCaption}>Pick specific tracks</span>
        </button>
      </div>
      {mode === "defaults" ? (
        <div className={styles.body}>
          <div className={styles.defaultsCard}>
            <p>Plays the collection&apos;s saved active ambience layers.</p>
            <Button size="sm" variant="primary" onClick={() => onChoose()}>Use defaults</Button>
          </div>
        </div>
      ) : (
        <>
          <div className={styles.mixFilterBar}>
            <input
              className={styles.mixFilterInput}
              type="text"
              role="combobox"
              aria-label="Filter ambience tracks"
              aria-autocomplete="list"
              aria-expanded="true"
              aria-controls={mixListId}
              aria-activedescendant={activeOptionDomId}
              placeholder="Filter tracks…"
              value={filter}
              onChange={event => {
                setFilter(event.target.value);
                setActiveId(null);
              }}
              onKeyDown={onFilterKeyDown}
            />
            <span className={styles.mixSelectedCount} role="status">{files.length} selected</span>
          </div>
          <div ref={bodyRef} className={styles.body}>
            <ul
              id={mixListId}
              role="listbox"
              aria-multiselectable="true"
              aria-label="Ambience tracks"
              aria-activedescendant={activeOptionDomId}
              tabIndex={0}
              className={styles.mixList}
              onKeyDown={onListKeyDown}
            >
              {filtered.map(track => {
                const checked = files.includes(track.id);
                return (
                  // The listbox and the filter own keyboard focus through aria-activedescendant.
                  // eslint-disable-next-line jsx-a11y/click-events-have-key-events
                  <li
                    key={track.id}
                    id={`${mixListId}-${track.id}`}
                    role="option"
                    aria-selected={checked}
                    data-active={track.id === activeTrack?.id ? "true" : undefined}
                    className={styles.mixRow}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => toggleTrack(track.id)}
                  >
                    <span className={styles.mixCheck} aria-hidden="true">{checked && <FiCheck />}</span>
                    <span className={styles.mixTrackName}>{highlightMatch(track.name, filter, styles.matchHighlight)}</span>
                  </li>
                );
              })}
            </ul>
            {listNotice && <p className={styles.status} role="status">{listNotice}</p>}
            {missing.length > 0 && (
              <div className={styles.unavailableSection}>
                <p className={styles.unavailableHeading}>Unavailable tracks</p>
                <ul className={styles.mixList} aria-label="Unavailable tracks">
                  {missing.map(id => (
                    <li key={id} className={`${styles.mixRow} ${styles.mixRowUnavailable}`}>
                      <span className={styles.mixCheck} aria-hidden="true"><FiX /></span>
                      <span className={styles.mixTrackName}>Track #{id} (unavailable)</span>
                      <Button
                        size="sm"
                        variant="danger-ghost"
                        aria-label={`Remove unavailable track #${id}`}
                        onClick={() => removeTrack(id)}
                      >
                        Remove
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <div className={styles.mixFooter}>
            <p className={styles.mixSummary} role="status">
              {missing.length > 0 ? "Remove unavailable tracks to use this mix." : selection || "Select at least one track."}
            </p>
            <Button size="sm" variant="primary" disabled={!canUseMix} onClick={() => onChoose(files)}>Use mix</Button>
          </div>
        </>
      )}
      <div className={styles.footer}>
        <KeyHintBar
          hints={mode === "defaults"
            ? [{ keys: ["←", "→"], label: "Mode" }, { keys: [mod, "↵"], label: "Use defaults" }]
            : [{ keys: ["↵"], label: "Toggle" }, { keys: [mod, "↵"], label: "Use mix" }]}
        />
        {footerAction && <div className={styles.footerActions}>{footerAction}</div>}
      </div>
    </div>
  );
}
