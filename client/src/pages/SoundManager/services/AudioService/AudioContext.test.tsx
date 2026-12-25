import { act, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { resetFakeHowls } from "src/test/fakes/howler.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import {
  audioCollection,
  audioFile,
  audioList,
  audioMacro,
  controlSources,
  howlOf,
  liveHowls,
  resolveAndLoad,
} from "src/test/audio.js";
import { collectionKeys } from "../../api/collections/useCollectionQueries.js";
import { useDeleteCollections } from "../../api/collections/mutations/useCollectionBaseMutations.js";
import type { AudioCollection, AudioFile } from "../../types/AudioItem.js";
import { AudioProvider, useAudioItemControls, useAudioItemState } from "./AudioContext.js";
import { ambienceModule, playlistModule, sfxModule, pendingVolumeSaves } from "./playback.js";
import { endGmAudioSession } from "./session.js";
import { resolveAudioSource } from "./utils/pathResolvers.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("./utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));

type AudioProbe = {
  controls: ReturnType<typeof useAudioItemControls>;
  state: ReturnType<typeof useAudioItemState>;
  deletePlaylists: ReturnType<typeof useDeleteCollections>;
  deleteMacros: ReturnType<typeof useDeleteCollections>;
};

/** What the probe saw on its last render. */
const audio = {} as AudioProbe;

function Probe() {
  const controls = useAudioItemControls();
  const state = useAudioItemState();
  const deletePlaylists = useDeleteCollections("playlist");
  const deleteMacros = useDeleteCollections("macro");
  useEffect(() => {
    Object.assign(audio, { controls, state, deletePlaylists, deleteMacros });
  });
  return null;
}

const renderAudio = () =>
  renderWithProviders(
    <AudioProvider>
      <Probe />
    </AudioProvider>
  );

beforeEach(() => {
  resetFakeHowls();
  controlSources(vi.mocked(resolveAudioSource));
});

afterEach(() => {
  vi.useRealTimers();
  pendingVolumeSaves.cancelAll();
  playlistModule.reset();
  ambienceModule.reset();
  sfxModule.reset();
});

/** Move past the 800 ms save debounce, then return to real timers for the request. */
async function passSaveDelay(run: () => void, gapMs = 0) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  act(run);
  await act(() => vi.advanceTimersByTimeAsync(800 + gapMs));
  vi.useRealTimers();
}

