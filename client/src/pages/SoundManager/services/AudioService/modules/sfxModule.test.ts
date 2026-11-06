import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { resetFakeHowls } from "src/test/fakes/howler.js";
import {
  audioFile,
  audioMacro,
  controlSources,
  flushLookups,
  howlOf,
  liveHowls,
  resolveAndLoad,
} from "src/test/audio.js";
import type { AudioFile } from "../../../types/AudioItem.js";
import { resolveAudioSource } from "../utils/pathResolvers.js";
import { SfxModule } from "./sfxModule.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("../utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));

const sfx = (id: number, overrides: Partial<AudioFile> = {}) => audioFile(id, { audioType: "sfx", ...overrides });

let sources: ReturnType<typeof controlSources>;
let module: SfxModule;

beforeEach(() => {
  resetFakeHowls();
  sources = controlSources(vi.mocked(resolveAudioSource));
  module = new SfxModule();
});

afterEach(() => {
  module.reset();
  module.setMasterVolume(1);
  vi.useRealTimers();
});

describe("files", () => {
  test("a second toggle before the source resolves cancels the sound", async () => {
    const door = sfx(1);
    sources.hold(door);
    const start = module.toggleFile(door);
    expect(module.playingSoundIds).toEqual([door.id]);

    await expect(module.toggleFile(door)).resolves.toBe("stopped");
    sources.release(door);
    await resolveAndLoad();

    await expect(start).resolves.toBe("cancelled");
    expect(module.playingSoundIds).toEqual([]);
    expect(liveHowls()).toEqual([]);
  });

  test("stopping one file leaves the others playing", async () => {
    const [door, bell] = [sfx(1), sfx(2)];
    void module.toggleFile(door);
    void module.toggleFile(bell);
    await resolveAndLoad();

    void module.toggleFile(door);

    expect(module.playingSoundIds).toEqual([bell.id]);
    expect(howlOf(bell)?.playing()).toBe(true);
    expect(liveHowls()).toEqual([howlOf(bell)]);
  });

  test("a file that ends by itself is released", async () => {
    const door = sfx(1);
    const start = module.toggleFile(door);
    await resolveAndLoad();
    await expect(start).resolves.toBe("started");

    howlOf(door)?.fireEnd();

    expect(module.playingSoundIds).toEqual([]);
    expect(liveHowls()).toEqual([]);
  });

  test("a file whose media fails is released and reported", async () => {
    const door = sfx(1);
    const start = module.toggleFile(door);
    await flushLookups();
    howlOf(door)?.fireLoadError();

    await expect(start).resolves.toBe("failed");
    expect(module.playingSoundIds).toEqual([]);
    expect(liveHowls()).toEqual([]);
  });
});

describe("macros", () => {
  test("a second toggle before any source resolves cancels the macro", async () => {
    const [thunder, rain] = [sfx(1), sfx(2)];
    sources.hold(thunder, rain);
    const start = module.toggleMacro(audioMacro(5, [thunder, rain]));

    void module.toggleMacro(audioMacro(5, [thunder, rain]));
    sources.release(thunder);
    sources.release(rain);
    await resolveAndLoad();

    await expect(start).resolves.toBe("cancelled");
    expect(module.playingMacroIds).toEqual([]);
    expect(liveHowls()).toEqual([]);
  });

  test("members are timed from the click, so a slow lookup does not delay them", async () => {
    vi.useFakeTimers();
    const first = sfx(1, { delay: 0 });
    const echo = sfx(2, { delay: 500 });
    sources.hold(first, echo);
    void module.toggleMacro(audioMacro(5, [first, echo]));

    await vi.advanceTimersByTimeAsync(400);
    sources.release(first);
    sources.release(echo);
    await resolveAndLoad();
    expect(howlOf(first)?.playing()).toBe(true);
    expect(howlOf(echo)?.playing()).toBe(false);

    await vi.advanceTimersByTimeAsync(100);
    expect(howlOf(echo)?.playing()).toBe(true);
  });

  test("a failing member leaves the others playing, and the macro stops after its last member ends", async () => {
    const [thunder, broken, rain] = [sfx(1), sfx(2), sfx(3)];
    const start = module.toggleMacro(audioMacro(5, [thunder, broken, rain]));
    await flushLookups();
    howlOf(broken)?.fireLoadError();
    howlOf(thunder)?.fireLoad();
    howlOf(rain)?.fireLoad();

    await expect(start).resolves.toBe("started");
    expect(module.playingMacroIds).toEqual([5]);

    howlOf(thunder)?.fireEnd();
    expect(module.playingMacroIds).toEqual([5]);
    howlOf(rain)?.fireEnd();

    expect(module.playingMacroIds).toEqual([]);
    expect(liveHowls()).toEqual([]);
  });

  test("members play at member × macro × sfx master, and a macro volume change keeps their ratio", async () => {
    module.setMasterVolume(0.5);
    const [loud, soft] = [sfx(1, { volume: 1 }), sfx(2, { volume: 0.5 })];
    void module.toggleMacro(audioMacro(5, [loud, soft], 0.8));
    await resolveAndLoad();

    expect(howlOf(loud)?.volume()).toBeCloseTo(0.4);
    expect(howlOf(soft)?.volume()).toBeCloseTo(0.2);

    module.setMacroVolume(5, 0.4);
    expect(howlOf(loud)?.volume()).toBeCloseTo(0.2);
    expect(howlOf(soft)?.volume()).toBeCloseTo(0.1);
  });
});
