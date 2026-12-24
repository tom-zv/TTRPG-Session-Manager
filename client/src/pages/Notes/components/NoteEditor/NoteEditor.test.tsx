import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NoteDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { NotesApi } from "../../api/notesApi.js";
import { NOTE_KEYS } from "../../api/query/keys.js";
import { DraftRecoveryContext, type DraftRecoveryEditorControl } from "../../hooks/useDraftRecovery.js";
import { startNoteEdit, type NoteEditSession } from "../../services/noteTabSession.js";
import { Notes } from "../Notes.js";
import { NoteView } from "../NoteView.js";
import { NoteEditor } from "./NoteEditor.js";

const path = "Session.md";
const other = "Other.md";
const noteUrl = (notePath: string) => "/notes?" + new URLSearchParams({ note: notePath }).toString();

/** The vault's side: serves `file`, records each PUT and refuses one made against another hash. */
function vault(content: string, notePath = path) {
  const state = {
    file: { path: notePath, content, hash: "hash-1" } as NoteDTO,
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
      state.file = { path: notePath, content: text, hash: `hash-${state.saves.length + 1}` };
      return json(state.file);
    }),
  );
  return state;
}

const bytes = (text: string) => [...new TextEncoder().encode(text)];
const sent = (state: ReturnType<typeof vault>) =>
  state.saves.map(save => ({ ifMatch: save.ifMatch, body: [...new Uint8Array(save.body)] }));

beforeEach(() => installLayoutApis());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Renders the note pane and presses Edit. */
async function openEditor(user: UserEvent, notePath = path) {
  const view = renderWithProviders(<NoteView path={notePath} notePaths={[notePath]} assetPaths={[]} />, {
    route: "/notes",
    user: testUser(),
  });
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  return { ...view, text: screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note text" }) };
}

function RemountingEditor({ note, mountKey }: { note: NoteDTO; mountKey: number }) {
  const [session, setSession] = useState(() => startNoteEdit(note));
  return (
    <NoteEditor
      key={mountKey}
      note={note}
      session={session}
      updateSession={setSession}
      onClose={() => undefined}
    />
  );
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

    expect(text).toHaveValue(content.slice(1).replace(/\r\n?/g, "\n"));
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
  await user.click(within(alert).getByRole("button", { name: "Reload" }));
  const question = await screen.findByRole("dialog", { name: "Reload note?" });
  expect(question).toHaveTextContent("Reload this note? Your unsaved changes will be lost.");
  await waitFor(() => expect(within(question).getByRole("button", { name: "Cancel" })).toHaveFocus());
  await user.click(within(question).getByRole("button", { name: "Cancel" }));
  expect(text).toHaveValue("Loaded. Mine.");
  await waitFor(() => expect(within(alert).getByRole("button", { name: "Reload" })).toHaveFocus());

  state.file = { path, content: "Written twice in Obsidian.", hash: "hash-again" };
  await user.click(within(alert).getByRole("button", { name: "Reload" }));
  await user.click(within(await screen.findByRole("dialog", { name: "Reload note?" })).getByRole("button", { name: "Reload" }));
  await waitFor(() => expect(text).toHaveValue("Written twice in Obsidian."));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(state.saves).toHaveLength(1);
});

/** Answers the question asked before a note with unsaved changes is left. */
async function answerLeave(user: UserEvent, answer: "Cancel" | "Leave") {
  const question = await screen.findByRole("dialog", { name: "Leave unsaved note?" });
  expect(question).toHaveTextContent("Leave this note with unsaved changes?");
  await user.click(within(question).getByRole("button", { name: answer }));
  expect(screen.queryByRole("dialog")).toBeNull();
}

