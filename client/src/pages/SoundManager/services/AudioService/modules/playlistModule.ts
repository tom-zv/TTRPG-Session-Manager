import { Howl, HowlOptions } from "howler";
import { AudioEventTypes, emit } from "../events.js";
import { AudioCollection, AudioFile, isAudioFile } from "../../../types/AudioItem.js";
import { resolveAudioSource } from "../utils/pathResolvers.js";
import { getAudibleVolume, getVolume, setVolume } from "../volumeStore.js";
import { HowlFade } from "./howlFade.js";
import {
  PendingStart,
  releaseHowl,
  type PlaybackResult,
  type StartResult,
} from "./playbackSupport.js";

/** Skip delays after a failed track: an unresolvable source, and a media error. */
const SOURCE_ERROR_SKIP_MS = 100;
const MEDIA_ERROR_SKIP_MS = 1500;

const CROSSFADE_MS = 2000;
/** Pause and stop. */
const FADE_OUT_MS = 500;
/** How long a replaced track plays on while its successor loads. After that it fades out anyway. */
const MAX_HOLD_MS = 2000;

/** One attempt to load one track. Only the load in `this.load` may touch module state. */
type TrackLoad = {
  track: AudioFile;
  sound: TrackSound | null;
  failed: boolean;
};

type TrackSound = {
  howl: Howl;
  fade: HowlFade;
  /**
   * `starting` lasts from `play()` until Howler reports `play`. In that time Howler queues or drops
   * other calls, so the sound is left alone until it is `sounding`.
   */
  phase: "loading" | "paused" | "starting" | "sounding";
};

const playableTracks = (collection: AudioCollection): AudioFile[] =>
  (collection.items ?? []).filter(isAudioFile);

/**
 * Plays one playlist at a time, one track at a time. The loaded track is identified by playlist id
 * and file id; its index is derived from the current order, so edits to the playlist while it
 * plays (remove, reorder, add) leave the current track alone if it is still in the playlist.
 *
 * A track that is replaced or stopped while it sounds moves to `leaving`, where it fades out and is
 * released. It no longer counts for any state the module reports.
 */
export class PlaylistModule {
  private collectionId: number | null = null;
  private tracks: AudioFile[] = [];
  private trackId: number | null = null;
  /** Playback intent includes time spent loading the track. */
  private playing = false;
  private load: TrackLoad | null = null;
  private pending: PendingStart | null = null;
  private skipTimer: ReturnType<typeof setTimeout> | null = null;
  /** A full pass of consecutive track failures stops the playlist. */
  private failuresInPass = 0;
  /** Sounds on their way out. */
  private leaving = new Set<TrackSound>();
  /** The one in `leaving` that plays on until the next track starts. */
  private held: TrackSound | null = null;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Another playlist starts at `trackId` (or its first track). The loaded playlist with another
   * track switches to it and plays. The loaded playlist and track (or no track) pauses or resumes.
   */
  togglePlaylist(collection: AudioCollection, trackId?: number): Promise<PlaybackResult> {
    if (collection.id !== this.collectionId) return this.playPlaylist(collection, trackId);
    if (trackId !== undefined && trackId !== this.trackId) {
      const track = this.tracks.find((candidate) => candidate.id === trackId);
      if (!track) return Promise.resolve("failed");
      this.failuresInPass = 0;
      return this.startTrack(track, true);
    }
    if (this.playing) {
      this.pausePlaylist();
      return Promise.resolve("paused");
    }
    return this.resumePlaylist();
  }

  playPlaylist(collection: AudioCollection, trackId?: number): Promise<StartResult> {
    const tracks = playableTracks(collection);
    const first = trackId === undefined ? tracks[0] : tracks.find((track) => track.id === trackId);
    if (!first) return Promise.resolve("failed");

    this.collectionId = collection.id;
    this.tracks = tracks;
    this.trackId = null;
    this.failuresInPass = 0;
    emit(AudioEventTypes.PLAYLIST_CHANGE, { id: collection.id });

    return this.startTrack(first, true);
  }

