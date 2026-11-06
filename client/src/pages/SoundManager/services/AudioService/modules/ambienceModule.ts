import { Howl } from "howler";
import { AudioEventTypes, emit } from "../events.js";
import { AudioCollection, AudioFile, isAudioFile } from "../../../types/AudioItem.js";
import { resolveAudioSource } from "../utils/pathResolvers.js";
import { getVolume, setVolume } from "../volumeStore.js";
import {
  fadeVolume,
  PendingStart,
  releaseHowl,
  settleGroup,
  type PlaybackResult,
  type StartResult,
} from "./playbackSupport.js";

const FADE_IN_MS = 2000;
const FADE_OUT_MS = 1000;

/** One file of the running collection, from activation until it is stopped or fails. */
type AmbienceSound = {
  file: AudioFile;
  /** The file's own volume; the Howl plays at base × ambience master. */
  baseVolume: number;
  howl: Howl | null;
  /** True once Howler reports playback for this file. */
  isPlaying: boolean;
  pending: PendingStart;
};

/**
 * Runs one ambience collection at a time. Each active file loops; a sound is owned from the moment
 * its activation is registered, before its source resolves, so deactivating or stopping in the
 * meantime keeps it from starting.
 */
export class AmbienceModule {
  private runningCollectionId: number | null = null;
  /** Sounds owned by the running collection, keyed by file ID, including pending starts. */
  private sounds = new Map<number, AmbienceSound>();
  /** Stopped sounds still fading out; reset unloads them at once. */
  private fadingSounds = new Map<Howl, ReturnType<typeof setTimeout>>();

  /**
   * Stop the running collection, or start this one with every file whose `active` flag is set.
   * A collection without active files runs silent.
   */
  toggleCollection(collection: AudioCollection): Promise<PlaybackResult> {
    if (collection.id === this.runningCollectionId) {
      this.stopAmbienceCollection();
      return Promise.resolve("stopped");
    }
    return this.playAmbienceCollection(collection);
  }

  playAmbienceCollection(collection: AudioCollection): Promise<StartResult> {
    this.stopAmbienceCollection();
    this.runningCollectionId = collection.id;
    emit(AudioEventTypes.AMBIENCE_COLLECTION_CHANGE, collection.id);

    const active = (collection.items ?? []).filter((item): item is AudioFile => isAudioFile(item) && !!item.active);
    return settleGroup(active.map((file) => this.startSound(file)));
  }

  stopAmbienceCollection(): void {
    for (const sound of this.sounds.values()) this.stopSound(sound);
    this.sounds.clear();
    const wasRunning = this.runningCollectionId !== null;
    this.runningCollectionId = null;
    if (!wasRunning) return;
    emit(AudioEventTypes.AMBIENCE_FILE_CHANGE);
    emit(AudioEventTypes.AMBIENCE_COLLECTION_CHANGE, null);
  }

  /** A file was marked active. It starts only if its collection is the running one. */
  activateAmbienceFile(collectionId: number, file: AudioFile): Promise<PlaybackResult> {
    if (collectionId !== this.runningCollectionId) return Promise.resolve("stopped");
    return this.startSound(file);
  }

  /** Cancel a pending start or fade out a playing file when it is marked inactive. */
  deactivateAmbienceFile(collectionId: number, fileId: number): void {
    if (collectionId !== this.runningCollectionId) return;
    const sound = this.sounds.get(fileId);
    if (!sound) return;
    this.sounds.delete(fileId);
    this.stopSound(sound);
    emit(AudioEventTypes.AMBIENCE_FILE_CHANGE);
  }

  setFileVolume(collectionId: number, fileId: number, volume: number): void {
    if (volume < 0 || volume > 1 || collectionId !== this.runningCollectionId) return;
    const sound = this.sounds.get(fileId);
    if (!sound) return;
    sound.baseVolume = volume;
    sound.howl?.volume(this.targetVolume(sound));
  }

  setMasterVolume(volume: number): void {
    if (volume < 0 || volume > 1) return;
    setVolume("ambience", volume);
    for (const sound of this.sounds.values()) sound.howl?.volume(this.targetVolume(sound));
  }