describe("volume saves", () => {
  const forest = audioCollection(7, "ambience", [audioFile(1, { active: true }), audioFile(2, { active: true })]);
  const [wind, birds] = forest.items as AudioFile[];

  test("two sliders moved within one save delay both save, each with its last value", async () => {
    const saves: string[] = [];
    server.use(
      http.put("/api/audio/collections/ambience/:id/files/:fileId", async ({ params, request }) => {
        const { volume } = (await request.json()) as { volume: number };
        saves.push(`${params.id}/${params.fileId}=${volume}`);
        return json({});
      })
    );
    renderAudio();

    await passSaveDelay(() => {
      audio.controls.updateAudioItemVolume(wind, 0.2, forest);
      audio.controls.updateAudioItemVolume(birds, 0.6, forest);
      audio.controls.updateAudioItemVolume(wind, 0.3, forest);
    });

    await waitFor(() => expect(saves.sort()).toEqual(["7/1=0.3", "7/2=0.6"]));
  });

  test("ending the GM session drops a save that is still waiting", async () => {
    const saves: string[] = [];
    server.use(
      http.put("/api/audio/collections/ambience/:id/files/:fileId", () => {
        saves.push("save");
        return json({});
      })
    );
    const { queryClient } = renderAudio();

    await passSaveDelay(() => {
      audio.controls.updateAudioItemVolume(wind, 0.2, forest);
      endGmAudioSession(queryClient);
    });

    expect(queryClient.getMutationCache().getAll()).toEqual([]);
    expect(saves).toEqual([]);
  });

  test("a macro's volume updates its list entry and refreshes the sfx collections that contain it", async () => {
    server.use(http.put("/api/audio/macro/:id", () => json({})));
    const { queryClient } = renderAudio();
    const storm = audioMacro(5, [audioFile(11, { audioType: "sfx" })], 1);
    const withStorm = audioCollection(3, "sfx", [storm]);
    const withoutStorm = audioCollection(4, "sfx", [audioFile(12, { audioType: "sfx" })]);
    queryClient.setQueryData(collectionKeys.type("macro"), audioList("macro", [storm]));
    queryClient.setQueryData(collectionKeys.collection("sfx", 3), withStorm);
    queryClient.setQueryData(collectionKeys.collection("sfx", 4), withoutStorm);

    await passSaveDelay(() => audio.controls.updateAudioItemVolume(storm, 0.3, withStorm));

    await waitFor(() =>
      expect(queryClient.getQueryState(collectionKeys.collection("sfx", 3))?.isInvalidated).toBe(true)
    );
    expect(queryClient.getQueryData<AudioCollection>(collectionKeys.type("macro"))?.items?.[0]).toMatchObject({ volume: 0.3 });
    expect(queryClient.getQueryState(collectionKeys.collection("sfx", 4))?.isInvalidated).toBe(false);
  });

  test("rolling back a failed macro volume save preserves another macro's saved volume", async () => {
    const first = audioMacro(5, [], 1);
    const second = audioMacro(6, [], 1);
    let finishFirst!: () => void;
    const firstResponds = new Promise<void>((resolve) => (finishFirst = resolve));
    const requests: number[] = [];
    server.use(http.put("/api/audio/macro/:id", async ({ params }) => {
      const id = Number(params.id);
      requests.push(id);
      if (id !== first.id) return json({});
      await firstResponds;
      return apiError(500, "save failed");
    }));
    const { queryClient } = renderAudio();
    const key = collectionKeys.type("macro");
    queryClient.setQueryData(key, audioList("macro", [first, second]));
    queryClient.setQueryData(collectionKeys.collection("macro", first.id), first);
    queryClient.setQueryData(collectionKeys.collection("macro", second.id), second);

    await passSaveDelay(() => audio.controls.updateAudioItemVolume(first, 0.2));
    await waitFor(() => expect(requests).toEqual([first.id]));
    await passSaveDelay(() => audio.controls.updateAudioItemVolume(second, 0.3));
    await waitFor(() => expect(requests).toEqual([first.id, second.id]));
    await waitFor(() => expect(queryClient.isMutating()).toBe(1));
    finishFirst();

    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(queryClient.getQueryData<AudioCollection>(key)?.items).toMatchObject([{ volume: 1 }, { volume: 0.3 }]);
    expect(queryClient.getQueryData(collectionKeys.collection("macro", first.id))).toMatchObject({ volume: 1 });
    expect(queryClient.getQueryData(collectionKeys.collection("macro", second.id))).toMatchObject({ volume: 0.3 });
  });
});