  /**
   * The loaded playlist's tracks changed in the library. The current track keeps playing if it is
   * still there. If it was removed, the next surviving track in the previous order takes over in
   * the same play or pause state. An empty playlist stops.
   */
  syncPlaylist(collection: AudioCollection): void {
    if (collection.id !== this.collectionId) return;
    const previous = this.tracks;
    const tracks = playableTracks(collection);
    this.tracks = tracks;

    if (tracks.length === 0) {
      this.stopPlaylist();
      return;
    }
    if (this.trackId === null || tracks.some((track) => track.id === this.trackId)) {
      emit(AudioEventTypes.PLAYLIST_TRACK_CHANGE);
      return;
    }

    const remaining = new Set(tracks.map((track) => track.id));
    const from = previous.findIndex((track) => track.id === this.trackId);
    let successor = tracks[0];
    for (let step = 1; step <= previous.length; step += 1) {
      const candidate = previous[(from + step) % previous.length];
      if (remaining.has(candidate.id)) {
        successor = tracks.find((track) => track.id === candidate.id) ?? successor;
        break;
      }
    }
    void this.startTrack(successor, this.playing);
  }

  /** The playlist was deleted from the library. */
  handlePlaylistDeleted(collectionId: number): void {
    if (collectionId === this.collectionId) this.stopPlaylist();
  }

  pausePlaylist(): void {
    if (!this.playing) return;
    this.playing = false;
    this.clearSkip();
    this.fadeOutLeaving();
    const sound = this.load?.sound;
    // A sound that is still starting pauses once Howler reports it.
    if (sound?.phase === "sounding") {
      sound.fade.fadeTo(0, FADE_OUT_MS, () => {
        this.pauseSound(sound);
        emit(AudioEventTypes.PLAYLIST_STATE_CHANGE, false);
      });
    }
    this.settlePending("cancelled");
    emit(AudioEventTypes.PLAYLIST_STATE_CHANGE, false);
  }

  resumePlaylist(): Promise<PlaybackResult> {
    if (this.playing || this.trackId === null) return Promise.resolve("cancelled");
    const load = this.load;
    if (!load || load.failed) {
      const track = this.tracks.find((candidate) => candidate.id === this.trackId);
      if (!track) return Promise.resolve("failed");
      this.failuresInPass = 0;
      return this.startTrack(track, true);
    }

    this.playing = true;
    const pending = this.replacePending();
    emit(AudioEventTypes.PLAYLIST_STATE_CHANGE, true);
    // A track that is still loading plays when it is ready.
    const sound = load.sound;
    if (sound?.phase === "paused") {
      this.playSound(sound);
    } else if (sound?.phase === "sounding") {
      // It was still fading out.
      sound.fade.fadeTo(1, FADE_OUT_MS);
      this.settlePending("started");
    }
    return pending.promise;
  }

  /** Forget the playlist; what still sounds fades out. */
  stopPlaylist(): void {
    this.clearSkip();
    this.dropLoad(false);
    this.fadeOutLeaving();
    this.settlePending("cancelled");
    const wasLoaded = this.collectionId !== null;
    this.collectionId = null;
    this.tracks = [];
    this.trackId = null;
    this.playing = false;
    this.failuresInPass = 0;
    if (!wasLoaded) return;
    emit(AudioEventTypes.PLAYLIST_CHANGE, { id: null });
    emit(AudioEventTypes.PLAYLIST_TRACK_CHANGE);
    emit(AudioEventTypes.PLAYLIST_STATE_CHANGE, false);
  }

  nextTrack(): Promise<PlaybackResult> {
    this.failuresInPass = 0;
    return this.advance(1);
  }

  previousTrack(): Promise<PlaybackResult> {
    this.failuresInPass = 0;
    return this.advance(-1);
  }

