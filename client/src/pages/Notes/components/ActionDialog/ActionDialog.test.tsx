import { screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { NoteAction } from "shared/domain/notes/types.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { ActionDialog } from "./ActionDialog.js";

const collections = (...items: [number, string][]) => items.map(([id, name]) => ({ id, name, position: id }));

beforeEach(() => {
  installLayoutApis();
  server.use(
    http.get("/api/audio/collections/playlist", () => json(collections([3, "Tavern Night"], [4, "Battle Drums"]))),
    http.get("/api/audio/collections/playlist/3", () => json({
      id: 3, name: "Tavern Night", items: [{ id: 5, name: "Evening", position: 0 }, { id: 6, name: "Last Call", position: 1 }],
    })),
    http.get("/api/audio/collections/playlist/4", () => json({ id: 4, name: "Battle Drums", items: [] })),
    http.get("/api/audio/collections/ambience", () => json(collections([5, "Storm"]))),
    http.get("/api/audio/collections/ambience/5", () => json({
      id: 5, name: "Storm", items: [{ id: 7, name: "Rain" }, { id: 8, name: "Wind" }],
    })),
    http.get("/api/audio/macro", () => json(collections([9, "Door Sequence"]))),
    http.get("/api/audio/folders", () =>
      json([
        { id: 1, name: "Doors", type: "sfx", parentId: null },
        { id: 2, name: "Wooden", type: "sfx", parentId: 1 },
        { id: 3, name: "Metal", type: "sfx", parentId: 1 },
      ]),
    ),
    http.get("/api/audio/files", () =>
      json([
        { id: 41, name: "Door Creak", audioType: "sfx", folderId: 2 },
        { id: 42, name: "Door Creak", audioType: "sfx", folderId: 3 },
        { id: 43, name: "Door Slam", audioType: "sfx", folderId: 2 },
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

const save = () => screen.getByRole("button", { name: "Save" });
const option = (name: string | RegExp) => screen.findByRole("option", { name });
const search = () => screen.getByRole("combobox", { name: "Search action targets" });

test("A sound can be found by browsing folders with no query, and a simple action suggests its name.", async () => {
  const user = userEvent.setup();
  const onSave = renderDialog();
  await waitFor(() => expect(search()).toHaveFocus());

  expect(screen.getAllByRole("option").map(row => row.textContent)).toEqual([
    "Sound effect", "Playlist", "Ambience", "Macro", "Encounter",
  ]);
  await user.keyboard("{Enter}");
  await user.click(await option(/^Doors/));
  expect(await option(/^Metal/)).toBeVisible();
  await user.click(await option(/^Wooden/));
  expect(screen.getByText("Sound effects / Doors / Wooden")).toBeVisible();
  await user.click(await option("Door Creak"));
  const label = screen.getByRole("textbox", { name: "Label" });
  expect(label).toHaveFocus();
  expect(label).toHaveValue("Door Creak");
  await user.keyboard("{Enter}");
  expect(onSave).toHaveBeenCalledWith({ label: "Door Creak", effects: [{ type: "sfx", id: 41 }] });
});

test("Cross-type search shows paths for conflicting filenames and Back restores the scoped search and highlight.", async () => {
  const user = userEvent.setup();
  renderDialog();
  await waitFor(() => expect(search()).toHaveFocus());
  await user.keyboard("door");
  expect(await option(/Door Creak.*Doors \/ Wooden/)).toBeVisible();
  expect(await option(/Door Creak.*Doors \/ Metal/)).toBeVisible();
  expect(await option(/Door Sequence.*Macro/)).toBeVisible();
  await user.clear(search());

  await user.click(await option("Playlist"));
  await user.keyboard("t");
  await option("Tavern Night");
  await user.keyboard("{ArrowDown}{Enter}");
  expect(await option(/Last Call.*Track 2/)).toBeVisible();
  await user.keyboard("{Backspace}");
  expect(search()).toHaveFocus();
  expect(search()).toHaveValue("t");
  expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Tavern Night");
  expect(screen.queryByRole("option", { name: /Door/ })).not.toBeInTheDocument();
});

test("The dialog blocks a second playlist even when both have selected targets.", async () => {
  const user = userEvent.setup();
  renderDialog({ label: "Music", effects: [{ type: "playlist", id: 3 }] });
  expect(save()).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Add another effect" }));
  await user.click(await option("Playlist"));
  await user.click(await option("Battle Drums"));
  await user.click(await option("Usual start"));
  expect(screen.getByText("At most one playlist per action")).toBeVisible();
  expect(save()).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Remove effect 2" }));
  expect(save()).toBeEnabled();
});

test("A deleted target stays visible on reopening and can be replaced.", async () => {
  const user = userEvent.setup();
  const onSave = renderDialog({ label: "Door", effects: [{ type: "sfx", id: 99 }] });
  await user.click(await screen.findByRole("button", { name: /edit effect 1.*#99 \(not found\)/i }));
  await user.type(search(), "slam");
  await user.click(await option(/Door Slam/));
  await user.click(save());

  expect(onSave).toHaveBeenCalledWith({ label: "Door", effects: [{ type: "sfx", id: 43 }] });
});

test("An existing mix retains its checks, requires at least one track and saves named members by ID.", async () => {
  const user = userEvent.setup();
  const onSave = renderDialog({ label: "Storm", effects: [{ type: "ambience", id: 5, fileIds: [7] }] });
  expect(await screen.findByText("Rain")).toBeVisible();
  await user.click(screen.getByRole("button", { name: /edit effect 1.*Storm/i }));
  const rain = await screen.findByRole("checkbox", { name: "Rain" });
  const wind = screen.getByRole("checkbox", { name: "Wind" });
  const useMix = screen.getByRole("button", { name: "Use this mix" });
  expect(rain).toBeChecked();
  expect(screen.getByRole("button", { name: "Use collection defaults" })).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("button", { name: "Custom mix" })).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(rain).toHaveFocus();
  await user.keyboard(" ");
  expect(rain).not.toBeChecked();
  expect(useMix).toBeDisabled();
  await user.keyboard("{ArrowDown} ");
  expect(wind).toBeChecked();
  expect(screen.getByText("Wind", { selector: "p" })).toBeVisible();
  expect(onSave).not.toHaveBeenCalled();
  await user.click(useMix);
  await user.click(save());
  expect(onSave).toHaveBeenCalledWith({ label: "Storm", effects: [{ type: "ambience", id: 5, fileIds: [8] }] });
});


test("The picker only offers encounters from the selected campaign.", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn<(action: NoteAction) => void>();
  server.use(http.get("/api/dnd5e/encounters/summaries", ({ request }) =>
    new URL(request.url).searchParams.get("campaignId") === "17"
      ? json({ encounters: [{ id: 50, name: "Gatehouse fight" }] })
      : json({ encounters: [{ id: 12, name: "Another campaign's fight" }] }),
  ));
  renderWithProviders(<ActionDialog isOpen onSave={onSave} onClose={() => {}} />, {
    user: testUser(),
    campaigns: [testCampaign({ id: 17 })],
  });
  await user.click(await option("Encounter"));
  await user.click(await option("Gatehouse fight"));
  await user.click(save());
  expect(onSave).toHaveBeenCalledWith({
    label: "Gatehouse fight",
    effects: [{ type: "encounter", system: "dnd5e", id: 50 }],
  });
});
