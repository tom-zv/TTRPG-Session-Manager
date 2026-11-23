import { screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { NoteAction, NoteEffect } from "shared/domain/notes/types.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { ActionDialog } from "./ActionDialog.js";

const collections = (...items: [number, string][]) => items.map(([id, name]) => ({ id, name, position: id }));

beforeEach(() => {
  installLayoutApis();
  server.use(
    http.get("/api/audio/collections/playlist", () => json(collections([3, "Tavern Night"], [4, "Battle Drums"]))),
    http.get("/api/audio/files", () =>
      json([
        { id: 41, name: "Door Creak", audioType: "sfx", folderId: 2 },
        { id: 42, name: "Thunder", audioType: "sfx", folderId: 2 },
      ]),
    ),
  );
});

function renderDialog(initial?: NoteAction) {
  const onSave = vi.fn<(action: NoteAction) => void>();
  renderWithProviders(<ActionDialog isOpen initial={initial} onSave={onSave} onClose={() => {}} />, {
    user: testUser(),
  });
  return onSave;
}

const effect = (number: number) => within(screen.getByRole("group", { name: `Effect ${number}` }));
const save = () => screen.getByRole("button", { name: "Save" });
const optionNames = () =>
  within(screen.getByRole("listbox")).getAllByRole("option").map(option => option.textContent);

async function search(user: UserEvent, field: HTMLElement, text: string) {
  await user.click(field);
  await user.clear(field);
  await user.type(field, text);
}

test("The dialog filters playlists and sounds by name and saves the catalog targets picked with keyboard or pointer.", async () => {
  const user = userEvent.setup();
  const onSave = renderDialog();
  // The dialog takes focus a frame after it opens (jsdom has no layout, so the dialog itself).
  await waitFor(() => expect(screen.getByRole("dialog")).toHaveFocus());
  await user.type(screen.getByRole("textbox", { name: "Label" }), "Arrival");

  const playlists = effect(1).getByRole("combobox", { name: "Search playlists" });
  await user.click(playlists);
  expect(await screen.findByRole("option", { name: "Battle Drums" })).toBeVisible();
  await user.type(playlists, "tAVe");
  expect(optionNames()).toEqual(["Tavern Night"]);
  // Escape closes the list, not the dialog, and the search commits nothing.
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(playlists).toHaveValue("");
  expect(save()).toBeDisabled();
  await search(user, playlists, "tAVe");
  await user.keyboard("{ArrowDown}{Enter}");
  expect(playlists).toHaveValue("Tavern Night");

  await user.click(screen.getByRole("button", { name: "Add effect" }));
  const sounds = effect(2).getByRole("combobox", { name: "Search sounds" });
  // Text that matches nothing, or that was never picked, is not a target.
  await search(user, sounds, "zzz");
  expect(effect(2).getByText("No matches")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog")).toBeVisible();
  await search(user, sounds, "Door Creak");
  expect(save()).toBeDisabled();
  await user.tab();
  expect(sounds).toHaveValue("");
  expect(save()).toBeDisabled();

  await search(user, sounds, "dOOr");
  expect(optionNames()).toEqual(["Door Creak"]);
  await user.click(screen.getByRole("option", { name: "Door Creak" }));
  expect(sounds).toHaveValue("Door Creak");
  // A search that ends without a pick shows the selection again.
  await search(user, sounds, "thun");
  await user.tab();
  expect(sounds).toHaveValue("Door Creak");

  await user.type(effect(1).getByRole("spinbutton", { name: "Start at track (optional)" }), "2");
  await user.click(save());

  expect(onSave.mock.calls).toEqual([
    [{ label: "Arrival", effects: [{ type: "playlist", id: 3, trackIndex: 1 }, { type: "sfx", id: 41 }] }],
  ]);
});

test("The dialog blocks a second playlist and says why.", async () => {
  const user = userEvent.setup();
  renderDialog({ label: "Music", effects: [{ type: "playlist", id: 3 }] });
  expect(await screen.findByRole("button", { name: "Save" })).toBeEnabled();

  await user.click(screen.getByRole("button", { name: "Add effect" }));
  await user.selectOptions(effect(2).getByRole("combobox", { name: "Effect type" }), "Playlist");

  expect(screen.getByText("At most one playlist per action")).toBeVisible();
  await search(user, effect(2).getByRole("combobox", { name: "Search playlists" }), "battle");
  await user.click(await screen.findByRole("option", { name: "Battle Drums" }));
  expect(screen.getByText("At most one playlist per action")).toBeVisible();
  expect(save()).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Remove effect 2" }));
  expect(save()).toBeEnabled();
});

test("An effect whose target no longer exists is shown as not found and can be replaced.", async () => {
  const user = userEvent.setup();
  const onSave = renderDialog({ label: "Door", effects: [{ type: "sfx", id: 99 }] });
  const sounds = await screen.findByRole("combobox", { name: "Search sounds" });
  await screen.findByDisplayValue("#99 (not found)");

  await search(user, sounds, "creak");
  await user.click(await screen.findByRole("option", { name: "Door Creak" }));
  await user.click(save());

  expect(onSave.mock.calls).toEqual([[{ label: "Door", effects: [{ type: "sfx", id: 41 }] }]]);
});

test("An existing ambience mix survives saving unchanged.", async () => {
  const user = userEvent.setup();
  server.use(http.get("/api/audio/collections/ambience", () => json(collections([5, "Storm"]))));
  const mix: NoteEffect = { type: "ambience", id: 5, fileIds: [41, 42] };
  const onSave = renderDialog({ label: "Storm", effects: [mix] });
  await screen.findByRole("combobox", { name: "Search ambiences" });

  await user.click(save());

  expect(onSave.mock.calls).toEqual([[{ label: "Storm", effects: [mix] }]]);
});