  seek(position: number): void {
    this.load?.sound?.howl.seek(position);
  }

  /** The GM session ended: unload every sound at once, without fades. */
  reset(): void {
    this.stopPlaylist();
    for (const sound of [...this.leaving]) this.releaseSound(sound);
  }

  /** Silence the playlist, or return to its last audible volume. */
  toggleMute(): void {
    this.updateVolume(getVolume("playlist") === 0 ? getAudibleVolume("playlist") : 0);
  }

  updateVolume(volume: number): void {
    setVolume("playlist", volume);
    for (const sound of [this.load?.sound, ...this.leaving]) {
      if (sound?.phase === "sounding") sound.fade.apply();
    }
  }

  // State getters

  getCurrentPlaylistId(): number | null {
    return this.collectionId;
  }

  getCurrentTrackId(): number | null {
    return this.trackId;
  }

  /** Index of the current track in the current order, or -1. */
  getCurrentTrackIndex(): number {
    return this.tracks.findIndex((track) => track.id === this.trackId);
  }

  isPlaylistPlaying(): boolean {
    return this.playing;
  }

  getCurrentPlaylistPosition(): number {
    const howl = this.load?.sound?.howl;
    return howl && howl.state() === "loaded" ? (howl.seek() as number) : 0;
  }

  getDuration(): number {
    const howl = this.load?.sound?.howl;
    return howl && howl.state() === "loaded" ? howl.duration() : 0;
  }

  // Internals

  private advance(step: 1 | -1): Promise<PlaybackResult> {
    const count = this.tracks.length;
    const index = this.getCurrentTrackIndex();
    if (count === 0 || index < 0) return Promise.resolve("failed");
    const next = this.tracks[(index + step + count) % count];
    return this.startTrack(next, this.playing);
  }

  /**
   * Replace the loaded track. With `play` false the track loads paused. A track that is playing plays
   * on until the new one starts, then the two crossfade.
   */
  private startTrack(track: AudioFile, play: true): Promise<StartResult>;
  private startTrack(track: AudioFile, play: boolean): Promise<PlaybackResult>;
  private startTrack(track: AudioFile, play: boolean): Promise<PlaybackResult> {
    this.clearSkip();
    this.dropLoad(this.playing && play);

    const load: TrackLoad = { track, sound: null, failed: false };
    this.load = load;
    this.trackId = track.id;
    const wasPlaying = this.playing;
    this.playing = play;
    const pending = play ? this.replacePending() : null;
    if (!pending) this.settlePending("cancelled");

    emit(AudioEventTypes.PLAYLIST_TRACK_CHANGE);
    if (wasPlaying !== play) emit(AudioEventTypes.PLAYLIST_STATE_CHANGE, play);

    void this.openTrack(load);
    return pending ? pending.promise : Promise.resolve("paused");
  }

  private async openTrack(load: TrackLoad): Promise<void> {
    let source = "";
    try {
      source = await resolveAudioSource(load.track);
    } catch (error) {
      console.error("Could not resolve playlist track source:", error);
    }
    if (this.load !== load) return;
    if (!source) {
      console.error(`Could not resolve audio source for track ${load.track.name || load.track.id}. Skipping.`);
      this.trackFailed(load, SOURCE_ERROR_SKIP_MS);
      return;
    }

    const options: HowlOptions = {
      src: [source],
      volume: 0,
      html5: !!load.track.url,
      onplay: () => {
        if (this.load === load) this.soundStarted(sound);
      },
      onend: () => {
        this.releaseSound(sound);
        load.sound = null;
        if (this.load === load) void this.advance(1);
      },
      onload: () => {
        if (this.load !== load) return;
        sound.phase = "paused";
        if (this.playing) this.playSound(sound);
        // Duration is known only now.
        emit(AudioEventTypes.PLAYLIST_TRACK_CHANGE);
      },
      onloaderror: (_soundId, error) => {
        console.error(`Error loading track (${source}):`, error);
        this.trackFailed(load, MEDIA_ERROR_SKIP_MS);
      },
      onplayerror: (_soundId, error) => {
        console.error(`Error playing track (${source}):`, error);
        this.trackFailed(load, MEDIA_ERROR_SKIP_MS);
      },
    };

    const howl = new Howl(options);
    const sound: TrackSound = { howl, fade: new HowlFade(howl, () => getVolume("playlist")), phase: "loading" };
    load.sound = sound;
  }

