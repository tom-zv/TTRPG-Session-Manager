import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useLocation } from "react-router-dom";
import type { User } from "src/api/types.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { getSocket } from "src/services/SocketService/socket.js";
import { FakeHowl, resetFakeHowls } from "src/test/fakes/howler.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { playlistModule } from "src/pages/SoundManager/services/AudioService/playback.js";
import { collectionKeys } from "src/pages/SoundManager/api/collections/useCollectionQueries.js";
import type { AudioCollection } from "src/pages/SoundManager/types/AudioItem.js";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import { ENTITY_KEYS } from "src/pages/EncounterManager/api/dnd5e/entities/query/keys.js";
import { AppRoutes } from "./router.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);
vi.mock("src/services/SocketService/socket.js", async () => {
  const { socketModule } = await import("src/test/fakes/socket.js");
  return { ...socketModule, getSocket: vi.fn(socketModule.getSocket) };
});

// Simulate an open tab whose Home chunk disappeared during a rebuild.
vi.mock("src/pages/Home/components/Home.js", () => { throw new Error("Chunk unavailable"); });
vi.mock("src/components/QuickOpen/QuickOpen.js", () => { throw new Error("Chunk unavailable"); });

// The other sections have their own suites; here they only show where the app landed.
const Landing = ({ name }: { name: string }) => <p>{`${name} section at ${useLocation().pathname}`}</p>;
vi.mock("src/pages/EncounterManager/components/EncounterManager.js", () => ({ EncounterManager: () => <p>Encounter prep mounted</p> }));
vi.mock("src/pages/Compendium/components/Compendium.js", () => ({ Compendium: () => <Landing name="Compendium" /> }));

const gm = testUser({ id: 1, username: "table-gm", isGm: true });
const player = testUser({ id: 2, username: "table-player", isGm: false });

let audioRequests: string[] = [];

// jsdom has no layout; the Sound Manager's resizable panels only need the observer to exist.
class NoLayoutResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoLayoutResizeObserver);
  audioRequests = [];
  server.use(
    http.get("/api/audio/downloads", ({ request }) => {
      audioRequests.push(new URL(request.url).pathname);
      return json({ jobs: [] });
    }),
    http.all("/api/audio/*", ({ request }) => {
      audioRequests.push(new URL(request.url).pathname);
      return json([]);
    }),
    http.get("/api/campaigns", () => json({ campaigns: [] })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.mocked(getSocket).mockClear();
  resetFakeSockets();
  resetFakeHowls();
});