test("Selecting another note with unsaved changes asks first, and declining keeps the current note.", async () => {
  const user = userEvent.setup();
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

  await answerLeave(user, "Cancel");
  expect(text).toHaveValue("Loaded. Mine.");
  expect(button("Session")).toHaveAttribute("aria-current", "true");
  expect(currentUrl()).toBe(noteUrl(path));

  await user.click(button("Other"));
  await answerLeave(user, "Leave");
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

  // The address is held on the other note until the GM answers.
  expect(currentUrl()).toBe(noteUrl(other));
  await answerLeave(user, "Cancel");
  expect(text).toHaveValue("Loaded. Mine.");
  await waitFor(() => expect(currentUrl()).toBe(noteUrl(path)));

  await go(noteUrl(other));
  await answerLeave(user, "Leave");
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

function image(type: "image/png" | "image/jpeg" = "image/png", content = "raw image bytes") {
  return new File([content], type === "image/png" ? "map.png" : "map.jpg", { type });
}

function clipboardEvent(file: File) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      files: [file],
      items: [{ kind: "file", type: file.type, getAsFile: () => file }],
    },
  });
  return event;
}

function paste(field: HTMLTextAreaElement, file: File) {
  const event = clipboardEvent(file);
  fireEvent(field, event);
  return event;
}

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

const insertedLink = "![](pasted%20image%20%281%29.png)";

test.each([
  ["PNG", "image/png", "Prep/pasted image (1).png"],
  ["JPEG", "image/jpeg", "Prep/pasted image (1).jpg"],
] as const)(
  "Pasting %s into a CRLF and Unicode selection preserves source bytes and updates the tree",
  async (_label, contentType, uploadedPath) => {
    const user = userEvent.setup();
    const notePath = "Prep/Session.md";
    const content = "\uFEFF# R\u00e9union\r\n\u03a9 first\nReplace me\r\nLast";
    const state = vault(content, notePath);
    const upload = image(contentType, "raw bytes");
    const requests: {
      note: string | null;
      authorization: string | null;
      contentType: string | null;
    }[] = [];
    server.use(http.post("/api/notes/asset", ({ request }) => {
      requests.push({
        note: new URL(request.url).searchParams.get("note"),
        authorization: request.headers.get("Authorization"),
        contentType: request.headers.get("Content-Type"),
      });
      return json({ path: uploadedPath }, 201);
    }));
    const { text, queryClient } = await openEditor(user, notePath);
    const tree: NoteTreeDTO = {
      configured: true,
      vaultId: "fixture-vault",
      notes: [{ path: notePath }],
      assets: ["Prep/z.png", "Alpha.png"],
      truncated: false,
    };
    queryClient.setQueryData(NOTE_KEYS.tree(), tree);
    const realFetch = globalThis.fetch;
    let uploadInit: RequestInit | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      uploadInit = init;
      return realFetch(input, init);
    });
    const start = text.value.indexOf("Replace");
    select(text, start, start + "Replace me".length);

    paste(text, upload);

    const link = contentType === "image/png" ? insertedLink : insertedLink.replace(".png", ".jpg");
    await waitFor(() => expect(text.value).toContain(link));
    const expectedText = content.replace("Replace me", link);
    expect(text).toHaveValue(expectedText.slice(1).replace(/\r\n?/g, "\n"));
    expect(queryClient.getQueryData<NoteTreeDTO>(NOTE_KEYS.tree())?.assets).toEqual(
      ["Alpha.png", uploadedPath, "Prep/z.png"].sort((a, b) =>
        a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b)),
    );
    expect(queryClient.getQueryState(NOTE_KEYS.tree())?.isInvalidated).toBe(true);
    expect(requests).toEqual([{
      note: notePath,
      authorization: "Bearer test-session-token",
      contentType,
    }]);
    expect(uploadInit).toMatchObject({ method: "POST", credentials: "include" });
    expect(uploadInit?.body).toBe(upload);

    await user.click(button("Save and view"));
    await waitFor(() => expect(state.saves).toHaveLength(1));
    expect(sent(state)[0].body).toEqual(bytes(expectedText));
  },
);