  /** Start or resume a loaded sound: from silence while another track is leaving, else at once. */
  private playSound(sound: TrackSound): void {
    sound.fade.setLevel(this.leaving.size > 0 ? 0 : 1);
    sound.phase = "starting";
    sound.howl.play();
  }

  private pauseSound(sound: TrackSound): void {
    sound.howl.pause();
    sound.phase = "paused";
  }

  /** Howler reports that the loaded track plays. */
  private soundStarted(sound: TrackSound): void {
    if (!this.playing) {
      this.pauseSound(sound);
      return;
    }
    sound.phase = "sounding";
    this.failuresInPass = 0;
    this.releaseHeld();
    sound.fade.fadeTo(1, CROSSFADE_MS);
    this.settlePending("started");
  }

  /**
   * The current track cannot play. While playing, skip to the next track after `delayMs`, unless
   * every track has failed in a row: then the playlist stops.
   */
  private trackFailed(load: TrackLoad, delayMs: number): void {
    if (this.load !== load || load.failed) return;
    load.failed = true;
    if (load.sound) this.releaseSound(load.sound);
    load.sound = null;
    this.settlePending("failed");
    if (!this.playing) return;

    this.failuresInPass += 1;
    if (this.failuresInPass >= this.tracks.length) {
      console.warn(`No track of playlist ${this.collectionId} could be played; stopping.`);
      this.stopPlaylist();
      return;
    }
    this.clearSkip();
    this.skipTimer = setTimeout(() => {
      this.skipTimer = null;
      if (this.load === load && this.playing) void this.advance(1);
    }, delayMs);
  }

  /** Give up the loaded track. If it sounds it leaves: with `hold` once the next track starts, else now. */
  private dropLoad(hold: boolean): void {
    const sound = this.load?.sound;
    this.load = null;
    if (!sound) return;
    if (sound.phase !== "sounding") {
      this.releaseSound(sound);
      return;
    }
    this.leaving.add(sound);
    if (!hold) {
      this.fadeOut(sound, FADE_OUT_MS);
      return;
    }
    this.releaseHeld();
    this.held = sound;
    this.holdTimer = setTimeout(() => this.releaseHeld(), MAX_HOLD_MS);
  }

  /** Let the held track fade out. */
  private releaseHeld(): void {
    const sound = this.held;
    this.clearHold();
    if (sound) this.fadeOut(sound, CROSSFADE_MS);
  }

  private fadeOutLeaving(): void {
    this.clearHold();
    for (const sound of this.leaving) this.fadeOut(sound, FADE_OUT_MS);
  }

  private fadeOut(sound: TrackSound, fullRangeMs: number): void {
    sound.fade.fadeTo(0, fullRangeMs, () => this.releaseSound(sound));
  }

  private releaseSound(sound: TrackSound): void {
    if (this.held === sound) this.clearHold();
    this.leaving.delete(sound);
    sound.fade.cancel();
    releaseHowl(sound.howl);
  }

  private clearHold(): void {
    this.held = null;
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  private replacePending(): PendingStart {
    this.settlePending("cancelled");
    const pending = new PendingStart();
    this.pending = pending;
    return pending;
  }

  private settlePending(result: StartResult): void {
    const pending = this.pending;
    this.pending = null;
    pending?.settle(result);
  }

  private clearSkip(): void {
    if (this.skipTimer !== null) {
      clearTimeout(this.skipTimer);
      this.skipTimer = null;
    }
  }
}