  /** The GM session ended: cancel pending sounds and unload every sound at once, without fades. */
  reset(): void {
    for (const sound of this.sounds.values()) {
      sound.pending.settle("cancelled");
      if (sound.howl) releaseHowl(sound.howl);
    }
    for (const [howl, timer] of this.fadingSounds) {
      clearTimeout(timer);
      releaseHowl(howl);
    }
    this.fadingSounds.clear();
    this.sounds.clear();
    this.runningCollectionId = null;
    emit(AudioEventTypes.AMBIENCE_FILE_CHANGE);
    emit(AudioEventTypes.AMBIENCE_COLLECTION_CHANGE, null);
  }

  // State getters

  isAmbienceFilePlaying(fileId: number): boolean {
    return !!this.sounds.get(fileId)?.isPlaying;
  }

  get currentCollectionId(): number | undefined {
    return this.runningCollectionId ?? undefined;
  }

  /** Files whose playback has started. */
  get playingFileIds(): number[] {
    return [...this.sounds.values()].filter((sound) => sound.isPlaying).map((sound) => sound.file.id);
  }

  get volume(): number {
    return getVolume("ambience");
  }

  // Internals

  private targetVolume(sound: AmbienceSound): number {
    return sound.baseVolume * getVolume("ambience");
  }

  private startSound(file: AudioFile): Promise<StartResult> {
    const existing = this.sounds.get(file.id);
    if (existing) return existing.pending.promise;

    const sound: AmbienceSound = {
      file,
      baseVolume: file.volume ?? 1,
      howl: null,
      isPlaying: false,
      pending: new PendingStart(),
    };
    this.sounds.set(file.id, sound);
    void this.openSound(sound);
    return sound.pending.promise;
  }

  private owns(sound: AmbienceSound): boolean {
    return this.sounds.get(sound.file.id) === sound;
  }

  private async openSound(sound: AmbienceSound): Promise<void> {
    let source = "";
    try {
      source = await resolveAudioSource(sound.file);
    } catch (error) {
      console.error("Could not resolve ambience source:", error);
    }
    if (!this.owns(sound)) return;
    if (!source) {
      console.warn(`Could not resolve audio source for ambience file ${sound.file.name || sound.file.id}`);
      this.soundFailed(sound);
      return;
    }

    const howl = new Howl({
      src: [source],
      volume: 0,
      html5: true,
      loop: true,
      onplay: () => {
        if (!this.owns(sound) || sound.isPlaying) return;
        sound.isPlaying = true;
        sound.pending.settle("started");
        emit(AudioEventTypes.AMBIENCE_FILE_CHANGE);
      },
      onloaderror: (_soundId, error) => {
        console.error(`Error loading ambience file ${sound.file.name || sound.file.id}:`, error);
        this.soundFailed(sound);
      },
      onplayerror: (_soundId, error) => {
        console.error(`Error playing ambience file ${sound.file.name || sound.file.id}:`, error);
        this.soundFailed(sound);
      },
    });
    sound.howl = howl;
    howl.play();
    fadeVolume(howl, 0, this.targetVolume(sound), FADE_IN_MS);
  }

  /** One file failed; its siblings keep playing. */
  private soundFailed(sound: AmbienceSound): void {
    if (!this.owns(sound)) return;
    this.sounds.delete(sound.file.id);
    if (sound.howl) releaseHowl(sound.howl);
    sound.howl = null;
    sound.pending.settle("failed");
    if (sound.isPlaying) emit(AudioEventTypes.AMBIENCE_FILE_CHANGE);
  }

  /** The caller has already dropped `sound` from `sounds`. */
  private stopSound(sound: AmbienceSound): void {
    sound.pending.settle("cancelled");
    const { howl, isPlaying } = sound;
    sound.howl = null;
    sound.isPlaying = false;
    if (!howl) return;

    const volume = howl.volume() as number;
    if (!isPlaying || volume === 0) {
      releaseHowl(howl);
      return;
    }

    // Howler also emits "fade" when this fade cancels the fade-in.
    const timer = setTimeout(() => {
      this.fadingSounds.delete(howl);
      releaseHowl(howl);
    }, FADE_OUT_MS);
    this.fadingSounds.set(howl, timer);
    howl.fade(volume, 0, FADE_OUT_MS);
  }
}
