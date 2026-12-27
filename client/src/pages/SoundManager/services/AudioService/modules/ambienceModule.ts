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

/** How applying a mix ended: the files that could not start. */
export type MixResult = { failed: AudioFile[] };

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
  /** True while the running collection plays a mix a cue chose instead of its saved defaults. */
  private customMix = false;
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
    this.customMix = false;
    emit(AudioEventTypes.AMBIENCE_COLLECTION_CHANGE, collection.id);

    return settleGroup(this.defaultFiles(collection).map((file) => this.startSound(file)));
  }

  /**
   * Make exactly `files` of `collection` sound, without writing their saved `active` flags.
   * The same collection keeps matching loops, starts the missing files and fades out the rest;
   * another collection replaces the running one. Resolves with the files that failed to start.
   */
  async applyMix(collection: AudioCollection, files: AudioFile[]): Promise<MixResult> {
    return this.reconcile(collection, files, true);
  }

  /** Make the collection's saved defaults sound again after a custom mix, keeping matching loops. */
  async applyDefaults(collection: AudioCollection): Promise<MixResult> {
    return this.reconcile(collection, this.defaultFiles(collection), false);
  }

  stopAmbienceCollection(): void {
    for (const sound of this.sounds.values()) this.stopSound(sound);
    this.sounds.clear();
    const wasRunning = this.runningCollectionId !== null;
    this.runningCollectionId = null;
    this.customMix = false;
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

  /** Files were deleted from the library: fade them out, whichever scene runs. */
  stopDeletedFiles(fileIds: readonly number[]): void {
    const { runningCollectionId } = this;
    if (runningCollectionId === null) return;
    for (const id of fileIds) this.deactivateAmbienceFile(runningCollectionId, id);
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
    this.customMix = false;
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

  /** Files of the running collection's current custom mix, or null when it plays its defaults. */
  get mixFileIds(): number[] | null {
    return this.customMix ? [...this.sounds.keys()] : null;
  }

  get volume(): number {
    return getVolume("ambience");
  }

  // Internals

  private defaultFiles(collection: AudioCollection): AudioFile[] {
    return (collection.items ?? []).filter((item): item is AudioFile => isAudioFile(item) && !!item.active);
  }

  private async reconcile(collection: AudioCollection, files: AudioFile[], custom: boolean): Promise<MixResult> {
    if (collection.id !== this.runningCollectionId) {
      this.stopAmbienceCollection();
      this.runningCollectionId = collection.id;
      emit(AudioEventTypes.AMBIENCE_COLLECTION_CHANGE, collection.id);
    }
    const mixChanged = this.customMix !== custom;
    this.customMix = custom;

    const wanted = new Set(files.map((file) => file.id));
    let stopped = false;
    for (const [id, sound] of [...this.sounds]) {
      if (wanted.has(id)) continue;
      this.sounds.delete(id);
      this.stopSound(sound);
      stopped = true;
    }
    if (stopped || mixChanged) emit(AudioEventTypes.AMBIENCE_FILE_CHANGE);

    // A retained file returns its existing start, so only the missing ones begin playing.
    const results = await Promise.all(files.map((file) => this.startSound(file)));
    const failed = files.filter((_, index) => results[index] === "failed");
    return { failed };
  }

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
    // Pending files already belong to the custom mix, even before Howler reports play.
    if (this.customMix) emit(AudioEventTypes.AMBIENCE_FILE_CHANGE);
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
    if (sound.isPlaying || this.customMix) emit(AudioEventTypes.AMBIENCE_FILE_CHANGE);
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
