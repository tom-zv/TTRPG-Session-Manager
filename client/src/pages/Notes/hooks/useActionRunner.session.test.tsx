import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AudioFileDTO } from "shared/DTO/audio/files.js";
import { GmSessionTeardown, withAudioSession } from "src/app/GmSessionTeardown.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { useCampaignScope } from "src/app/contexts/CampaignSelectionContext.js";
import { ambienceModule, playlistModule, sfxModule } from "src/pages/SoundManager/services/AudioService/playback.js";
import { liveHowls, loadAll } from "src/test/audio.js";
import { FakeHowl, resetFakeHowls } from "src/test/fakes/howler.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { NoteMarkdown } from "../components/NoteMarkdown/NoteMarkdown.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);

const ASHES = 4;
const gm = testUser({ id: 1, username: "gm", isGm: true });
const player = testUser({ id: 2, username: "player", isGm: false });

const fileDto = (id: number): AudioFileDTO => ({
  type: "audio",
  id,
  name: `sound-${id}`,
  path: `audio/test/sound-${id}.mp3`,
  folderId: 2,
  audioType: "sfx",
  duration: 60,
  addedAt: "2026-01-01T00:00:00.000Z",
});

const sessionFor = (user: typeof gm, token: string) => ({
  user,
  session: { token, createdAt: user.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" },
});

interface RecordedRequest {
  method: string;
  path: string;
  auth: string | null;
}

const SessionControls = () => {
  const { currentUser, sessionToken, login, logout } = useAuth();
  const { campaignId } = useCampaignScope();
  return (
    <div>
      <p>Account: {currentUser ? `${currentUser.username}:${sessionToken}` : "signed-out"}</p>
      <p>Campaign: {campaignId}</p>
      <button type="button" onClick={() => void logout()}>Sign out</button>
      <button type="button" onClick={() => void login({ username: "player", password: "pw" })}>Sign in player</button>
      <button type="button" onClick={() => void login({ username: "gm", password: "pw" })}>Sign in GM</button>
    </div>
  );
};

let requests: RecordedRequest[];
const onRequest = ({ request }: { request: Request }) => {
  requests.push({
    method: request.method.toUpperCase(),
    path: new URL(request.url).pathname,
    auth: request.headers.get("Authorization"),
  });
};

beforeEach(async () => {
  resetFakeHowls();
  await withAudioSession(Promise.resolve());
  requests = [];
  server.events.on("request:start", onRequest);
});

afterEach(() => {
  server.events.removeListener("request:start", onRequest);
  playlistModule.reset();
  ambienceModule.reset();
  sfxModule.reset();
  resetFakeHowls();
});

const serveAuthAndCue = (sfxGate: Promise<void>, onSfxStart: () => void) => {
  const tokens: Record<string, typeof gm> = {
    "gm-1": gm,
    "gm-2": gm,
    "player-1": player,
    "other-tab": player,
  };
  server.use(
    http.get("/api/auth/user-session", ({ request }) => {
      const token = request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "";
      const account = tokens[token];
      return account ? json(sessionFor(account, token)) : json({ message: "Unauthorized" }, 401);
    }),
    http.post("/api/auth/logout", () => json({ ok: true })),
    http.post("/api/auth/login", async ({ request }) => {
      const body = (await request.json()) as { username?: string };
      return body.username === "player"
        ? json(sessionFor(player, "player-1"))
        : json(sessionFor(gm, "gm-2"));
    }),
    http.get("/api/audio/files/41", async () => {
      onSfxStart();
      await sfxGate;
      return json(fileDto(41));
    }),
    http.get("/api/audio/collections/playlist/3", () =>
      json({ id: 3, name: "playlist-3", itemCount: 1, items: [fileDto(7)] }),
    ),
    http.get("/api/dnd5e/encounters/summaries", () => json({ encounters: [{ id: 12 }] })),
  );
};

const sounding = () =>
  liveHowls()
    .filter(howl => howl.playing())
    .map(howl => howl.src[0])
    .sort();

test.each([
  {
    name: "GM signs out and a player signs in",
    switchSession: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole("button", { name: "Sign out" }));
      await screen.findByText("Account: signed-out");
      await user.click(screen.getByRole("button", { name: "Sign in player" }));
      await screen.findByText("Account: player:player-1");
    },
  },
  {
    name: "the same GM signs out and signs in again",
    switchSession: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole("button", { name: "Sign out" }));
      await screen.findByText("Account: signed-out");
      await user.click(screen.getByRole("button", { name: "Sign in GM" }));
      await screen.findByText("Account: gm:gm-2");
    },
  },
  {
    name: "another tab replaces the stored session",
    switchSession: async () => {
      act(() => {
        localStorage.setItem("sessionToken", "other-tab");
        window.dispatchEvent(
          new StorageEvent("storage", { key: "sessionToken", oldValue: "gm-1", newValue: "other-tab" }),
        );
      });
      await screen.findByText("Account: player:other-tab");
    },
  },
])("a pending cue plays nothing and sends nothing after $name", async ({ switchSession }) => {
  const user = userEvent.setup();
  const sfxStarted = Promise.withResolvers<void>();
  const sfxGate = Promise.withResolvers<void>();

  try {
    const { queryClient } = renderWithProviders(
      <>
        <GmSessionTeardown />
        <SessionControls />
        <NoteMarkdown
          path="Session.md"
          content="%%ttrpg Ambush :: sfx:41; playlist:3; encounter:dnd5e/12%%"
          notePaths={[]}
          assetPaths={[]}
        />
        <RouterProbe />
      </>,
      { route: "/notes", user: gm, sessionToken: "gm-1", campaigns: [testCampaign({ id: ASHES })] },
    );
    serveAuthAndCue(sfxGate.promise, sfxStarted.resolve);

    await screen.findByText("Account: gm:gm-1");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    requests = [];

    const cue = screen.getByRole("button", { name: "Ambush" });
    await user.click(cue);
    await sfxStarted.promise;

    await switchSession(user);
    // The account label can change while its first campaign read is still waiting to start.
    await screen.findByText(`Campaign: ${ASHES}`);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const afterSwitch = requests.length;

    sfxGate.resolve();
    await waitFor(() => {
      loadAll();
      expect(cue).toBeEnabled();
    });

    expect(FakeHowl.instances).toEqual([]);
    expect(cue.nextElementSibling).toHaveTextContent("Session changed. Reload the page.");
    expect(currentUrl()).toBe("/notes");
    expect(requests.slice(afterSwitch)).toEqual([]);
    expect(requests.filter(request => request.method !== "GET" && !request.path.startsWith("/api/auth/"))).toEqual([]);
    expect(
      requests.filter(request => request.path.startsWith("/api/audio/") || request.path.startsWith("/api/dnd5e/")),
    ).toEqual([{ method: "GET", path: "/api/audio/files/41", auth: "Bearer gm-1" }]);
  } finally {
    sfxGate.resolve();
  }
});