test("A delayed paste never overwrites typing; Insert at cursor inserts the image once in the latest draft", async () => {
  const user = userEvent.setup();
  vault("Before after.");
  const response = deferred();
  let uploads = 0;
  server.use(http.post("/api/notes/asset", async () => {
    uploads += 1;
    await response.promise;
    return json({ path: "pasted image (1).png" }, 201);
  }));
  const { text } = await openEditor(user);
  select(text, 7, 12);
  paste(text, image());
  expect(await screen.findByText("Uploading pasted image…")).toBeVisible();

  await typeOver(user, text, 7, 12, " typed");
  expect(text).toHaveValue("Before  typed.");
  await act(async () => response.resolve());

  const offer = await screen.findByText(/draft or cursor changed/);
  expect(offer).toBeVisible();
  expect(text).toHaveValue("Before  typed.");
  const insert = button("Insert at cursor");
  fireEvent.click(insert);
  fireEvent.click(insert);
  expect(text).toHaveValue("Before  typed" + insertedLink + ".");
  expect(text.value.match(/!\[\]\(/g)).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Insert at cursor" })).not.toBeInTheDocument();
  await waitFor(() => expect(uploads).toBe(1));
});

test("A pane move remount preserves upload state and offers one clean insertion for the same edit session", async () => {
  const note: NoteDTO = { path, content: "Move this draft.", hash: "hash-1" };
  const response = deferred();
  let uploads = 0;
  server.use(http.post("/api/notes/asset", async () => {
    uploads += 1;
    await response.promise;
    return json({ path: "pasted image (1).png" }, 201);
  }));
  const view = renderWithProviders(<RemountingEditor note={note} mountKey={1} />, {
    route: "/notes",
    user: testUser(),
  });
  const firstEditor = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note text" });
  select(firstEditor, 5);
  paste(firstEditor, image());
  expect(await screen.findByText("Uploading pasted image…")).toBeVisible();

  view.rerender(<RemountingEditor note={note} mountKey={2} />);
  const remountedEditor = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note text" });
  expect(remountedEditor).not.toBe(firstEditor);
  expect(screen.getByText("Uploading pasted image…")).toBeVisible();

  await act(async () => response.resolve());
  const insert = await screen.findByRole("button", { name: "Insert at cursor" });
  expect(remountedEditor).toHaveValue("Move this draft.");
  paste(remountedEditor, image());
  expect(await screen.findByText(/An uploaded image is waiting to be inserted/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Insert at cursor" })).toBeVisible();

  fireEvent.click(insert);
  fireEvent.click(insert);
  expect(remountedEditor).toHaveValue("Move " + insertedLink + "this draft.");
  expect(remountedEditor.value.match(/!\[\]\(/g)).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Insert at cursor" })).not.toBeInTheDocument();
  expect(uploads).toBe(1);
});

test("A delayed paste with a moved selection offers current-caret insertion instead of using stale offsets", async () => {
  const user = userEvent.setup();
  vault("Alpha beta gamma.");
  const response = deferred();
  server.use(http.post("/api/notes/asset", async () => {
    await response.promise;
    return json({ path: "pasted image (1).png" }, 201);
  }));
  const { text } = await openEditor(user);
  select(text, 6, 10);
  paste(text, image());
  select(text, text.value.length);
  select(text, 6, 10);
  await act(async () => response.resolve());
  await screen.findByRole("button", { name: "Insert at cursor" });

  expect(text).toHaveValue("Alpha beta gamma.");
  select(text, text.value.length);
  await user.click(button("Insert at cursor"));
  expect(text).toHaveValue("Alpha beta gamma." + insertedLink);
});

test("A refreshed same-length draft with an unchanged caret offers insertion without reverting its text", async () => {
  const user = userEvent.setup();
  vault("Before after.");
  const response = deferred();
  server.use(http.post("/api/notes/asset", async () => {
    await response.promise;
    return json({ path: "pasted image (1).png" }, 201);
  }));
  const { text, queryClient } = await openEditor(user);
  select(text, 7, 12);
  paste(text, image());
  expect(await screen.findByText("Uploading pasted image…")).toBeVisible();

  act(() => {
    queryClient.setQueryData(NOTE_KEYS.note(path), {
      path,
      content: "Newest after.",
      hash: "hash-newer",
    } satisfies NoteDTO);
  });
  await waitFor(() => expect(text).toHaveValue("Newest after."));
  // jsdom resets a controlled textarea's range on value changes; restore it without a selection event.
  text.setSelectionRange(7, 12);
  expect([text.selectionStart, text.selectionEnd]).toEqual([7, 12]);

  await act(async () => response.resolve());
  expect(await screen.findByRole("button", { name: "Insert at cursor" })).toBeVisible();
  expect(text).toHaveValue("Newest after.");
});

test("A hidden editor offers manual insertion after a delayed paste rather than inserting in a switched pane", async () => {
  const user = userEvent.setup();
  vault("Pane text.");
  const response = deferred();
  server.use(http.post("/api/notes/asset", async () => {
    await response.promise;
    return json({ path: "pasted image (1).png" }, 201);
  }));
  const view = await openEditor(user);
  paste(view.text, image());
  view.rerender(<NoteView path={path} notePaths={[path]} assetPaths={[]} isVisible={false} />);
  view.rerender(<NoteView path={path} notePaths={[path]} assetPaths={[]} isVisible />);
  await act(async () => response.resolve());

  await screen.findByRole("button", { name: "Insert at cursor" });
  expect(view.text).toHaveValue("Pane text.");
  await user.click(button("Insert at cursor"));
  expect(view.text).toHaveValue(insertedLink + "Pane text.");
});

test("Back to note with unsaved changes asks in the app: Cancel and Escape keep the editor and its text, and Discard closes it.", async () => {
  const user = userEvent.setup();
  vault("Loaded.");
  const { text } = await openEditor(user);
  await user.type(text, " Mine.");

  await user.click(button("Back to note"));
  const question = await screen.findByRole("dialog", { name: "Discard changes?" });
  await waitFor(() => expect(within(question).getByRole("button", { name: "Cancel" })).toHaveFocus());
  await user.click(within(question).getByRole("button", { name: "Cancel" }));
  expect(text).toHaveValue("Loaded. Mine.");
  await waitFor(() => expect(button("Back to note")).toHaveFocus());

  await user.click(button("Back to note"));
  await screen.findByRole("dialog", { name: "Discard changes?" });
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(text).toHaveValue("Loaded. Mine.");

  await user.click(button("Back to note"));
  await user.click(within(await screen.findByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
  expect(screen.queryByRole("textbox", { name: "Note text" })).not.toBeInTheDocument();
});

test("Closing an edit while an upload is delayed leaves the draft and uploaded asset untouched", async () => {
  const user = userEvent.setup();
  vault("Close safely.");
  const response = deferred();
  server.use(http.post("/api/notes/asset", async () => {
    await response.promise;
    return json({ path: "pasted image (1).png" }, 201);
  }));
  const { text, queryClient } = await openEditor(user);
  queryClient.setQueryData(NOTE_KEYS.tree(), {
    configured: true,
    vaultId: "fixture-vault",
    notes: [{ path }],
    assets: [],
    truncated: false,
  } satisfies NoteTreeDTO);
  paste(text, image());
  await user.click(button("Back to note"));
  expect(screen.queryByRole("textbox", { name: "Note text" })).not.toBeInTheDocument();
  await act(async () => response.resolve());
  await waitFor(() => expect(
    queryClient.getQueryData<NoteTreeDTO>(NOTE_KEYS.tree())?.assets,
  ).toContain("pasted image (1).png"));

  await user.click(button("Edit"));
  expect(screen.getByRole("textbox", { name: "Note text" })).toHaveValue("Close safely.");
  expect(screen.queryByRole("button", { name: "Insert at cursor" })).not.toBeInTheDocument();
});

test("Switching or unmounting the note during an upload cannot insert into the next editor", async () => {
  const user = userEvent.setup();
  vault("Original draft.");
  const response = deferred();
  server.use(http.post("/api/notes/asset", async () => {
    await response.promise;
    return json({ path: "pasted image (1).png" }, 201);
  }));
  const view = await openEditor(user);
  paste(view.text, image());
  view.rerender(<NoteView path={other} notePaths={[path, other]} assetPaths={[]} />);
  await act(async () => response.resolve());

  expect(await screen.findByText("The other note.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Insert at cursor" })).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Note text" })).not.toBeInTheDocument();
});

test.each([400, 404, 413, 415, 500, 503])(
  "A %i upload failure is accessible and leaves the exact draft recoverable",
  async status => {
    const user = userEvent.setup();
    const content = "\uFEFFExact\r\nunchanged\ntext.";
    vault(content);
    server.use(http.post("/api/notes/asset", () => apiError(status, `Upload rejected ${status}`)));
    const { text } = await openEditor(user);
    paste(text, image());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(`Upload rejected ${status}`);
    expect(text).toHaveValue(content.slice(1).replace(/\r\n?/g, "\n"));
    await user.click(within(alert).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  },
);

test("An image larger than 8 MiB is rejected before upload without changing the draft", async () => {
  const user = userEvent.setup();
  vault("Keep every byte.");
  let uploads = 0;
  server.use(http.post("/api/notes/asset", () => {
    uploads += 1;
    return json({ path: "too-large.png" }, 201);
  }));
  const { text } = await openEditor(user);
  const large = image("image/png", "x".repeat(8 * 1024 * 1024 + 1));
  paste(text, large);

  expect(await screen.findByRole("alert")).toHaveTextContent("larger than 8 MiB");
  expect(text).toHaveValue("Keep every byte.");
  expect(uploads).toBe(0);
});

test("Ordinary text paste is not intercepted and keeps native textarea insertion", async () => {
  const user = userEvent.setup();
  vault("Native ");
  let uploads = 0;
  server.use(http.post("/api/notes/asset", () => {
    uploads += 1;
    return json({ path: "unexpected.png" }, 201);
  }));
  const { text } = await openEditor(user);
  text.focus();
  select(text, text.value.length);
  const plain = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(plain, "clipboardData", {
    value: {
      files: [],
      items: [{ kind: "string", type: "text/plain", getAsFile: () => null }],
    },
  });
  expect(fireEvent(text, plain)).toBe(true);
  expect(plain.defaultPrevented).toBe(false);
  await user.paste("text");
  expect(text).toHaveValue("Native text");
  expect(uploads).toBe(0);
});

test("Duplicate events and rapid repeat triggers cause one upload and one insertion", async () => {
  const user = userEvent.setup();
  vault("No duplicate.");
  const response = deferred();
  let uploads = 0;
  server.use(http.post("/api/notes/asset", async () => {
    uploads += 1;
    await response.promise;
    return json({ path: "pasted image (1).png" }, 201);
  }));
  const { text } = await openEditor(user);
  const file = image();
  const duplicate = clipboardEvent(file);
  fireEvent(text, duplicate);
  fireEvent(text, duplicate);
  paste(text, image());

  await waitFor(() => expect(uploads).toBe(1));
  expect(await screen.findByText(/image paste is already uploading/i)).toBeVisible();
  await act(async () => response.resolve());
  await waitFor(() => expect(text.value.match(/!\[\]\(/g)).toHaveLength(1));
  expect(uploads).toBe(1);
});

test("Each draft change is a new revision of one draft id through remounts; Save clears the revision it sent and Discard drops the draft.", async () => {
  const user = userEvent.setup();
  vault("One.");
  const note: NoteDTO = { path, content: "One.", hash: "hash-1" };
  const finishSave = vi.fn();
  const control: DraftRecoveryEditorControl = {
    available: true,
    currentVaultId: null,
    beginSave: vi.fn(() => finishSave),
    discard: vi.fn(),
  };
  let latest: NoteEditSession | undefined;
  function Harness({ mountKey }: { mountKey: number }) {
    const [session, setSession] = useState(() => startNoteEdit(note));
    useEffect(() => { latest = session; }, [session]);
    return (
      <DraftRecoveryContext.Provider value={control}>
        <NoteEditor key={mountKey} note={note} session={session} updateSession={setSession} onClose={() => undefined} />
      </DraftRecoveryContext.Provider>
    );
  }
  const view = renderWithProviders(<Harness mountKey={1} />, { route: "/notes", user: testUser() });
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note text" });
  const draftId = latest!.draftId;
  expect(latest!.revision).toBe(0);

  await user.type(field(), " Two.");
  expect(latest!.revision).toBe(5);
  view.rerender(<Harness mountKey={2} />);
  expect(field()).toHaveValue("One. Two.");
  expect(latest).toMatchObject({ draftId, revision: 5 });

  await user.click(field());
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(finishSave).toHaveBeenCalledWith(5));
  expect(control.beginSave).toHaveBeenCalledWith(draftId);
  // The saved text and hash are part of the draft, so taking them is a revision too.
  expect(latest).toMatchObject({ draftId, revision: 6 });

  await user.type(field(), " Three.");
  await user.click(button("Discard"));
  expect(control.discard).toHaveBeenCalledWith(draftId);
  // Discard shows the note it was given, which this harness never refreshes.
  expect(field()).toHaveValue("One.");
  expect(latest!.draftId).toBe(draftId);
  expect(latest!.revision).toBeGreaterThan(6);
});

test("Editing commands shown in the note's header still save in place with Ctrl+S, and Save and view closes the editor.", async () => {
  const user = userEvent.setup();
  const state = vault("Round one.\nRound two.\n");
  const note = state.file;
  const header = document.body.appendChild(document.createElement("header"));
  const closed = vi.fn();
  function HeaderEditor() {
    const [session, setSession] = useState(() => startNoteEdit(note));
    return <NoteEditor note={note} session={session} updateSession={setSession} onClose={closed} commandsSlot={header} />;
  }
  try {
    renderWithProviders(<HeaderEditor />, { route: "/notes", user: testUser() });
    const commands = within(header).getByRole("group", { name: "Editing commands" });
    const text = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note text" });
    expect(header).not.toContainElement(text);

    await typeOver(user, text, 10, 10, " Revised.");
    within(commands).getByRole("button", { name: "Insert action" }).focus();
    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => expect(state.saves).toHaveLength(1));
    expect(await within(commands).findByText("Saved")).toBeVisible();
    expect(closed).not.toHaveBeenCalled();
    expect(sent(state)[0].body).toEqual(bytes("Round one. Revised.\nRound two.\n"));

    await user.click(within(commands).getByRole("button", { name: "Save and view" }));
    await waitFor(() => expect(closed).toHaveBeenCalledOnce());
  } finally {
    header.remove();
  }
});

const linkTree: NoteTreeDTO = {
  configured: true,
  vaultId: "vault-1",
  notes: ["Crew/Captain.md", "Fleet/Captain.md", "Fleet/Log.md", "Harbor.md"].map(notePath => ({ path: notePath })),
  assets: [],
  truncated: false,
};

/** The editor on `Fleet/Log.md` of a vault with two Captains, and the harbor's text. */
async function openLinkEditor(user: UserEvent, content: string) {
  const state = vault(content, "Fleet/Log.md");
  server.use(http.get("/api/notes/note", ({ request }) =>
    new URL(request.url).searchParams.get("path") === "Harbor.md"
      ? json({ path: "Harbor.md", content: "# Harbor\n## Docks\nThe quay ^quay\n## Market\n", hash: "h" })
      : json(state.file)));
  const view = renderWithProviders(<NoteView path="Fleet/Log.md" notePaths={[]} assetPaths={[]} />, {
    route: "/notes",
    user: testUser(),
  });
  view.queryClient.setQueryData(NOTE_KEYS.tree(), linkTree);
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  const text = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note text" });
  return { ...view, state, text };
}

const caretAt = (field: HTMLTextAreaElement, offset: number) => act(() => {
  field.focus();
  field.setSelectionRange(offset, offset);
});

const options = () => screen.queryAllByRole("option").map(option => option.textContent);

test("Typing [[ lists notes, arrows and Enter write the second Captain's shortest link, and the file keeps its bytes.", async () => {
  const user = userEvent.setup();
  const content = "\uFEFF# 🐉 Log\r\nSee 🐉 \r\nend\n";
  const { state, text } = await openLinkEditor(user, content);
  await caretAt(text, "# 🐉 Log\nSee 🐉 ".length);

  await user.keyboard("[[[[capt");
  // "capt" names no note yet, so creating one is offered last.
  expect(options()).toEqual(["CaptainFleet", "CaptainCrew", " Create note “capt”…"]);
  expect(text).toHaveAttribute("aria-activedescendant", screen.getAllByRole("option")[0].id);
  await user.keyboard("{ArrowDown}{Enter}");

  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  expect(text).toHaveValue("# 🐉 Log\nSee 🐉 [[Crew/Captain]]\nend\n");
  expect(text.selectionStart).toBe("# 🐉 Log\nSee 🐉 [[Crew/Captain]]".length);
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(state.saves).toHaveLength(1));
  expect(sent(state)[0].body).toEqual(bytes("\uFEFF# 🐉 Log\r\nSee 🐉 [[Crew/Captain]]\r\nend\n"));
});

test("Escape leaves every typed character and the list stays closed until the next [[.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "");
  await caretAt(text, 0);

  await user.keyboard("[[[[Har");
  expect(options()[0]).toBe("HarborVault root");
  await user.keyboard("{Escape}");
  await user.keyboard("bo");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  expect(text).toHaveValue("[[Harbo");

  await user.keyboard(" [[[[");
  expect(screen.getByRole("listbox")).toBeInTheDocument();
});

test("A # takes the highlighted note first, lists its headings and blocks, and writes the chosen one.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "");
  await caretAt(text, 0);

  await user.keyboard("[[[[harb#");
  expect(text).toHaveValue("[[Harbor#");
  await waitFor(() => expect(options()).toEqual(["Harbor", "Docks", "Market"]));
  await user.keyboard("mar{Tab}");
  expect(text).toHaveValue("[[Harbor#Market]]");

  await user.keyboard(" [[[[Harbor#^");
  await waitFor(() => expect(options()).toEqual(["^quayThe quay"]));
  await user.keyboard("{Enter}");
  expect(text).toHaveValue("[[Harbor#Market]] [[Harbor#^quay]]");
});

test("A # or | takes the note the GM moved to, also when the typed name already means another one.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "");
  await caretAt(text, 0);

  await user.keyboard("[[[[Captain{ArrowDown}#");
  expect(text).toHaveValue("[[Crew/Captain#");
  await user.keyboard("{Escape} [[[[Captain{ArrowDown}|her");
  expect(text).toHaveValue("[[Crew/Captain# [[Crew/Captain|her");
  // Moved back, or never moved, the name means the Captain of the note's own folder.
  await user.keyboard(" [[[[Captain{ArrowDown}{ArrowUp}#");
  expect(text.value.endsWith(" [[Captain#")).toBe(true);
  await user.keyboard("{Escape} [[[[Captain|");
  expect(text.value.endsWith(" [[Captain|")).toBe(true);

  await user.click(button("Link to note"));
  const search = screen.getByRole("combobox");
  await user.type(search, "Captain{ArrowDown}#");
  expect(search).toHaveValue("Crew/Captain#");
  // Its button closes the open list.
  await user.click(button("Link to note"));
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
});

test("A # alone lists the draft's own headings, and an existing link keeps its label.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "## Old\n[[Harb|the port]]\n");
  await user.type(text, "## New heading\n", { initialSelectionStart: 0, initialSelectionEnd: 0 });

  await caretAt(text, "## New heading\n## Old\n[[Harb".length);
  await user.keyboard("o");
  await user.keyboard("{Enter}");
  expect(text).toHaveValue("## New heading\n## Old\n[[Harbor|the port]]\n");

  await caretAt(text, text.value.length);
  await user.keyboard("[[[[#new");
  expect(options()).toEqual(["New heading"]);
  await user.keyboard("{Enter}");
  expect(text.value.endsWith("[[#New heading]]")).toBe(true);
});

