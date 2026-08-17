// services/audio/events.ts

import mittModule, { type Emitter } from "mitt";

// mitt's index.d.ts is not marked as ESM, so under NodeNext TypeScript reads its default export as
// the CommonJS module object. Vite loads dist/mitt.mjs, whose default export is the function itself.
const mitt = mittModule as unknown as typeof mittModule.default;

/** All the event names your app will use */
export enum AudioEventTypes {
  // Generic
  VOLUME_CHANGE = "volume-change",

  // Playlist
  PLAYLIST_CHANGE = "playlist-change",
  PLAYLIST_TRACK_CHANGE = "playlist-track-change",
  PLAYLIST_STATE_CHANGE = "playlist-state-change",

  // Ambience
  AMBIENCE_COLLECTION_CHANGE = "ambience-collection-change",
  AMBIENCE_FILE_CHANGE = "ambience-file-change",

  // SFX
  SFX_FILE_CHANGE = "sfx-file-change",
  SFX_MACRO_CHANGE = "sfx-macro-change",

  // Preview in a picker
  PREVIEW_CHANGE = "preview-change",
}

type AudioEventMap = Record<AudioEventTypes, unknown>;

export const emitter: Emitter<AudioEventMap> = mitt<AudioEventMap>();

/** Subscribe to an event */
export function on(
  event: AudioEventTypes,
  handler: (payload?: unknown) => void
): void {
  emitter.on(event, handler);
}

/** Unsubscribe from an event */
export function off(
  event: AudioEventTypes,
  handler: (payload?: unknown) => void
): void {
  emitter.off(event, handler);
}

/** Emit an event with an arbitrary payload */
export function emit(
  event: AudioEventTypes,
  payload?: unknown
): void {
  emitter.emit(event, payload);
}
