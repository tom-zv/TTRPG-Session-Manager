import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { PreparedAction } from "shared/domain/notes/obsidian.js";
import { useSelectedCampaign } from "src/app/contexts/CampaignSelectionContext.js";
import { getActiveQueryClient } from "src/QueryProvider.js";
import { collectionKeys } from "src/pages/SoundManager/api/collections/useCollectionQueries.js";
import * as audio from "src/pages/SoundManager/services/AudioService/index.js";
import type { CommandResult } from "src/pages/SoundManager/services/AudioService/index.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser, type ProviderOptions } from "src/test/render.js";
import { currentUrl, RouterProbe } from "src/test/routerProbe.js";
import { ActionControl } from "./ActionControl.js";
import { NoteMarkdown } from "./NoteMarkdown.js";

// Playback itself is proven with the audio commands; here they are the boundary.
vi.mock("src/pages/SoundManager/services/AudioService/index.js", () => ({
  ensurePlaylistPlaying: vi.fn(),
  ensureAmbiencePlaying: vi.fn(),
  retriggerSfxFile: vi.fn(),
  retriggerMacro: vi.fn(),
}));

const ok: CommandResult = { ok: true };
const missing = (target: string): CommandResult => ({
  ok: false,
  reason: "missing",
  message: `${target} no longer exists`,
});

beforeEach(() => {
  for (const command of [
    audio.ensurePlaylistPlaying,
    audio.ensureAmbiencePlaying,
    audio.retriggerSfxFile,
    audio.retriggerMacro,
  ]) {
    vi.mocked(command).mockReset().mockResolvedValue(ok);
  }
});

const SelectedCampaign = () => <p>{useSelectedCampaign()?.name}</p>;

const renderNote = (content: string, options: ProviderOptions = {}) =>
  renderWithProviders(
    <>
      <NoteMarkdown path="Session.md" content={content} notePaths={[]} assetPaths={[]} />
      <SelectedCampaign />
      <RouterProbe />
    </>,
    { route: "/notes", user: testUser(), ...options },
  );

/** The text of the live region that follows a button. */
const messageAfter = (button: HTMLElement) => {
  const region = button.nextElementSibling;
  expect(region).toHaveAttribute("role", "status");
  return region?.textContent;
};

test("Clicking a block button in a note runs its effects; the failures appear next to the button.", async () => {
  const user = userEvent.setup();
  const requestedCampaigns: (string | null)[] = [];
  server.use(
    http.get("/api/dnd5e/encounters/summaries", ({ request }) => {
      requestedCampaigns.push(new URL(request.url).searchParams.get("campaignId"));
      return json({ encounters: [{ id: 12 }] });
    }),
  );
  vi.mocked(audio.ensurePlaylistPlaying).mockResolvedValue(missing("Playlist #3"));
  vi.mocked(audio.retriggerMacro).mockResolvedValue({
    ok: false,
    reason: "unavailable",
    message: "Macro #7 could not be played",
  });
  const note = "%%ttrpg Tavern :: playlist:3@1; ambience:5; sfx:41; macro:7; encounter:dnd5e/12%%";
  const view = renderNote(note, { campaigns: [testCampaign({ id: 4 })] });
  await screen.findByText("Test campaign");

  const button = screen.getByRole("button", { name: "Tavern" });
  expect(button).toHaveAttribute(
    "title",
    "Plays Playlist #3 + Ambience #5 + Sound #41 + Macro #7 + Opens Encounter #12",
  );
  await user.click(button);

  await waitFor(() => expect(currentUrl()).toBe("/encounter-manager/4/12"));
  await waitFor(() =>
    expect(messageAfter(button)).toBe("Playlist #3 no longer exists; Macro #7 could not be played"),
  );
  expect(audio.ensurePlaylistPlaying).toHaveBeenCalledWith(3, 1);
  expect(audio.ensureAmbiencePlaying).toHaveBeenCalledWith(5, undefined);
  expect(audio.retriggerSfxFile).toHaveBeenCalledWith(41);
  expect(audio.retriggerMacro).toHaveBeenCalledWith(7);
  expect(requestedCampaigns).toEqual(["4"]);

  // With no campaign to look in, an encounter cannot be opened.
  view.unmount();
  renderNote(note, { campaigns: [] });
  const withoutCampaign = screen.getByRole("button", { name: "Tavern" });
  await user.click(withoutCampaign);

  await waitFor(() => expect(messageAfter(withoutCampaign)).toContain("Select a campaign to open encounters"));
  expect(currentUrl()).toBe("/notes");
});

