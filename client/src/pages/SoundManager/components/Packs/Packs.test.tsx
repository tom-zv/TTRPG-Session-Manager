import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PACK_ROLES, type AudioPack, type PackRole } from "shared/audio/packs.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { audioCollection, audioFile, controlSources, resolveAndLoad } from "src/test/audio.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { resetFakeHowls } from "src/test/fakes/howler.js";
import { resetFakeSockets } from "src/test/fakes/socket.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { go, RouterProbe } from "src/test/routerProbe.js";
import { collectionKeys } from "../../api/collections/useCollectionQueries.js";
import { packKeys } from "../../api/packs/usePacks.js";
import { endGmAudioSession } from "../../services/AudioService/session.js";
import { ambienceModule, playlistModule, previewModule, sfxModule } from "../../services/AudioService/playback.js";
import { resolveAudioSource } from "../../services/AudioService/utils/pathResolvers.js";
import SoundManager from "../SoundManager.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("../../services/AudioService/utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));
vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);

const collection = (id: number, type: PackRole, name: string) => ({
  ...audioCollection(id, type, [audioFile(100 + id, { audioType: type === "playlist" ? "music" : type, active: true })]),
  name,
});
const tavern = collection(1, "playlist", "Tavern");
const harbor = collection(2, "playlist", "Harbor");
const forest = collection(3, "ambience", "Forest");
const waves = collection(4, "ambience", "Waves");
const doors = collection(5, "sfx", "Doors");
const market = collection(6, "sfx", "Market");
const rain = collection(9, "ambience", "Rain");
const bells = collection(10, "sfx", "Bells");
const library = [tavern, harbor, forest, waves, doors, market, rain, bells];
const slot = ({ id, name }: typeof tavern) => ({ available: true as const, id, name });
const docks: AudioPack = {
  id: 7, name: "Docks", slots: { playlist: slot(harbor), ambience: slot(waves), sfx: slot(market) },
};
const second: AudioPack = {
  id: 8, name: "Docks", slots: { playlist: slot(tavern), ambience: slot(forest), sfx: slot(doors) },
};
const packs = "/api/audio/packs";
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const selected = (name: string) => expect(screen.getByRole("tab", { name: new RegExp(name) })).toHaveAttribute("aria-selected", "true");
const openDialog = async () => {
  click("Packs");
  await screen.findByRole("button", { name: "Open Docks #7" });
};
const open = async () => {
  await openDialog();
  click("Open Docks #7");
  await screen.findByRole("button", { name: "Dismiss" });
};

beforeEach(() => {
  localStorage.clear();
  installLayoutApis();
  resetFakeSockets();
  resetFakeHowls();
  controlSources(vi.mocked(resolveAudioSource));
  server.use(
    http.get(packs, () => json([docks, second])),
    http.get(packs + "/:id", ({ params }) => json(params.id === "7" ? docks : second)),
    http.get("/api/audio/collections/:type", ({ params }) => json(library.filter((item) => item.audioType === params.type))),
    http.get("/api/audio/collections/:type/:id", ({ params }) => json(library.find((item) => item.id === Number(params.id)))),
    http.get("/api/audio/macro", () => json([])),
    http.get("/api/audio/files", () => json([])),
    http.get("/api/audio/folders", () => json([])),
    http.get("/api/audio/downloads", () => json({ jobs: [] })),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  playlistModule.reset();
  ambienceModule.reset();
  sfxModule.reset();
  resetFakeSockets();
});

async function workspace() {
  const view = renderWithProviders(
    <KeyboardShortcutsProvider><SoundManager /><RouterProbe /></KeyboardShortcutsProvider>,
    { route: "/sound-manager", user: testUser() },
  );
  await screen.findByText("Tavern");
  await screen.findByRole("tab", { name: "Forest" });
  return view;
}

it("opens filtered and collapsed panels without touching loaded music or issuing commands, even after details arrive", async () => {
  const { queryClient } = await workspace();
  act(() => { void playlistModule.togglePlaylist(tavern); });
  await act(resolveAndLoad);
  await waitFor(() => expect(queryClient.getQueryData(collectionKeys.collection("playlist", 1))).toBeDefined());
  const commands = [
    vi.spyOn(playlistModule, "togglePlaylist"), vi.spyOn(playlistModule, "pausePlaylist"),
    vi.spyOn(playlistModule, "resumePlaylist"), vi.spyOn(playlistModule, "stopPlaylist"),
    vi.spyOn(playlistModule, "playPlaylist"), vi.spyOn(playlistModule, "seek"),
    vi.spyOn(playlistModule, "nextTrack"), vi.spyOn(playlistModule, "previousTrack"), vi.spyOn(playlistModule, "toggleMute"),
    vi.spyOn(playlistModule, "updateVolume"), vi.spyOn(playlistModule, "syncPlaylist"),
    vi.spyOn(ambienceModule, "playAmbienceCollection"),
    vi.spyOn(ambienceModule, "toggleCollection"), vi.spyOn(ambienceModule, "applyMix"),
    vi.spyOn(ambienceModule, "applyDefaults"), vi.spyOn(ambienceModule, "setMasterVolume"),
    vi.spyOn(ambienceModule, "setFileVolume"), vi.spyOn(ambienceModule, "activateAmbienceFile"),
    vi.spyOn(ambienceModule, "deactivateAmbienceFile"), vi.spyOn(ambienceModule, "stopAmbienceCollection"),
    vi.spyOn(sfxModule, "playFile"), vi.spyOn(sfxModule, "playMacro"),
    vi.spyOn(sfxModule, "stopFile"), vi.spyOn(sfxModule, "stopMacro"),
    vi.spyOn(sfxModule, "toggleFile"), vi.spyOn(sfxModule, "toggleMacro"), vi.spyOn(sfxModule, "setMasterVolume"),
    vi.spyOn(sfxModule, "setSfxFileVolume"), vi.spyOn(sfxModule, "setMacroVolume"),
    vi.spyOn(previewModule, "toggle"), vi.spyOn(previewModule, "stop"),
  ];
  const loadedRead = vi.fn(() => json(tavern));
  const details = Promise.withResolvers<void>();
  server.use(
    http.get("/api/audio/collections/playlist/1", loadedRead),
    http.get("/api/audio/collections/playlist/2", async () => { await details.promise; return json(harbor); }),
  );
  click("Library");
  click("Collapse ambience");
  await waitFor(() => expect(screen.queryByRole("tab", { name: "Forest" })).toBeNull());
  await open();
  expect(button("Library")).toHaveAttribute("aria-expanded", "false");
  selected("Waves");
  selected("Market");
  details.resolve();
  await screen.findByText("sound-102");
  await screen.findByRole("button", { name: "Play sound-106" });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  fireEvent.change(screen.getByLabelText("Filter tracks"), { target: { value: "none" } });
  fireEvent.change(screen.getByLabelText("Find a scene"), { target: { value: "forest" } });
  await open();
  await waitFor(() => expect(screen.getByLabelText("Filter tracks")).toHaveValue(""));
  expect(screen.getByLabelText("Find a scene")).toHaveValue("");
  selected("Waves");
  expect(playlistModule.isPlaylistPlaying()).toBe(true);
  expect(loadedRead).not.toHaveBeenCalled();
  for (const command of commands) expect(command).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("tab", { name: /Doors/ }));
  await queryClient.invalidateQueries({ queryKey: packKeys.all });
  selected("Doors");
});

