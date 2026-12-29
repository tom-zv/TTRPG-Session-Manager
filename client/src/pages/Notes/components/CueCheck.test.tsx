import { onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { writeLastCampaign } from "src/app/campaignSelection.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { collectionKeys } from "src/pages/SoundManager/api/collections/useCollectionQueries.js";
import { usePlaylistModule } from "src/pages/SoundManager/services/AudioService/hooks/usePlaylistModule.js";
import { playlistModule } from "src/pages/SoundManager/services/AudioService/playback.js";
import { loadAll } from "src/test/audio.js";
import { FakeHowl, resetFakeHowls } from "src/test/fakes/howler.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { noteSelection, noteText, setNoteText } from "src/test/noteText.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { currentUrl, RouterProbe } from "src/test/routerProbe.js";
import { NoteView } from "./NoteView.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);

const path = "Session.md";
const music = "%%ttrpg Arrival :: playlist:3%%";
const playlist = "/api/audio/collections/playlist";
const mix = ["%%ttrpg Rain :: ambience:5@41%%", "%%ttrpg Battle :: encounter:dnd5e/12%%",
  "%%ttrpg Quiet :: ambience:6%%", music].join("\n");
const panel = () => within(screen.getByRole("region", { name: "Cue check" }));
const button = (name: string) => screen.getByRole("button", { name });
const note = (file = path) => <NoteView path={file} notePaths={[file]} assetPaths={[]} />;
const options = { route: "/notes", user: testUser() };

beforeEach(() => installLayoutApis());
afterEach(() => {
  onlineManager.setOnline(true);
  playlistModule.reset();
  resetFakeHowls();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function vault(content: string) {
  const saves = vi.fn();
  server.use(
    http.get("/api/notes/note", ({ request }) => json({
      path: new URL(request.url).searchParams.get("path"), content, hash: "one",
    })),
    http.put("/api/notes/note", () => {
      saves();
      return apiError(400, "Unexpected save");
    }),
  );
  return saves;
}

function CampaignSwitch() {
  const { selected, select } = useCampaignSelection();
  return <button onClick={() => select(2)}>{selected?.name}</button>;
}

async function openMix() {
  const saves = vault(mix);
  writeLastCampaign(1, 1);
  const { queryClient } = renderWithProviders(<>{note()}<RouterProbe /><CampaignSwitch /></>, {
    ...options, campaigns: [testCampaign({ name: "Red Keep" }), testCampaign({ id: 2, name: "Storm King" })],
  });
  await screen.findByRole("button", { name: "Red Keep" });
  await screen.findByRole("button", { name: "Arrival" });
  return { saves, queryClient };
}

test("checks each list independently without saving, playing or navigating and flags a campaign switch", async () => {
  const user = userEvent.setup();
  const { saves } = await openMix();
  server.use(
    http.get(playlist, () => apiError(503, "Busy")),
    http.get("/api/audio/collections/ambience", () => json([
      { id: 5, name: "Storm", items: [] }, { id: 6, name: "Docks", items: [{ id: 7, active: false }] },
    ])),
    http.get("/api/audio/files", () => json([{ id: 41, name: "Heavy rain" }])),
    http.get("/api/dnd5e/encounters/summaries", ({ request }) => json({
      encounters: new URL(request.url).searchParams.get("campaignId") === "2" ? [{ id: 12 }] : [],
    })),
  );
  await user.click(button("Check cues"));
  await panel().findByText("2 cues will fail · 1 silent · 1 not checked");
  const rows = panel().getAllByRole("button", { name: /Line/ });
  expect(rows).toHaveLength(4);
  expect(rows[0]).toHaveTextContent('"Heavy rain" is no longer in Storm');
  expect(rows[1]).toHaveTextContent("belongs to Storm King");
  expect(rows[2]).toHaveTextContent("every layer is off");
  expect(rows[3]).toHaveTextContent("Playlist #3 could not be checked");
  expect(saves).not.toHaveBeenCalled();
  expect(FakeHowl.instances).toHaveLength(0);
  expect(currentUrl()).toBe("/notes");
  await user.click(button("Red Keep"));
  expect(panel().getByText("Out of date")).toBeVisible();
  expect(rows[1]).toBeInTheDocument();
});

test("offline requests settle with all cues unchecked", async () => {
  const user = userEvent.setup();
  const { queryClient } = await openMix();
  onlineManager.setOnline(false);
  server.use(http.get("/api/audio/collections/:type", () => HttpResponse.error()),
    http.get("/api/dnd5e/encounters/summaries", () => HttpResponse.error()));
  try {
    await user.click(button("Check cues"));
    await panel().findByText("4 not checked");
    expect(panel().getAllByRole("button", { name: /Not checked/ })).toHaveLength(4);
  } finally {
    // A regression that paused a query must not resume it in another test.
    await queryClient.cancelQueries();
  }
});

function Playback() {
  usePlaylistModule();
  return null;
}

test("a loaded playlist keeps its cached detail and playing track after a server edit", async () => {
  const user = userEvent.setup();
  vault(music);
  const track = { id: 7, name: "First", path: "audio/test/first.mp3", audioType: "music" };
  const detail = { id: 3, name: "Tavern", items: [track] };
  server.use(http.get(playlist + "/3", () => json(detail)), http.get(playlist, () => json([detail])));
  const { queryClient } = renderWithProviders(<>{note()}<Playback /></>, options);
  await user.click(await screen.findByRole("button", { name: "Arrival" }));
  await waitFor(() => {
    loadAll();
    expect(playlistModule.isPlaylistPlaying()).toBe(true);
  });
  const key = collectionKeys.collection("playlist", 3);
  const cached = queryClient.getQueryData(key);
  expect(cached).toBeDefined();
  detail.items = [];
  await user.click(button("Check cues"));
  await panel().findByText("Tavern has no tracks");
  expect(queryClient.getQueryData(key)).toBe(cached);
  expect(playlistModule.getCurrentTrackId()).toBe(7);
  expect(playlistModule.isPlaylistPlaying()).toBe(true);
});

async function pendingCheck() {
  const user = userEvent.setup();
  vault(music);
  const held = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  server.use(http.get(playlist, async () => {
    started.resolve();
    await held.promise;
    return json([{ id: 3, name: "Old private playlist", items: [] }]);
  }, { once: true }), http.get(playlist, () => json([{ id: 3, name: "New", items: [{ id: 1 }] }])));
  const view = renderWithProviders(note(), options);
  await screen.findByRole("button", { name: "Arrival" });
  await user.click(await screen.findByRole("button", { name: "Check cues" }));
  await started.promise;
  expect(panel().getByRole("status")).toHaveTextContent("Checking 1 cue…");
  const release = () => act(async () => {
    const answered = Promise.withResolvers<void>();
    const onResponse = () => answered.resolve();
    server.events.on("response:mocked", onResponse);
    try {
      held.resolve();
      await answered.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
    } finally {
      server.events.removeListener("response:mocked", onResponse);
    }
  });
  return { user, view, release };
}

test("a slow first answer cannot replace a successful retry", async () => {
  const { user, release } = await pendingCheck();
  await user.click(button("Check again"));
  await panel().findByText("No problems found in 1 cue");
  await release();
  expect(panel().getByRole("status")).toHaveTextContent("No problems found in 1 cue");
});

test("closing a pending check returns focus and discards its answer", async () => {
  const { user, release } = await pendingCheck();
  await user.click(button("Close cue check"));
  await release();
  expect(button("Check cues")).toHaveFocus();
  expect(screen.queryByRole("region", { name: "Cue check" })).toBeNull();
});

test("changing notes retires a pending check", async () => {
  const { view, release } = await pendingCheck();
  view.rerender(note("Other.md"));
  await screen.findByRole("button", { name: "Arrival" });
  await release();
  expect(screen.queryByRole("region", { name: "Cue check" })).toBeNull();
});

test("a replacement sign-in sees no previous account data", async () => {
  const { release } = await pendingCheck();
  localStorage.setItem("sessionToken", "replacement");
  await release();
  await panel().findByText("Session changed. Reload the page.");
  expect(screen.queryByText(/Old private playlist/)).toBeNull();
});

test("reveals reader and hidden shelf cues only in the chosen pane and returns focus on Escape", async () => {
  const user = userEvent.setup();
  vault(music + "\n\n%%ttrpg-shelf Bell :: sfx:41%%");
  server.use(http.get(playlist, () => json([])), http.get("/api/audio/files", () => json([])));
  renderWithProviders(<>{note()}{note()}</>, options);
  const [first, second] = screen.getAllByRole("region", { name: "Selected note" });
  await within(second).findByRole("button", { name: "Arrival" });
  await user.click(await within(second).findByRole("button", { name: "Hide cue shelf" }));
  const trigger = within(second).getByRole("button", { name: "Check cues" });
  await user.click(trigger);
  const row = await panel().findByRole("button", { name: /Line 1.*Arrival/ });
  await user.click(row);
  expect(row).toHaveFocus();
  expect(second.querySelector("[data-revealed]")).toHaveTextContent("Arrival");
  await user.click(panel().getByRole("button", { name: /Shelf.*Line 3.*Bell/ }));
  expect(within(second).getByRole("complementary", { name: "Cue shelf" }).querySelector("[data-revealed]")).toHaveTextContent("Bell");
  expect(first.querySelector("[data-revealed]")).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull();
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
  expect(screen.queryByRole("region", { name: "Cue check" })).toBeNull();
});

test("players have no Check cues command", async () => {
  vault(music);
  renderWithProviders(note(), { ...options, user: testUser({ isGm: false }) });
  await screen.findByRole("button", { name: "Arrival" });
  expect(screen.queryByRole("button", { name: "Check cues" })).toBeNull();
});

test("checks the unsaved draft and follows a cue when lines move above it", async () => {
  const user = userEvent.setup();
  const saves = vault("Intro");
  server.use(http.get("/api/audio/files", () => json([])));
  renderWithProviders(note(), options);
  await screen.findByText("Intro");
  await user.click(await screen.findByRole("button", { name: "Check cues" }));
  await panel().findByText("No cues in this note");
  await user.click(button("Edit"));
  const field = await screen.findByRole("textbox", { name: "Note text" });
  const draft = "Intro\n%%ttrpg Bell :: sfx:41%%";
  setNoteText(field, draft);
  expect(panel().getByText("Out of date")).toBeVisible();
  await user.click(button("Check cues"));
  const row = await panel().findByRole("button", { name: /Line 2.*Bell.*Sound #41/ });
  expect(panel().queryByText("Out of date")).toBeNull();
  const moved = "New\nlines\n" + draft;
  setNoteText(field, moved);
  expect(panel().getByText("Out of date")).toBeVisible();
  await user.click(row);
  expect(field).toHaveFocus();
  const at = moved.indexOf("%%");
  expect(noteSelection(field)).toEqual([at, at]);
  expect(noteText(field)).toBe(moved);
  expect(saves).not.toHaveBeenCalled();
});
