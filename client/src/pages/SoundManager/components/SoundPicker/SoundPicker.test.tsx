import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { audioCollection, audioFile, audioMacro, controlSources, howlOf, resolveAndLoad } from "src/test/audio.js";
import { resetFakeHowls } from "src/test/fakes/howler.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { ambienceModule, playlistModule, previewModule, sfxModule } from "../../services/AudioService/playback.js";
import { endGmAudioSession } from "../../services/AudioService/session.js";
import { resolveAudioSource } from "../../services/AudioService/utils/pathResolvers.js";
import type { AudioFile } from "../../types/AudioItem.js";
import { AddSoundsButton } from "./AddSoundsButton.js";
import type { SoundDestination } from "./SoundPicker.js";
import { useAddSounds } from "./useAddSounds.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("../../services/AudioService/utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));

const reel = audioFile(1, { name: "Tavern Reel", folderId: 2 });
const jig = audioFile(2, { name: "Tavern Jig", folderId: 2 });
const waltz = audioFile(3, { name: "Tavern Waltz", folderId: 2 });
const crowd = audioFile(4, { name: "Tavern Crowd", audioType: "ambience", folderId: 4 });
const clink = audioFile(5, { name: "Glass Clink", audioType: "sfx", folderId: 3 });
const brawl = audioMacro(9, [clink]);

/** A stored collection that behaves like the server: an add inserts at the given position. */
function serveCollection(type: SoundDestination, members: AudioFile[], firstAdd?: Promise<void>) {
  const stored: { id: number; kind: "file" | "macro" }[] = members.map(({ id }) => ({ id, kind: "file" }));
  const library = [reel, jig, waltz, crowd, clink];
  server.use(
    http.get(`/api/audio/collections/${type}/7`, () => json({
      id: 7,
      name: "Tavern",
      items: stored.map(({ id }, position) => ({ ...library.find(file => file.id === id), position })),
    })),
    http.post(`/api/audio/collections/${type}/7/files`, async ({ request }) => {
      const { fileId, position } = (await request.json()) as { fileId: number; position: number };
      if (stored.length === members.length) await firstAdd;
      stored.splice(position, 0, { id: fileId, kind: "file" });
      return json({});
    }),
    http.post(`/api/audio/collections/${type}/7/macros`, async ({ request }) => {
      const { macroId } = (await request.json()) as { macroId: number };
      stored.push({ id: macroId, kind: "macro" });
      return json({});
    }),
  );
  return stored;
}

beforeEach(() => {
  installLayoutApis();
  resetFakeHowls();
  controlSources(vi.mocked(resolveAudioSource));
  server.use(
    http.get("/api/audio/folders", () => json([
      { id: 1, name: "audio", type: "root", parentId: null },
      { id: 2, name: "music", type: "music", parentId: 1 },
      { id: 3, name: "sfx", type: "sfx", parentId: 1 },
      { id: 4, name: "ambience", type: "ambience", parentId: 1 },
    ])),
    http.get("/api/audio/files", () => json([reel, jig, waltz, crowd, clink])),
    http.get("/api/audio/macro", () => json([brawl])),
  );
});

afterEach(() => {
  previewModule.stop();
  playlistModule.reset();
  ambienceModule.reset();
  sfxModule.reset();
});

function Harness({ type }: { type: SoundDestination }) {
  const addSounds = useAddSounds(type, { ...audioCollection(7, type, []), name: "Tavern" });
  return <><AddSoundsButton addSounds={addSounds} />{addSounds.picker}</>;
}

async function openPicker(type: SoundDestination) {
  const user = userEvent.setup();
  const { queryClient } = renderWithProviders(<Harness type={type} />, { user: testUser() });
  await user.click(screen.getByRole("button", { name: "Add sounds to Tavern" }));
  expect(screen.getByRole("dialog", { name: "Adding to Tavern" })).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Search sounds" })).toHaveFocus();
  return { user, queryClient };
}

test("A playlist's picker starts on music, marks what is already in, and can be widened to all files.", async () => {
  serveCollection("playlist", [jig]);
  const { user } = await openPicker("playlist");

  // The music folder is open before anything is typed.
  expect(await screen.findByRole("treeitem", { name: /Tavern Reel/ })).toBeVisible();
  expect(await screen.findByRole("treeitem", { name: /Tavern Jig.*In playlist/ })).toBeVisible();
  expect(screen.queryByRole("treeitem", { name: "ambience" })).not.toBeInTheDocument();

  await user.keyboard("crowd");
  await user.click(await screen.findByRole("option", { name: /Search all files/ }));
  expect(await screen.findByRole("option", { name: /Tavern Crowd/ })).toBeVisible();
  expect(screen.getByRole("button", { name: "All files" })).toHaveAttribute("aria-pressed", "true");

  // Only soundboards take macros, so widening does not offer them here.
  await user.clear(screen.getByRole("combobox", { name: "Search sounds" }));
  await user.keyboard("macro-9");
  expect(await screen.findByText("No matches.")).toBeVisible();
});

