import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NoteDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { NotesApi } from "../../api/notesApi.js";
import { NOTE_KEYS } from "../../api/query/keys.js";
import { Notes } from "../Notes.js";
import { NoteView } from "../NoteView.js";

const path = "Session.md";
const other = "Other.md";
const noteUrl = (notePath: string) => "/notes?" + new URLSearchParams({ note: notePath }).toString();

/** The vault's side: serves `file`, records each PUT and refuses one made against another hash. */
function vault(content: string) {
  const state = {
    file: { path, content, hash: "hash-1" } as NoteDTO,
    saves: [] as { ifMatch: string | null; body: ArrayBuffer }[],
    refuse: undefined as undefined | (() => Response),
  };
  server.use(
    http.get("/api/notes/note", ({ request }) =>
      new URL(request.url).searchParams.get("path") === other
        ? json({ path: other, content: "The other note.", hash: "hash-other" })
        : json(state.file),
    ),
    http.put("/api/notes/note", async ({ request }) => {
      const body = await request.arrayBuffer();
      const ifMatch = request.headers.get("If-Match");
      state.saves.push({ ifMatch, body });
      if (state.refuse) return state.refuse();
      if (ifMatch !== `"${state.file.hash}"`) return apiError(412, "The note changed");
      // Keeps a BOM, as the server does.
      const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(body);
      state.file = { path, content: text, hash: `hash-${state.saves.length + 1}` };
      return json(state.file);
    }),
  );
  return state;
}

const bytes = (text: string) => [...new TextEncoder().encode(text)];
const sent = (state: ReturnType<typeof vault>) =>
  state.saves.map(save => ({ ifMatch: save.ifMatch, body: [...new Uint8Array(save.body)] }));

beforeEach(() => installLayoutApis());
afterEach(() => vi.unstubAllGlobals());

/** Renders the note pane and presses Edit. */
async function openEditor(user: UserEvent) {
  const view = renderWithProviders(<NoteView path={path} notePaths={[path]} assetPaths={[]} />, {
    route: "/notes",
    user: testUser(),
  });
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  return { ...view, text: screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note text" }) };
}

const button = (name: string) => screen.getByRole("button", { name });

/** Replaces the selected range of the text area, as typing over a selection does. */
async function typeOver(user: UserEvent, field: HTMLTextAreaElement, start: number, end: number, typed: string) {
  await user.type(field, typed, { initialSelectionStart: start, initialSelectionEnd: end });
}

test("Edit shows the note's exact text in a text area, and Save sends it back with the hash that was loaded.", async () => {
  const user = userEvent.setup();
  // A BOM, a typed action link that the rendered view disarms, spaces at the ends of lines.
  const content = "\uFEFF---\ntag: x\n---\n  [typed](ttrpg-action:0)  \n\n%%ttrpg Bell :: sfx:41%%\n";
  const state = vault(content);
  const { text } = await openEditor(user);

  expect(text).toHaveValue(content.slice(1));
  await user.click(button("Save and view"));

  await waitFor(() => expect(state.saves).toHaveLength(1));
  await waitFor(() => expect(text).not.toBeInTheDocument());
  expect(sent(state)).toEqual([{ ifMatch: '"hash-1"', body: bytes(content) }]);
});

test("Typing marks the note as changed; Discard restores the loaded text.", async () => {
  const user = userEvent.setup();
  vault("Loaded text.");
  const { text } = await openEditor(user);
  expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();

  await user.type(text, " More.");
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  await user.click(button("Discard"));

  expect(text).toHaveValue("Loaded text.");
  expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
});

test("After a successful save the new text is the loaded text and further Save sends the new hash.", async () => {
  const user = userEvent.setup();
  const state = vault("One.");
  const { text } = await openEditor(user);

  await user.type(text, " Two.");
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument());
  await waitFor(() => expect(button("Save and view")).toBeEnabled());
  expect(button("Discard")).toBeDisabled();

  await user.type(text, " Three.");
  await user.click(button("Discard"));
  expect(text).toHaveValue("One. Two.");

  await user.click(button("Save and view"));
  await waitFor(() => expect(state.saves).toHaveLength(2));
  expect(sent(state)).toEqual([
    { ifMatch: '"hash-1"', body: bytes("One. Two.") },
    { ifMatch: '"hash-2"', body: bytes("One. Two.") },
  ]);
});

