import { Howl } from "howler";
import { isAudioFile, type AudioFile, type AudioMacro } from "../../../types/AudioItem.js";
import { AudioEventTypes, emit } from "../events.js";
import { resolveAudioSource } from "../utils/pathResolvers.js";
import { getVolume, type AudioCategory } from "../volumeStore.js";
import { releaseHowl } from "./playbackSupport.js";

type Preview = {
  key: string;
  /** Members' sounds, each with its delayed start while that is still waiting. */
  howls: Map<Howl, ReturnType<typeof setTimeout> | undefined>;
  /** Members that have not ended or failed yet. */
  remaining: number;
  hasPlayed: boolean;
};

/**
 * Listening to a sound before using it. One preview plays at a time, on its own Howls, so it never
 * stops or replaces the playlist, the ambience or an sfx, and they do not know about it.
 */
export class PreviewModule {
  private current: Preview | null = null;
  private failed: string | null = null;

  /** Plays the item, or stops it when it is the one playing. `key` names it in `playingKey`. */
  toggle(key: string, item: AudioFile | AudioMacro, category: AudioCategory): void {
    const wasPlaying = this.playingKey === key;
    this.stop();
    if (wasPlaying) return;

    const files = isAudioFile(item) ? [item] : (item.items ?? []).filter(isAudioFile);
    if (files.length === 0) {
      this.failed = key;
    } else {
      const preview: Preview = { key, howls: new Map(), remaining: files.length, hasPlayed: false };
      this.current = preview;
      const volume = getVolume(category) * (isAudioFile(item) ? 1 : item.volume ?? 1);
      const startedAt = Date.now();
      for (const file of files) void this.open(preview, file, volume * (file.volume ?? 1), startedAt);
    }
    emit(AudioEventTypes.PREVIEW_CHANGE);
  }

  /** Also forgets a failed preview. */
  stop(): void {
    const preview = this.current;
    if (!preview && this.failed === null) return;
    this.current = null;
    this.failed = null;
    preview?.howls.forEach((timer, howl) => {
      clearTimeout(timer);
      releaseHowl(howl);
    });
    emit(AudioEventTypes.PREVIEW_CHANGE);
  }

  get playingKey(): string | null {
    return this.current?.key ?? null;
  }

  /** The last preview, when nothing of it could be played. */
  get failedKey(): string | null {
    return this.failed;
  }

  private async open(preview: Preview, file: AudioFile, volume: number, startedAt: number): Promise<void> {
    const source = await resolveAudioSource(file).catch(() => "");
    if (this.current !== preview) return;
    if (!source) {
      this.memberDone(preview);
      return;
    }

    const finish = () => {
      if (this.current !== preview || !preview.howls.has(howl)) return;
      // A member that fails while still waiting must not be started later.
      clearTimeout(preview.howls.get(howl));
      preview.howls.delete(howl);
      releaseHowl(howl);
      this.memberDone(preview);
    };
    const howl = new Howl({
      src: [source],
      volume,
      // Streamed: decoding an hour of music first would take seconds and a lot of memory.
      html5: true,
      onplay: () => {
        preview.hasPlayed = true;
      },
      onend: finish,
      onloaderror: finish,
      onplayerror: finish,
    });
    const wait = (file.delay ?? 0) - (Date.now() - startedAt);
    preview.howls.set(howl, wait > 0 ? setTimeout(() => howl.play(), wait) : undefined);
    if (wait <= 0) howl.play();
  }

  private memberDone(preview: Preview): void {
    preview.remaining -= 1;
    if (preview.remaining > 0) return;
    this.current = null;
    this.failed = preview.hasPlayed ? null : preview.key;
    emit(AudioEventTypes.PREVIEW_CHANGE);
  }
}