test("No list opens in code, a comment, frontmatter, an action's phrase or after a backslash.", async () => {
  const user = userEvent.setup();
  const content = "---\ntag: x\n---\n`code`\n```\nfence\n```\n%%note%%\n%%ttrpg[%%phrase%%ttrpg] :: sfx:7%%\n\\end\n";
  const { text } = await openLinkEditor(user, content);
  for (const at of ["tag:", "`co", "fen", "%%no", "[%%phr", "\\"]) {
    const offset = content.indexOf(at) + at.length;
    await caretAt(text, offset);
    await user.keyboard("[[[[");
    expect([at, screen.queryByRole("listbox")]).toEqual([at, null]);
    await user.click(button("Discard"));
  }
});

test("Nothing opens or is accepted while an IME composes; the list is looked for once when it ends.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "");
  await caretAt(text, 0);

  fireEvent.compositionStart(text);
  fireEvent.input(text, { target: { value: "[[Har" }, inputType: "insertCompositionText", isComposing: true });
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  act(() => text.setSelectionRange(5, 5));
  fireEvent.compositionEnd(text);
  expect(screen.getByRole("listbox")).toBeInTheDocument();

  // Enter that confirms a composition is the IME's.
  expect(fireEvent.keyDown(text, { key: "Enter", isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(text, { key: "Enter", keyCode: 229 })).toBe(true);
  expect(text).toHaveValue("[[Har");
});

test("Discard and Save close the open list, so it cannot write into another text.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "");
  await caretAt(text, 0);
  await user.keyboard("[[[[");
  expect(screen.getByRole("listbox")).toBeInTheDocument();
  await user.click(button("Discard"));
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

  await user.keyboard("[[[[");
  await user.keyboard("{Control>}s{/Control}");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
});

