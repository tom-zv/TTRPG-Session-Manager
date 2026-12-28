import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, it, vi } from "vitest";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { audioCollection, audioFile, controlSources, liveHowls, resolveAndLoad } from "src/test/audio.js";
import { resetFakeHowls } from "src/test/fakes/howler.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { AudioProvider } from "../../services/AudioService/index.js";
import { ambienceModule } from "../../services/AudioService/playback.js";
import { resolveAudioSource } from "../../services/AudioService/utils/pathResolvers.js";
import SoundCollectionsPanel, { useSoundDecks } from "./SoundCollectionsPanel.js";

const Decks = () => <SoundCollectionsPanel {...useSoundDecks()} />;

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("../../services/AudioService/utils/pathResolvers.js", () => ({ resolveAudioSource: vi.fn() }));

const sound = (id: number, name: string) => audioFile(id, { name, audioType: "sfx" });
const layer = (id: number, name: string, active: boolean) => audioFile(id, { name, audioType: "ambience", active });
const named = (name: string, collection: ReturnType<typeof audioCollection>) => ({ ...collection, name });

const boards = [
  named("Doors", audioCollection(1, "sfx", [sound(11, "Door creaks"), sound(12, "Latch clicks")])),
  named("Beasts", audioCollection(2, "sfx", [sound(13, "Wolves howl")])),
];
const scenes = [
  named("Forest", audioCollection(3, "ambience", [layer(21, "Birds", true), layer(22, "Brook", false)])),
  named("Harbour", audioCollection(4, "ambience", [layer(23, "Gulls", true)])),
];

beforeEach(async () => {
  localStorage.clear();
  installLayoutApis();
  ambienceModule.reset();
  resetFakeHowls();
  controlSources(vi.mocked(resolveAudioSource));
  server.use(
    http.get("/api/audio/collections/:type", ({ params }) => json(params.type === "sfx" ? boards : scenes)),
    http.get("/api/audio/collections/:type/:id", ({ params }) =>
      json([...boards, ...scenes].find((collection) => collection.id === Number(params.id)))),
  );
  renderWithProviders(
    <KeyboardShortcutsProvider><AudioProvider><Decks /></AudioProvider></KeyboardShortcutsProvider>,
    { route: "/sound-manager", user: testUser() },
  );
  await screen.findByRole("button", { name: "Play Forest" });
});

const deck = (name: string) => within(screen.getByRole("region", { name }));

it("keeps the running scene stoppable while another scene is on show", async () => {
  const user = userEvent.setup();
  const ambience = deck("Ambience");
  await user.click(ambience.getByRole("button", { name: "Play Forest" }));
  await act(resolveAndLoad);
  expect(ambience.getByText("Playing 1 of 2 layers")).toBeVisible();

  await user.click(ambience.getByRole("tab", { name: "Harbour" }));
  expect(await ambience.findByText("Starts with 1 of 1 layer")).toBeVisible();
  const running = within(ambience.getByRole("group", { name: "Running scene" }));
  await user.click(running.getByRole("button", { name: "Stop Forest" }));
  await waitFor(() => expect(ambience.queryByRole("group", { name: "Running scene" })).toBeNull());
  expect(ambience.getByRole("button", { name: "Play Harbour" })).toBeVisible();
});

it("keeps one set of ambience controls when collapsed, for the same scene", async () => {
  const user = userEvent.setup();
  const ambience = deck("Ambience");
  await user.click(ambience.getByRole("button", { name: "Play Forest" }));
  await act(resolveAndLoad);

  // Focused directly: in jsdom's zero-size layout the panel separator catches every press.
  act(() => ambience.getByRole("button", { name: "Collapse ambience" }).focus());
  await user.keyboard("{Enter}");
  await waitFor(() => expect(ambience.queryByRole("tab", { name: "Forest" })).toBeNull());
  expect(ambience.getByRole("slider", { name: "Ambience master volume" })).toBeVisible();
  expect(ambience.getByRole("button", { name: "Expand ambience" })).toHaveFocus();
  await user.click(ambience.getByRole("button", { name: "Stop Forest" }));
  expect(ambience.getByRole("button", { name: "Play Forest" })).toBeVisible();
});

it("stops every sound, including those of a board no longer on show", async () => {
  const user = userEvent.setup();
  const soundboard = deck("Soundboard");
  await user.click(await soundboard.findByRole("button", { name: "Play Door creaks" }));
  await user.click(soundboard.getByRole("tab", { name: /Beasts/ }));
  await user.click(await soundboard.findByRole("button", { name: "Play Wolves howl" }));
  await act(resolveAndLoad);

  act(() => soundboard.getByRole("button", { name: "Stop 2 sounds" }).focus());
  await user.keyboard("{Enter}");
  expect(liveHowls()).toEqual([]);
  expect(soundboard.getByRole("slider", { name: "Soundboard master volume" })).toHaveFocus();
  expect(soundboard.queryByRole("button", { name: /^Stop \d/ })).toBeNull();
});

it("a right click on a pad plays its sound, and one on a board's name offers to edit that board", async () => {
  const user = userEvent.setup();
  const soundboard = deck("Soundboard");
  const rightClick = (target: HTMLElement) => fireEvent.contextMenu(target, { button: 2, clientX: 10, clientY: 10 });
  rightClick(await soundboard.findByRole("button", { name: "Play Door creaks" }));
  await user.click(within(screen.getByRole("menu", { name: "Actions for Door creaks" })).getByRole("menuitem", { name: "Play" }));
  await act(resolveAndLoad);
  expect(await soundboard.findByRole("button", { name: "Stop Door creaks" })).toBeVisible();

  rightClick(soundboard.getByRole("tab", { name: /Beasts/ }));
  await user.click(screen.getByRole("menuitem", { name: /^Edit/ }));
  expect(await screen.findByRole("dialog")).toBeVisible();
  expect(screen.getByDisplayValue("Beasts")).toBeVisible();
});

