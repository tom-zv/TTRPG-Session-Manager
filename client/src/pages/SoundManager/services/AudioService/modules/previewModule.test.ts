import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { resetFakeHowls } from "src/test/fakes/howler.js";
import { audioFile, audioMacro, controlSources, flushLookups, howlOf, liveHowls } from "src/test/audio.js";
import { resolveAudioSource } from "../utils/pathResolvers.js";
import { PreviewModule } from "./previewModule.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("../utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));

const sound = (id: number, delay = 0) => audioFile(id, { audioType: "sfx", delay });
const plays = (howl: ReturnType<typeof howlOf>) => howl?.calls.filter((call) => call.method === "play").length;

let module: PreviewModule;

beforeEach(() => {
  vi.useFakeTimers();
  resetFakeHowls();
  controlSources(vi.mocked(resolveAudioSource));
  module = new PreviewModule();
});

afterEach(() => {
  module.stop();
  vi.useRealTimers();
});

describe("a delayed preview member that fails", () => {
  const [now, later] = [sound(1), sound(2, 500)];

  test("is never started, while the other members are still playing", async () => {
    module.toggle("mix", audioMacro(5, [now, later]), "sfx");
    await flushLookups();
    howlOf(later)?.fireLoadError();

    await vi.advanceTimersByTimeAsync(500);

    expect(plays(howlOf(later))).toBe(0);
    expect(module.playingKey).toBe("mix");
  });

  test("is never started after its preview has ended and another one plays", async () => {
    module.toggle("mix", audioMacro(5, [now, later]), "sfx");
    await flushLookups();
    howlOf(later)?.fireLoadError();
    howlOf(now)?.fireLoad();
    howlOf(now)?.fireEnd();
    expect(module.playingKey).toBeNull();
    module.toggle("other", sound(3), "sfx");

    await vi.advanceTimersByTimeAsync(500);
    module.stop();

    expect(plays(howlOf(later))).toBe(0);
    expect(liveHowls()).toEqual([]);
  });
});