const session = (user: User, token: string) =>
  json({ user, session: { token, createdAt: user.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" } });

const nav = () => screen.getByRole("navigation");

describe("GM audio workspace", () => {
  test.each(["/", "/sound-manager", "/campaigns", "/notes"])("a player opening %s lands on Compendium with the GM workspace unmounted", async route => {
    renderWithProviders(<AppRoutes />, { route, user: player });

    expect(await screen.findByText("Compendium section at /compendium")).toBeInTheDocument();
    expect(within(nav()).queryByRole("link", { name: "Sound Manager" })).not.toBeInTheDocument();
    expect(within(nav()).getByRole("link", { name: "Compendium" })).toBeInTheDocument();
    expect(screen.queryByText("Encounter prep mounted")).not.toBeInTheDocument();
    expect(screen.queryByText("Notes Coming Soon")).not.toBeInTheDocument();
    expect(within(nav()).getAllByRole("link").map(link => link.textContent)).toEqual(["Encounter", "Compendium", "Gallery"]);
    expect(within(nav()).queryByRole("button", { name: "Share image" })).not.toBeInTheDocument();
    expect(audioRequests).toEqual([]);
    expect(getSocket).not.toHaveBeenCalledWith("/download");
    expect(FakeHowl.instances).toHaveLength(0);
  });

  test("GM music continues across navigation and logging out releases audio before the next player signs in", async () => {
    const user = userEvent.setup();
    // The nav link appears before the lazy audio workspace mounts. Keep cold imports
    // outside the request wait, leaving the failed Home import to the router.
    await Promise.all([
      import("src/pages/SoundManager/components/SoundManager.js"),
      import("src/pages/SoundManager/services/AudioService/session.js"),
      import("src/pages/Notes/components/Notes.js"),
    ]);
    const { queryClient } = renderWithProviders(<AppRoutes />, { route: "/sound-manager", user: gm });

    expect(await screen.findByRole("link", { name: "Sound Manager" })).toBeInTheDocument();
    await waitFor(() => expect(audioRequests.length).toBeGreaterThan(0));
    await waitFor(() => expect(queryClient.getQueryCache().findAll({ queryKey: collectionKeys.all }).length).toBeGreaterThan(0));
    const downloads = fakeSocket("/download");
    expect(downloads.listenerCount("audio:file_download_status")).toBe(1);

    // GM music keeps playing while another section is open.
    const playlist: AudioCollection = {
      id: 7, type: "collection", name: "Tavern", audioType: "playlist",
      items: [{ id: 9, type: "file", name: "Theme", path: "audio/music/tavern.mp3", audioType: "music", duration: 60 }],
    };
    queryClient.setQueryData(collectionKeys.collection("playlist", playlist.id), playlist);
    const started = playlistModule.playPlaylist(playlist);
    await waitFor(() => expect(FakeHowl.instances).toHaveLength(1));
    const howl = FakeHowl.instances[0];
    howl.fireLoad(60);
    await expect(started).resolves.toBe("started");
    expect(howl.src).toEqual(["/audio/music/tavern.mp3"]);
    await user.click(within(nav()).getByRole("link", { name: "Compendium" }));
    expect(await screen.findByText("Compendium section at /compendium")).toBeInTheDocument();
    expect(howl.playing()).toBe(true);

    await user.click(screen.getByRole("link", { name: "Home" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This section could not load");
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(howl.playing()).toBe(true);

    let finishLogout!: () => void;
    const pendingLogout = new Promise<void>(resolve => { finishLogout = resolve; });
    server.use(http.post("/api/auth/logout", async () => {
      await pendingLogout;
      return new HttpResponse(null, { status: 205 });
    }));
    await user.click(screen.getByRole("button", { name: /table-gm/ }));
    await user.click(screen.getByRole("button", { name: "Logout" }));

    expect(await screen.findByLabelText("Username")).toBeInTheDocument();
    expect(howl.calls.map(({ method }) => method)).toEqual(expect.arrayContaining(["stop", "unload"]));
    expect(downloads.connected).toBe(false);
    expect(downloads.listenerCount("audio:file_download_status")).toBe(0);
    expect(queryClient.getQueryCache().findAll({ queryKey: collectionKeys.all })).toEqual([]);

    finishLogout();

    // A player signs in on the same tab.
    const requestsBefore = audioRequests.length;
    server.use(
      http.post("/api/auth/login", () => session(player, "player-token")),
      http.get("/api/auth/user-session", () => session(player, "player-token")),
    );
    await user.type(screen.getByLabelText("Username"), "table-player");
    await user.type(screen.getByLabelText("Password"), "secret{Enter}");

    expect(await screen.findByText(/Compendium section at \/compendium/)).toBeInTheDocument();
    expect(within(nav()).queryByRole("link", { name: "Sound Manager" })).not.toBeInTheDocument();
    expect(audioRequests).toHaveLength(requestsBefore);
    expect(queryClient.getQueryCache().findAll({ queryKey: collectionKeys.all })).toEqual([]);
  });

  test("creature copies one account read are dropped before the next account uses the tab", async () => {
    const user = userEvent.setup();
    server.use(
      http.get("/api/campaigns/joinable", () => json({ campaigns: [] })),
      http.post("/api/auth/logout", () => new HttpResponse(null, { status: 205 })),
      http.post("/api/auth/login", () => session(gm, "gm-token")),
    );
    const { queryClient } = renderWithProviders(<AppRoutes />, { route: "/compendium", user: player });
    await screen.findByText("Compendium section at /compendium");
    const keys = [ENTITY_KEYS.template(7), [...ENCOUNTER_KEYS.entityTemplates(3), [7]]];
    keys.forEach(key => queryClient.setQueryData(key, {}));

    await user.click(screen.getByRole("button", { name: /table-player/ }));
    await user.click(screen.getByRole("button", { name: "Logout" }));
    server.use(http.get("/api/auth/user-session", () => session(gm, "gm-token")));
    await user.type(await screen.findByLabelText("Username"), "table-gm");
    await user.type(screen.getByLabelText("Password"), "secret{Enter}");
    await screen.findByRole("link", { name: "Sound Manager" });

    expect(keys.map(key => queryClient.getQueryData(key))).toEqual([undefined, undefined]);
  });

  test("the mouse's Back and Forward move through the app's history, and Back stops at its first page", async () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    const forward = vi.spyOn(window.history, "forward").mockImplementation(() => {});
    const before: unknown = window.history.state;
    renderWithProviders(<AppRoutes />, { route: "/campaigns", user: gm });
    await screen.findByRole("heading", { name: "Campaigns" });

    try {
      window.history.replaceState({ idx: 0 }, "");
      expect(fireEvent.mouseUp(document.body, { button: 3 })).toBe(false);
      expect(back).not.toHaveBeenCalled();
      window.history.replaceState({ idx: 1 }, "");
      // Prevented, so the browser does not go back a second time.
      expect(fireEvent.mouseUp(document.body, { button: 3 })).toBe(false);
      expect(back).toHaveBeenCalledTimes(1);
      expect(fireEvent.mouseUp(document.body, { button: 4 })).toBe(false);
      expect(forward).toHaveBeenCalledTimes(1);
    } finally {
      window.history.replaceState(before, "");
    }
  });

  test("only the active GM section is exposed to focus and assistive technology", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, { route: "/campaigns", user: gm });

    expect(await screen.findByRole("heading", { name: "Campaigns" })).toBeInTheDocument();
    const campaigns = document.getElementById("campaigns-page");
    const encounters = document.getElementById("encounter-manager-page");
    const compendium = document.getElementById("compendium-page");
    expect(campaigns).toHaveAttribute("aria-hidden", "false");
    expect(campaigns?.inert).toBe(false);
    expect(encounters).toHaveAttribute("aria-hidden", "true");
    expect(encounters?.inert).toBe(true);
    expect(compendium).toHaveAttribute("aria-hidden", "true");
    expect(compendium?.inert).toBe(true);

    await user.click(within(nav()).getByRole("link", { name: "Compendium" }));
    expect(await screen.findByText("Compendium section at /compendium")).toBeInTheDocument();
    await waitFor(() => {
      expect(campaigns).toHaveAttribute("aria-hidden", "true");
      expect(campaigns?.inert).toBe(true);
      expect(compendium).toHaveAttribute("aria-hidden", "false");
      expect(compendium?.inert).toBe(false);
    });
  });
});

test("a player can open Gallery directly without a running encounter or the GM workspace", async () => {
  server.use(
    http.get("/api/campaigns", () => json({ campaigns: [{ id: 5, name: "Harbor", archived: false, driveUrl: null, description: "" }] })),
    http.get("/api/campaigns/5/current-encounter", () => json({ encounter: null })),
    http.get("/api/campaigns/5/encounter-history", () => json({ encounters: [] })),
    http.get("/api/campaigns/5/gallery/index", () => json({ albums: [], images: [], sessions: [] })),
  );
  await import("src/pages/Gallery/components/Gallery.js");
  renderWithProviders(<AppRoutes />, { route: "/gallery", user: player });

  const gallery = within(await screen.findByRole("region", { name: "Campaign gallery" }));
  expect(gallery.getByText("Harbor")).toBeInTheDocument();
  expect(gallery.getByRole("button", { name: "Albums" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("button", { name: "Share image" })).not.toBeInTheDocument();
  expect(audioRequests).toEqual([]);
});

describe("checking a stored session on load", () => {
  const stored = () => localStorage.getItem("sessionToken");
  const failed = () => new HttpResponse(null, { status: 500 });
  /** The notice shows before its effect sets the retry timer, so the effect runs first. */
  const nextRetry = async () => {
    await act(() => new Promise<void>(resolve => { setImmediate(resolve); }));
    act(() => { vi.advanceTimersByTime(3000); });
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => { vi.useRealTimers(); });

  /** Opens as the player with a failing check, then holds the next retry until `answer` is called. */
  async function openWithRetryPending() {
    renderWithProviders(<AppRoutes />, { route: "/compendium", user: player });
    let answer: (response: Response) => void = () => {};
    let asked = false;
    server.use(
      http.get("/api/auth/user-session", ({ request }) => {
        if (request.headers.get("Authorization") === "Bearer fresh") return session(gm, "fresh");
        asked = true;
        return new Promise<Response>(resolve => { answer = resolve; });
      }),
    );
    // The most recent handler answers first, so the single failure has to be registered last.
    server.use(http.get("/api/auth/user-session", failed, { once: true }));
    await screen.findByRole("heading", { name: "Can’t reach the server" });
    await nextRetry();
    await waitFor(() => expect(asked).toBe(true));
    return { answer: async (response: Response) => { await act(async () => { answer(response); await new Promise(resolve => setImmediate(resolve)); }); } };
  }

  async function submitLogin(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("link", { name: "Log in again" }));
    await user.type(await screen.findByLabelText("Username"), "table-gm");
    await user.type(screen.getByLabelText("Password"), "secret");
    await user.click(screen.getByRole("button", { name: "Log in" }));
  }

  test.each([
    ["the server fails", failed],
    ["the server cannot be reached", () => HttpResponse.error()],
  ])("when %s the login is kept, and the page opens once the server answers", async (_case, failure) => {
    renderWithProviders(<AppRoutes />, { route: "/compendium", user: player });
    server.use(http.get("/api/auth/user-session", failure, { once: true }));

    expect(await screen.findByRole("heading", { name: "Can’t reach the server" })).toBeInTheDocument();
    expect(stored()).toBe("test-session-token");
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();

    await nextRetry();
    expect(await screen.findByText("Compendium section at /compendium")).toBeInTheDocument();
    expect(stored()).toBe("test-session-token");
  });

  test("a session the server rejects is dropped and the login form opens", async () => {
    renderWithProviders(<AppRoutes />, { route: "/compendium", user: player });
    server.use(http.get("/api/auth/user-session", () => apiError(401, "Authentication failed")));

    expect(await screen.findByLabelText("Password")).toBeInTheDocument();
    expect(stored()).toBeNull();
  });

  test("the old account does not open while another login is being sent, or after it is refused", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const retry = await openWithRetryPending();
    let refuse: () => void = () => {};
    server.use(http.post("/api/auth/login", () => new Promise<Response>(resolve => { refuse = () => resolve(apiError(401, "Wrong password")); })));
    await submitLogin(user);

    await retry.answer(session(player, "test-session-token"));
    expect(screen.queryByText(/Compendium section/)).not.toBeInTheDocument();
    await act(async () => { refuse(); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong password");
    await nextRetry();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
  });

  test("a late rejection of the old session leaves the new login alone", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const retry = await openWithRetryPending();
    server.use(http.post("/api/auth/login", () => session(gm, "fresh")));
    await submitLogin(user);
    await screen.findByRole("navigation");

    await retry.answer(apiError(401, "Authentication failed"));
    expect(stored()).toBe("fresh");
    expect(within(nav()).getByRole("link", { name: "Notes" })).toBeInTheDocument();
  });

  test("a rejection that arrives after another tab signed in opens that tab's account", async () => {
    const retry = await openWithRetryPending();
    localStorage.setItem("sessionToken", "fresh");

    await retry.answer(apiError(401, "Authentication failed"));
    expect(await screen.findByRole("link", { name: "Notes" })).toBeInTheDocument();
    expect(stored()).toBe("fresh");
  });

  test("the old account does not open behind the login form when its retry succeeds before anything is sent", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const retry = await openWithRetryPending();
    await user.click(screen.getByRole("link", { name: "Log in again" }));
    await user.type(await screen.findByLabelText("Username"), "table-gm");

    await retry.answer(session(player, "test-session-token"));
    expect(screen.getByLabelText("Username")).toHaveValue("table-gm");
    expect(stored()).toBe("test-session-token");
  });
});

describe("another tab changes the login", () => {
  const stored = () => localStorage.getItem("sessionToken");
  /** What another tab does: the storage changes first, then this tab hears about it. */
  const otherTab = (token: string | null) => act(() => {
    if (token === null) localStorage.removeItem("sessionToken");
    else localStorage.setItem("sessionToken", token);
    window.dispatchEvent(new StorageEvent("storage", { key: "sessionToken", newValue: token }));
  });

  test("signing out there closes the workspace here", async () => {
    renderWithProviders(<AppRoutes />, { route: "/campaigns", user: gm });
    await screen.findByRole("heading", { name: "Campaigns" });

    otherTab(null);
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(await screen.findByLabelText("Password")).toBeInTheDocument();
  });

  test("signing in there as someone else opens that account here", async () => {
    renderWithProviders(<AppRoutes />, { route: "/campaigns", user: gm });
    await screen.findByRole("heading", { name: "Campaigns" });
    server.use(http.get("/api/auth/user-session", () => session(player, "fresh")));

    otherTab("fresh");
    expect(screen.queryByRole("heading", { name: "Campaigns" })).not.toBeInTheDocument();
    expect(await screen.findByText("Compendium section at /compendium")).toBeInTheDocument();
    expect(within(nav()).queryByRole("link", { name: "Notes" })).not.toBeInTheDocument();
    expect(stored()).toBe("fresh");
  });

  test("logging out here leaves a newer login from another tab stored", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/auth/logout", () => json({})));
    renderWithProviders(<AppRoutes />, { route: "/campaigns", user: gm });
    await screen.findByRole("heading", { name: "Campaigns" });
    await user.click(within(nav()).getByRole("button", { name: /table-gm/ }));

    // The other tab's change has not reached this one yet.
    localStorage.setItem("sessionToken", "fresh");
    await user.click(await screen.findByRole("button", { name: "Logout" }));
    await screen.findByLabelText("Password");
    expect(stored()).toBe("fresh");
  });
});

test("a quick open that cannot load says so and leaves the page usable", async () => {
  const user = userEvent.setup();
  renderWithProviders(<AppRoutes />, { route: "/compendium", user: gm });
  await screen.findByText("Compendium section at /compendium");

  await user.keyboard("{Control>}k{/Control}");

  expect(await screen.findByRole("alert")).toHaveTextContent("This section could not load");
  const dialog = screen.getByRole("dialog", { name: "Quick open" });
  expect(within(dialog).getByRole("button", { name: "Reload" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.click(within(nav()).getByRole("link", { name: "Encounter Manager" }));
  expect(await screen.findByText("Encounter prep mounted")).toBeInTheDocument();
});
