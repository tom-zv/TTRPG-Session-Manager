import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { resetFakeHowls } from "src/test/fakes/howler.js";
import {
  audioCollection,
  audioFile,
  controlSources,
  flushLookups,
  howlOf,
  liveHowls,
  resolveAndLoad,
} from "src/test/audio.js";
import type { AudioFile } from "../../../types/AudioItem.js";
import { resolveAudioSource } from "../utils/pathResolvers.js";
import { PlaylistModule } from "./playlistModule.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("../utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));

const [a, b, c] = [audioFile(1), audioFile(2), audioFile(3)];
const playlist = (...tracks: AudioFile[]) => audioCollection(10, "playlist", tracks);

let sources: ReturnType<typeof controlSources>;
let module: PlaylistModule;

beforeEach(() => {
  vi.useFakeTimers();
  resetFakeHowls();
  sources = controlSources(vi.mocked(resolveAudioSource));
  module = new PlaylistModule();
});

afterEach(() => {
  module.updateVolume(1);
  module.reset();
  vi.useRealTimers();
});

/** Toggle, let the source resolve and the media load, and return the start's result. */
async function toggleAndLoad(...args: Parameters<PlaylistModule["togglePlaylist"]>) {
  const result = module.togglePlaylist(...args);
  await resolveAndLoad();
  return result;
}

