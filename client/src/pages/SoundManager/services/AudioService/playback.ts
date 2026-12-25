import { AmbienceModule } from "./modules/ambienceModule.js";
import { PlaylistModule } from "./modules/playlistModule.js";
import { PreviewModule } from "./modules/previewModule.js";
import { SfxModule } from "./modules/sfxModule.js";
import { KeyedDebouncer } from "./pendingSaves.js";

/*
 * The session playback, outside React. `AudioProvider` (through the module hooks) and GM
 * teardown (`session.ts`) reach the same instances here. Components use the context hooks in
 * `AudioContext.tsx` instead.
 */
export const playlistModule = new PlaylistModule();
export const ambienceModule = new AmbienceModule();
export const sfxModule = new SfxModule();
export const previewModule = new PreviewModule();

/** Delay between the last volume change of a target and its save. */
export const VOLUME_SAVE_DELAY_MS = 800;

/** Volume saves waiting for their debounce, keyed by persisted target. */
export const pendingVolumeSaves = new KeyedDebouncer();

/** A macro was deleted from the library: stop it and drop the volume save waiting for it. */
export function forgetDeletedMacro(id: number): void {
  pendingVolumeSaves.cancel(`macro:${id}`);
  sfxModule.stopMacro(id);
}