test("When the file changed on disk, Save is refused with a visible message and the draft is kept; Reload shows the file's text; Copy my text copies the draft.", async () => {
  const user = userEvent.setup();
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  const state = vault("Loaded.");
  const { text, queryClient } = await openEditor(user);
  await user.type(text, " Mine.");

  // Another writer saves, and the app reads the new file while the draft is open.
  state.file = { path, content: "Written in Obsidian.", hash: "hash-obsidian" };
  await queryClient.fetchQuery({
    queryKey: NOTE_KEYS.note(path),
    queryFn: () => NotesApi.getNote(path),
    staleTime: 0,
  });
  expect(queryClient.getQueryData<NoteDTO>(NOTE_KEYS.note(path))?.hash).toBe("hash-obsidian");
  await user.click(button("Save and view"));

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("This note changed on disk.");
  expect(text).toHaveValue("Loaded. Mine.");
  expect(sent(state)).toEqual([{ ifMatch: '"hash-1"', body: bytes("Loaded. Mine.") }]);
  expect(state.file.content).toBe("Written in Obsidian.");

  const copy = within(alert).getByRole("button", { name: "Copy my text" });
  await waitFor(() => expect(copy).toBeEnabled());
  await user.click(copy);
  expect(await navigator.clipboard.readText()).toBe("Loaded. Mine.");

  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("denied"));
  await user.click(copy);
  const fallback = await screen.findByRole("textbox", { name: /Copying failed/ });
  expect(fallback).toHaveValue("Loaded. Mine.");
  expect(fallback).toHaveAttribute("readonly");

  // Declining keeps the draft.
  confirm.mockReturnValueOnce(false);
  await user.click(within(alert).getByRole("button", { name: "Reload" }));
  expect(text).toHaveValue("Loaded. Mine.");

  state.file = { path, content: "Written twice in Obsidian.", hash: "hash-again" };
  await user.click(within(alert).getByRole("button", { name: "Reload" }));
  await waitFor(() => expect(text).toHaveValue("Written twice in Obsidian."));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(state.saves).toHaveLength(1);
});

test("Selecting another note with unsaved changes asks first, and declining keeps the current note.", async () => {
  const user = userEvent.setup();
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  vault("Loaded.");
  const tree: NoteTreeDTO = { configured: true, vaultId: "fixture-vault", notes: [{ path: other }, { path }], assets: [], truncated: false };
  server.use(http.get("/api/notes/tree", () => json(tree)));
  renderWithProviders(
    <>
      <Notes />
      <RouterProbe />
    </>,
    { route: noteUrl(path), user: testUser() },
  );
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  const text = screen.getByRole("textbox", { name: "Note text" });
  await user.type(text, " Mine.");

  await user.click(button("Other"));

  expect(confirm).toHaveBeenCalledTimes(1);
  expect(text).toHaveValue("Loaded. Mine.");
  expect(button("Session")).toHaveAttribute("aria-current", "true");
  expect(currentUrl()).toBe(noteUrl(path));

  confirm.mockReturnValue(true);
  await user.click(button("Other"));
  expect(await screen.findByText("The other note.")).toBeVisible();
  expect(currentUrl()).toBe(noteUrl(other));
});

test("Navigating the address to another note with unsaved changes asks first, and declining restores the address.", async () => {
  const user = userEvent.setup();
  vault("Loaded.");
  server.use(http.get("/api/notes/tree", () => json({
    configured: true,
    vaultId: "fixture-vault",
    notes: [{ path }, { path: other }],
    assets: [],
    truncated: false,
  } satisfies NoteTreeDTO)));
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);

  renderWithProviders(
    <>
      <Notes />
      <RouterProbe />
    </>,
    { route: noteUrl(path), user: testUser() },
  );
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  const text = screen.getByRole("textbox", { name: "Note text" });
  await user.type(text, " Mine.");

  await go(noteUrl(other));

  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(text).toHaveValue("Loaded. Mine.");
  await waitFor(() => expect(currentUrl()).toBe(noteUrl(path)));

  confirm.mockReturnValue(true);
  await go(noteUrl(other));
  expect(await screen.findByText("The other note.")).toBeVisible();
  expect(currentUrl()).toBe(noteUrl(other));
});

/** The target catalogs of the real action dialog. */
function catalogs() {
  server.use(
    http.get("/api/audio/folders", () => json([{ id: 2, name: "Doors", type: "sfx", parentId: null }])),
    http.get("/api/audio/collections/ambience", () => json([])),
    http.get("/api/audio/macro", () => json([])),
    http.get("/api/audio/collections/playlist/3", () => json({ id: 3, name: "Tavern Night", items: [] })),
    http.get("/api/audio/files", () => json([{ id: 41, name: "Door Creak", audioType: "sfx", folderId: 2 }])),
    http.get("/api/audio/collections/playlist", () =>
      json([{ id: 3, name: "Tavern Night" }, { id: 4, name: "Battle" }]),
    ),
  );
}

