import { Howl, HowlOptions } from "howler";
import { AudioEventTypes, emit } from "../events.js";
import { AudioCollection, AudioFile, isAudioFile } from "../../../types/AudioItem.js";
import { resolveAudioSource } from "../utils/pathResolvers.js";
import { getVolume, setVolume } from "../volumeStore.js";
import {
  isYouTubeUrl,
  PendingStart,
  releaseHowl,
  type PlaybackResult,
  type StartResult,
} from "./playbackSupport.js";

/** Skip delays after a failed track: an unresolvable source, and a media error. */
const SOURCE_ERROR_SKIP_MS = 100;
const MEDIA_ERROR_SKIP_MS = 1500;

/** One attempt to load one track. Only the load in `this.load` may touch module state. */
type TrackLoad = {
  track: AudioFile;
  howl: Howl | null;
  state: "resolving" | "ready" | "failed";
};

const playableTracks = (collection: AudioCollection): AudioFile[] =>
  (collection.items ?? []).filter(isAudioFile);

/**
 * Plays one playlist at a time, one track at a time. The loaded track is identified by playlist id
 * and file id; its index is derived from the current order, so edits to the playlist while it
 * plays (remove, reorder, add) leave the current track alone if it is still in the playlist.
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

    this.stopPlaylist();
    this.collectionId = collection.id;
    this.tracks = tracks;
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
    this.load?.howl?.pause();
    this.settlePending("cancelled");
    emit(AudioEventTypes.PLAYLIST_STATE_CHANGE, false);
  }

  resumePlaylist(): Promise<PlaybackResult> {
    if (this.playing || this.trackId === null) return Promise.resolve("cancelled");
    const load = this.load;
    if (!load || load.state === "failed") {
      const track = this.tracks.find((candidate) => candidate.id === this.trackId);
      if (!track) return Promise.resolve("failed");
      this.failuresInPass = 0;
      return this.startTrack(track, true);
    }

    this.playing = true;
    const pending = this.replacePending();
    emit(AudioEventTypes.PLAYLIST_STATE_CHANGE, true);
    // A track still resolving its source plays when it is ready.
    load.howl?.play();
    return pending.promise;
  }

  /** Stop, unload and forget the playlist. */
  stopPlaylist(): void {
    this.clearSkip();
    this.releaseLoad();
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
    this.load?.howl?.seek(position);
  }

  /** The GM session ended. */
  reset(): void {
    this.stopPlaylist();
  }

  updateVolume(volume: number): void {
    setVolume("playlist", volume);
    this.load?.howl?.volume(getVolume("playlist"));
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
    const howl = this.load?.howl;
    return howl && howl.state() === "loaded" ? (howl.seek() as number) : 0;
  }

  getDuration(): number {
    const howl = this.load?.howl;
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

  /** Replace the loaded track. With `play` false the track loads paused. */
  private startTrack(track: AudioFile, play: true): Promise<StartResult>;
  private startTrack(track: AudioFile, play: boolean): Promise<PlaybackResult>;
  private startTrack(track: AudioFile, play: boolean): Promise<PlaybackResult> {
    this.clearSkip();
    this.releaseLoad();

    const load: TrackLoad = { track, howl: null, state: "resolving" };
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
      volume: getVolume("playlist"),
      html5: !!load.track.url,
      onplay: () => {
        if (this.load !== load) return;
        this.failuresInPass = 0;
        this.settlePending("started");
      },
      onend: () => {
        if (this.load === load) void this.advance(1);
      },
      onload: () => {
        // Duration is known only now.
        if (this.load === load) emit(AudioEventTypes.PLAYLIST_TRACK_CHANGE);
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
    // YouTube URLs often lack an extension.
    if (isYouTubeUrl(load.track.url)) options.format = ["m4a", "mp4"];

    const howl = new Howl(options);
    load.howl = howl;
    load.state = "ready";
    if (this.playing) howl.play();
  }

  /**
   * The current track cannot play. While playing, skip to the next track after `delayMs`, unless
   * every track has failed in a row: then the playlist stops.
   */
  private trackFailed(load: TrackLoad, delayMs: number): void {
    if (this.load !== load || load.state === "failed") return;
    load.state = "failed";
    if (load.howl) releaseHowl(load.howl);
    load.howl = null;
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

  private releaseLoad(): void {
    const load = this.load;
    this.load = null;
    if (load?.howl) releaseHowl(load.howl);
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