test("switching pages while a cue lookup is in flight still starts the sound", async () => {
  const user = userEvent.setup();
  const sfxStarted = Promise.withResolvers<void>();
  const sfxGate = Promise.withResolvers<void>();

  try {
    const { queryClient } = renderWithProviders(
      <>
        <GmSessionTeardown />
        <SessionControls />
        <Routes>
          <Route
            path="/notes"
            element={<NoteMarkdown path="Session.md" content="%%ttrpg Bell :: sfx:41%%" notePaths={[]} assetPaths={[]} />}
          />
          <Route path="/compendium" element={<p>Compendium page</p>} />
        </Routes>
        <RouterProbe />
      </>,
      { route: "/notes", user: gm, sessionToken: "gm-1", campaigns: [testCampaign({ id: ASHES })] },
    );
    serveAuthAndCue(sfxGate.promise, sfxStarted.resolve);

    await screen.findByText("Account: gm:gm-1");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    await user.click(screen.getByRole("button", { name: "Bell" }));
    await sfxStarted.promise;

    await go("/compendium");
    await screen.findByText("Compendium page");
    expect(currentUrl()).toBe("/compendium");

    sfxGate.resolve();
    await vi.waitFor(() => {
      loadAll();
      expect(sounding()).toEqual(["/audio/test/sound-41.mp3"]);
    });
    expect(currentUrl()).toBe("/compendium");
  } finally {
    sfxGate.resolve();
  }
});