describe("ambience activation", () => {
  const night = audioCollection(8, "ambience", [audioFile(21, { audioType: "ambience", active: false })]);
  const [crickets] = night.items as AudioFile[];

  const cachedActive = (data: AudioCollection | undefined) =>
    (data?.items?.find((item) => item.id === crickets.id) as AudioFile | undefined)?.active;

  async function startNight() {
    const view = renderAudio();
    view.queryClient.setQueryData(collectionKeys.type("ambience"), audioList("ambience", [night]));
    view.queryClient.setQueryData(collectionKeys.collection("ambience", night.id), night);
    act(() => audio.controls.toggleAudioItem(night));
    return view;
  }

  const activeInBothCopies = (queryClient: ReturnType<typeof renderAudio>["queryClient"]) => [
    cachedActive(queryClient.getQueryData<AudioCollection>(collectionKeys.collection("ambience", night.id))),
    cachedActive(
      queryClient.getQueryData<AudioCollection<AudioCollection>>(collectionKeys.type("ambience"))?.items?.[0]
    ),
  ];

  test("a manual toggle stops a layer selected by a note mix even when its saved default is off", async () => {
    server.use(http.put("/api/audio/collections/ambience/:id/files/:fileId", () => json({})));
    await startNight();
    act(() => { void ambienceModule.applyMix(night, [crickets]); });
    await act(resolveAndLoad);
    expect(audio.state.getAudioItemPlayState(crickets, night)).toBe("playing");

    act(() => audio.controls.toggleAudioItem(crickets, night));
    await waitFor(() => expect(audio.state.getAudioItemPlayState(crickets, night)).toBe("off"));
  });

  test("a failed save restores the flag in both cached copies and stops the sound it started", async () => {
    server.use(http.put("/api/audio/collections/ambience/:id/files/:fileId", () => apiError(500, "down")));
    const { queryClient } = await startNight();

    act(() => audio.controls.toggleAudioItem(crickets, night));
    expect(activeInBothCopies(queryClient)).toEqual([true, true]);
    await act(resolveAndLoad);
    expect(howlOf(crickets)?.playing()).toBe(true);

    await waitFor(() => expect(activeInBothCopies(queryClient)).toEqual([false, false]));
    expect(audio.state.getAudioItemPlayState(crickets, night)).toBe("off");
  });

  test("rapid edits save in order and leave the persisted flag matching the last toggle", async () => {
    let finishFirst!: () => void;
    const firstResponds = new Promise<void>((resolve) => (finishFirst = resolve));
    const requests: boolean[] = [];
    let persisted = false;
    server.use(
      http.put("/api/audio/collections/ambience/:id/files/:fileId", async ({ request }) => {
        const { active } = (await request.json()) as { active: boolean };
        requests.push(active);
        if (requests.length === 1) await firstResponds;
        persisted = active;
        return json({});
      })
    );
    const { queryClient } = await startNight();

    act(() => audio.controls.toggleAudioItem(crickets, night));
    await waitFor(() => expect(requests).toEqual([true]));
    act(() => audio.controls.toggleAudioItem(crickets, night));
    await waitFor(() => expect(queryClient.isMutating()).toBe(1));
    finishFirst();

    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(requests).toEqual([true, false]);
    expect(persisted).toBe(false);
    expect(activeInBothCopies(queryClient)).toEqual([false, false]);
    expect(ambienceModule.playingFileIds).toEqual([]);
  });

  test.each([
    ["the first save succeeds", true],
    ["both saves fail", false],
  ])("a failed latest save restores the confirmed flag and playback when %s", async (_case, firstSucceeds) => {
    let finishFirst!: () => void;
    const firstResponds = new Promise<void>((resolve) => (finishFirst = resolve));
    const requests: boolean[] = [];
    server.use(http.put("/api/audio/collections/ambience/:id/files/:fileId", async ({ request }) => {
      const { active } = (await request.json()) as { active: boolean };
      requests.push(active);
      if (requests.length === 1) {
        await firstResponds;
        if (firstSucceeds) return json({});
      }
      return apiError(500, "save failed");
    }));
    const { queryClient } = await startNight();

    act(() => audio.controls.toggleAudioItem(crickets, night));
    await waitFor(() => expect(requests).toEqual([true]));
    act(() => audio.controls.toggleAudioItem(crickets, night));
    await waitFor(() => expect(queryClient.isMutating()).toBe(1));
    finishFirst();

    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    await act(resolveAndLoad);
    expect(requests).toEqual([true, false]);
    expect(activeInBothCopies(queryClient)).toEqual([firstSucceeds, firstSucceeds]);
    expect(ambienceModule.playingFileIds).toEqual(firstSucceeds ? [crickets.id] : []);
  });

  test("ending the GM session discards queued ambience edits", async () => {
    let finishFirst!: () => void;
    const firstResponds = new Promise<void>((resolve) => (finishFirst = resolve));
    const requests: boolean[] = [];
    server.use(http.put("/api/audio/collections/ambience/:id/files/:fileId", async ({ request }) => {
      const { active } = (await request.json()) as { active: boolean };
      requests.push(active);
      if (requests.length === 1) await firstResponds;
      return json({});
    }));
    const { queryClient } = await startNight();

    act(() => audio.controls.toggleAudioItem(crickets, night));
    await waitFor(() => expect(requests).toEqual([true]));
    act(() => {
      audio.controls.toggleAudioItem(crickets, night);
      endGmAudioSession(queryClient);
    });
    finishFirst();

    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(requests).toEqual([true]);
    expect(activeInBothCopies(queryClient)).toEqual([undefined, undefined]);
    expect(ambienceModule.currentCollectionId).toBeUndefined();
  });
});

