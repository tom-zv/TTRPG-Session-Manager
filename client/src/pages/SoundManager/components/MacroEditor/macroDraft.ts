import { formatDuration } from "src/components/Picker/soundTree.js";
import type { MacroWrite } from "shared/DTO/audio/collections.js";
import { isAudioFile, type AudioFile, type AudioMacro } from "../../types/AudioItem.js";

export const MAX_NAME_LENGTH = 64;
const MAX_DELAY_MS = 2_147_483_647;

/** One sound of the draft. The delay stays text, so a half-typed number is not rewritten. */
export interface DraftLayer {
  file: AudioFile;
  delay: string;
  volume: number;
}

export interface MacroDraft {
  name: string;
  description: string;
  icon: string | null;
  volume: number;
  layers: DraftLayer[];
}

export const emptyDraft: MacroDraft = { name: "", description: "", icon: null, volume: 1, layers: [] };

export const draftLayer = (file: AudioFile, delay = 0, volume = 1): DraftLayer => ({
  file,
  delay: String(delay),
  volume,
});

export const draftOf = (macro: AudioMacro): MacroDraft => ({
  name: macro.name,
  description: macro.description ?? "",
  icon: macro.icon ?? null,
  volume: macro.volume,
  layers: (macro.items ?? []).filter(isAudioFile).map((file) => draftLayer(file, file.delay ?? 0, file.volume ?? 1)),
});

/** The delay in whole milliseconds, or null while the text is not one. */
export function delayOf({ delay }: DraftLayer): number | null {
  const value = Number(delay);
  return delay.trim() !== "" && Number.isInteger(value) && value >= 0 && value <= MAX_DELAY_MS ? value : null;
}

export const nudged = (layer: DraftLayer, by: number) =>
  String(Math.min(MAX_DELAY_MS, Math.max(0, (delayOf(layer) ?? 0) + by)));

/** The server counts the trimmed name in code points. */
const nameLength = (name: string) => [...name.trim()].length;

export function nameError({ name }: MacroDraft): string | undefined {
  const length = nameLength(name);
  if (length === 0) return "Enter a name.";
  if (length > MAX_NAME_LENGTH) return `Use at most ${MAX_NAME_LENGTH} characters; this name has ${length}.`;
}

export const isComplete = (draft: MacroDraft) =>
  !nameError(draft) && draft.layers.every((layer) => delayOf(layer) !== null);

/** The layer's sound as it plays in the mix. */
export const layerFile = (layer: DraftLayer): AudioFile => ({
  ...layer.file,
  delay: delayOf(layer) ?? 0,
  volume: layer.volume,
});

/** Seconds from the start until the last sound is over. */
export const mixLength = (layers: DraftLayer[]) =>
  Math.max(0, ...layers.map((layer) => (delayOf(layer) ?? 0) / 1000 + layer.file.duration));

export const formatSeconds = (seconds: number) =>
  seconds < 60 ? `${Number(seconds.toFixed(1))} s` : formatDuration(Math.round(seconds)) ?? "";

const itemsOf = (draft: MacroDraft) =>
  draft.layers.map((layer) => ({ fileId: layer.file.id, delay: delayOf(layer) ?? 0, volume: layer.volume }));

const layersKey = (draft: MacroDraft) =>
  JSON.stringify(draft.layers.map(({ file, delay, volume }) => [file.id, delay, volume]).sort(([a], [b]) => Number(a) - Number(b)));

/** Only what differs from `saved`, so an untouched field cannot overwrite a newer value. */
export function changesOf(draft: MacroDraft, saved: MacroDraft): MacroWrite {
  const write: MacroWrite = {};
  if (draft.name.trim() !== saved.name.trim()) write.name = draft.name.trim();
  if (draft.description.trim() !== saved.description.trim()) write.description = draft.description.trim() || null;
  if (draft.icon !== saved.icon) write.icon = draft.icon;
  if (draft.volume !== saved.volume) write.volume = draft.volume;
  if (layersKey(draft) !== layersKey(saved)) write.items = itemsOf(draft);
  return write;
}

export const createOf = (draft: MacroDraft): MacroWrite => ({
  name: draft.name.trim(),
  description: draft.description.trim() || null,
  icon: draft.icon,
  volume: draft.volume,
  items: itemsOf(draft),
});
