import { screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { NoteView } from "./NoteView.js";

const path = "Session.md";

interface Save {
  path: string | null;
  ifMatch: string | null;
  body: string;
}

/** The vault's side: serves `file`, records each PUT and replaces the file unless told to refuse. */
function vault(content: string) {
  const state = {
    file: { path, content, hash: "hash-1" } as NoteDTO,
    saves: [] as Save[],
    refuse: undefined as undefined | (() => HttpResponse<never> | Response),
  };
  server.use(
    http.get("/api/notes/note", () => json(state.file)),
    http.put("/api/notes/note", async ({ request }) => {
      const body = await request.text();
      state.saves.push({
        path: new URL(request.url).searchParams.get("path"),
        ifMatch: request.headers.get("If-Match"),
        body,
      });
      if (state.refuse) return state.refuse();
      state.file = { path, content: body, hash: `hash-${state.saves.length + 1}` };
      return json(state.file);
    }),
    http.get("/api/audio/files", () => json([{ id: 41, name: "Door Creak", audioType: "sfx", folderId: 2 }])),
    http.get("/api/audio/collections/playlist", () => json([])),
  );
  return state;
}

beforeEach(() => installLayoutApis());
afterEach(() => vi.unstubAllGlobals());

const renderView = () =>
  renderWithProviders(<NoteView path={path} notePaths={[path]} assetPaths={[]} />, {
    route: "/notes",
    user: testUser(),
  });

test("Two-column reading starts off and remembers the selected layout when the reader reopens.", async () => {
  const user = userEvent.setup();
  vault("## Inn\nA room.\n");
  const view = renderView();
  const toggle = await screen.findByRole("button", { name: "Toggle two-column reading", pressed: false });
  const sheet = screen.getByText("A room.").closest("[data-columns]");
  expect(sheet).toHaveAttribute("data-columns", "1");

  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-pressed", "true");
  expect(sheet).toHaveAttribute("data-columns", "2");

  view.unmount();
  renderView();
  expect(await screen.findByRole("button", { name: "Toggle two-column reading" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("A room.").closest("[data-columns]")).toHaveAttribute("data-columns", "2");
});

test("Editing hides the column toggle without losing the reader's selected layout.", async () => {
  const user = userEvent.setup();
  vault("## Inn\nA room.\n");
  renderView();
  const name = "Toggle two-column reading";
  await user.click(await screen.findByRole("button", { name }));

  const edit = await screen.findByRole("button", { name: "Edit" });
  await user.click(edit);
  expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Note text" }).closest("[data-columns]")).toBeNull();

  await user.click(screen.getByRole("button", { name: "Back to note" }));
  expect(screen.getByRole("button", { name })).toHaveAttribute("aria-pressed", "true");
});

/** Fills the open dialog with one sound effect and saves it. */
async function saveSoundAction(user: UserEvent, label: string) {
  // The dialog takes focus a frame after it opens (jsdom has no layout, so the dialog itself).
  await waitFor(() => expect(screen.getByRole("dialog")).toHaveFocus());
  const dialog = within(screen.getByRole("dialog"));
  await user.clear(dialog.getByRole("textbox", { name: "Label" }));
  await user.type(dialog.getByRole("textbox", { name: "Label" }), label);
  await user.selectOptions(dialog.getByRole("combobox", { name: "Effect type" }), "Sound");
  await user.click(dialog.getByRole("combobox", { name: "Search sounds" }));
  await user.click(await dialog.findByRole("option", { name: "Door Creak" }));
  await user.click(dialog.getByRole("button", { name: "Save" }));
}

test("Adding an action under a heading saves the note with the marker after that heading.", async () => {
  const user = userEvent.setup();
  // The quoted and the underlined heading are rendered too, and must not shift the later ones.
  const content = "> # Quoted\r\n\r\nUnder\r\n=====\r\n\r\n## The **Inn**\r\nA room.\r\n## Cellar\r\nDark.\r\n";
  const state = vault(content);
  renderView();

  expect(await screen.findByRole("button", { name: "Add action at the top of the note" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Add action under Quoted" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Add action under The Inn" }));
  await saveSoundAction(user, "Creak");

  expect(await screen.findByRole("button", { name: "Creak" })).toBeVisible();
  expect(state.saves).toEqual([
    {
      path,
      ifMatch: '"hash-1"',
      body: content.replace("## The **Inn**\r\n", "## The **Inn**\r\n%%ttrpg Creak :: sfx:41%%\r\n"),
    },
  ]);
});

test("Editing and deleting an action save the note without it or with the new text.", async () => {
  const user = userEvent.setup();
  vi.stubGlobal("confirm", () => true);
  // The rendered page disarms typed action links with a look-alike hyphen; a save must keep the note's own.
  const content = [
    "[typed](ttrpg-action:0) and `ttrpg-action:1`.",
    "",
    "%%ttrpg ttrpg-action: bell :: sfx:7%%",
    "",
    "Open %%ttrpg[%%the ttrpg-action:gate%%ttrpg] :: sfx:7%% now.",
    "",
    "%%ttrpg Broken :: playlist:three%%",
    "",
  ].join("\n");
  const state = vault(content);
  renderView();

  await user.click(await screen.findByRole("button", { name: "Edit action ttrpg-action: bell" }));
  await saveSoundAction(user, "Creak");
  const edited = content.replace("ttrpg-action: bell :: sfx:7", "Creak :: sfx:41");
  await screen.findByRole("button", { name: "Creak" });

  await user.click(screen.getByRole("button", { name: "Edit action the ttrpg-action:gate" }));
  expect(screen.getByRole("textbox", { name: "Label" })).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "Add effect" }));
  const added = within(screen.getByRole("group", { name: "Effect 2" }));
  await user.click(added.getByRole("combobox", { name: "Search sounds" }));
  await user.click(await added.findByRole("option", { name: "Door Creak" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  const relinked = edited.replace("%%ttrpg] :: sfx:7%%", "%%ttrpg] :: sfx:7; sfx:41%%");
  await waitFor(() => expect(state.saves).toHaveLength(2));

  const deleteBroken = await screen.findByRole("button", { name: /^Delete action \(invalid: .*'three'/ });
  await waitFor(() => expect(deleteBroken).toBeEnabled());
  await user.click(deleteBroken);
  const withoutBroken = relinked.replace("%%ttrpg Broken :: playlist:three%%\n", "");
  await waitFor(() => expect(screen.queryByText(/'three'/)).not.toBeInTheDocument());

  const deleteCreak = screen.getByRole("button", { name: "Delete action Creak" });
  await waitFor(() => expect(deleteCreak).toBeEnabled());
  await user.click(deleteCreak);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Creak" })).not.toBeInTheDocument());

  expect(state.saves.map(({ ifMatch, body }) => ({ ifMatch, body }))).toEqual([
    { ifMatch: '"hash-1"', body: edited },
    { ifMatch: '"hash-2"', body: relinked },
    { ifMatch: '"hash-3"', body: withoutBroken },
    { ifMatch: '"hash-4"', body: withoutBroken.replace("%%ttrpg Creak :: sfx:41%%\n", "") },
  ]);
});

test("When the server says the note changed, the page says so, nothing is lost silently, and Reload shows the file's current text.", async () => {
  const user = userEvent.setup();
  const state = vault("## Inn\nOld text.\n");
  renderView();
  await user.click(await screen.findByRole("button", { name: "Add action under Inn" }));
  state.file = { path, content: "## Inn\nWritten in Obsidian.\n", hash: "hash-obsidian" };
  state.refuse = () => apiError(412, "The note changed");

  await saveSoundAction(user, "Creak");

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Note changed on disk");
  expect(alert).toHaveTextContent("%%ttrpg Creak :: sfx:41%%");
  expect(screen.getByText("Old text.")).toBeVisible();
  expect(state.saves).toEqual([{ path, ifMatch: '"hash-1"', body: "## Inn\n%%ttrpg Creak :: sfx:41%%\nOld text.\n" }]);

  await user.click(within(alert).getByRole("button", { name: "Reload" }));

  expect(await screen.findByText("Written in Obsidian.")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  // The refused edit is not sent again over the other writer's text.
  expect(state.saves).toHaveLength(1);
});

// Review 11-R1: after a refetch the cache holds a consistent text and hash, so the server's If-Match
// would accept the save; only the dialog's own hash stops old offsets landing in new text.
test("An action dialog opened on an older version of the note saves nothing and says the note changed.", async () => {
  const user = userEvent.setup();
  const state = vault("## Inn\nA room.\n");
  const { queryClient } = renderView();
  await user.click(await screen.findByRole("button", { name: "Add action under Inn" }));

  // The old insert offset now falls at a line start, so only the hash check can stop the save.
  state.file = { path, content: "Intro.\n## Inn\nA room.\n", hash: "hash-moved" };
  await queryClient.refetchQueries({ queryKey: NOTE_KEYS.note(path), exact: true });
  expect(queryClient.getQueryData<NoteDTO>(NOTE_KEYS.note(path))?.hash).toBe("hash-moved");

  await saveSoundAction(user, "Creak");

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Note changed on disk");
  expect(alert).toHaveTextContent("%%ttrpg Creak :: sfx:41%%");
  expect(state.saves).toEqual([]);

  await user.click(within(alert).getByRole("button", { name: "Reload" }));
  await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  expect(state.saves).toEqual([]);
});

// Review 11-R2: the dialog has closed by then, so the bar is the only place the GM learns of it.
test("A save refused for another reason shows the server's message and the unsaved action, and is not sent again.", async () => {
  const user = userEvent.setup();
  const state = vault("## Inn\nA room.\n");
  state.refuse = () => apiError(422, "Note is not UTF-8 text");
  renderView();
  await user.click(await screen.findByRole("button", { name: "Add action under Inn" }));

  await saveSoundAction(user, "Creak");

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Note is not UTF-8 text");
  expect(alert).toHaveTextContent("%%ttrpg Creak :: sfx:41%%");
  expect(within(alert).getByRole("button", { name: "Dismiss" })).toBeVisible();
  expect(state.saves).toHaveLength(1);
});

test("Delete asks for confirmation first.", async () => {
  const user = userEvent.setup();
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  const state = vault("%%ttrpg Bell :: sfx:41%%\n");
  renderView();
  const remove = await screen.findByRole("button", { name: "Delete action Bell" });

  await user.click(remove);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Bell"));
  expect(screen.getByRole("button", { name: "Bell" })).toBeVisible();
  expect(state.saves).toEqual([]);

  confirm.mockReturnValue(true);
  await user.click(remove);
  await waitFor(() => expect(state.saves).toHaveLength(1));
  expect(state.saves[0].body).toBe("");
});
