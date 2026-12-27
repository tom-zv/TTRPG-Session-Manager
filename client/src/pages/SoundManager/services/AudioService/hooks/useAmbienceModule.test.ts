import { act } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { audioCollection, audioFile, controlSources, howlOf, resolveAndLoad } from "src/test/audio.js";
import { FakeHowl, resetFakeHowls } from "src/test/fakes/howler.js";
import { renderHookWithProviders } from "src/test/render.js";
import { collectionKeys } from "../../../api/collections/useCollectionQueries.js";
import { ensureAmbiencePlaying } from "../audioCommands.js";
import { ambienceModule } from "../playback.js";
import { resolveAudioSource } from "../utils/pathResolvers.js";
import { useAmbienceModule } from "./useAmbienceModule.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("../utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));

afterEach(() => {
  act(() => ambienceModule.reset());
  resetFakeHowls();
});

function setup() {
  const sources = controlSources(vi.mocked(resolveAudioSource));
  const rain = audioFile(1, { name: "Rain", audioType: "ambience", active: true });
  const wind = audioFile(2, { name: "Wind", audioType: "ambience", active: false });
  const scene = audioCollection(5, "ambience", [rain, wind]);
  const { result, queryClient } = renderHookWithProviders(useAmbienceModule);
  const key = collectionKeys.collection("ambience", scene.id);
  queryClient.setQueryData(key, scene);
  return { result, scene, rain, wind, sources, saved: () => queryClient.getQueryData(key) };
}

test("A Rain-only cue shows a custom mix until a plain cue restores defaults without restarting Rain.", async () => {
  const { result, scene, rain } = setup();
  await act(async () => {
    result.current.toggleCollection(scene);
    await resolveAndLoad();
  });
  const loop = howlOf(rain);
  expect(result.current.playingFileIds).toEqual([rain.id]);
  expect(result.current.mixFileIds).toBeNull();

  await act(async () => {
    expect(await ensureAmbiencePlaying(scene.id, [rain.id])).toEqual({ ok: true });
  });
  expect(result.current.mixFileIds).toEqual([rain.id]);

  await act(async () => {
    expect(await ensureAmbiencePlaying(scene.id)).toEqual({ ok: true });
  });
  expect(result.current.mixFileIds).toBeNull();
  expect(FakeHowl.instances).toEqual([loop]);
  expect(loop?.playing()).toBe(true);
  expect(loop?.calls.filter(call => call.method === "play")).toHaveLength(1);
});

test("A failed lookup leaves only Rain in the custom mix until stop and preserves the saved switches.", async () => {
  const { result, scene, rain, wind, sources, saved } = setup();
  sources.hold(wind);
  const cue = ensureAmbiencePlaying(scene.id, [rain.id, wind.id]);
  await act(async () => {
    await vi.waitFor(() => expect(sources.isWaiting(wind)).toBe(true));
  });
  expect(result.current.mixFileIds).toEqual([rain.id, wind.id]);
  await act(resolveAndLoad);
  const loop = howlOf(rain);
  expect(result.current.playingCollectionId).toBe(scene.id);
  expect(result.current.playingFileIds).toEqual([rain.id]);
  expect(result.current.mixFileIds).toEqual([rain.id, wind.id]);
  expect(saved()).toMatchObject({ items: [{ active: true }, { active: false }] });

  await act(async () => {
    sources.release(wind, "");
    expect(await cue).toMatchObject({ ok: false, reason: "unavailable", message: expect.stringContaining("Wind") });
  });
  expect(ambienceModule.mixFileIds).toEqual([rain.id]);
  expect(result.current.mixFileIds).toEqual(ambienceModule.mixFileIds);
  expect(result.current.playingFileIds).toEqual([rain.id]);
  expect(loop?.playing()).toBe(true);

  act(() => result.current.toggleCollection(scene));
  expect(result.current.mixFileIds).toBeNull();
  expect(result.current.playingCollectionId).toBeUndefined();
  expect(saved()).toMatchObject({ items: [{ active: true }, { active: false }] });
});
