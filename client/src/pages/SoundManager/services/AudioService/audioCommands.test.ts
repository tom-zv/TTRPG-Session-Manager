import { createElement } from "react";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AudioFileDTO } from "shared/DTO/audio/files.js";
import { liveHowls, loadAll } from "src/test/audio.js";
import { findHowl, FakeHowl, resetFakeHowls } from "src/test/fakes/howler.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import { collectionKeys } from "../../api/collections/useCollectionQueries.js";
import {
  ensureAmbiencePlaying,
  ensurePlaylistPlaying,
  retriggerMacro,
  retriggerSfxFile,
  type CommandResult,
} from "./audioCommands.js";
import { ambienceModule, playlistModule, sfxModule } from "./playback.js";
import { endGmAudioSession } from "./session.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);

const fileDto = (id: number, overrides: Partial<AudioFileDTO> = {}): AudioFileDTO => ({
  type: "audio",
  id,
  name: `sound-${id}`,
  path: `audio/test/sound-${id}.mp3`,
  folderId: 2,
  audioType: "sfx",
  duration: 60,
  addedAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

/** Serves a collection with its files; a request without them is refused. */
const serveCollection = (type: "playlist" | "ambience", id: number, items: AudioFileDTO[]) =>
  http.get(`/api/audio/collections/${type}/${id}`, ({ request }) =>
    new URL(request.url).searchParams.get("includeFiles") === "true"
      ? json({ id, name: `${type}-${id}`, itemCount: items.length, items })
      : apiError(400, "includeFiles expected")
  );

const serveFile = (id: number) => http.get(`/api/audio/files/${id}`, () => json(fileDto(id)));

const serveMacro = (id: number, items: AudioFileDTO[]) =>
  http.get(`/api/audio/macro/${id}`, () => json({ id, name: `macro-${id}`, volume: 1, itemCount: items.length, items }));

/** Await a command while loading every sound it creates, which is what confirms a start. */
async function settle(command: Promise<CommandResult>): Promise<CommandResult> {
  let done = false;
  void command.then(() => (done = true));
  await vi.waitFor(() => {
    loadAll();
    expect(done).toBe(true);
  });
  return command;
}

const howlFor = (id: number) => findHowl(`/audio/test/sound-${id}.mp3`);

/** Sources of the sounds that are playing now. */
const sounding = () =>
  liveHowls()
    .filter((howl) => howl.playing())
    .map((howl) => howl.src[0])
    .sort();

const sources = (...ids: number[]) => ids.map((id) => `/audio/test/sound-${id}.mp3`);

let queryClient: ReturnType<typeof renderWithProviders>["queryClient"];

beforeEach(() => {
  resetFakeHowls();
  // Hands the audio commands this test's query client.
  ({ queryClient } = renderWithProviders(createElement("div")));
});

afterEach(() => {
  playlistModule.reset();
  ambienceModule.reset();
  sfxModule.reset();
  resetFakeHowls();
});

test("Asking for a playlist nobody has opened fetches it and plays its first track.", async () => {
  server.use(serveCollection("playlist", 3, [fileDto(1), fileDto(2)]));

  await expect(settle(ensurePlaylistPlaying(3))).resolves.toEqual({ ok: true });

  expect(sounding()).toEqual(sources(1));
});

test("Asking again while it plays leaves the sound running and does not restart it.", async () => {
  server.use(serveCollection("playlist", 3, [fileDto(1), fileDto(2)]));
  await settle(ensurePlaylistPlaying(3, 1));
  const running = howlFor(2);

  await expect(settle(ensurePlaylistPlaying(3))).resolves.toEqual({ ok: true });
  await expect(settle(ensurePlaylistPlaying(3, 1))).resolves.toEqual({ ok: true });

  expect(FakeHowl.instances).toEqual([running]);
  expect(running?.playing()).toBe(true);
});

test("Asking for a track of the playlist that is playing switches to that track.", async () => {
  server.use(serveCollection("playlist", 3, [fileDto(1), fileDto(2)]));
  await settle(ensurePlaylistPlaying(3));

  vi.useFakeTimers({ shouldAdvanceTime: true });
  await expect(settle(ensurePlaylistPlaying(3, 1))).resolves.toEqual({ ok: true });
  // The replaced track fades out before it is released.
  await vi.advanceTimersByTimeAsync(2500);

  expect(sounding()).toEqual(sources(2));
  expect(liveHowls()).toHaveLength(1);
});

// Review 07-R1: an edit elsewhere invalidates the cached playlist; the next command must not play the old one.
test("A playlist edited since it was cached plays its new tracks.", async () => {
  server.use(serveCollection("playlist", 3, [fileDto(1), fileDto(2)]));
  await settle(ensurePlaylistPlaying(3));
  playlistModule.reset();

  server.use(serveCollection("playlist", 3, [fileDto(1), fileDto(5)]));
  await queryClient.invalidateQueries({ queryKey: collectionKeys.collection("playlist", 3) });

  await expect(settle(ensurePlaylistPlaying(3, 1))).resolves.toEqual({ ok: true });
  expect(sounding()).toEqual(sources(5));
});

test("A playlist that does not exist is reported as missing; an empty one, or a track number beyond the end, is reported as unavailable.", async () => {
  server.use(
    http.get("/api/audio/collections/playlist/3", () => apiError(404, "Collection not found")),
    serveCollection("playlist", 4, []),
    serveCollection("playlist", 5, [fileDto(1)])
  );

  await expect(ensurePlaylistPlaying(3)).resolves.toEqual({
    ok: false,
    reason: "missing",
    message: "Playlist #3 no longer exists",
  });
  await expect(ensurePlaylistPlaying(4)).resolves.toEqual({
    ok: false,
    reason: "unavailable",
    message: "Playlist #4 has no tracks",
  });
  await expect(ensurePlaylistPlaying(5, 1)).resolves.toEqual({
    ok: false,
    reason: "unavailable",
    message: "Playlist #5 has no track 1",
  });
  expect(liveHowls()).toEqual([]);
});

test("Asking for an ambience collection starts its active sounds; asking again changes nothing.", async () => {
  server.use(
    serveCollection("ambience", 5, [
      fileDto(1, { active: true }),
      fileDto(2, { active: false }),
      fileDto(3, { active: true }),
    ])
  );

  await expect(settle(ensureAmbiencePlaying(5))).resolves.toEqual({ ok: true });
  await vi.waitFor(() => {
    loadAll();
    expect(sounding()).toEqual(sources(1, 3));
  });
  const running = [...FakeHowl.instances];

  await expect(settle(ensureAmbiencePlaying(5))).resolves.toEqual({ ok: true });

  expect(FakeHowl.instances).toEqual(running);
  expect(sounding()).toEqual(sources(1, 3));
});

const rainBirdsWind = [
  fileDto(1, { active: true }),
  fileDto(2, { active: true }),
  fileDto(3, { active: false }),
];

test("Applying Rain + Wind over Rain + Birds keeps Rain continuous, stops Birds and starts Wind.", async () => {
  server.use(serveCollection("ambience", 5, rainBirdsWind));
  await settle(ensureAmbiencePlaying(5, [1, 2]));
  const rain = howlFor(1);

  vi.useFakeTimers({ shouldAdvanceTime: true });
  await expect(settle(ensureAmbiencePlaying(5, [1, 3]))).resolves.toEqual({ ok: true });
  await vi.runOnlyPendingTimersAsync();

  expect(howlFor(1)).toBe(rain);
  expect(sounding()).toEqual(sources(1, 3));
  expect(ambienceModule.mixFileIds).toEqual([1, 3]);

  const running = [...FakeHowl.instances];
  await expect(settle(ensureAmbiencePlaying(5, [1, 3]))).resolves.toEqual({ ok: true });
  expect(FakeHowl.instances).toEqual(running);
});

test("A mix writes no saved defaults, and a plain cue afterwards plays the defaults again.", async () => {
  let writes = 0;
  server.use(
    serveCollection("ambience", 5, rainBirdsWind),
    http.patch("*/api/audio/*", () => {
      writes += 1;
      return json({});
    })
  );
  await settle(ensureAmbiencePlaying(5, [3]));
  expect(sounding()).toEqual(sources(3));

  vi.useFakeTimers({ shouldAdvanceTime: true });
  await expect(settle(ensureAmbiencePlaying(5))).resolves.toEqual({ ok: true });
  await vi.runOnlyPendingTimersAsync();

  expect(sounding()).toEqual(sources(1, 2));
  expect(ambienceModule.mixFileIds).toBeNull();
  expect(writes).toBe(0);
});

test("A mix with a file that left the collection is reported before the running scene changes.", async () => {
  server.use(serveCollection("ambience", 5, rainBirdsWind));
  await settle(ensureAmbiencePlaying(5));
  const running = [...FakeHowl.instances];

  await expect(ensureAmbiencePlaying(5, [1, 99])).resolves.toEqual({
    ok: false,
    reason: "missing",
    message: "Ambience #5 no longer has sound #99",
  });

  expect(FakeHowl.instances).toEqual(running);
  expect(sounding()).toEqual(sources(1, 2));
});

test("Music and sound effects keep playing while a mix is applied.", async () => {
  server.use(serveCollection("ambience", 5, rainBirdsWind), serveCollection("playlist", 3, [fileDto(7)]), serveFile(41));
  await settle(ensurePlaylistPlaying(3));
  await settle(retriggerSfxFile(41));

  await settle(ensureAmbiencePlaying(5, [3]));

  expect(sounding()).toEqual(sources(3, 41, 7).sort());
});

test("Another ambience collection replaces the running one.", async () => {
  server.use(
    serveCollection("ambience", 5, [fileDto(1, { active: true })]),
    serveCollection("ambience", 6, [fileDto(2, { active: true })])
  );
  await settle(ensureAmbiencePlaying(5));

  vi.useFakeTimers({ shouldAdvanceTime: true });
  await expect(settle(ensureAmbiencePlaying(6))).resolves.toEqual({ ok: true });
  // The replaced sound fades out before it is released.
  await vi.runOnlyPendingTimersAsync();

  expect(ambienceModule.currentCollectionId).toBe(6);
  expect(sounding()).toEqual(sources(2));
});

test("Firing a sound that is already sounding leaves exactly one copy sounding.", async () => {
  server.use(serveFile(41));
  await expect(settle(retriggerSfxFile(41))).resolves.toEqual({ ok: true });
  const first = howlFor(41);

  await expect(settle(retriggerSfxFile(41))).resolves.toEqual({ ok: true });

  expect(liveHowls()).toHaveLength(1);
  expect(sounding()).toEqual(sources(41));
  expect(howlFor(41)).not.toBe(first);
});

test("Firing a macro that is running restarts it with no leftover copy.", async () => {
  server.use(serveMacro(7, [fileDto(1), fileDto(2)]));
  await expect(settle(retriggerMacro(7))).resolves.toEqual({ ok: true });
  await vi.waitFor(() => {
    loadAll();
    expect(sounding()).toEqual(sources(1, 2));
  });
  const first = liveHowls();

  await expect(settle(retriggerMacro(7))).resolves.toEqual({ ok: true });
  await vi.waitFor(() => {
    loadAll();
    expect(sounding()).toEqual(sources(1, 2));
  });

  expect(liveHowls()).toHaveLength(2);
  expect(liveHowls().filter((howl) => first.includes(howl))).toEqual([]);
});

test("A sound or macro that does not exist is reported as missing.", async () => {
  server.use(
    http.get("/api/audio/files/41", () => apiError(404, "Not found")),
    http.get("/api/audio/macro/7", () => apiError(404, "Macro not found"))
  );

  await expect(retriggerSfxFile(41)).resolves.toEqual({
    ok: false,
    reason: "missing",
    message: "Sound #41 no longer exists",
  });
  await expect(retriggerMacro(7)).resolves.toEqual({
    ok: false,
    reason: "missing",
    message: "Macro #7 no longer exists",
  });
  expect(liveHowls()).toEqual([]);
});

test("A sound whose lookup finishes after the session changed is refused and does not play.", async () => {
  localStorage.setItem("sessionToken", "gm-1");
  const requested = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  server.use(
    http.get("/api/audio/files/41", async () => {
      requested.resolve();
      await gate.promise;
      return json(fileDto(41));
    }),
  );

  try {
    const pending = retriggerSfxFile(41);
    await requested.promise;
    localStorage.setItem("sessionToken", "gm-2");
    gate.resolve();

    await expect(settle(pending)).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "Session changed. Reload the page.",
    });
    expect(FakeHowl.instances).toEqual([]);
  } finally {
    gate.resolve();
  }
});

