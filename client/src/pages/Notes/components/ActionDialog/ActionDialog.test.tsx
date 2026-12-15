import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { NoteAction } from "shared/domain/notes/types.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { ActionDialog } from "./ActionDialog.js";

/** The control the picker opens beside. */
const anchor = document.createElement("button");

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
        ...["East", "West"].flatMap((branch, index) =>
          [branch, "Town", "House", "Doors"].map((name, depth) => {
            const id = 10 + index * 4 + depth;
            return { id, name, type: "sfx", parentId: depth ? id - 1 : null };
          }),
        ),
        { id: 3, name: "Metal", type: "sfx", parentId: 1 },
      ]),
    ),
    http.get("/api/audio/files", () =>
      json([
        { id: 41, name: "Door Creak", audioType: "sfx", folderId: 2, duration: 4 },
        { id: 42, name: "Door Creak", audioType: "sfx", folderId: 3, duration: 65 },
        { id: 44, name: "Door Creak", audioType: "sfx", folderId: 13 },
        { id: 45, name: "Door Creak", audioType: "sfx", folderId: 17 },
        { id: 46, name: "Bell", audioType: "sfx", folderId: 0 },
        { id: 47, name: "Bell", audioType: "sfx", folderId: 0 },
        { id: 43, name: "Door Slam", audioType: "sfx", folderId: 2 },
      ]),
    ),
  );
});

function renderDialog(initial?: NoteAction) {
  const onSave = vi.fn<(action: NoteAction) => void>();
  renderWithProviders(<ActionDialog isOpen anchor={anchor} initial={initial} onSave={onSave} onClose={() => {}} />, {
    user: testUser(),
  });
  return onSave;
}

const save = () => screen.getByRole("button", { name: "Save" });
const option = (name: string | RegExp) => screen.findByRole("option", { name });
const treeitem = (name: string | RegExp) => screen.findByRole("treeitem", { name });
const search = () => screen.getByRole("combobox", { name: "Search action targets" });

test("A sound can be found by browsing the compact folder tree with keyboard or pointer, and a simple action suggests its name.", async () => {
  const user = userEvent.setup();
  const onSave = renderDialog();
  await waitFor(() => expect(search()).toHaveFocus());

  expect(screen.getAllByRole("option").map(row => row.textContent)).toEqual([
    "Sound effect", "Playlist", "Ambience", "Macro", "Encounter",
  ]);
  await user.keyboard("{Enter}");

  const doors = await treeitem("Doors");
  expect(trail()).toHaveTextContent("Doors");
  expect(doors).toHaveAttribute("aria-expanded", "false");
  expect(doors).toHaveAttribute("aria-level", "1");

  await user.keyboard("{ArrowRight}");
  expect(doors).toHaveAttribute("aria-expanded", "true");
  const metal = await treeitem("Metal");
  const wooden = await treeitem("Wooden");
  expect(metal).toHaveAttribute("aria-level", "2");
  expect(metal).toHaveAttribute("aria-posinset", "1");
  expect(metal).toHaveAttribute("aria-setsize", "2");
  expect(wooden).toHaveAttribute("aria-level", "2");
  expect(wooden).toHaveAttribute("aria-posinset", "2");
  expect(wooden).toHaveAttribute("aria-setsize", "2");

  // ArrowRight on an expanded folder enters its first child; ArrowDown reaches Wooden; ArrowRight expands & enters it.
  await user.keyboard("{ArrowRight}{ArrowDown}{ArrowRight}{ArrowRight}");
  const creak = await treeitem(/^Door Creak/);
  expect(creak).toHaveAttribute("aria-level", "3");
  expect(creak).toHaveAttribute("aria-selected", "true");

  // ArrowLeft moves back to parent folder, and a second ArrowLeft collapses it.
  await user.keyboard("{ArrowLeft}");
  expect(wooden).toHaveAttribute("aria-selected", "true");
  await user.keyboard("{ArrowLeft}");
  expect(wooden).toHaveAttribute("aria-expanded", "false");

  // Clicking expands Wooden again and selects Door Creak.
  await user.click(wooden);
  await user.click(await treeitem(/^Door Creak/));
  const label = screen.getByRole("textbox", { name: "Label" });
  expect(label).toHaveFocus();
  expect(label).toHaveValue("Door Creak");
  await user.keyboard("{Enter}");
  expect(onSave).toHaveBeenCalledWith({ label: "Door Creak", effects: [{ type: "sfx", id: 41 }] });
});

