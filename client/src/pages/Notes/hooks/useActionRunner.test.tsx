import { act, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ENCOUNTER_KEYS } from "src/pages/EncounterManager/api/dnd5e/encounters/query/keys.js";
import { EncounterManager } from "src/pages/EncounterManager/components/EncounterManager.js";
import * as audio from "src/pages/SoundManager/services/AudioService/index.js";
import { fakeSocket, resetFakeSockets } from "src/test/fakes/socket.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { currentUrl, RouterProbe } from "src/test/routerProbe.js";
import { NoteMarkdown } from "../components/NoteMarkdown/NoteMarkdown.js";

vi.mock("src/services/SocketService/socket.js", async () => (await import("src/test/fakes/socket.js")).socketModule);
vi.mock("src/pages/EncounterManager/components/dnd5e/LiveEncounter/LiveEncounterView.js", () => ({ LiveEncounter: () => null }));
// Playback itself is proven with the audio commands; here they are the boundary.
vi.mock("src/pages/SoundManager/services/AudioService/index.js", () => ({
  ensurePlaylistPlaying: vi.fn(), ensureAmbiencePlaying: vi.fn(), retriggerSfxFile: vi.fn(), retriggerMacro: vi.fn(),
}));

const gm = testUser({ id: 1 });
const ASHES = 4;
const listed = (id: number, name: string) => ({
  id, name, campaignId: ASHES, system: "dnd5e", description: "", location: "", difficulty: "", status: "active",
  createdAt: "2026-12-01T00:00:00.000Z", entityCount: 1, phase: "running",
});
const ford = listed(12, "Blackwater Ford");
const mine = listed(13, "Copper Mine");

/** What the server holds, and the sessions that asked for it. */
let rows: typeof ford[];
let askedAs: (string | null)[];
/** Holds the replies of the reads that start while it is set. Each answers with the rows of its start. */
let gate: Promise<void> | null;
let visited: string[];

beforeEach(() => {
  rows = [ford, mine];
  askedAs = [];
  gate = null;
  visited = [];
  vi.mocked(audio.retriggerSfxFile).mockReset().mockResolvedValue({ ok: true });
  server.use(
    http.get("/api/dnd5e/encounters/summaries", async ({ request }) => {
      askedAs.push(request.headers.get("Authorization"));
      const answer = json({ encounters: rows });
      await gate;
      return answer;
    }),
    http.get("/api/campaigns/:id/current-encounter", () => json({ encounter: null })),
    http.get("/api/dnd5e/encounters/:id/details", ({ params }) =>
      json({ encounterDetails: rows.find(row => row.id === Number(params.id)) })),
  );
});
afterEach(() => resetFakeSockets());

/** Records every navigation, also one to the address already open. */
const Visits = () => {
  const { key, pathname } = useLocation();
  useEffect(() => { visited.push(pathname); }, [key, pathname]);
  return <RouterProbe />;
};

/** A note in front of the GM's encounter section, which stays mounted and watches the campaign. */
async function openNote() {
  const rendered = renderWithProviders(
    <>
      <EncounterManager />
      <NoteMarkdown path="Session.md" content="%%ttrpg Ambush :: encounter:dnd5e/12; sfx:41%%" notePaths={[]} assetPaths={[]} />
      <Visits />
    </>,
    { route: "/notes", user: gm, sessionToken: "opening", campaigns: [testCampaign({ id: ASHES })] },
  );
  const key = ENCOUNTER_KEYS.campaignSummaries(gm.id, ASHES);
  await waitFor(() => expect(rendered.queryClient.getQueryData(key)).toHaveLength(2));
  await waitFor(() => expect(rendered.queryClient.isFetching()).toBe(0));
  askedAs = [];
  return { ...rendered, key, button: screen.getByRole("button", { name: "Ambush" }) };
}
const hold = () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  gate = promise;
  return () => act(async () => { gate = null; resolve(); });
};
const signal = () => act(async () => {
  gate = null;
  fakeSocket("/encounter").serverEmit("campaign:currentEncounterChanged", { campaignId: ASHES });
});

test("after another tab replaced the session, an encounter action sends nothing, caches nothing and stays in the note", async () => {
  const { button, queryClient, key } = await openNote();
  rows = [ford];
  localStorage.setItem("sessionToken", "other");
  await userEvent.click(button);
  await waitFor(() => expect(button.nextElementSibling).toHaveTextContent(/session changed/i));
  expect(askedAs).toEqual([]);
  expect(queryClient.getQueryData(key)).toHaveLength(2);
  expect(currentUrl()).toBe("/notes");
  // The effects after it still run.
  expect(audio.retriggerSfxFile).toHaveBeenCalledWith(41);
});

test("a session replaced while the check is on its way opens nothing", async () => {
  const { button, queryClient, key } = await openNote();
  const release = hold();
  rows = [ford];
  await userEvent.click(button);
  await waitFor(() => expect(askedAs).toEqual(["Bearer opening"]));
  localStorage.setItem("sessionToken", "other");
  await release();
  await waitFor(() => expect(button.nextElementSibling).toHaveTextContent(/session changed/i));
  expect(queryClient.getQueryData(key)).toHaveLength(2);
  expect(currentUrl()).toBe("/notes");
});

test("an encounter deleted elsewhere while the check is on its way is reported and not opened", async () => {
  const { button } = await openNote();
  const release = hold();
  await userEvent.click(button);
  await waitFor(() => expect(askedAs).toHaveLength(1));
  rows = [mine];
  await signal();
  await release();
  await waitFor(() => expect(button.nextElementSibling).toHaveTextContent("Encounter #12 no longer exists"));
  expect(currentUrl()).toBe("/notes");
  expect(audio.retriggerSfxFile).toHaveBeenCalledTimes(1);
});

test.each([
  { list: "is cached", firstLoad: false },
  { list: "is still loading for the first time", firstLoad: true },
])("an unrelated change during the check still opens the encounter once when the list $list", async ({ firstLoad }) => {
  const { button, queryClient, key } = await openNote();
  const release = hold();
  if (firstLoad) await act(async () => { void queryClient.resetQueries({ queryKey: key }); });
  await userEvent.click(button);
  await waitFor(() => expect(askedAs.length).toBeGreaterThan(0));
  await signal();
  await release();
  await waitFor(() => expect(currentUrl()).toBe(`/encounter-manager/${ASHES}/12`));
  await waitFor(() => expect(button).toBeEnabled());
  expect(button.nextElementSibling).toBeEmptyDOMElement();
  expect(visited).toEqual(["/notes", `/encounter-manager/${ASHES}/12`]);
  expect(audio.retriggerSfxFile).toHaveBeenCalledTimes(1);
});