const dialogReady = () => waitFor(() => expect(screen.getByRole("combobox", { name: "Search action targets" })).toHaveFocus());

test("Back to another tab closes the editor dialog and keeps the draft and its original save hash.", async () => {
  const user = userEvent.setup();
  const state = vault("Loaded.");
  catalogs();
  const tree: NoteTreeDTO = { configured: true, vaultId: "fixture-vault", notes: [{ path: other }, { path }], assets: [], truncated: false };
  server.use(http.get("/api/notes/tree", () => json(tree)));
  const { queryClient } = renderWithProviders(
    <>
      <Notes />
      <RouterProbe />
    </>,
    { route: noteUrl(path), user: testUser() },
  );

  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  await user.type(screen.getByRole("textbox", { name: "Note text" }), " My draft.");

  await user.keyboard("{Control>}");
  await user.click(button("Other"));
  await user.keyboard("{/Control}");
  await user.click(screen.getByRole("tab", { name: "Session" }));
  await user.click(button("Insert action"));
  await dialogReady();

  await go(-1);
  expect(screen.getByRole("tab", { name: "Other" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

  state.file = { path, content: "Changed on disk.", hash: "hash-2" };
  queryClient.setQueryData(NOTE_KEYS.note(path), state.file);
  await go(1);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Note text" })).toHaveValue("Loaded. My draft.");
  await user.click(button("Save and view"));
  expect(await screen.findByRole("alert")).toHaveTextContent("This note changed on disk.");
  expect(sent(state)).toEqual([{ ifMatch: '"hash-1"', body: bytes("Loaded. My draft.") }]);
});

/** Starts the shared picker at a type, with an empty search. */
async function browseType(user: UserEvent, type: string) {
  const dialog = within(screen.getByRole("dialog"));
  await user.click(dialog.getByRole("option", { name: type }));
  return dialog;
}

function select(field: HTMLTextAreaElement, start: number, end = start) {
  field.focus();
  field.setSelectionRange(start, end);
  fireEvent.select(field);
}

test("Insert action puts the playlist picked by name in a block marker at a line start and an inline marker mid-line.", async () => {
  const user = userEvent.setup();
  // Windows line endings: text area offsets differ from offsets in the note.
  const content = "\uFEFFIntro.\r\n\r\nThe room is dark.\r\n";
  const state = vault(content);
  catalogs();
  const { text } = await openEditor(user);
  const insert = async (label: string) => {
    await user.click(button("Insert action"));
    await dialogReady();
    const dialog = await browseType(user, "Playlist");
    await user.click(await dialog.findByRole("option", { name: "Tavern Night" }));
    await user.click(dialog.getByRole("option", { name: "Usual start" }));
    const labelField = dialog.getByRole("textbox", { name: "Label" });
    await user.clear(labelField);
    await user.type(labelField, label);
    await user.click(dialog.getByRole("button", { name: "Save" }));
  };

  select(text, text.value.indexOf("The room"));
  await insert("Enter");
  select(text, text.value.indexOf(" is dark"));
  await insert("Look");
  await user.click(button("Save and view"));

  await waitFor(() => expect(state.saves).toHaveLength(1));
  expect(sent(state)[0].body).toEqual(bytes(
    "\uFEFFIntro.\r\n\r\n%%ttrpg Enter :: playlist:3%%\r\nThe room%%ttrpg Look :: playlist:3%% is dark.\r\n",
  ));
});

test("Make action link wraps the selected words with the sound picked by name and is unavailable with nothing selected.", async () => {
  const user = userEvent.setup();
  const state = vault("Intro.\r\nHear the old door open.\r\n");
  catalogs();
  const { text } = await openEditor(user);
  expect(button("Make action link")).toBeDisabled();
  select(text, 3);
  expect(button("Make action link")).toBeDisabled();

  const start = text.value.indexOf("old door");
  select(text, start, start + "old door".length);
  await user.click(button("Make action link"));
  await dialogReady();
  const dialog = await browseType(user, "Sound effect");
  await user.click(await dialog.findByRole("treeitem", { name: "Doors" }));
  await user.click(await dialog.findByRole("treeitem", { name: "Door Creak" }));
  await user.clear(dialog.getByRole("textbox", { name: "Label" }));
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(button("Make action link")).toBeDisabled();
  await user.click(button("Save and view"));

  await waitFor(() => expect(state.saves).toHaveLength(1));
  expect(sent(state)[0].body).toEqual(bytes(
    "Intro.\r\nHear the %%ttrpg[%%old door%%ttrpg] :: sfx:41%% open.\r\n",
  ));
});

test("Typing %% and a filename in prose opens the picker and inserts only the marker, with the caret after it.", async () => {
  const user = userEvent.setup();
  const content = "\uFEFF---\r\nname: Inn\n---\r\nHear the hinge swing.\n%%a comment%%\r\n%%ttrpg Bell :: sfx:7%%\r\n";
  const state = vault(content);
  catalogs();
  const { text } = await openEditor(user);
  const start = text.value.indexOf(" swing");
  select(text, start);
  await user.keyboard("%%Door Creak");

  const field = screen.getByRole("combobox", { name: "Search action targets" });
  expect(field).toHaveValue("Door Creak");
  expect(await screen.findByRole("option", { name: /Door Creak.*Doors/ })).toBeVisible();
  await user.keyboard("{Enter}{Enter}");

  const marker = "%%ttrpg Door Creak :: sfx:41%%";
  await waitFor(() => expect(text).toHaveFocus());
  expect([text.selectionStart, text.selectionEnd]).toEqual([start + marker.length, start + marker.length]);
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(state.saves).toHaveLength(1));
  expect(sent(state)[0].body).toEqual(bytes(content.replace(" swing", marker + " swing")));
});

test("Escape returns to the literal %% so an Obsidian comment can be finished in place.", async () => {
  const user = userEvent.setup();
  const state = vault("Before after.");
  catalogs();
  const { text } = await openEditor(user);
  const start = text.value.indexOf(" after");
  select(text, start);
  await user.keyboard("%%");
  await dialogReady();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(text).toHaveFocus());
  expect(text).toHaveValue("Before%% after.");
  expect([text.selectionStart, text.selectionEnd]).toEqual([start + 2, start + 2]);
  await user.keyboard("comment%%");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.click(button("Save and view"));
  await waitFor(() => expect(state.saves).toHaveLength(1));
  expect(sent(state)[0].body).toEqual(bytes("Before%%comment%% after."));
});

test("Typing %% in frontmatter, code, comments and existing actions stays literal.", async () => {
  const user = userEvent.setup();
  const content = [
    "---", "tag: metadata", "---",
    "Inline `example`.",
    "```md", "fenced", "```",
    "%%private text%%",
    "%%ttrpg Door Bell :: sfx:41%%",
    "%%ttrpg[%%wrapped phrase%%ttrpg] :: sfx:7%%",
  ].join("\n");
  vault(content);
  const { text } = await openEditor(user);

  for (const word of ["metadata", "example", "fenced", "private", "Bell", "phrase"]) {
    const before = text.value;
    const position = before.indexOf(word) + 1;
    select(text, position);
    await user.keyboard("%%");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(text.value).toBe(before.slice(0, position) + "%%" + before.slice(position));
    await user.keyboard("{Backspace}{Backspace}");
  }
});

test("A note with Windows line endings is saved with them unchanged when only one word was edited.", async () => {
  const user = userEvent.setup();
  const content = "\uFEFF# Inn\r\n\r\nThe room is dark.\r\nA fire burns.\r\n";
  const state = vault(content);
  const { text } = await openEditor(user);

  const start = text.value.indexOf("dark");
  await typeOver(user, text, start, start + "dark".length, "warm");
  await user.type(text, "{Enter}Rain falls.");
  await user.keyboard("{Control>}s{/Control}");

  await waitFor(() => expect(state.saves).toHaveLength(1));
  const afterFirstSave = content.replace("dark", "warm") + "\r\nRain falls.";
  expect(sent(state)[0].body).toEqual(bytes(afterFirstSave));

  // Clearing every line break mid-edit and restoring lines still saves Windows line endings.
  await typeOver(user, text, 0, text.value.length, "x");
  await typeOver(user, text, 0, text.value.length, "Line one{Enter}Line two");
  await user.click(button("Save and view"));

  await waitFor(() => expect(state.saves).toHaveLength(2));
  expect(sent(state)[1].body).toEqual(bytes("\uFEFFLine one\r\nLine two"));
});

test("A failed save (server error) shows the server's message and keeps the draft.", async () => {
  const user = userEvent.setup();
  const state = vault("Loaded.");
  state.refuse = () => apiError(422, "Note is not UTF-8 text");
  const { text } = await openEditor(user);
  await user.type(text, " Mine.");

  await user.click(button("Save and view"));

  expect(await screen.findByRole("alert")).toHaveTextContent("Note is not UTF-8 text");
  expect(text).toHaveValue("Loaded. Mine.");
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  expect(state.saves).toHaveLength(1);
});
