import { act, fireEvent, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, it, vi } from "vitest";
import { audioCollection, audioFile } from "src/test/audio.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { go, RouterProbe } from "src/test/routerProbe.js";
import { useHistoryButtons } from "src/hooks/useHistoryButtons.js";
import { collectionKeys } from "../../api/collections/useCollectionQueries.js";
import { AudioProvider } from "../../services/AudioService/index.js";
import { ItemDrawerProvider } from "../ItemDrawer/ItemDrawerContext.js";
import PlaylistPanel from "./PlaylistPanel.js";
import { PlaylistPanelProvider } from "./PlaylistPanelContext.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);

const back = () => fireEvent.mouseUp(document.body, { button: 3 });
const forward = () => fireEvent.mouseUp(document.body, { button: 4 });

it("the mouse's Back leaves the open playlist and Forward returns to it, before either moves the page", async () => {
  installLayoutApis();
  const user = userEvent.setup();
  const tavern = audioCollection(1, "playlist", [audioFile(11, { name: "Theme" })]);
  server.use(
    http.get("/api/audio/collections/playlist", () => json([tavern])),
    http.get("/api/audio/collections/playlist/1", () => json(tavern)),
  );
  const page = vi.fn(() => true);
  const App = () => {
    useHistoryButtons("app", page);
    return <PlaylistPanel />;
  };
  renderWithProviders(
    <AudioProvider><ItemDrawerProvider><PlaylistPanelProvider><App /><RouterProbe /></PlaylistPanelProvider></ItemDrawerProvider></AudioProvider>,
    { route: "/", user: testUser() },
  );
  await go("/sound-manager");
  const row = await screen.findByText(tavern.name);
  await user.click(row.closest("button") ?? row);
  const isOpen = () => screen.queryByRole("button", { name: "Back to playlists" }) !== null;
  expect(isOpen()).toBe(true);

  back();
  expect(isOpen()).toBe(false);
  forward();
  expect(isOpen()).toBe(true);
  expect(page).not.toHaveBeenCalled();

  // In the playlist there is nothing further on, and on the list nothing further back.
  forward();
  expect(page).toHaveBeenLastCalledWith("forward", expect.anything());
  back();
  back();
  expect(page).toHaveBeenLastCalledWith("back", expect.anything());

  // A page opened in between ends the way forward into the playlist.
  await go("/compendium");
  await go(-1);
  page.mockClear();
  forward();
  expect(isOpen()).toBe(false);
  expect(page).toHaveBeenCalledTimes(1);
});

it("retries a failed playlist detail without showing an empty playlist or starting music", async () => {
  installLayoutApis();
  const harbor = { ...audioCollection(2, "playlist", [audioFile(22, { name: "Sea shanty" })]), name: "Harbor" };
  const lists = vi.fn(() => json([{ ...harbor, itemCount: 0, items: [] }]));
  server.use(
    http.get("/api/audio/collections/playlist", lists),
    http.get("/api/audio/collections/playlist/2", () => json({}, 500), { once: true }),
    http.get("/api/audio/collections/playlist/2", () => json(harbor)),
  );
  renderWithProviders(
    <AudioProvider><ItemDrawerProvider><PlaylistPanelProvider><PlaylistPanel /></PlaylistPanelProvider></ItemDrawerProvider></AudioProvider>,
    { route: "/sound-manager", user: testUser() },
  );
  const row = await screen.findByText("Harbor");
  fireEvent.click(row.closest("button") ?? row);
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(screen.queryByText("No tracks yet")).toBeNull();
  expect(screen.queryByText(/No tracks match/)).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByText("Sea shanty")).toBeVisible();
  expect(lists).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Play playlist" })).toBeEnabled();
});

it("keeps a loaded playlist playable when its refresh fails", async () => {
  installLayoutApis();
  const harbor = { ...audioCollection(2, "playlist", [audioFile(22, { name: "Sea shanty" })]), name: "Harbor" };
  server.use(
    http.get("/api/audio/collections/playlist", () => json([harbor])),
    http.get("/api/audio/collections/playlist/2", () => json(harbor), { once: true }),
    http.get("/api/audio/collections/playlist/2", () => json({}, 500)),
  );
  const { queryClient } = renderWithProviders(
    <AudioProvider><ItemDrawerProvider><PlaylistPanelProvider><PlaylistPanel /></PlaylistPanelProvider></ItemDrawerProvider></AudioProvider>,
    { route: "/sound-manager", user: testUser() },
  );
  const row = await screen.findByText("Harbor");
  fireEvent.click(row.closest("button") ?? row);
  await screen.findByText("Sea shanty");
  await act(() => queryClient.invalidateQueries({ queryKey: collectionKeys.collection("playlist", 2) }));
  expect(await screen.findByRole("button", { name: "Retry" })).toBeVisible();
  expect(screen.getByText("Sea shanty")).toBeVisible();
  expect(screen.getByText(/^1 track/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Play playlist" })).toBeEnabled();
});
