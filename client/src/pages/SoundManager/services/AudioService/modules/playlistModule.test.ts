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
  resetFakeHowls();
  sources = controlSources(vi.mocked(resolveAudioSource));
  module = new PlaylistModule();
});

afterEach(() => {
  module.reset();
  vi.useRealTimers();
});

/** Toggle, let the source resolve and the media load, and return the start's result. */
async function toggleAndLoad(...args: Parameters<PlaylistModule["togglePlaylist"]>) {
  const result = module.togglePlaylist(...args);
  await resolveAndLoad();
  return result;
}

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

    expect(module.getCurrentTrackId()).toBe(c.id);
    expect(howlOf(c)?.playing()).toBe(true);
    expect(liveHowls()).toEqual([howlOf(c)]);
  });

  test("removing the last track wraps to the first survivor, and a paused playlist stays paused", async () => {
    await toggleAndLoad(playlist(a, b, c), c.id);
    void module.togglePlaylist(playlist(a, b, c));

    module.syncPlaylist(playlist(b, a));
    await resolveAndLoad();

    expect(module.getCurrentTrackId()).toBe(a.id);
    expect(module.isPlaylistPlaying()).toBe(false);
    expect(howlOf(a)?.playing()).toBe(false);
    expect(liveHowls()).toEqual([howlOf(a)]);
  });

  test.each([
    ["emptied", (m: PlaylistModule) => m.syncPlaylist(playlist())],
    ["deleted", (m: PlaylistModule) => m.handlePlaylistDeleted(10)],
  ])("a playlist that is %s stops and releases its track", async (_case, edit) => {
    await playB();
    edit(module);

    expect(module.getCurrentPlaylistId()).toBeNull();
    expect(module.isPlaylistPlaying()).toBe(false);
    expect(liveHowls()).toEqual([]);
  });
});

describe("failing tracks", () => {
  test("an unresolvable track is skipped and the playlist plays on", async () => {
    vi.useFakeTimers();
    const broken = audioFile(4, { path: undefined });
    const start = module.togglePlaylist(audioCollection(10, "playlist", [broken, b]));
    await expect(start).resolves.toBe("failed");

    await vi.advanceTimersByTimeAsync(100);
    await resolveAndLoad();
    expect(module.getCurrentTrackId()).toBe(b.id);
    expect(howlOf(b)?.playing()).toBe(true);
  });

  test("a playlist in which every track fails becomes idle after one pass", async () => {
    vi.useFakeTimers();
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