test("Several sounds added quickly go to the end in the order they were picked, and the picker stays open.", async () => {
  const firstAdd = Promise.withResolvers<void>();
  const stored = serveCollection("playlist", [jig], firstAdd.promise);
  const { user } = await openPicker("playlist");
  await screen.findByRole("treeitem", { name: /Tavern Jig.*In playlist/ });

  await user.keyboard("waltz{Enter}");
  expect(await screen.findByRole("option", { name: /Tavern Waltz.*Adding/ })).toBeVisible();
  // The added search is selected, so typing starts the next one.
  await user.keyboard("reel{Enter}");
  expect(screen.getByRole("combobox", { name: "Search sounds" })).toHaveValue("reel");
  firstAdd.resolve();
  expect(await screen.findByRole("option", { name: /Tavern Reel.*Added/ })).toBeVisible();
  // A member is not added or moved again.
  await user.keyboard("jig{Enter}");

  await waitFor(() => expect(stored.map(member => member.id)).toEqual([jig.id, waltz.id, reel.id]));
  expect(screen.getByRole("dialog", { name: "Adding to Tavern" })).toBeVisible();
});

test("A soundboard also takes macros, and a macro preview plays its sounds.", async () => {
  const stored = serveCollection("sfx", []);
  const { user } = await openPicker("sfx");
  await user.click(await screen.findByRole("button", { name: "Play macro-9" }));
  await act(resolveAndLoad);
  expect(howlOf(clink)?.playing()).toBe(true);
  expect(stored).toEqual([]);

  await user.click(screen.getByRole("treeitem", { name: /macro-9/ }));
  expect(await screen.findByRole("treeitem", { name: /macro-9.*Added/ })).toBeVisible();
  expect(stored).toEqual([{ id: 9, kind: "macro" }]);
});

test("A failed add says so and can be retried.", async () => {
  const stored = serveCollection("ambience", []);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  server.use(http.post("/api/audio/collections/ambience/7/files", () => apiError(500, "Down"), { once: true }));
  const { user } = await openPicker("ambience");
  await user.click(await screen.findByRole("treeitem", { name: /Tavern Crowd/ }));
  await user.click(await screen.findByRole("treeitem", { name: /Tavern Crowd.*Couldn't add/ }));
  expect(await screen.findByRole("treeitem", { name: /Tavern Crowd.*Added/ })).toBeVisible();
  expect(stored.map(member => member.id)).toEqual([crowd.id]);
});

test("A preview plays beside the table's playlist, ambience and sfx, one at a time, and stops with the picker.", async () => {
  serveCollection("playlist", []);
  const [song, rain, door] = [11, 12, 13].map(id => audioFile(id, { active: true }));
  void playlistModule.togglePlaylist(audioCollection(20, "playlist", [song]));
  void ambienceModule.toggleCollection(audioCollection(21, "ambience", [rain]));
  void sfxModule.toggleFile(door);
  await act(resolveAndLoad);
  const table = [song, rain, door].map(file => howlOf(file));
  const tableIsPlaying = () => table.map(howl => howl?.playing());
  expect(tableIsPlaying()).toEqual([true, true, true]);

  const { user, queryClient } = await openPicker("playlist");
  await user.click(await screen.findByRole("button", { name: "Play Tavern Reel" }));
  await act(resolveAndLoad);
  expect(howlOf(reel)?.playing()).toBe(true);

  await user.keyboard("waltz{Shift>}{Enter}{/Shift}");
  await act(resolveAndLoad);
  expect(howlOf(reel)?.playing()).toBe(false);
  expect(howlOf(waltz)?.playing()).toBe(true);
  expect(tableIsPlaying()).toEqual([true, true, true]);

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Add sounds to Tavern" })).toHaveFocus();
  expect(howlOf(waltz)?.playing()).toBe(false);
  expect(tableIsPlaying()).toEqual([true, true, true]);

  // Signing out ends a preview like any other sound.
  await user.click(screen.getByRole("button", { name: "Add sounds to Tavern" }));
  await user.click(await screen.findByRole("button", { name: "Play Tavern Jig" }));
  await act(resolveAndLoad);
  act(() => endGmAudioSession(queryClient));
  expect(howlOf(jig)?.playing()).toBe(false);
});