it("finds a scene by part of its name and opens it from the keyboard", async () => {
  const user = userEvent.setup();
  const ambience = deck("Ambience");
  // Focused directly: in jsdom's zero-size layout the panel separator catches every press.
  act(() => ambience.getByRole("searchbox", { name: "Find a scene" }).focus());
  await user.keyboard("harb{Enter}");
  expect(await ambience.findByRole("button", { name: "Play Harbour" })).toBeVisible();
  expect(ambience.queryByRole("tab", { name: "Forest" })).toBeNull();
  await user.keyboard("{Escape}");
  expect(ambience.getByRole("tab", { name: "Harbour" })).toHaveAttribute("aria-selected", "true");
  await user.keyboard("{ArrowDown}{ArrowUp}");
  expect(ambience.getByRole("tab", { name: "Forest" })).toHaveFocus();
});

it("saves a sound's icon as none, and as following the name again", async () => {
  const user = userEvent.setup();
  const sent: unknown[] = [];
  server.use(http.put("/api/audio/files/11", async ({ request }) => {
    const body = await request.json() as { icon: string | null };
    sent.push(body);
    boards[0].items![0] = { ...sound(11, "Door creaks"), position: 0, icon: body.icon ?? undefined };
    return json({ ...boards[0].items![0], folderId: 1 });
  }));
  const choose = async (choice: string) => {
    await user.click(await deck("Soundboard").findByRole("button", { name: "Actions for Door creaks" }));
    await user.click(screen.getByRole("menuitem", { name: "Edit" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: choice }));
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  };
  await choose("No icon");
  await choose("Automatic");
  expect(sent).toEqual([{ icon: "none" }, { icon: null }]);
});

it("deletes a sound from the library on Ctrl-click of Remove, only after the question", async () => {
  const user = userEvent.setup();
  const deleted: unknown[] = [];
  const removed = vi.fn();
  server.use(
    http.delete("/api/audio/files", async ({ request }) => {
      deleted.push(await request.json());
      return deleted.length === 1 ? apiError(500, "Disk is busy") : json({ success: true });
    }),
    http.delete("/api/audio/collections/*", () => { removed(); return json({}); }),
  );
  const ctrlRemove = async () => {
    await user.click(await deck("Soundboard").findByRole("button", { name: "Actions for Latch clicks" }));
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    await user.keyboard("{/Control}");
    return within(await screen.findByRole("dialog", { name: "Delete files" }));
  };

  await user.click((await ctrlRemove()).getByRole("button", { name: "Cancel" }));
  expect(deleted).toEqual([]);

  await user.click((await ctrlRemove()).getByRole("button", { name: "Delete" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Disk is busy");
  await user.click(screen.getByRole("button", { name: "OK" }));

  await user.click((await ctrlRemove()).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(deleted).toEqual([{ fileIds: [12] }, { fileIds: [12] }]));
  expect(removed).not.toHaveBeenCalled();
});

it("deletes a playing layer from the library on Ctrl-click of Remove, and its sound stops", async () => {
  const user = userEvent.setup();
  const deleted: unknown[] = [];
  const forest = named("Forest", audioCollection(3, "ambience", [layer(22, "Brook", false)]));
  server.use(http.delete("/api/audio/files", async ({ request }) => {
    deleted.push(await request.json());
    server.use(
      http.get("/api/audio/collections/ambience", () => json([forest, scenes[1]])),
      http.get("/api/audio/collections/ambience/3", () => json(forest)),
    );
    return json({ success: true });
  }));
  const ambience = deck("Ambience");
  await user.click(ambience.getByRole("button", { name: "Play Forest" }));
  await act(resolveAndLoad);
  expect(liveHowls()).toHaveLength(1);

  await user.click(ambience.getByRole("button", { name: "Actions for Birds" }));
  await user.keyboard("{Control>}");
  await user.click(screen.getByRole("menuitem", { name: "Remove" }));
  await user.keyboard("{/Control}");
  await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));

  await waitFor(() => expect(ambience.queryByRole("switch", { name: "Birds" })).toBeNull());
  expect(deleted).toEqual([{ fileIds: [21] }]);
  // It fades out for a second before it is released.
  await waitFor(() => expect(liveHowls()).toEqual([]), { timeout: 3000 });
});

it("stops a playing layer removed from its scene", async () => {
  const user = userEvent.setup();
  server.use(http.delete("/api/audio/collections/ambience/3/files/21", () => json({})));
  const ambience = deck("Ambience");
  await user.click(ambience.getByRole("button", { name: "Play Forest" }));
  await act(resolveAndLoad);
  expect(liveHowls()).toHaveLength(1);

  await user.click(ambience.getByRole("button", { name: "Actions for Birds" }));
  await user.click(screen.getByRole("menuitem", { name: "Remove" }));
  // It fades out for a second before it is released.
  await waitFor(() => expect(liveHowls()).toEqual([]), { timeout: 3000 });
});

it("remembers manual tab choices in both decks after lifting selection to the workspace", async () => {
  fireEvent.click(screen.getByRole("tab", { name: /Beasts/ }));
  fireEvent.click(screen.getByRole("tab", { name: "Harbour" }));
  expect(await screen.findByRole("button", { name: "Play Wolves howl" })).toBeVisible();
  expect(localStorage.getItem("soundManager.deck.sfx.collectionId")).toBe("2");
  expect(localStorage.getItem("soundManager.deck.ambience.collectionId")).toBe("4");
});
