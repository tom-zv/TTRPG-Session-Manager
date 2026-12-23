import { afterEach, expect, test, vi } from "vitest";

/** The store as a freshly loaded page sees it. */
const reload = async () => {
  vi.resetModules();
  return import("./volumeStore.js");
};

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

test("each master volume comes back after a reload, on its own", async () => {
  const before = await reload();
  before.setVolume("playlist", 0.4);
  before.setVolume("ambience", 0.7);

  const after = await reload();
  expect(["playlist", "ambience", "sfx"].map((category) => after.getVolume(category as "playlist"))).toEqual([0.4, 0.7, 1]);
});

test("a muted volume stays muted after a reload and unmutes to the level before it", async () => {
  const before = await reload();
  before.setVolume("playlist", 0.4);
  before.setVolume("playlist", 0);

  const after = await reload();
  expect(after.getVolume("playlist")).toBe(0);
  expect(after.getAudibleVolume("playlist")).toBe(0.4);
});

test.each(["loud", "7", "-1", ""])("a stored value of '%s' is ignored", async (stored) => {
  localStorage.setItem("soundManager.volume.playlist", stored);
  expect((await reload()).getVolume("playlist")).toBe(1);
});

test("volumes still change when the browser refuses storage", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
  const store = await reload();
  store.setVolume("playlist", 0.4);
  expect(store.getVolume("playlist")).toBe(0.4);
});