test("A cached, invalidated collection whose refetch is cancelled at sign-out does not revert and play.", async () => {
  localStorage.setItem("sessionToken", "gm-1");
  server.use(serveCollection("playlist", 3, [fileDto(1)]));
  await expect(settle(ensurePlaylistPlaying(3))).resolves.toEqual({ ok: true });
  playlistModule.reset();
  resetFakeHowls();

  const requested = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  let refetchStarted = false;
  const onResponse = ({ request }: { request: Request }) => {
    if (refetchStarted && new URL(request.url).pathname === "/api/audio/collections/playlist/3") {
      finished.resolve();
    }
  };
  server.events.on("response:mocked", onResponse);
  server.use(
    http.get("/api/audio/collections/playlist/3", async () => {
      refetchStarted = true;
      requested.resolve();
      await gate.promise;
      return json({ id: 3, name: "playlist-3", itemCount: 1, items: [fileDto(5)] });
    }),
  );

  try {
    await queryClient.invalidateQueries({ queryKey: collectionKeys.collection("playlist", 3) });
    const pending = ensurePlaylistPlaying(3);
    await requested.promise;

    localStorage.removeItem("sessionToken");
    endGmAudioSession(queryClient);

    // Settled before the held refetch answers: proves `cancelQueries` reverted to the cached playlist.
    await expect(settle(pending)).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      message: "Session changed. Reload the page.",
    });
    expect(FakeHowl.instances).toEqual([]);
  } finally {
    gate.resolve();
    if (refetchStarted) {
      await finished.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    server.events.removeListener("response:mocked", onResponse);
  }
  expect(FakeHowl.instances).toEqual([]);
});