/** Next, with the new track loaded, so the crossfade has started. */
async function pressNext() {
  void module.nextTrack();
  await resolveAndLoad();
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Longer than any fade. */
const passFades = () => pass(2500);

const volumeOf = (track: AudioFile) => howlOf(track)?.volume() as number;

/** Start B in [A, B, C] and wait for playback. */
async function playB() {
  await expect(toggleAndLoad(playlist(a, b, c), b.id)).resolves.toBe("started");
  expect(howlOf(b)?.playing()).toBe(true);
}

describe("start requests", () => {
  test("a start is confirmed by Howler's play event, and a second start cancels the first", async () => {
    sources.hold(a);
    const first = module.togglePlaylist(playlist(a, b), a.id);
    const second = module.togglePlaylist(playlist(a, b), b.id);
    await flushLookups();

    let settled = false;
    void second.then(() => (settled = true));
    await flushLookups();
    expect(settled).toBe(false);

    howlOf(b)?.fireLoad();
    await expect(second).resolves.toBe("started");
    await expect(first).resolves.toBe("cancelled");
    sources.release(a);
    await flushLookups();

    expect(liveHowls()).toEqual([howlOf(b)]);
    expect(module.getCurrentTrackId()).toBe(b.id);
  });

  test("pausing while the track loads keeps it loaded and silent until resumed", async () => {
    sources.hold(a);
    const start = module.togglePlaylist(playlist(a, b));
    expect(module.isPlaylistPlaying()).toBe(true);

    void module.togglePlaylist(playlist(a, b));
    await expect(start).resolves.toBe("cancelled");
    sources.release(a);
    await resolveAndLoad();

    expect(module.isPlaylistPlaying()).toBe(false);
    expect(howlOf(a)?.playing()).toBe(false);

    await expect(module.togglePlaylist(playlist(a, b))).resolves.toBe("started");
    expect(howlOf(a)?.playing()).toBe(true);
    expect(liveHowls()).toHaveLength(1);
  });

  test("ending the session before a delayed start resolves leaves nothing playing", async () => {
    sources.hold(a);
    const start = module.togglePlaylist(playlist(a, b));
    module.reset();
    sources.release(a);
    await resolveAndLoad();

    await expect(start).resolves.toBe("cancelled");
    expect(liveHowls()).toEqual([]);
    expect(module.getCurrentPlaylistId()).toBeNull();
  });
});

describe("library edits while a playlist plays", () => {
  test.each([
    ["the loaded playlist", playlist(b, c)],
    ["another playlist", audioCollection(11, "playlist", [b, c])],
  ])("selecting a removed track from %s keeps the current track playing", async (_name, selection) => {
    await playB();
    const currentHowl = howlOf(b);
    module.syncPlaylist(playlist(b, c));

    const result = module.togglePlaylist(selection, a.id);
    await resolveAndLoad();

    await expect(result).resolves.toBe("failed");

    expect(module.getCurrentPlaylistId()).toBe(10);
    expect(module.getCurrentTrackId()).toBe(b.id);
    expect(module.isPlaylistPlaying()).toBe(true);
    expect(currentHowl?.playing()).toBe(true);
    expect(liveHowls()).toEqual([currentHowl]);
  });

  test("removing another track keeps the current one playing and Next follows the new order", async () => {
    await playB();
    const currentHowl = howlOf(b);

    module.syncPlaylist(playlist(b, c));

    expect(currentHowl?.playing()).toBe(true);
    expect(module.getCurrentTrackIndex()).toBe(0);
    void module.nextTrack();
    await resolveAndLoad();
    await passFades();
    expect(howlOf(c)?.playing()).toBe(true);
    expect(liveHowls()).toEqual([howlOf(c)]);
  });

  test("reordering keeps the current track and moves its index", async () => {
    await playB();
    module.syncPlaylist(playlist(c, a, b));

    expect(howlOf(b)?.playing()).toBe(true);
    expect(module.getCurrentTrackIndex()).toBe(2);
    void module.nextTrack();
    await resolveAndLoad();
    expect(howlOf(c)?.playing()).toBe(true);
  });

  test("removing the current track plays the next surviving track in the previous order", async () => {
    await playB();
    module.syncPlaylist(playlist(a, c));
    await resolveAndLoad();
    await passFades();

    expect(module.getCurrentTrackId()).toBe(c.id);
    expect(howlOf(c)?.playing()).toBe(true);
    expect(liveHowls()).toEqual([howlOf(c)]);
  });

  test("removing the last track wraps to the first survivor, and a paused playlist stays paused", async () => {
    await toggleAndLoad(playlist(a, b, c), c.id);
    void module.togglePlaylist(playlist(a, b, c));

    module.syncPlaylist(playlist(b, a));
    await resolveAndLoad();
    await passFades();

    expect(module.getCurrentTrackId()).toBe(a.id);
    expect(module.isPlaylistPlaying()).toBe(false);
    expect(howlOf(a)?.playing()).toBe(false);
    expect(liveHowls()).toEqual([howlOf(a)]);
  });

  test.each([
    ["emptied", (m: PlaylistModule) => m.syncPlaylist(playlist())],
    ["deleted", (m: PlaylistModule) => m.handlePlaylistDeleted(10)],
  ])("a playlist that is %s is idle at once and releases its track after the fade", async (_case, edit) => {
    await playB();
    edit(module);

    expect(module.getCurrentPlaylistId()).toBeNull();
    expect(module.isPlaylistPlaying()).toBe(false);
    await pass(250);
    expect(volumeOf(b)).toBeCloseTo(0.5, 1);
    await pass(300);
    expect(liveHowls()).toEqual([]);
  });

  test("removing the incoming track during a crossfade leaves only its successor", async () => {
    await playB();
    await pressNext();
    await pass(500);

    module.syncPlaylist(playlist(a, b));
    await resolveAndLoad();
    await passFades();

    expect(module.getCurrentTrackId()).toBe(a.id);
    expect(liveHowls()).toEqual([howlOf(a)]);
    expect(volumeOf(a)).toBe(1);
  });

  test("removing the outgoing track during a crossfade does not disturb it", async () => {
    await playB();
    await pressNext();
    await pass(500);

    module.syncPlaylist(playlist(a, c));
    expect(volumeOf(b)).toBeCloseTo(0.75, 1);
    await passFades();

    expect(module.getCurrentTrackId()).toBe(c.id);
    expect(liveHowls()).toEqual([howlOf(c)]);
  });
});

describe("fades", () => {
  test.each([
    ["another track", () => module.togglePlaylist(playlist(a, b, c), c.id)],
    ["another playlist", () => module.togglePlaylist(audioCollection(11, "playlist", [c]))],
  ])("%s crossfades over two seconds, from the moment it can play", async (_name, change) => {
    await playB();
    void change();
    await flushLookups();
    await pass(1000);
    // C is still loading, so B plays on.
    expect(volumeOf(b)).toBe(1);

    howlOf(c)?.fireLoad();
    expect(volumeOf(c)).toBe(0);
    await pass(1000);
    expect(volumeOf(b)).toBeCloseTo(0.5, 1);
    expect(volumeOf(c)).toBeCloseTo(0.5, 1);
    await pass(1050);
    expect(volumeOf(c)).toBe(1);
    expect(liveHowls()).toEqual([howlOf(c)]);
  });

  test("the first track, and the one after a track that ended, start at full volume", async () => {
    await playB();
    expect(volumeOf(b)).toBe(1);
    howlOf(b)?.fireEnd();
    await resolveAndLoad();
    expect(howlOf(c)?.playing()).toBe(true);
    expect(volumeOf(c)).toBe(1);
    expect(liveHowls()).toEqual([howlOf(c)]);
  });

  test("a replaced track does not wait for a successor that never loads", async () => {
    await playB();
    void module.nextTrack();
    await flushLookups();
    await pass(4500);
    expect(liveHowls()).toEqual([howlOf(c)]);
    expect(howlOf(c)?.playing()).toBe(false);
  });

  test.each([0, 50, 400, 1500])("rapid Next presses, %i ms apart, end with one track playing", async (gapMs) => {
    await playB();
    for (let press = 0; press < 5; press += 1) {
      await pressNext();
      await pass(gapMs);
    }
    await passFades();

    expect(module.getCurrentTrackId()).toBe(a.id);
    expect(liveHowls()).toEqual([howlOf(a)]);
    expect(volumeOf(a)).toBe(1);
  });

  test("rapid Next presses while tracks load keep only the track that was heard and the last one", async () => {
    await playB();
    const heard = howlOf(b);
    for (let press = 0; press < 5; press += 1) {
      void module.nextTrack();
      await flushLookups();
    }
    expect(liveHowls()).toEqual([heard, howlOf(a)]);
    await resolveAndLoad();
    await passFades();
    expect(liveHowls()).toEqual([howlOf(a)]);
  });

  test("pausing fades out over half a second, then holds the track where it stopped", async () => {
    await playB();
    void module.togglePlaylist(playlist(a, b, c));
    expect(module.isPlaylistPlaying()).toBe(false);
    await pass(250);
    expect(howlOf(b)?.playing()).toBe(true);
    expect(volumeOf(b)).toBeCloseTo(0.5, 1);
    await pass(300);
    expect(howlOf(b)?.playing()).toBe(false);
    expect(liveHowls()).toEqual([howlOf(b)]);

    await expect(module.resumePlaylist()).resolves.toBe("started");
    expect(howlOf(b)?.playing()).toBe(true);
    expect(volumeOf(b)).toBe(1);
  });

  test("resuming during the pause fade brings the same sound back up", async () => {
    await playB();
    module.pausePlaylist();
    await pass(250);
    await expect(module.resumePlaylist()).resolves.toBe("started");
    expect(volumeOf(b)).toBeCloseTo(0.5, 1);
    await passFades();

    expect(howlOf(b)?.playing()).toBe(true);
    expect(volumeOf(b)).toBe(1);
    // A second `play` would start a second copy inside the Howl.
    expect(howlOf(b)?.calls.filter((call) => call.method === "play")).toHaveLength(1);
  });

  test("pausing during a crossfade silences both tracks and keeps the new one", async () => {
    await playB();
    await pressNext();
    await pass(1000);
    module.pausePlaylist();
    await pass(550);

    expect(liveHowls()).toEqual([howlOf(c)]);
    expect(howlOf(c)?.playing()).toBe(false);
    void module.resumePlaylist();
    expect(volumeOf(c)).toBe(1);
  });

  test("pausing while the next track loads silences the held track and starts nothing", async () => {
    await playB();
    void module.nextTrack();
    await flushLookups();
    module.pausePlaylist();
    await resolveAndLoad();
    await pass(550);

    expect(liveHowls()).toEqual([howlOf(c)]);
    expect(howlOf(c)?.playing()).toBe(false);
  });

  test("Next during the pause fade loads the next track without playing it", async () => {
    await playB();
    module.pausePlaylist();
    await pass(100);
    await pressNext();
    await passFades();

    expect(liveHowls()).toEqual([howlOf(c)]);
    expect(howlOf(c)?.playing()).toBe(false);
  });

  test("the master volume applies to both tracks of a crossfade without cutting it short", async () => {
    await playB();
    await pressNext();
    await pass(1000);
    module.updateVolume(0.5);
    expect(volumeOf(b)).toBeCloseTo(0.25, 1);
    expect(volumeOf(c)).toBeCloseTo(0.25, 1);
    module.updateVolume(0);
    expect([volumeOf(b), volumeOf(c)]).toEqual([0, 0]);
    module.updateVolume(0.5);
    await passFades();

    expect(volumeOf(c)).toBe(0.5);
    expect(liveHowls()).toEqual([howlOf(c)]);
  });

  test.each([
    ["a crossfade", async () => { await pressNext(); await pass(500); }],
    ["a pause", async () => { module.pausePlaylist(); await pass(100); }],
    ["a stop", async () => { module.stopPlaylist(); await pass(100); }],
    ["the wait for the next track", async () => { void module.nextTrack(); await flushLookups(); }],
  ])("signing out during %s silences everything at once", async (_name, begin) => {
    await playB();
    await begin();
    module.reset();
    expect(liveHowls()).toEqual([]);
    await passFades();
    expect(liveHowls()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("failing tracks", () => {
  test("an unresolvable track is skipped and the playlist plays on", async () => {
    const broken = audioFile(4, { path: undefined });
    const start = module.togglePlaylist(audioCollection(10, "playlist", [broken, b]));
    await expect(start).resolves.toBe("failed");

    await vi.advanceTimersByTimeAsync(100);
    await resolveAndLoad();
    expect(module.getCurrentTrackId()).toBe(b.id);
    expect(howlOf(b)?.playing()).toBe(true);
  });

  test("a playlist in which every track fails becomes idle after one pass", async () => {
    void module.togglePlaylist(playlist(a, b, c));
    for (const track of [a, b, c]) {
      await flushLookups();
      howlOf(track)?.fireLoadError();
      await vi.advanceTimersByTimeAsync(1500);
    }
    await vi.advanceTimersByTimeAsync(10_000);

    expect(module.getCurrentPlaylistId()).toBeNull();
    expect(module.isPlaylistPlaying()).toBe(false);
    expect(liveHowls()).toEqual([]);
    expect(resolveAudioSource).toHaveBeenCalledTimes(3);
  });
});