// Row 6 through the real lookup (review 09-R1): the id is compared, and the list is read fresh.
test("An encounter that does not exist is reported and nothing navigates; once it is created, the next click opens it.", async () => {
  const user = userEvent.setup();
  let encounters = [{ id: 12 }];
  server.use(http.get("/api/dnd5e/encounters/summaries", () => json({ encounters })));
  renderNote("%%ttrpg Ambush :: encounter:dnd5e/13%%", { campaigns: [testCampaign({ id: 4 })] });
  await screen.findByText("Test campaign");
  const button = screen.getByRole("button", { name: "Ambush" });

  await user.click(button);
  await waitFor(() => expect(messageAfter(button)).toBe("Encounter #13 no longer exists"));
  expect(currentUrl()).toBe("/notes");

  encounters = [{ id: 12 }, { id: 13 }];
  await user.click(button);
  await waitFor(() => expect(currentUrl()).toBe("/encounter-manager/4/13"));
});

test("Clicking twice quickly runs the effects once.", async () => {
  const user = userEvent.setup();
  let finish = () => {};
  vi.mocked(audio.retriggerSfxFile).mockImplementation(
    () => new Promise<CommandResult>(resolve => (finish = () => resolve(ok))),
  );
  renderNote("%%ttrpg Bell :: sfx:41%%");
  const button = screen.getByRole("button", { name: "Bell" });

  await user.dblClick(button);
  expect(audio.retriggerSfxFile).toHaveBeenCalledTimes(1);

  // Once the run is over the button works again.
  finish();
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
  expect(audio.retriggerSfxFile).toHaveBeenCalledTimes(2);
  finish();
  await waitFor(() => expect(button).toBeEnabled());
});

test("An inline marker renders as a button inside its sentence, and a link marker renders its wrapped words as the control.", async () => {
  const user = userEvent.setup();
  renderNote(
    [
      "Listen %%ttrpg Wind :: ambience:5%% closely.",
      "",
      "Open %%ttrpg[%%the old gate%%ttrpg] Gate :: macro:7%% or %%ttrpg[%%ring the bell%%ttrpg] :: sfx:41%% now.",
      "",
      // Only markers make actions: the app's internal link scheme does nothing when typed in a note.
      "[Copy](ttrpg-action:0) <TTRPG-ACTION:0> [Ref][copy]",
      "",
      "[copy]: ttrpg-action:0",
    ].join("\n"),
  );

  const wind = screen.getByRole("button", { name: "Wind" });
  expect(wind.closest("p")).toHaveTextContent("Listen Wind closely.");
  // A link with its own label shows the phrase and is named by the label.
  const gate = screen.getByRole("button", { name: "Gate" });
  expect(gate).toHaveTextContent("the old gate");
  const bell = screen.getByRole("button", { name: "ring the bell" });
  expect(gate.closest("p")).toHaveTextContent("Open the old gate or ring the bell now.");
  expect(screen.getAllByRole("button")).toEqual([wind, gate, bell]);
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  expect(screen.getByText("Copy")).toBeVisible();

  await user.click(gate);
  await waitFor(() => expect(gate).toBeEnabled());
  expect(audio.retriggerMacro).toHaveBeenCalledWith(7);
  expect(audio.ensureAmbiencePlaying).not.toHaveBeenCalled();
});

