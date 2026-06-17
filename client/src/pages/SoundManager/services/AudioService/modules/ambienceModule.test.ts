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
import { getVolume } from "../volumeStore.js";
import { AmbienceModule } from "./ambienceModule.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("../utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));

const ambience = (id: number, overrides: Partial<AudioFile> = {}) =>
  audioFile(id, { audioType: "ambience", active: true, ...overrides });
const camp = (...files: AudioFile[]) => audioCollection(7, "ambience", files);

let sources: ReturnType<typeof controlSources>;
let module: AmbienceModule;

beforeEach(() => {
  resetFakeHowls();
  sources = controlSources(vi.mocked(resolveAudioSource));
  module = new AmbienceModule();
});

afterEach(() => {
  module.reset();
  module.setMasterVolume(1);
  vi.useRealTimers();
});

describe("starting and stopping", () => {
  test.each(["reset", "stopAmbienceCollection"] as const)("%s cancels a pending sound and the rest of its collection", async (stop) => {
    const [first, second] = [ambience(1), ambience(2)];
    sources.hold(first, second);
    const start = module.playAmbienceCollection(camp(first, second));

    module[stop]();
    sources.release(first);
    sources.release(second);
    await resolveAndLoad();

    await expect(start).resolves.toBe("cancelled");
    expect(liveHowls()).toEqual([]);
    expect(module.currentCollectionId).toBeUndefined();
    expect(module.playingFileIds).toEqual([]);
  });

  test("logout stops ambience that is already fading out", async () => {
    const file = ambience(1);
    void module.playAmbienceCollection(camp(file));
    await resolveAndLoad();
    const sound = howlOf(file);
    module.stopAmbienceCollection();
    expect(sound?.playing()).toBe(true);

    module.reset();
    expect(sound?.playing()).toBe(false);
    expect(liveHowls()).toEqual([]);
  });

  test("stopping during fade-in leaves a full second for fade-out", async () => {
    vi.useFakeTimers();
    const file = ambience(1);
    void module.playAmbienceCollection(camp(file));
    await resolveAndLoad();
    const howl = howlOf(file);

    module.stopAmbienceCollection();
    howl?.fireFade(); // Howler emits fade when starting a new fade cancels the previous one.
    await vi.advanceTimersByTimeAsync(999);
    expect(howl?.playing()).toBe(true);

    await vi.advanceTimersByTimeAsync(1);
    expect(liveHowls()).toEqual([]);
  });

  test("stopping after source lookup unloads a file that is still loading", async () => {
    const file = ambience(1);
    const start = module.playAmbienceCollection(camp(file));
    await flushLookups();
    expect(howlOf(file)?.state()).toBe("loading");

    module.stopAmbienceCollection();

    await expect(start).resolves.toBe("cancelled");
    expect(liveHowls()).toEqual([]);
  });

  test("a collection without active files runs silent", async () => {
    await expect(module.toggleCollection(camp(ambience(1, { active: false })))).resolves.toBe("started");

    expect(module.currentCollectionId).toBe(7);
    expect(module.playingFileIds).toEqual([]);
    expect(liveHowls()).toEqual([]);
  });

  test("one file that fails leaves its siblings playing", async () => {
    const [healthy, broken] = [ambience(1), ambience(2)];
    const start = module.toggleCollection(camp(healthy, broken));
    await flushLookups();
    howlOf(broken)?.fireLoadError();
    howlOf(healthy)?.fireLoad();

    await expect(start).resolves.toBe("started");
    expect(module.playingFileIds).toEqual([healthy.id]);
    expect(liveHowls()).toEqual([howlOf(healthy)]);
  });
});

describe("activation while the collection runs", () => {
  test("deactivating a file while its source resolves keeps it from starting", async () => {
    const [running, late] = [ambience(1), ambience(2, { active: false })];
    void module.toggleCollection(camp(running, late));
    await resolveAndLoad();

    sources.hold(late);
    const activation = module.activateAmbienceFile(7, late);
    module.deactivateAmbienceFile(7, late.id);
    sources.release(late);
    await resolveAndLoad();

    await expect(activation).resolves.toBe("cancelled");
    expect(howlOf(late)).toBeUndefined();
    expect(module.playingFileIds).toEqual([running.id]);
  });

  test("activating a file of a collection that is not running plays nothing", async () => {
    await expect(module.activateAmbienceFile(7, ambience(1))).resolves.toBe("stopped");
    expect(liveHowls()).toEqual([]);
  });
});

describe("volume", () => {
  test("muting and restoring the master returns every file to its own level", async () => {
    const [loud, quiet] = [ambience(1, { volume: 1 }), ambience(2, { volume: 0.5 })];
    void module.toggleCollection(camp(loud, quiet));
    await resolveAndLoad();

    module.setMasterVolume(0);
    expect(howlOf(quiet)?.volume()).toBe(0);
    module.setMasterVolume(0.8);

    expect(getVolume("ambience")).toBe(0.8);
    expect(howlOf(loud)?.volume()).toBeCloseTo(0.8);
    expect(howlOf(quiet)?.volume()).toBeCloseTo(0.4);
  });

  test("a file at volume 0 stays silent instead of fading in to full", async () => {
    const muted = ambience(1, { volume: 0 });
    void module.toggleCollection(camp(muted));
    await resolveAndLoad();

    expect(howlOf(muted)?.volume()).toBe(0);
    module.setFileVolume(7, muted.id, 0.5);
    expect(howlOf(muted)?.volume()).toBeCloseTo(0.5);
  });

  test("a silent sound is released at once when it stops", async () => {
    module.setMasterVolume(0);
    const file = ambience(1);
    void module.toggleCollection(camp(file));
    await resolveAndLoad();

    module.deactivateAmbienceFile(7, file.id);
    expect(liveHowls()).toEqual([]);
  });
});
