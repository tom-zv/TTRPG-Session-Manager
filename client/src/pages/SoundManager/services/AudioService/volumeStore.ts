import { emit, AudioEventTypes } from "./events.js";

export type AudioCategory = "playlist" | "ambience" | "sfx";

const isVolume = (volume: number) => volume >= 0 && volume <= 1;

const volumeKey = (category: AudioCategory) => `soundManager.volume.${category}`;
const audibleVolumeKey = (category: AudioCategory) => `soundManager.audibleVolume.${category}`;

// localStorage may be blocked or hold anything, and the volumes must work without it.
const readStored = (key: string): number | null => {
  try {
    const volume = parseFloat(localStorage.getItem(key) ?? "");
    return isVolume(volume) ? volume : null;
  } catch {
    return null;
  }
};

const writeStored = (key: string, volume: number) => {
  try {
    localStorage.setItem(key, String(volume));
  } catch {
    // Not remembered; the volume still applies until the page reloads.
  }
};

/** Read once, when the module loads, so the remembered volumes apply before the first sound. */
const readLevels = (category: AudioCategory) => ({
  current: readStored(volumeKey(category)) ?? 1,
  /** The last volume above zero. */
  audible: readStored(audibleVolumeKey(category)) || 1,
});

/** Master volumes, remembered in this browser. */
const volumeLevels = {
  playlist: readLevels("playlist"),
  ambience: readLevels("ambience"),
  sfx: readLevels("sfx"),
};

// Get volume for a category
export function getVolume(category: AudioCategory): number {
  return volumeLevels[category].current;
}

/** The volume to return to on unmute. */
export function getAudibleVolume(category: AudioCategory): number {
  return volumeLevels[category].audible;
}

// Set volume for a category and emit change event
export function setVolume(category: AudioCategory, volume: number): void {
  if (!isVolume(volume)) return;

  const levels = volumeLevels[category];
  levels.current = volume;
  writeStored(volumeKey(category), volume);
  if (volume > 0) {
    levels.audible = volume;
    writeStored(audibleVolumeKey(category), volume);
  }

  // Emit volume change event

  emit(AudioEventTypes.VOLUME_CHANGE, { category, volume });
}