test("Typing [[ over a selection keeps the selected words as the label, and Escape loses none of them.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "Meet the captain tonight");

  await typeOver(user, text, 9, 17, "[[[[");
  await waitFor(() => expect(text).toHaveValue("Meet the [[captain tonight"));
  expect(screen.getByRole("listbox")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(text).toHaveValue("Meet the [[captain tonight");

  await user.click(button("Discard"));
  await typeOver(user, text, 9, 17, "[[[[");
  await waitFor(() => expect(text).toHaveValue("Meet the [[captain tonight"));
  await user.keyboard("capt{Enter}");
  expect(text).toHaveValue("Meet the [[Captain|captain]] tonight");
});

test("Link to note turns the selection into a link's label, and points an existing link somewhere else.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "Meet her at [[Harbor|the port]].");
  act(() => { text.focus(); text.setSelectionRange(0, 8); });
  await user.click(button("Link to note"));
  const search = screen.getByRole("combobox");
  await user.type(search, "crew{Enter}");
  expect(text).toHaveValue("[[Crew/Captain|Meet her]] at [[Harbor|the port]].");

  await caretAt(text, text.value.indexOf("Harbor") + 2);
  await user.click(button("Link to note"));
  expect(screen.getByRole("combobox")).toHaveValue("Harbor");
  await user.clear(screen.getByRole("combobox"));
  await user.type(screen.getByRole("combobox"), "log{Enter}");
  expect(text).toHaveValue("[[Crew/Captain|Meet her]] at [[Log|the port]].");
});