it.each([...PACK_ROLES, "all"] as const)("leaves missing %s panels alone, including a new collection with the saved name", async (missing) => {
  await workspace();
  fireEvent.click(screen.getByRole("tab", { name: "Rain" }));
  fireEvent.click(screen.getByRole("tab", { name: /Bells/ }));
  const pack = structuredClone(docks);
  for (const role of PACK_ROLES) {
    if (role === missing || missing === "all") pack.slots[role] = { available: false, savedName: "Harbor" };
  }
  server.use(http.get(packs + "/7", () => json(pack)));
  const row = screen.getByText("Tavern");
  fireEvent.click(row.closest("button") ?? row);
  click("Library");
  await open();
  const result = button("Dismiss").closest('[role="status"]');
  await waitFor(() => expect(result).toHaveFocus());
  expect(result).toHaveTextContent(/Missing .* — Harbor/);
  expect(button("Library")).toHaveAttribute("aria-expanded", String(missing === "all"));
  selected(pack.slots.ambience.available ? "Waves" : "Rain");
  selected(pack.slots.sfx.available ? "Market" : "Bells");
  expect(screen.getByRole("heading", { name: pack.slots.playlist.available ? "Harbor" : "Tavern" })).toBeVisible();
  expect(resolveAudioSource).not.toHaveBeenCalled();
});