describe("deleting macros from the library", () => {
  const [a, b, door] = [audioFile(1, { delay: 5000 }), audioFile(2), audioFile(3)];
  const [deleted, kept] = [audioMacro(5, [a]), audioMacro(6, [b])];

  test("stops and drops the save of the deleted ones only, also when another in the batch fails", async () => {
    const saves: string[] = [];
    server.use(
      http.delete("/api/audio/macro/:id", ({ params }) => (params.id === "5" ? json({}) : apiError(500, "No"))),
      http.put("/api/audio/macro/:id", ({ params }) => {
        saves.push(String(params.id));
        return json({});
      }),
    );
    renderAudio();
    act(() => {
      audio.controls.toggleAudioItem(deleted);
      audio.controls.toggleAudioItem(kept);
      audio.controls.toggleAudioItem(door);
    });
    await act(resolveAndLoad);

    await passSaveDelay(() => {
      audio.controls.updateAudioItemVolume(deleted, 0.2);
      audio.controls.updateAudioItemVolume(kept, 0.4);
      audio.deleteMacros.mutate({ ids: [deleted.id, kept.id] });
    });

    await waitFor(() => expect(saves).toEqual(["6"]));
    await waitFor(() => expect(audio.state.getAudioItemPlayState(deleted)).toBe("off"));
    expect(audio.state.getAudioItemPlayState(kept)).toBe("playing");
    expect(howlOf(a)?.state()).toBe("unloaded");
    expect(howlOf(b)?.playing()).toBe(true);
    expect(howlOf(door)?.playing()).toBe(true);
  });
});

describe("the loaded playlist follows library edits", () => {
  const [a, b, c] = [audioFile(1), audioFile(2), audioFile(3)];
  const tavern = audioCollection(10, "playlist", [a, b, c]);

  async function playB() {
    const view = renderAudio();
    view.queryClient.setQueryData(collectionKeys.collection("playlist", tavern.id), tavern);
    act(() => audio.controls.toggleAudioItem(b, tavern));
    await act(resolveAndLoad);
    return view;
  }

  test("starting from the playlist list follows the reordered detail", async () => {
    const { queryClient } = renderAudio();
    queryClient.setQueryData(collectionKeys.collection("playlist", tavern.id), audioCollection(tavern.id, "playlist", [b, a, c]));

    act(() => audio.controls.toggleAudioItem(tavern));
    await act(resolveAndLoad);

    expect(howlOf(b)?.playing()).toBe(true);
    expect(liveHowls()).toEqual([howlOf(b)]);
  });

  test("removing a track from the cached playlist keeps the current row playing and highlighted", async () => {
    const { queryClient } = await playB();
    const currentHowl = howlOf(b);
    const edited = audioCollection(10, "playlist", [b, c]);

    act(() => queryClient.setQueryData(collectionKeys.collection("playlist", tavern.id), edited));

    expect(currentHowl?.playing()).toBe(true);
    const [row] = edited.items ?? [];
    expect(audio.state.getAudioItemPlayState(row, edited)).toBe("playing");
    expect(audio.state.isCurrentPlaylistTrack(row, edited)).toBe(true);
  });

  test("removing the playing track from the cached playlist moves playback to the next survivor", async () => {
    const { queryClient } = await playB();
    const edited = audioCollection(10, "playlist", [a, c]);

    act(() => queryClient.setQueryData(collectionKeys.collection("playlist", tavern.id), edited));
    await waitFor(() => expect(howlOf(c)).toBeDefined());
    await act(resolveAndLoad);

    const [, next] = edited.items ?? [];
    expect(audio.state.getAudioItemPlayState(next, edited)).toBe("playing");
    expect(audio.state.isCurrentPlaylistTrack(next, edited)).toBe(true);
    expect(howlOf(c)?.playing()).toBe(true);
  });

  test("deleting the loaded playlist stops it", async () => {
    server.use(http.delete("/api/audio/collections/playlist/:id", () => json({})));
    await playB();

    act(() => audio.deletePlaylists.mutate({ ids: [tavern.id] }));

    await waitFor(() => expect(audio.state.getAudioItemPlayState(tavern)).toBe("off"));
    // The sound fades out first.
    await waitFor(() => expect(liveHowls()).toEqual([]));
  });
});