test("An invalid marker shows its reason and has no button.", () => {
  renderNote("%%ttrpg Broken :: playlist:three%%");

  expect(screen.getByRole("note")).toHaveTextContent(/^Invalid action: .*'three'/);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

test("A successful run after a failed one clears the message.", async () => {
  const user = userEvent.setup();
  vi.mocked(audio.ensurePlaylistPlaying).mockResolvedValueOnce(missing("Playlist #3"));
  renderNote("%%ttrpg Tavern :: playlist:3%%");
  const button = screen.getByRole("button", { name: "Tavern" });

  await user.click(button);
  await waitFor(() => expect(messageAfter(button)).toBe("Playlist #3 no longer exists"));
  await user.click(button);
  await waitFor(() => expect(button).toBeEnabled());

  expect(audio.ensurePlaylistPlaying).toHaveBeenCalledTimes(2);
  expect(messageAfter(button)).toBe("");
});

test("A cue that starts an ambience whose layers are all off says so, and one that names its sounds does not.", async () => {
  const user = userEvent.setup();
  const layer = (id: number, active: boolean) => ({ type: "file", id, name: `Layer ${id}`, active });
  // The command leaves the collection it read in the cache.
  const read = (...items: object[]) => vi.mocked(audio.ensureAmbiencePlaying).mockImplementation(async id => {
    getActiveQueryClient().setQueryData(collectionKeys.collection("ambience", id), { type: "collection", id, name: "Storm", items });
    return ok;
  });
  read(layer(1, false), layer(2, false));
  renderNote("%%ttrpg Storm :: ambience:5%% %%ttrpg Rain only :: ambience:5@1%%");
  const button = screen.getByRole("button", { name: "Storm" });

  await user.click(button);
  await waitFor(() => expect(messageAfter(button)).toBe("Storm is on, but every layer is off"));
  const mix = screen.getByRole("button", { name: "Rain only" });
  await user.click(mix);
  await waitFor(() => expect(audio.ensureAmbiencePlaying).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(mix).toBeEnabled());
  expect(messageAfter(mix)).toBe("");

  read(layer(1, false), layer(2, true));
  await user.click(button);
  await waitFor(() => expect(messageAfter(button)).toBe(""));
});

const prepared = (label: string): PreparedAction => ({
kind: "action",
form: "block",
action: { label, effects: [{ type: "sfx", id: 4 }] },
range: { start: 0, end: 10 },
});

test("asks first and deletes once after the GM confirms", async () => {
  const user = userEvent.setup();
  const onDelete = vi.fn();
  renderWithProviders(<ActionControl action={prepared("Thunder")} editable onDelete={onDelete} />, { user: testUser() });

  await user.click(screen.getByRole("button", { name: "Delete action Thunder" }));
  const question = await screen.findByRole("dialog", { name: "Delete action?" });
  expect(question).toHaveTextContent("Delete action Thunder? This cannot be undone.");
  expect(onDelete).not.toHaveBeenCalled();

  await user.click(within(question).getByRole("button", { name: "Delete" }));

  expect(onDelete).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Cancel and Escape delete nothing, focus starts on Cancel and returns to the trash button", async () => {
  const user = userEvent.setup();
  const onDelete = vi.fn();
  renderWithProviders(<ActionControl action={prepared("Thunder")} editable onDelete={onDelete} />, { user: testUser() });
  const trash = screen.getByRole("button", { name: "Delete action Thunder" });

  await user.click(trash);
  await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(trash).toHaveFocus());

  await user.click(trash);
  await screen.findByRole("dialog");
  await user.keyboard("{Escape}");

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onDelete).not.toHaveBeenCalled();
});

test("a question about an action that has been replaced is not answered for the new one", async () => {
  const user = userEvent.setup();
  const onDelete = vi.fn();
  const Harness = () => {
    const [label, setLabel] = useState("Thunder");
    return (
      <>
        <button type="button" onClick={() => setLabel("Rain")}>Swap</button>
        <button type="button" onClick={() => setLabel("Thunder")}>Swap back</button>
        <ActionControl action={prepared(label)} editable onDelete={onDelete} />
      </>
    );
  };
  renderWithProviders(<Harness />, { user: testUser() });

  await user.click(screen.getByRole("button", { name: "Delete action Thunder" }));
  await screen.findByRole("dialog", { name: "Delete action?" });
  // The dialog is modal, so the change comes from elsewhere (an external edit); drive it without a click.
  await vi.waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
  act(() => screen.getByRole("button", { name: "Swap", hidden: true }).click());

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onDelete).not.toHaveBeenCalled();

  // The old subject coming back does not reopen a question nobody asked again.
  act(() => screen.getByRole("button", { name: "Swap back" }).click());
  expect(screen.getByRole("button", { name: "Delete action Thunder" })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
});