it("keeps the draft through a failed save and confirms only the numbered duplicate being deleted", async () => {
  await workspace();
  await openDialog();
  expect(button("Save current")).toBeDisabled();
  click("Open Docks #8");
  await screen.findByRole("button", { name: "Dismiss" });
  await openDialog();
  const sent: unknown[] = [];
  const removed: string[] = [];
  let saved = false;
  server.use(
    http.post(packs, async ({ request }) => {
      sent.push(await request.json());
      if (sent.length === 1) return apiError(409, "Collection changed");
      saved = true;
      return json({ ...second, id: 9 });
    }),
    http.get(packs, () => json([docks, second, ...(saved ? [{ ...second, id: 9 }] : [])].filter((p) => !removed.includes(String(p.id))))),
    http.delete(packs + "/:id", ({ params }) => { removed.push(String(params.id)); return json({}); }),
  );
  fireEvent.change(screen.getByLabelText("Pack name"), { target: { value: " Docks " } });
  click("Save current");
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Pack name")).toHaveValue(" Docks ");
  expect(sent).toEqual([{ name: "Docks", collectionIds: { playlist: 1, ambience: 3, sfx: 5 } }]);
  click("Save current");
  await screen.findByRole("button", { name: "Open Docks #9" });
  click("Delete Docks #8");
  const confirm = within(screen.getByRole("dialog", { name: "Delete sound pack?" }));
  expect(confirm.getByText(/Docks #8/)).toBeVisible();
  expect(removed).toEqual([]);
  fireEvent.click(confirm.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByText("Docks #8")).toBeNull());
  expect(removed).toEqual(["8"]);
  expect(button("Open Docks #7")).toBeVisible();
});

async function startSlowOpen() {
  const { queryClient, unmount } = await workspace();
  const started = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<void>();
  server.use(http.get(packs + "/7", async () => {
    started.resolve();
    await delayed.promise;
    return json(docks);
  }));
  await openDialog();
  click("Open Docks #7");
  await started.promise;
  async function finish() {
    delayed.resolve();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  }
  return { finish, queryClient, unmount };
}

it("retains the newer pack after cancelling an earlier open", async () => {
  const { finish } = await startSlowOpen();
  click("Close");
  await waitFor(() => expect(button("Packs")).toHaveFocus());
  await openDialog();
  click("Open Docks #8");
  await screen.findByRole("button", { name: "Dismiss" });
  await finish();
  selected("Doors");
  expect(localStorage.getItem("soundManager.deck.sfx.collectionId")).toBe("5");
});

it("discards an open when the GM leaves and returns to the mounted workspace", async () => {
  const { finish } = await startSlowOpen();
  await go("/notes");
  await go("/sound-manager");
  await finish();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(localStorage.getItem("soundManager.deck.sfx.collectionId")).toBeNull();
});

it("does not persist a selection after unmount", async () => {
  const { finish, unmount } = await startSlowOpen();
  unmount();
  await finish();
  expect(localStorage.getItem("soundManager.deck.sfx.collectionId")).toBeNull();
});

it("clears the GM's pack cache and discards a late open at sign-out", async () => {
  const { finish, queryClient } = await startSlowOpen();
  act(() => endGmAudioSession(queryClient));
  await finish();
  expect(queryClient.getQueriesData({ queryKey: packKeys.all })).toEqual([]);
  expect(localStorage.getItem("soundManager.deck.sfx.collectionId")).toBeNull();
});

it("replaces a pending list read and retries an inconsistent snapshot once before offering Retry", async () => {
  const { queryClient } = await workspace();
  const delayed = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let reads = 0;
  server.use(http.get("/api/audio/collections/sfx", async () => {
    if (++reads === 1) {
      started.resolve();
      await delayed.promise;
      return json([doors]);
    }
    return json(reads > 3 ? [doors, market] : [doors]);
  }));
  const stale = queryClient.refetchQueries({ queryKey: collectionKeys.type("sfx"), exact: true });
  await started.promise;
  await openDialog();
  click("Open Docks #7");
  expect(await screen.findByRole("alert")).toHaveTextContent(/collections changed/i);
  expect(reads).toBe(3);
  click("Retry");
  await screen.findByRole("button", { name: "Dismiss" });
  delayed.resolve();
  await stale;
  selected("Market");
  selected("Waves");
});

it("keeps a failed read in the dialog, then reports a deleted pack and refreshes the list", async () => {
  await workspace();
  await openDialog();
  server.use(
    http.get("/api/audio/collections/playlist", () => apiError(503, "Offline"), { once: true }),
    http.get(packs, () => json([second])),
  );
  click("Open Docks #7");
  expect(await screen.findByRole("alert")).toHaveTextContent(/could not open/i);
  server.use(http.get(packs + "/7", () => apiError(404, "Deleted")));
  click("Retry");
  await screen.findByText(/no longer available/);
  await waitFor(() => expect(screen.queryByText("Docks #7")).toBeNull());
  click("Close");
  selected("Forest");
  selected("Doors");
  expect(screen.queryByRole("button", { name: "Back to playlists" })).toBeNull();
});

it("refreshes after an uncertain save without automatically creating a duplicate", async () => {
  await workspace();
  await open();
  await openDialog();
  const create = vi.fn(() => apiError(500, "Lost response"));
  server.use(
    http.post(packs, create),
    http.get(packs, () => json([docks, second, { ...docks, id: 10, name: "Pier" }])),
  );
  fireEvent.change(screen.getByLabelText("Pack name"), { target: { value: "Pier" } });
  click("Save current");
  await screen.findByRole("alert");
  expect(button("Open Pier #10")).toBeVisible();
  expect(create).toHaveBeenCalledTimes(1);
});

it("keeps paused music paused and a later manual choice when a staged detail finishes", async () => {
  const { queryClient } = await workspace();
  act(() => { void playlistModule.togglePlaylist(tavern); });
  await act(resolveAndLoad);
  act(() => playlistModule.pausePlaylist());
  const delayed = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  server.use(http.get("/api/audio/collections/sfx/6", async () => {
    started.resolve();
    await delayed.promise;
    return json(market);
  }));
  await open();
  await started.promise;
  selected("Market");
  fireEvent.click(screen.getByRole("tab", { name: /Bells/ }));
  delayed.resolve();
  await screen.findByRole("button", { name: "Play sound-110" });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  selected("Bells");
  expect(playlistModule.getCurrentPlaylistId()).toBe(tavern.id);
  expect(playlistModule.isPlaylistPlaying()).toBe(false);
  expect(resolveAudioSource).toHaveBeenCalledTimes(1);
});
