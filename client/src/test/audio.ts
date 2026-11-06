/**
 * Sound Manager test support: library factories in the shapes the query cache holds, source
 * lookups a test resolves by hand, and a count of the Howls playback still owns.
 *
 * Pair with the Howler fake and a mocked resolver in the test file:
 *
 *   vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
 *   vi.mock("<path>/utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));
 */
import type { Mock } from "vitest";
import type { CollectionType } from "shared/audio/types.js";
import type { AudioCollection, AudioFile, AudioItem, AudioMacro } from "src/pages/SoundManager/types/AudioItem.js";
import { FakeHowl } from "./fakes/howler.js";

export const audioFile = (id: number, overrides: Partial<AudioFile> = {}): AudioFile => ({
  id,
  name: `sound-${id}`,
  type: "file",
  audioType: "music",
  duration: 60,
  path: `audio/test/sound-${id}.mp3`,
  ...overrides,
});

/** A collection whose items carry dense positions in the given order. */
export const audioCollection = (id: number, audioType: CollectionType, items: AudioItem[]): AudioCollection => ({
  id,
  name: `${audioType}-${id}`,
  type: "collection",
  audioType,
  itemCount: items.length,
  items: items.map((item, position) => ({ ...item, position })),
});

export const audioMacro = (id: number, items: AudioFile[], volume = 1): AudioMacro => ({
  id,
  name: `macro-${id}`,
  type: "macro",
  audioType: "sfx",
  duration: 0,
  volume,
  itemCount: items.length,
  items,
});

/** The list entry `['collections', type]`: a virtual collection holding every collection. */
export const audioList = (audioType: CollectionType, items: AudioItem[]): AudioCollection => ({
  id: -1,
  name: `All ${audioType}s`,
  type: "collection",
  audioType,
  items,
});

type SourceLookup = (file: { path?: string | null; url?: string | null }) => Promise<string>;

/**
 * Drives a mocked `resolveAudioSource`. Lookups resolve at once to `/<path>`, or to "" for a file
 * without a path, unless the file is held: then they wait for `release`.
 */
export function controlSources(resolver: Mock<SourceLookup>) {
  const held = new Set<string>();
  const waiting = new Map<string, ((source: string) => void)[]>();
  const keyOf = (file: { path?: string | null }) => file.path ?? "";

  resolver.mockReset();
  resolver.mockImplementation(async (file) => {
    const key = keyOf(file);
    if (!held.has(key)) return key ? `/${key}` : "";
    return new Promise<string>((resolve) => waiting.set(key, [...(waiting.get(key) ?? []), resolve]));
  });

  return {
    hold(...files: AudioFile[]) {
      files.forEach((file) => held.add(keyOf(file)));
    },
    /** Resolve the file's pending lookups (to `source`, default `/<path>`) and stop holding it. */
    release(file: AudioFile, source = `/${keyOf(file)}`) {
      const key = keyOf(file);
      held.delete(key);
      waiting.get(key)?.forEach((resolve) => resolve(source));
      waiting.delete(key);
    },
    isWaiting(file: AudioFile) {
      return waiting.has(keyOf(file));
    },
  };
}

/** Let resolved lookups reach the module. */
export async function flushLookups(): Promise<void> {
  for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
}

/** Howls created and not yet unloaded: sounds playback still owns. */
export const liveHowls = (): FakeHowl[] => FakeHowl.instances.filter((howl) => howl.state() !== "unloaded");

/** Finish loading every Howl that is still loading, which sounds any queued `play`. */
export function loadAll(durationSeconds = 60): void {
  liveHowls()
    .filter((howl) => howl.state() === "loading")
    .forEach((howl) => howl.fireLoad(durationSeconds));
}

/** Let lookups resolve, then load every new Howl. */
export async function resolveAndLoad(): Promise<void> {
  await flushLookups();
  loadAll();
}

/** The latest Howl for a file. */
export const howlOf = (file: AudioFile): FakeHowl | undefined =>
  [...FakeHowl.instances].reverse().find((howl) => howl.src.includes(`/${file.path}`));