const trail = () => screen.getByRole("status", { name: "Sound folder" });

test.each(["all actions", "Sound effect"])("Deep Door Creak matches in %s show their branch and save the highlighted ID.", async scope => {
  const user = userEvent.setup();
  const onSave = renderDialog();
  await waitFor(() => expect(search()).toHaveFocus());
  if (scope === "Sound effect") await user.click(await option(scope));
  await user.keyboard("Door Creak");
  const east = await option(/Door Creak.*East \/ Town \/ House \/ Doors/);
  const west = await option(/Door Creak.*West \/ Town \/ House \/ Doors/);
  await user.hover(east);
  expect(trail()).toHaveTextContent("East / Town / House / Doors");
  await user.click(trail());
  expect(search()).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(west).toHaveAttribute("aria-selected", "true");
  expect(trail()).toHaveTextContent("West / Town / House / Doors");
  await user.keyboard("{Enter}{Enter}");
  expect(onSave).toHaveBeenCalledWith({ label: "Door Creak", effects: [{ type: "sfx", id: 45 }] });
});

test("Root matches keep duplicate IDs and the trail clears on other actions or no matches.", async () => {
  const user = userEvent.setup();
  renderDialog();
  await user.type(search(), "bell");
  expect(await option(/Bell.*#46/)).toBeVisible();
  expect(await option(/Bell.*#47/)).toBeVisible();
  const folderStatus = trail();
  expect(trail()).toHaveTextContent("Library root");
  await user.keyboard("s");
  expect(trail()).toBeEmptyDOMElement();
  await user.clear(search());
  await user.keyboard("door");
  await user.hover(await option(/Door Sequence/));
  expect(trail()).toBe(folderStatus);
  expect(trail()).toBeEmptyDOMElement();
});

test("Searching inside Sound effects switches to flat path-labelled matches and clearing restores the tree state.", async () => {
  const user = userEvent.setup();
  renderDialog();
  await waitFor(() => expect(search()).toHaveFocus());
  await user.click(await option("Sound effect"));

  await user.click(await treeitem("Doors"));
  await user.click(await treeitem("Wooden"));
  await user.keyboard("{ArrowDown}{ArrowDown}");
  const slam = await treeitem("Door Slam");
  expect(slam).toHaveAttribute("aria-selected", "true");

  // Searching matches folder paths too and replaces the tree with a flat listbox.
  await user.keyboard("metal");
  expect(screen.queryByRole("tree")).not.toBeInTheDocument();
  expect(await option(/Door Creak.*Doors \/ Metal/)).toBeVisible();

  // Clearing keeps the Sound effect scope and restores expanded branches and active row.
  await user.click(screen.getByRole("button", { name: "Clear search" }));
  expect(screen.getByRole("tree", { name: "Sound effects" })).toBeVisible();
  expect(await treeitem("Doors")).toHaveAttribute("aria-expanded", "true");
  expect(await treeitem("Wooden")).toHaveAttribute("aria-expanded", "true");
  expect(await treeitem("Door Slam")).toHaveAttribute("aria-selected", "true");
  expect(trail()).toHaveTextContent("Doors / Wooden");
});

test("Cross-type search ranks prefix matches first, removing a scope chip widens the query, and Back restores prior scope state.", async () => {
  const user = userEvent.setup();
  renderDialog();
  await waitFor(() => expect(search()).toHaveFocus());
  await user.keyboard("door");
  expect(await option(/Door Creak.*Doors \/ Wooden/)).toBeVisible();
  expect(await option(/Door Creak.*Doors \/ Metal/)).toBeVisible();
  expect(await option(/Door Sequence.*Macro/)).toBeVisible();

  // Removing a scope chip preserves the query and searches across every type.
  await user.clear(search());
  await user.click(await option("Sound effect"));
  await user.keyboard("door");
  expect(screen.queryByRole("option", { name: /Door Sequence/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Remove Sound effect scope" }));
  expect(search()).toHaveValue("door");
  expect(await option(/Door Sequence.*Macro/)).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Clear search" }));
  await user.click(await option("Playlist"));
  await user.keyboard("t");
  // Prefix match "Tavern Night" ranks ahead of substring match "Battle Drums".
  await option("Tavern Night");
  expect(screen.getAllByRole("option").map(row => row.textContent)).toEqual(["Tavern Night", "Battle Drums"]);
  await user.keyboard("{Enter}");
  expect(await option(/Last Call.*Track 2/)).toBeVisible();
  await user.keyboard("{Backspace}");
  expect(search()).toHaveFocus();
  expect(search()).toHaveValue("t");
  expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Tavern Night");
  expect(screen.queryByRole("option", { name: /Door/ })).not.toBeInTheDocument();
});

test("Occupied singleton types are marked Already in cue when adding, blocked by validation, and replaceable when editing.", async () => {
  const user = userEvent.setup();
  renderDialog({ label: "Music", effects: [{ type: "playlist", id: 3 }] });
  expect(save()).toBeEnabled();

  await user.click(screen.getByRole("button", { name: "Add another effect" }));
  await user.click(await option(/Playlist.*Already in cue/));
  await user.click(await option(/Battle Drums.*Already in cue/));
  await user.click(await option("Usual start"));
  expect(screen.getByText("At most one playlist per action")).toBeVisible();
  expect(save()).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Remove effect 2" }));
  expect(save()).toBeEnabled();

  // Editing the existing playlist does not mark Playlist as already occupied.
  await user.click(await screen.findByRole("button", { name: /Edit effect 1.*Tavern Night/i }));
  await user.click(screen.getByRole("button", { name: "Back" }));
  await user.click(screen.getByRole("button", { name: "Remove Playlist scope" }));
  expect(await option("Playlist")).toBeVisible();
});

test("A deleted target shows Unavailable on reopening and can be replaced.", async () => {
  const user = userEvent.setup();
  const onSave = renderDialog({ label: "Door", effects: [{ type: "sfx", id: 99 }] });
  const editButton = await screen.findByRole("button", { name: /edit effect 1.*#99 \(not found\)/i });
  expect(within(editButton).getByText("Unavailable")).toBeVisible();
  expect(within(editButton).getByText("Choose replacement")).toBeVisible();

  await user.click(editButton);
  await user.type(search(), "slam");
  await user.click(await option(/Door Slam/));
  await user.click(save());

  expect(onSave).toHaveBeenCalledWith({ label: "Door", effects: [{ type: "sfx", id: 43 }] });
});

test("Ambience custom mix preserves choices across mode switches and filters, retains unavailable tracks, and confirms with Ctrl+Enter.", async () => {
  const user = userEvent.setup();
  const onSave = renderDialog({ label: "Storm", effects: [{ type: "ambience", id: 5, fileIds: [7, 999] }] });
  expect(await screen.findByText(/Rain/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: /edit effect 1.*Storm/i }));

  const defaultsRadio = screen.getByRole("radio", { name: "Collection defaults" });
  const customRadio = screen.getByRole("radio", { name: "Custom mix" });
  expect(customRadio).toBeChecked();
  expect(customRadio).toHaveFocus();

  const rain = await option("Rain");
  const wind = await option("Wind");
  expect(rain).toHaveAttribute("aria-selected", "true");
  expect(wind).toHaveAttribute("aria-selected", "false");
  expect(screen.getByText("Unavailable tracks")).toBeVisible();
  expect(screen.getByText("Track #999 (unavailable)")).toBeVisible();
  expect(screen.getByRole("button", { name: "Use mix" })).toBeDisabled();

  // Filtering hides Rain visually while keeping it counted and keeping unavailable tracks visible.
  const filterInput = screen.getByRole("combobox", { name: "Filter ambience tracks" });
  await user.type(filterInput, "wind");
  expect(screen.queryByRole("option", { name: "Rain" })).not.toBeInTheDocument();
  expect(screen.getByText("2 selected")).toBeVisible();
  expect(screen.getByText("Track #999 (unavailable)")).toBeVisible();
  await user.keyboard("{Enter}");
  expect(screen.getByText("3 selected")).toBeVisible();

  // Switching to defaults and back preserves the custom selection.
  defaultsRadio.focus();
  await user.click(defaultsRadio);
  expect(screen.getByRole("button", { name: "Use defaults" })).toBeVisible();
  await user.keyboard("{ArrowRight}");
  expect(customRadio).toBeChecked();
  expect(screen.getByText("3 selected")).toBeVisible();

  // Explicitly remove the unavailable track and uncheck Rain via listbox Space.
  await user.clear(screen.getByRole("combobox", { name: "Filter ambience tracks" }));
  await user.click(screen.getByRole("button", { name: "Remove unavailable track #999" }));
  expect(screen.queryByText("Unavailable tracks")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Use mix" })).toBeEnabled();

  const trackList = screen.getByRole("listbox", { name: "Ambience tracks" });
  trackList.focus();
  await user.keyboard(" ");
  expect(await option("Rain")).toHaveAttribute("aria-selected", "false");
  expect(await option("Wind")).toHaveAttribute("aria-selected", "true");
  expect(onSave).not.toHaveBeenCalled();

  await user.keyboard("{Control>}{Enter}{/Control}");
  await user.click(save());
  expect(onSave).toHaveBeenCalledWith({ label: "Storm", effects: [{ type: "ambience", id: 5, fileIds: [8] }] });
});

test("Effects can be reordered with Alt+Arrow while focus follows the moved effect, and Ctrl+Enter saves.", async () => {
  const user = userEvent.setup();
  const onSave = renderDialog({
    label: "Arrival",
    effects: [{ type: "playlist", id: 3 }, { type: "sfx", id: 41 }],
  });

  const secondEffect = await screen.findByRole("button", { name: /Edit effect 2: Sound effect, Door Creak/ });
  secondEffect.focus();
  await user.keyboard("{Alt>}{ArrowUp}{/Alt}");

  const movedEffect = screen.getByRole("button", { name: /Edit effect 1: Sound effect, Door Creak/ });
  expect(movedEffect).toHaveFocus();

  await user.keyboard("{Control>}{Enter}{/Control}");
  expect(onSave).toHaveBeenCalledWith({
    label: "Arrival",
    effects: [{ type: "sfx", id: 41 }, { type: "playlist", id: 3 }],
  });
});

test("Reopening a playlist track past the first page keeps it selected.", async () => {
  const user = userEvent.setup();
  const manyTracks = Array.from({ length: 60 }, (_, index) => ({
    id: index + 100,
    name: `Song ${index + 1}`,
    position: index,
  }));
  server.use(
    http.get("/api/audio/collections/playlist/3", () => json({ id: 3, name: "Tavern Night", items: manyTracks })),
  );

  const onSave = renderDialog({ label: "Late", effects: [{ type: "playlist", id: 3, trackIndex: 54 }] });
  await user.click(await screen.findByRole("button", { name: /Edit effect 1.*Tavern Night/i }));
  const track55 = await option(/Song 55.*Track 55/);
  expect(track55).toHaveAttribute("aria-selected", "true");
  expect(await option("Usual start")).toHaveAttribute("aria-selected", "false");
  await user.click(track55);
  await user.click(save());
  expect(onSave).toHaveBeenCalledWith({ label: "Late", effects: [{ type: "playlist", id: 3, trackIndex: 54 }] });
});

test("An unavailable saved track is not overwritten by Enter.", async () => {
  const user = userEvent.setup();
  const onSave = renderDialog({ label: "Missing", effects: [{ type: "playlist", id: 3, trackIndex: 80 }] });
  await user.click(await screen.findByRole("button", { name: /Edit effect 1.*Tavern Night/i }));
  expect(await screen.findByText("Track 81 is unavailable.")).toBeVisible();
  expect(await option("Usual start")).toHaveAttribute("aria-selected", "false");
  await user.keyboard("{Enter}");
  expect(screen.getByRole("combobox", { name: "Search tracks" })).toBeVisible();
  expect(onSave).not.toHaveBeenCalled();
});

test("Reopening a saved sound expands its ancestor folders even when files resolve before folders.", async () => {
  const user = userEvent.setup();
  let releaseFolders!: () => void;
  const folderGate = new Promise<void>(resolve => {
    releaseFolders = resolve;
  });
  server.use(
    http.get("/api/audio/folders", async () => {
      await folderGate;
      return json([
        { id: 1, name: "Doors", type: "sfx", parentId: null },
        { id: 2, name: "Wooden", type: "sfx", parentId: 1 },
      ]);
    }),
  );

  renderDialog({ label: "Creak", effects: [{ type: "sfx", id: 41 }] });
  await user.click(await screen.findByRole("button", { name: /Edit effect 1.*Door Creak/i }));
  expect(await treeitem("Door Creak 0:04")).toBeVisible();

  expect(trail()).toBeEmptyDOMElement();
  releaseFolders();
  expect(await treeitem("Doors")).toHaveAttribute("aria-expanded", "true");
  expect(await treeitem("Wooden")).toHaveAttribute("aria-expanded", "true");
  expect(trail()).toHaveTextContent("Doors / Wooden");
  expect(await treeitem("Door Creak 0:04")).toHaveAttribute("aria-level", "3");
  expect(await treeitem("Door Creak 0:04")).toHaveAttribute("aria-selected", "true");
});

test("The picker only offers encounters from the selected campaign.", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn<(action: NoteAction) => void>();
  server.use(http.get("/api/dnd5e/encounters/summaries", ({ request }) =>
    new URL(request.url).searchParams.get("campaignId") === "17"
      ? json({ encounters: [{ id: 50, name: "Gatehouse fight" }] })
      : json({ encounters: [{ id: 12, name: "Another campaign's fight" }] }),
  ));
  renderWithProviders(<ActionDialog isOpen anchor={anchor} onSave={onSave} onClose={() => {}} />, {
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

/** The picker beside its button, on a page with something else to press. */
function renderOnPage(initial?: NoteAction) {
  const onClose = vi.fn<() => void>();
  const onOutsideClick = vi.fn<() => void>();
  renderWithProviders(
    <>
      <button type="button" onClick={onOutsideClick}>Other note</button>
      <ActionDialog isOpen anchor={anchor} initial={initial} onSave={() => {}} onClose={onClose} />
    </>,
    { user: testUser() },
  );
  return { onClose, onOutsideClick };
}

test("The page behind an untouched picker stays usable: a press there closes the picker and goes through.", async () => {
  const user = userEvent.setup();
  const { onClose, onOutsideClick } = renderOnPage();
  await user.click(await option("Playlist"));
  await user.click(screen.getByRole("button", { name: "Other note" }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(onOutsideClick).toHaveBeenCalledOnce();
});

test("A half-built cue survives a press outside, Escape and Close until Discard is chosen.", async () => {
  const user = userEvent.setup();
  const { onClose, onOutsideClick } = renderOnPage();
  await user.click(await option("Sound effect"));
  await user.click(await treeitem("Doors"));
  await user.click(await treeitem("Wooden"));
  await user.click(await treeitem("Door Slam"));
  const label = screen.getByRole("textbox", { name: "Label" });

  await user.click(screen.getByRole("button", { name: "Other note" }));
  expect(onOutsideClick).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("button", { name: "Discard" })).not.toBeInTheDocument();
  expect(label).toHaveFocus();
  expect(label).toHaveValue("Door Slam");

  // Escape asks, and a second Escape keeps editing.
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(label).toHaveFocus();

  // Escape while adding another effect only goes back to the cue.
  await user.click(screen.getByRole("button", { name: "Add another effect" }));
  await user.keyboard("{Escape}");
  expect(screen.getByRole("textbox", { name: "Label" })).toHaveValue("Door Slam");

  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Discard" }));
  expect(onClose).toHaveBeenCalledOnce();
});

test("A custom ambience mix in progress counts as a half-built cue.", async () => {
  const user = userEvent.setup();
  const { onClose, onOutsideClick } = renderOnPage();
  await user.click(await option("Ambience"));
  await user.click(await option("Storm"));
  await user.click(screen.getByRole("radio", { name: "Custom mix" }));
  await user.click(await option("Rain"));
  await user.click(screen.getByRole("button", { name: "Other note" }));
  expect(onClose).not.toHaveBeenCalled();
  expect(onOutsideClick).not.toHaveBeenCalled();
  expect(await option("Rain")).toHaveAttribute("aria-selected", "true");
});
