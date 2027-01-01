import { EditorView } from "@codemirror/view";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http } from "msw";
import { StrictMode, useEffect, useState, useSyncExternalStore, type SetStateAction } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NoteDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { composeNoteText, editorOf, noteSelection, noteText, selectNoteText, typeNoteText } from "src/test/noteText.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { NotesApi } from "../../api/notesApi.js";
import { NOTE_KEYS } from "../../api/query/keys.js";
import { DraftRecoveryContext, type DraftRecoveryEditorControl } from "../../hooks/useDraftRecovery.js";
import { createLoneSession, startNoteEdit, startRestoredNoteEdit, type NoteEditSession } from "../../services/noteTabSession.js";
import { Notes } from "../Notes.js";
import { NoteView } from "../NoteView.js";
import { NoteEditor } from "./NoteEditor.js";
import * as surfaceLoader from "./surface/loadSurface.js";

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

// These cases are about drafts that wait for the GM. Autosave has its own in Autosave.test.tsx.
beforeEach(() => localStorage.setItem("ttrpg:notes:autosave", "off"));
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
  return { ...view, text: screen.getByRole("textbox", { name: "Note text" }) };
}

/** An edit of `note` kept as the page keeps one. */
function useEditSession(note: NoteDTO) {
  const [kept] = useState(() => {
    const session = createLoneSession();
    session.updateEdit(startNoteEdit(note));
    return {
      session,
      update: (change: SetStateAction<NoteEditSession>) =>
        session.updateEdit(current => (typeof change === "function" ? change(current!) : change)),
    };
  });
  return [useSyncExternalStore(kept.session.subscribe, kept.session.getSnapshot).edit!, kept.update] as const;
}

function RemountingEditor({ note, mountKey }: { note: NoteDTO; mountKey: number }) {
  const [session, setSession] = useEditSession(note);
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

test("Edit shows the note's exact text, and Save sends it back with the hash that was loaded.", async () => {
  const user = userEvent.setup();
  // A BOM, a typed action link that the rendered view disarms, spaces at the ends of lines.
  const content = "\uFEFF---\ntag: x\n---\n  [typed](ttrpg-action:0)  \n\n%%ttrpg Bell :: sfx:41%%\n";
  const state = vault(content);
  const { text } = await openEditor(user);

    expect(noteText(text)).toBe(content.slice(1).replace(/\r\n?/g, "\n"));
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

  await typeNoteText(user, text, " More.");
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  await user.click(button("Discard"));

  expect(noteText(text)).toBe("Loaded text.");
  expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
});

test("After a successful save the new text is the loaded text and further Save sends the new hash.", async () => {
  const user = userEvent.setup();
  const state = vault("One.");
  const { text } = await openEditor(user);

  await typeNoteText(user, text, " Two.");
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument());
  await waitFor(() => expect(button("Save and view")).toBeEnabled());
  expect(button("Discard")).toBeDisabled();

  await typeNoteText(user, text, " Three.");
  await user.click(button("Discard"));
  expect(noteText(text)).toBe("One. Two.");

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
  await typeNoteText(user, text, " Mine.");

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
  expect(noteText(text)).toBe("Loaded. Mine.");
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
  expect(noteText(text)).toBe("Loaded. Mine.");
  await waitFor(() => expect(within(alert).getByRole("button", { name: "Reload" })).toHaveFocus());

  state.file = { path, content: "Written twice in Obsidian.", hash: "hash-again" };
  await user.click(within(alert).getByRole("button", { name: "Reload" }));
  await user.click(within(await screen.findByRole("dialog", { name: "Reload note?" })).getByRole("button", { name: "Reload" }));
  await waitFor(() => expect(noteText(text)).toBe("Written twice in Obsidian."));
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
  await typeNoteText(user, text, " Mine.");

  await user.click(button("Other"));

  await answerLeave(user, "Cancel");
  expect(noteText(text)).toBe("Loaded. Mine.");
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
  await typeNoteText(user, text, " Mine.");

  await go(noteUrl(other));

  // The address is held on the other note until the GM answers.
  expect(currentUrl()).toBe(noteUrl(other));
  await answerLeave(user, "Cancel");
  expect(noteText(text)).toBe("Loaded. Mine.");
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
  await typeNoteText(user, screen.getByRole("textbox", { name: "Note text" }), " My draft.");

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
  expect(noteText(screen.getByRole("textbox", { name: "Note text" }))).toBe("Loaded. My draft.");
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

test("Insert action puts the playlist picked by name in a block marker at a line start, quoted like its place, and an inline marker mid-line.", async () => {
  const user = userEvent.setup();
  // Windows line endings: text area offsets differ from offsets in the note.
  const content = "\uFEFFIntro.\r\n\r\nThe room is dark.\r\n\r\n> [!pair] One\r\n> > [!round] A\r\n>\r\n> > [!ruling] B\r\n";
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

  selectNoteText(text, noteText(text).indexOf("The room"));
  await insert("Enter");
  selectNoteText(text, noteText(text).indexOf(" is dark"));
  await insert("Look");
  // Before a quoted line the cue takes the quote marks, so that the round keeps its ruling.
  selectNoteText(text, noteText(text).indexOf("> > [!ruling]"));
  await insert("Rule");
  await user.click(button("Save and view"));

  await waitFor(() => expect(state.saves).toHaveLength(1));
  expect(sent(state)[0].body).toEqual(bytes(
    "\uFEFFIntro.\r\n\r\n%%ttrpg Enter :: playlist:3%%\r\nThe room%%ttrpg Look :: playlist:3%% is dark.\r\n\r\n> [!pair] One\r\n> > [!round] A\r\n>\r\n> %%ttrpg Rule :: playlist:3%%\r\n>\r\n> > [!ruling] B\r\n",
  ));
});

test("Make action link wraps the selected words with the sound picked by name and is unavailable with nothing selected.", async () => {
  const user = userEvent.setup();
  const state = vault("Intro.\r\nHear the old door open.\r\n");
  catalogs();
  const { text } = await openEditor(user);
  expect(button("Make action link")).toBeDisabled();
  selectNoteText(text, 3);
  expect(button("Make action link")).toBeDisabled();

  const start = noteText(text).indexOf("old door");
  selectNoteText(text, start, start + "old door".length);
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
  const start = noteText(text).indexOf(" swing");
  selectNoteText(text, start);
  await user.keyboard("%%Door Creak");

  const field = screen.getByRole("combobox", { name: "Search action targets" });
  expect(field).toHaveValue("Door Creak");
  expect(await screen.findByRole("option", { name: /Door Creak.*Doors/ })).toBeVisible();
  await user.keyboard("{Enter}{Enter}");

  const marker = "%%ttrpg Door Creak :: sfx:41%%";
  await waitFor(() => expect(text).toHaveFocus());
  expect(noteSelection(text)).toEqual([start + marker.length, start + marker.length]);
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(state.saves).toHaveLength(1));
  expect(sent(state)[0].body).toEqual(bytes(content.replace(" swing", marker + " swing")));
});

test("Escape returns to the literal %% so an Obsidian comment can be finished in place.", async () => {
  const user = userEvent.setup();
  const state = vault("Before after.");
  catalogs();
  const { text } = await openEditor(user);
  const start = noteText(text).indexOf(" after");
  selectNoteText(text, start);
  await user.keyboard("%%");
  await dialogReady();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(text).toHaveFocus());
  expect(noteText(text)).toBe("Before%% after.");
  expect(noteSelection(text)).toEqual([start + 2, start + 2]);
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
    const before = noteText(text);
    const position = before.indexOf(word) + 1;
    selectNoteText(text, position);
    await user.keyboard("%%");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(noteText(text)).toBe(before.slice(0, position) + "%%" + before.slice(position));
    await user.keyboard("{Backspace}{Backspace}");
  }
});

test("A note with Windows line endings is saved with them unchanged when only one word was edited.", async () => {
  const user = userEvent.setup();
  const content = "\uFEFF# Inn\r\n\r\nThe room is dark.\r\nA fire burns.\r\n";
  const state = vault(content);
  const { text } = await openEditor(user);

  const start = noteText(text).indexOf("dark");
  await typeNoteText(user, text, "warm", start, start + "dark".length);
  await typeNoteText(user, text, "{Enter}Rain falls.");
  await user.keyboard("{Control>}s{/Control}");

  await waitFor(() => expect(state.saves).toHaveLength(1));
  const afterFirstSave = content.replace("dark", "warm") + "\r\nRain falls.";
  expect(sent(state)[0].body).toEqual(bytes(afterFirstSave));

  // Clearing every line break mid-edit and restoring lines still saves Windows line endings.
  await typeNoteText(user, text, "x", 0, noteText(text).length);
  await typeNoteText(user, text, "Line one{Enter}Line two", 0, noteText(text).length);
  await user.click(button("Save and view"));

  await waitFor(() => expect(state.saves).toHaveLength(2));
  expect(sent(state)[1].body).toEqual(bytes("\uFEFFLine one\r\nLine two"));
});

test("A failed save (server error) shows the server's message and keeps the draft.", async () => {
  const user = userEvent.setup();
  const state = vault("Loaded.");
  state.refuse = () => apiError(422, "Note is not UTF-8 text");
  const { text } = await openEditor(user);
  await typeNoteText(user, text, " Mine.");

  await user.click(button("Save and view"));

  expect(await screen.findByRole("alert")).toHaveTextContent("Note is not UTF-8 text");
  expect(noteText(text)).toBe("Loaded. Mine.");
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

function paste(field: HTMLElement, file: File) {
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
    // The link stands on a line of its own, so the editor shows the picture under it.
    server.use(http.get("/api/notes/asset", () => new Response("raw bytes", { headers: { "Content-Type": contentType } })));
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
      if (init?.method === "POST") uploadInit = init;
      return realFetch(input, init);
    });
    const start = noteText(text).indexOf("Replace");
    selectNoteText(text, start, start + "Replace me".length);

    paste(text, upload);

    const link = contentType === "image/png" ? insertedLink : insertedLink.replace(".png", ".jpg");
    await waitFor(() => expect(noteText(text)).toContain(link));
    const expectedText = content.replace("Replace me", link);
    expect(noteText(text)).toBe(expectedText.slice(1).replace(/\r\n?/g, "\n"));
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
  selectNoteText(text, 7, 12);
  paste(text, image());
  expect(await screen.findByText("Uploading pasted image…")).toBeVisible();

  await typeNoteText(user, text, " typed", 7, 12);
  expect(noteText(text)).toBe("Before  typed.");
  await act(async () => response.resolve());

  const offer = await screen.findByText(/draft or cursor changed/);
  expect(offer).toBeVisible();
  expect(noteText(text)).toBe("Before  typed.");
  const insert = button("Insert at cursor");
  fireEvent.click(insert);
  fireEvent.click(insert);
  expect(noteText(text)).toBe("Before  typed" + insertedLink + ".");
  expect(noteText(text).match(/!\[\]\(/g)).toHaveLength(1);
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
  const firstEditor = screen.getByRole("textbox", { name: "Note text" });
  selectNoteText(firstEditor, 5);
  paste(firstEditor, image());
  expect(await screen.findByText("Uploading pasted image…")).toBeVisible();

  view.rerender(<RemountingEditor note={note} mountKey={2} />);
  const remountedEditor = screen.getByRole("textbox", { name: "Note text" });
  expect(remountedEditor).not.toBe(firstEditor);
  expect(screen.getByText("Uploading pasted image…")).toBeVisible();

  await act(async () => response.resolve());
  const insert = await screen.findByRole("button", { name: "Insert at cursor" });
  expect(noteText(remountedEditor)).toBe("Move this draft.");
  paste(remountedEditor, image());
  expect(await screen.findByText(/An uploaded image is waiting to be inserted/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Insert at cursor" })).toBeVisible();

  fireEvent.click(insert);
  fireEvent.click(insert);
  expect(noteText(remountedEditor)).toBe("Move " + insertedLink + "this draft.");
  expect(noteText(remountedEditor).match(/!\[\]\(/g)).toHaveLength(1);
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
  selectNoteText(text, 6, 10);
  paste(text, image());
  selectNoteText(text, noteText(text).length);
  selectNoteText(text, 6, 10);
  await act(async () => response.resolve());
  await screen.findByRole("button", { name: "Insert at cursor" });

  expect(noteText(text)).toBe("Alpha beta gamma.");
  selectNoteText(text, noteText(text).length);
  await user.click(button("Insert at cursor"));
  expect(noteText(text)).toBe("Alpha beta gamma." + insertedLink);
});

test("A file changed on disk during an upload waits for the picture, which then makes the text a draft with a notice", async () => {
  const user = userEvent.setup();
  vault("Before after.");
  const response = deferred();
  server.use(http.post("/api/notes/asset", async () => {
    await response.promise;
    return json({ path: "pasted image (1).png" }, 201);
  }));
  const { text, queryClient } = await openEditor(user);
  selectNoteText(text, 7, 12);
  paste(text, image());
  expect(await screen.findByText("Uploading pasted image…")).toBeVisible();

  act(() => {
    queryClient.setQueryData(NOTE_KEYS.note(path), {
      path,
      content: "Newest after.",
      hash: "hash-newer",
    } satisfies NoteDTO);
  });
  // Until the page has drawn with the new file.
  await act(() => new Promise(resolve => { setTimeout(resolve, 50); }));
  expect(noteText(text)).toBe("Before after.");
  expect(noteSelection(text)).toEqual([7, 12]);

  await act(async () => response.resolve());
  expect(await screen.findByText(/changed on disk after you started writing/)).toBeVisible();
  expect(noteText(text)).toBe(`Before ${insertedLink}.`);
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
  expect(noteText(view.text)).toBe("Pane text.");
  await user.click(button("Insert at cursor"));
  expect(noteText(view.text)).toBe(insertedLink + "Pane text.");
});

test("Back to note with unsaved changes asks in the app: Cancel and Escape keep the editor and its text, and Discard closes it.", async () => {
  const user = userEvent.setup();
  vault("Loaded.");
  const { text } = await openEditor(user);
  await typeNoteText(user, text, " Mine.");

  await user.click(button("Back to note"));
  const question = await screen.findByRole("dialog", { name: "Discard changes?" });
  await waitFor(() => expect(within(question).getByRole("button", { name: "Cancel" })).toHaveFocus());
  await user.click(within(question).getByRole("button", { name: "Cancel" }));
  expect(noteText(text)).toBe("Loaded. Mine.");
  await waitFor(() => expect(button("Back to note")).toHaveFocus());

  await user.click(button("Back to note"));
  await screen.findByRole("dialog", { name: "Discard changes?" });
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(noteText(text)).toBe("Loaded. Mine.");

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
  expect(noteText(screen.getByRole("textbox", { name: "Note text" }))).toBe("Close safely.");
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
    expect(noteText(text)).toBe(content.slice(1).replace(/\r\n?/g, "\n"));
    await user.click(within(alert).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  },
);

test("A draft replaced by one of the same length during an upload keeps its text, and Dismiss drops the offered image", async () => {
  const user = userEvent.setup();
  vault("Before after.");
  const response = deferred();
  server.use(http.post("/api/notes/asset", async () => {
    await response.promise;
    return json({ path: "pasted image (1).png" }, 201);
  }));
  const { text } = await openEditor(user);
  selectNoteText(text, 7, 12);
  paste(text, image());
  act(() => editorOf(text).dispatch({ changes: { from: 0, to: 6, insert: "Behind" }, userEvent: "input" }));
  expect(noteSelection(text)).toEqual([7, 12]);
  await act(async () => response.resolve());

  await screen.findByRole("button", { name: "Insert at cursor" });
  expect(noteText(text)).toBe("Behind after.");
  await user.click(button("Dismiss"));
  expect(screen.queryByRole("button", { name: "Insert at cursor" })).not.toBeInTheDocument();
  expect(noteText(text)).toBe("Behind after.");

  // Nothing waits any more, so the next picture goes straight in.
  paste(text, image());
  await waitFor(() => expect(noteText(text)).toBe(`Behind ${insertedLink}.`));
});

test("One Undo takes a pasted image out again, and its upload status is gone", async () => {
  const user = userEvent.setup();
  vault("Before after.");
  const response = deferred();
  server.use(http.post("/api/notes/asset", async () => {
    await response.promise;
    return json({ path: "pasted image (1).png" }, 201);
  }));
  const { text } = await openEditor(user);
  selectNoteText(text, 7, 12);
  paste(text, image());
  expect(await screen.findByText("Uploading pasted image…")).toBeVisible();
  await act(async () => response.resolve());
  await waitFor(() => expect(noteText(text)).toBe(`Before ${insertedLink}.`));
  expect(screen.queryByText("Uploading pasted image…")).not.toBeInTheDocument();

  await user.keyboard("{Control>}z{/Control}");
  expect(noteText(text)).toBe("Before after.");
  expect(screen.queryByRole("button", { name: "Insert at cursor" })).not.toBeInTheDocument();
});

test.each(["finishes", "fails"])("An upload of a closed edit that %s late leaves the next edit's own upload alone", async outcome => {
  const user = userEvent.setup();
  vault("Shared text.");
  const uploads: ((response: Response) => void)[] = [];
  server.use(http.post("/api/notes/asset", () => new Promise<Response>(resolve => { uploads.push(resolve); })));
  const { text } = await openEditor(user);
  paste(text, image());
  await waitFor(() => expect(uploads).toHaveLength(1));
  await user.click(button("Back to note"));
  await user.click(button("Edit"));
  const next = screen.getByRole("textbox", { name: "Note text" });
  expect(screen.queryByText("Uploading pasted image…")).not.toBeInTheDocument();
  paste(next, image());
  await waitFor(() => expect(uploads).toHaveLength(2));

  // Answered in this order, so whatever the old upload does has happened once the new one is in.
  uploads[0]!(outcome === "fails" ? apiError(500, "Disk full") : json({ path: "old.png" }, 201));
  uploads[1]!(json({ path: "pasted image (1).png" }, 201));
  await waitFor(() => expect(noteText(next)).toBe(insertedLink + "Shared text."));
  expect(screen.queryByText("Uploading pasted image…")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Insert at cursor" })).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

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
  expect(noteText(text)).toBe("Keep every byte.");
  expect(uploads).toBe(0);
});

test("Ordinary text paste goes into the text and uploads nothing.", async () => {
  const user = userEvent.setup();
  vault("Native ");
  let uploads = 0;
  server.use(http.post("/api/notes/asset", () => {
    uploads += 1;
    return json({ path: "unexpected.png" }, 201);
  }));
  const { text } = await openEditor(user);
  selectNoteText(text, noteText(text).length);
  await user.paste("text");
  expect(noteText(text)).toBe("Native text");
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
  await waitFor(() => expect(noteText(text).match(/!\[\]\(/g)).toHaveLength(1));
  expect(uploads).toBe(1);
});

async function editWithoutVault() {
  const user = userEvent.setup();
  const note = vault("One.").file;
  const editor = (vaultId: string | null) => (
    <DraftRecoveryContext.Provider value={{
      checkpointVaultId: vaultId, currentVaultId: vaultId, beginSave: vi.fn(), discard: vi.fn(),
    }}>
      <RemountingEditor note={note} mountKey={1} />
    </DraftRecoveryContext.Provider>
  );
  const view = renderWithProviders(editor(null), { route: "/notes", user: testUser() });
  const text = screen.getByRole("textbox", { name: "Note text" });
  await typeNoteText(user, text, " Two.");
  return { text, connect: () => view.rerender(editor("vault-a")) };
}

test("An edit begun without a configured vault warns that there is no browser copy.", async () => {
  await editWithoutVault();
  expect(screen.getByText(/No recovery copy of these changes/)).toBeVisible();
});

test("Connecting a vault does not warn that an unbound edit needs its original vault.", async () => {
  const { text, connect } = await editWithoutVault();
  connect();
  expect(noteText(text)).toBe("One. Two.");
  expect(screen.queryByText(/original vault reconnects/)).toBeNull();
});

test("Each draft change is a new revision of one draft id through remounts; Save clears the revision it sent and Discard drops the draft.", async () => {
  const user = userEvent.setup();
  vault("One.");
  const note: NoteDTO = { path, content: "One.", hash: "hash-1" };
  const finishSave = vi.fn();
  const control: DraftRecoveryEditorControl = {
    checkpointVaultId: null,
    currentVaultId: null,
    beginSave: vi.fn(() => finishSave),
    discard: vi.fn(),
  };
  let latest: NoteEditSession | undefined;
  function Harness({ mountKey }: { mountKey: number }) {
    const [session, setSession] = useEditSession(note);
    useEffect(() => { latest = session; }, [session]);
    return (
      <DraftRecoveryContext.Provider value={control}>
        <NoteEditor key={mountKey} note={note} session={session} updateSession={setSession} onClose={() => undefined} />
      </DraftRecoveryContext.Provider>
    );
  }
  const view = renderWithProviders(<Harness mountKey={1} />, { route: "/notes", user: testUser() });
  const field = () => screen.getByRole("textbox", { name: "Note text" });
  const draftId = latest!.draftId;
  expect(latest!.revision).toBe(0);

  await typeNoteText(user, field(), " Two.");
  expect(latest!.revision).toBe(5);
  view.rerender(<Harness mountKey={2} />);
  expect(noteText(field())).toBe("One. Two.");
  expect(latest).toMatchObject({ draftId, revision: 5 });

  await user.click(field());
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(finishSave).toHaveBeenCalledWith(5));
  expect(control.beginSave).toHaveBeenCalledWith(draftId);
  // The saved text and hash are part of the draft, so taking them is a revision too.
  expect(latest).toMatchObject({ draftId, revision: 6 });

  await typeNoteText(user, field(), " Three.");
  await user.click(button("Discard"));
  expect(control.discard).toHaveBeenCalledWith(draftId);
  // Discard goes back to the text last saved.
  expect(noteText(field())).toBe("One. Two.");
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
    const [session, setSession] = useEditSession(note);
    return <NoteEditor note={note} session={session} updateSession={setSession} onClose={closed} commandsSlot={header} />;
  }
  try {
    renderWithProviders(<HeaderEditor />, { route: "/notes", user: testUser() });
    const commands = within(header).getByRole("group", { name: "Editing commands" });
    const text = screen.getByRole("textbox", { name: "Note text" });
    expect(header).not.toContainElement(text);

    await typeNoteText(user, text, " Revised.", 10);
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
  const text = screen.getByRole("textbox", { name: "Note text" });
  return { ...view, state, text };
}

const options = () => screen.queryAllByRole("option").map(option => option.textContent);

test("Typing [[ lists notes, arrows and Enter write the second Captain's shortest link, and the file keeps its bytes.", async () => {
  const user = userEvent.setup();
  const content = "\uFEFF# 🐉 Log\r\nSee 🐉 \r\nend\n";
  const { state, text } = await openLinkEditor(user, content);
  selectNoteText(text, "# 🐉 Log\nSee 🐉 ".length);

  await user.keyboard("[[[[capt");
  // "capt" names no note yet, so creating one is offered last.
  expect(options()).toEqual(["CaptainFleet", "CaptainCrew", " Create note “capt”…"]);
  expect(text).toHaveAttribute("aria-activedescendant", screen.getAllByRole("option")[0].id);
  await user.keyboard("{ArrowDown}{Enter}");

  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  expect(noteText(text)).toBe("# 🐉 Log\nSee 🐉 [[Crew/Captain]]\nend\n");
  expect(noteSelection(text)[0]).toBe("# 🐉 Log\nSee 🐉 [[Crew/Captain]]".length);
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(state.saves).toHaveLength(1));
  expect(sent(state)[0].body).toEqual(bytes("\uFEFF# 🐉 Log\r\nSee 🐉 [[Crew/Captain]]\r\nend\n"));
});

test("Escape leaves every typed character and the list stays closed until the next [[.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "");
  selectNoteText(text, 0);

  await user.keyboard("[[[[Har");
  expect(options()[0]).toBe("HarborVault root");
  await user.keyboard("{Escape}");
  await user.keyboard("bo");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  expect(noteText(text)).toBe("[[Harbo");

  await user.keyboard(" [[[[");
  expect(screen.getByRole("listbox")).toBeInTheDocument();
});

test("A # takes the highlighted note first, lists its headings and blocks, and writes the chosen one.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "");
  selectNoteText(text, 0);

  await user.keyboard("[[[[harb#");
  expect(noteText(text)).toBe("[[Harbor#");
  await waitFor(() => expect(options()).toEqual(["Harbor", "Docks", "Market"]));
  await user.keyboard("mar{Tab}");
  expect(noteText(text)).toBe("[[Harbor#Market]]");

  await user.keyboard(" [[[[Harbor#^");
  await waitFor(() => expect(options()).toEqual(["^quayThe quay"]));
  await user.keyboard("{Enter}");
  expect(noteText(text)).toBe("[[Harbor#Market]] [[Harbor#^quay]]");
});

test("A # or | takes the note the GM moved to, also when the typed name already means another one.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "");
  selectNoteText(text, 0);

  await user.keyboard("[[[[Captain{ArrowDown}#");
  expect(noteText(text)).toBe("[[Crew/Captain#");
  await user.keyboard("{Escape} [[[[Captain{ArrowDown}|her");
  expect(noteText(text)).toBe("[[Crew/Captain# [[Crew/Captain|her");
  // Moved back, or never moved, the name means the Captain of the note's own folder.
  await user.keyboard(" [[[[Captain{ArrowDown}{ArrowUp}#");
  expect(noteText(text).endsWith(" [[Captain#")).toBe(true);
  await user.keyboard("{Escape} [[[[Captain|");
  expect(noteText(text).endsWith(" [[Captain|")).toBe(true);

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
  await typeNoteText(user, text, "## New heading\n", 0);

  selectNoteText(text, "## New heading\n## Old\n[[Harb".length);
  await user.keyboard("o");
  await user.keyboard("{Enter}");
  expect(noteText(text)).toBe("## New heading\n## Old\n[[Harbor|the port]]\n");

  selectNoteText(text, noteText(text).length);
  await user.keyboard("[[[[#new");
  expect(options()).toEqual(["New heading"]);
  await user.keyboard("{Enter}");
  expect(noteText(text).endsWith("[[#New heading]]")).toBe(true);
});

test("No list opens in code, a comment, frontmatter, an action's phrase or after a backslash.", async () => {
  const user = userEvent.setup();
  const content = "---\ntag: x\n---\n`code`\n```\nfence\n```\n%%note%%\n%%ttrpg[%%phrase%%ttrpg] :: sfx:7%%\n\\end\n";
  const { text } = await openLinkEditor(user, content);
  for (const at of ["tag:", "`co", "fen", "%%no", "[%%phr", "\\"]) {
    const offset = content.indexOf(at) + at.length;
    selectNoteText(text, offset);
    await user.keyboard("[[[[");
    expect([at, screen.queryByRole("listbox")]).toEqual([at, null]);
    await user.click(button("Discard"));
  }
});

test("Nothing opens or is accepted while an IME composes; the list is looked for once when it ends.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "");
  selectNoteText(text, 0);

  const endComposition = await composeNoteText(text, "[[Har");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  await endComposition();
  expect(screen.getByRole("listbox")).toBeInTheDocument();

  // Enter that confirms a composition is the IME's: it picks no row. (CodeMirror itself ignores
  // Safari's late one, which is checked in no other browser.)
  expect(fireEvent.keyDown(text, { key: "Enter", isComposing: true })).toBe(true);
  expect(noteText(text)).toBe("[[Har");
  fireEvent.keyDown(text, { key: "Enter", keyCode: 229 });
  expect(noteText(text)).not.toContain("Harbor");
});

test("Discard and Save close the open list, so it cannot write into another text.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "");
  selectNoteText(text, 0);
  await user.keyboard("[[[[");
  expect(screen.getByRole("listbox")).toBeInTheDocument();
  await user.click(button("Discard"));
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

  await user.keyboard("[[[[");
  await user.keyboard("{Control>}s{/Control}");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
});

test.each([
  { first: "\r\n", selected: "\n", mode: "rendered" },
  { first: "\n", selected: "\r\n", mode: "source" },
])("Escape and undo/redo keep the selected lines' exact bytes after [[ in $mode mode.", async ({ first, selected, mode }) => {
  const user = userEvent.setup();
  const prefix = "Log 🐉";
  const words = `one 🐉${selected}two`;
  const content = `\uFEFF${prefix}${first}${words}${first}end`;
  const { state, text } = await openLinkEditor(user, content);
  if (mode === "source") await user.click(button("Source"));
  const start = prefix.length + 1;
  selectNoteText(text, start, start + "one 🐉\ntwo".length);
  // user-event leaves empty lines behind when replacing a multiline DOM selection.
  const view = editorOf(text);
  act(() => {
    const { from, to } = view.state.selection.main;
    const insert = () => view.state.update(view.state.replaceSelection("["), { userEvent: "input.type" });
    if (!view.state.facet(EditorView.inputHandler).some(handle => handle(view, from, to, "[", insert))) {
      view.dispatch(insert());
    }
  });
  await user.keyboard("[[");
  expect(screen.getByRole("listbox")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(noteSelection(text)).toEqual([start + 2, start + 2]);
  await user.keyboard("{Control>}s{/Control}");
  const expected = bytes(content.replace(words, `[[${words}`));
  await waitFor(() => expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument());
  expect(sent(state)[0].body).toEqual(expected);
  await waitFor(() => expect(text).toHaveFocus());

  await user.keyboard("{Control>}z{/Control}");
  expect(noteText(text)).toBe(`${prefix}\n[\nend`);
  await user.keyboard("{Control>}z{/Control}");
  expect(noteText(text)).toBe(`${prefix}\none 🐉\ntwo\nend`);
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument());
  expect(sent(state)[1].body).toEqual(bytes(content));
  await waitFor(() => expect(text).toHaveFocus());
  await user.keyboard("{Control>}y{/Control}{Control>}y{/Control}{Control>}s{/Control}");
  await waitFor(() => expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument());
  expect(sent(state)[2].body).toEqual(expected);
});

test("An edit between brackets keeps the new draft and does not restore a stale selection.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "Meet her.");
  await typeNoteText(user, text, "[[", 5, 8);
  expect(noteText(text)).toBe("Meet [.");
  await typeNoteText(user, text, " Later");
  await typeNoteText(user, text, "[[", 6);
  expect(noteText(text)).toBe("Meet [[. Later");
});

test("Typing [[ over a selection keeps the selected words as the label, and Escape loses none of them.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "Meet the captain tonight");

  await typeNoteText(user, text, "[[[[", 8, 17);
  await waitFor(() => expect(noteText(text)).toBe("Meet the [[captain tonight"));
  expect(screen.getByRole("listbox")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(noteText(text)).toBe("Meet the [[captain tonight");

  await user.click(button("Discard"));
  await typeNoteText(user, text, "[[[[", 8, 17);
  await waitFor(() => expect(noteText(text)).toBe("Meet the [[captain tonight"));
  await user.keyboard("capt{Enter}");
  expect(noteText(text)).toBe("Meet the [[Captain|captain]] tonight");
  expect(noteSelection(text)[0]).toBe("Meet the [[Captain|captain]]".length);
});

test("Link to note turns the selection into a link's label, and points an existing link somewhere else.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "Meet her at [[Harbor|the port]].");
  act(() => { text.focus(); selectNoteText(text, 0, 8); });
  await user.click(button("Link to note"));
  const search = screen.getByRole("combobox");
  await user.type(search, "crew{Enter}");
  expect(noteText(text)).toBe("[[Crew/Captain|Meet her]] at [[Harbor|the port]].");

  selectNoteText(text, noteText(text).indexOf("Harbor") + 2);
  await user.click(button("Link to note"));
  expect(screen.getByRole("combobox")).toHaveValue("Harbor");
  await user.clear(screen.getByRole("combobox"));
  await user.type(screen.getByRole("combobox"), "log{Enter}");
  expect(noteText(text)).toBe("[[Crew/Captain|Meet her]] at [[Log|the port]].");
});

// ===== The editor's own loading, locking and composition =====

test("While the editor loads the page says so, and the passage asked for gets the caret and the focus once it is there.", async () => {
  const user = userEvent.setup();
  const loaded = surfaceLoader.loadedSurface()!;
  let arrive = () => undefined as void;
  vi.spyOn(surfaceLoader, "loadedSurface").mockReturnValue(null);
  vi.spyOn(surfaceLoader, "loadSurface").mockReturnValue(new Promise(resolve => { arrive = () => resolve(loaded); }));
  vault("# One\ntext\n# Two\nmore\n");
  renderWithProviders(<NoteView path={path} notePaths={[path]} assetPaths={[]} />, { route: "/notes", user: testUser() });
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  expect(screen.getByText("Loading the editor…")).toBeVisible();
  expect(button("Insert action")).toBeDisabled();
  await user.click(await screen.findByRole("button", { name: "Two" }));

  await act(async () => arrive());
  const text = screen.getByRole("textbox", { name: "Note text" });
  expect(text).toHaveFocus();
  expect(noteSelection(text)).toEqual(["# One\ntext\n".length, "# One\ntext\n".length]);
  expect(screen.queryByText("Loading the editor…")).not.toBeInTheDocument();
});

test("An editor that cannot be loaded keeps the text, offers to copy it and tries again when asked.", async () => {
  const user = userEvent.setup();
  const loaded = surfaceLoader.loadedSurface()!;
  vi.spyOn(surfaceLoader, "loadedSurface").mockReturnValue(null);
  vi.spyOn(surfaceLoader, "loadSurface").mockRejectedValueOnce(new Error("offline")).mockResolvedValue(loaded);
  vault("Kept.");
  renderWithProviders(<NoteView path={path} notePaths={[path]} assetPaths={[]} />, { route: "/notes", user: testUser() });
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("The editor could not be loaded: offline.");
  await user.click(within(alert).getByRole("button", { name: "Copy my text" }));
  expect(await navigator.clipboard.readText()).toBe("Kept.");
  await user.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(noteText(await screen.findByRole("textbox", { name: "Note text" }))).toBe("Kept.");
});

test("Save sends keys typed since the last render and locks the text at once.", async () => {
  const user = userEvent.setup();
  const state = vault("One.");
  const { text } = await openEditor(user);
  selectNoteText(text, 4);
  act(() => {
    // One batch: React renders none of this before the save starts.
    const view = editorOf(text);
    view.dispatch({ changes: { from: 4, insert: " Two." }, userEvent: "input.type" });
    fireEvent.keyDown(text, { key: "s", ctrlKey: true });
    view.dispatch({ changes: { from: 0, insert: "late" }, userEvent: "input.type" });
  });
  await waitFor(() => expect(state.saves).toHaveLength(1));
  expect(sent(state)[0]!.body).toEqual(bytes("One. Two."));
  await waitFor(() => expect(screen.getByText("Saved")).toBeVisible());
  expect(noteText(text)).toBe("One. Two.");
  await typeNoteText(user, text, " Three.");
  expect(noteText(text)).toBe("One. Two. Three.");
});

test("A save asked for while text is composed runs once, after it, with the composed text.", async () => {
  const user = userEvent.setup();
  const state = vault("One ");
  const { text } = await openEditor(user);
  selectNoteText(text, 4);
  const end = await composeNoteText(text, "二");
  fireEvent.keyDown(text, { key: "s", ctrlKey: true });
  fireEvent.keyDown(text, { key: "s", ctrlKey: true });
  await act(() => new Promise(resolve => { setTimeout(resolve, 20); }));
  expect(state.saves).toHaveLength(0);
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  await end();
  await waitFor(() => expect(screen.getByText("Saved")).toBeVisible());
  expect(sent(state).map(({ body }) => body)).toEqual([bytes("One 二")]);
});

test("A newer file read during a composition waits for its end, and an edited draft then keeps its own text.", async () => {
  const user = userEvent.setup();
  const state = vault("One ");
  const { text, queryClient } = await openEditor(user);
  selectNoteText(text, 4);
  const end = await composeNoteText(text, "二");
  act(() => { queryClient.setQueryData(NOTE_KEYS.note(path), { path, content: "Theirs", hash: "hash-9" } satisfies NoteDTO); });
  expect(noteText(text)).toBe("One 二");
  await end();
  expect(noteText(text)).toBe("One 二");
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  // It goes with the version it was typed in, so the other writer's text is not overwritten.
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(sent(state)).toEqual([{ ifMatch: '"hash-1"', body: bytes("One 二") }]));
});

test("A save of a note that is gone keeps the draft editable and offers to copy it.", async () => {
  const user = userEvent.setup();
  const state = vault("Loaded.");
  state.refuse = () => apiError(404, "Note not found");
  const { text } = await openEditor(user);
  await typeNoteText(user, text, " Mine.");
  await user.click(button("Save and view"));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("no longer in the vault");
  await waitFor(() => expect(button("Save and view")).toBeEnabled());
  await typeNoteText(user, text, " Still.");
  await user.click(within(alert).getByRole("button", { name: "Copy my text" }));
  expect(await navigator.clipboard.readText()).toBe("Loaded. Mine. Still.");
});

test("Edit on a cue opens the picker on it, and saving changes that cue alone; undo brings it back.", async () => {
  const user = userEvent.setup();
  const content = "\uFEFFFirst %%ttrpg Bell :: sfx:41%%\r\nthen %%ttrpg Bell :: sfx:41%% again\r\n";
  const state = vault(content);
  catalogs();
  const { text } = await openEditor(user);
  selectNoteText(text, noteText(text).lastIndexOf("Bell"));
  await user.click(button("Edit action Bell"));
  const label = await within(screen.getByRole("dialog")).findByRole("textbox", { name: "Label" });
  expect(label).toHaveValue("Bell");
  await user.clear(label);
  await user.type(label, "Gong");
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }));
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(state.saves).toHaveLength(1));
  expect(sent(state)[0]!.body).toEqual(bytes(content.replace("then %%ttrpg Bell", "then %%ttrpg Gong")));
  await waitFor(() => expect(text).toHaveFocus());
  await user.keyboard("{Control>}z{/Control}");
  expect(noteText(text)).toBe(content.slice(1).replaceAll("\r\n", "\n"));
});

test("Source mode is remembered in this browser.", async () => {
  const user = userEvent.setup();
  vault("%%ttrpg Bell :: sfx:41%%\nend");
  const { text } = await openEditor(user);
  selectNoteText(text, noteText(text).length);
  expect(text).not.toHaveTextContent("%%ttrpg");
  await user.click(screen.getByRole("button", { name: "Source", pressed: false }));
  expect(text).toHaveTextContent("%%ttrpg Bell :: sfx:41%%");
  await user.click(button("Back to note"));
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  expect(screen.getByRole("textbox", { name: "Note text" })).toHaveTextContent("%%ttrpg Bell :: sfx:41%%");
});

test.each(["the focus goes elsewhere", "the next key is an ordinary one"])("A composition whose end is never told is over once %s: later text is kept and saved.", async how => {
  const user = userEvent.setup();
  const state = vault("One ");
  const { text } = await openEditor(user);
  selectNoteText(text, 4);
  await composeNoteText(text, "二");
  if (how === "the focus goes elsewhere") {
    act(() => text.blur());
    await act(() => new Promise(resolve => { setTimeout(resolve, 5); }));
    // jsdom leaves the page's caret at the start once CodeMirror redraws the composed text; Chrome does not.
    selectNoteText(text, 0);
  }
  await typeNoteText(user, text, " three[[[[");
  // The list opens again too: nothing takes the text for composed any more.
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(sent(state).map(({ body }) => body)).toEqual([bytes("One 二 three[[")]));
});

test.each([
  ["the text loses the focus", (text: HTMLElement) => text.blur()],
  // The text stays the page's active element while another window has the focus.
  ["the window loses the focus", (text: HTMLElement) => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    fireEvent.blur(text);
  }],
])("After a composition whose end is never told, %s and comes back: Ctrl+S saves without a key typed first.", async (_how, leave) => {
  const user = userEvent.setup();
  const state = vault("One ");
  const { text } = await openEditor(user);
  selectNoteText(text, 4);
  await composeNoteText(text, "二");
  act(() => leave(text));
  await act(() => new Promise(resolve => { setTimeout(resolve, 5); }));
  vi.restoreAllMocks();
  act(() => text.focus());
  await act(() => new Promise(resolve => { setTimeout(resolve, 20); }));
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(sent(state).map(({ body }) => body)).toEqual([bytes("One 二")]));
});

test("Text that is still composed counts as unsaved: Back to note asks before it goes.", async () => {
  const user = userEvent.setup();
  vault("One ");
  const { text } = await openEditor(user);
  selectNoteText(text, 4);
  await composeNoteText(text, "二");
  fireEvent.click(button("Back to note"));
  const question = await screen.findByRole("dialog", { name: "Discard changes?" });
  await user.click(within(question).getByRole("button", { name: "Cancel" }));
  expect(noteText(text)).toBe("One 二");
});

test("A draft restored over a composition shows its own text, is not saved by the old Ctrl+S, and can be edited and saved.", async () => {
  const user = userEvent.setup();
  const state = vault("One ");
  const restored = startRestoredNoteEdit({
    version: 1, accountId: "1", vaultId: "v", draftId: "d", path, saved: "One ", baseHash: "hash-1", draft: "Restored", revision: 3, updatedAt: 0,
  });
  let restore = () => undefined as void;
  function Harness() {
    const [session, setSession] = useEditSession(state.file);
    useEffect(() => { restore = () => setSession({ ...restored, restoreChecking: false }); }, [setSession]);
    return <NoteEditor note={state.file} session={session} updateSession={setSession} onClose={() => undefined} />;
  }
  renderWithProviders(<Harness />, { route: "/notes", user: testUser() });
  const first = screen.getByRole("textbox", { name: "Note text" });
  selectNoteText(first, 4);
  await composeNoteText(first, "二");
  fireEvent.keyDown(first, { key: "s", ctrlKey: true, isComposing: true });
  act(() => restore());
  await act(() => new Promise(resolve => { setTimeout(resolve, 20); }));
  const text = screen.getByRole("textbox", { name: "Note text" });
  expect(noteText(text)).toBe("Restored");
  expect(state.saves).toHaveLength(0);
  await typeNoteText(user, text, " [[[[x");
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(sent(state).map(({ body }) => body)).toEqual([bytes("Restored [[x")]));
});

test("Edit focuses the text under StrictMode, which mounts every new editor twice.", async () => {
  const user = userEvent.setup();
  vault("# One\ntext");
  renderWithProviders(<StrictMode><NoteView path={path} notePaths={[path]} assetPaths={[]} /></StrictMode>, { route: "/notes", user: testUser() });
  for (let time = 0; time < 2; time++) {
    const edit = await screen.findByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).toBeEnabled());
    await user.click(edit);
    expect(screen.getByRole("textbox", { name: "Note text" })).toHaveFocus();
    await user.click(button("Back to note"));
  }
});

test("Find closes the open link list.", async () => {
  const user = userEvent.setup();
  const { text } = await openLinkEditor(user, "");
  selectNoteText(text, 0);
  await user.keyboard("[[[[");
  expect(screen.getByRole("listbox")).toBeInTheDocument();
  await user.keyboard("{Control>}f{/Control}");
  expect(screen.getByRole("textbox", { name: "Find" })).toHaveFocus();
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
});

test("Table toolbar appears in a table, marks impossible commands aria-disabled with their reason, and edits as one undo step.", async () => {
  const user = userEvent.setup();
  const initial = "Intro\n\n| Name | HP |\n| --- | ---: |\n| Goblin | 7 |\n";
  vault(initial);
  const { text } = await openEditor(user);

  // Outside the table: no table toolbar, Insert table in Insert menu is enabled.
  selectNoteText(text, 2);
  expect(screen.queryByRole("group", { name: "Table commands" })).not.toBeInTheDocument();
  await user.click(button("Insert"));
  expect(button("Insert table")).not.toHaveAttribute("aria-disabled");
  await user.keyboard("{Escape}");

  // Inside header cell: toolbar appears; Row above and Delete row are aria-disabled with reasons.
  selectNoteText(text, initial.indexOf("Name"));
  const toolbar = screen.getByRole("group", { name: "Table commands" });
  await user.click(button("Insert"));
  expect(button("Insert table")).toHaveAttribute("aria-disabled", "true");
  expect(button("Insert table")).toHaveAttribute("title", expect.stringMatching(/table/i));
  await user.keyboard("{Escape}");

  const rowAbove = within(toolbar).getByRole("button", { name: "Row above" });
  const deleteRow = within(toolbar).getByRole("button", { name: "Delete row" });
  expect(rowAbove).toHaveAttribute("aria-disabled", "true");
  expect(rowAbove).toHaveAttribute("title", expect.stringMatching(/header/i));
  expect(deleteRow).toHaveAttribute("aria-disabled", "true");
  expect(deleteRow).toHaveAttribute("title", expect.stringMatching(/header/i));
  await user.click(deleteRow);
  expect(noteText(text)).toBe(initial);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();

  // Clicking Align center updates delimiter and sets aria-pressed.
  await user.click(within(toolbar).getByRole("button", { name: "Align center" }));
  expect(noteText(text)).toBe("Intro\n\n| Name | HP |\n| :---: | ---: |\n| Goblin | 7 |\n");
  expect(within(toolbar).getByRole("button", { name: "Align center" })).toHaveAttribute("aria-pressed", "true");

  // Delete column leaves 1 column, then Delete column becomes aria-disabled with reason.
  await user.click(within(toolbar).getByRole("button", { name: "Delete column" }));
  expect(noteText(text)).toBe("Intro\n\n| HP |\n| ---: |\n| 7 |\n");
  const deleteCol = within(toolbar).getByRole("button", { name: "Delete column" });
  expect(deleteCol).toHaveAttribute("aria-disabled", "true");
  expect(deleteCol).toHaveAttribute("title", expect.stringMatching(/last column/i));

  // Moving back outside hides the table toolbar.
  selectNoteText(text, 2);
  expect(screen.queryByRole("group", { name: "Table commands" })).not.toBeInTheDocument();
});

test("A narrow pane keeps the table commands behind one button that stays open between commands.", async () => {
  const user = userEvent.setup();
  const initial = "Intro\n\n| Name | HP |\n| --- | --- |\n| Goblin | 7 |\n";
  const note = vault(initial).file;
  const header = document.body.appendChild(document.createElement("header"));
  const slot = header.appendChild(document.createElement("div"));
  vi.spyOn(header, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 40));
  function HeaderEditor() {
    const [session, setSession] = useEditSession(note);
    return <NoteEditor note={note} session={session} updateSession={setSession} onClose={vi.fn()} commandsSlot={slot} />;
  }
  try {
    renderWithProviders(<HeaderEditor />, { route: "/notes", user: testUser() });
    const text = await screen.findByRole("textbox", { name: "Note text" });
    expect(screen.queryByRole("button", { name: "Table" })).not.toBeInTheDocument();

    selectNoteText(text, initial.indexOf("Goblin"));
    expect(screen.queryByRole("group", { name: "Table commands" })).not.toBeInTheDocument();
    await user.click(button("Table"));
    const commands = screen.getByRole("group", { name: "Table commands" });
    await user.click(within(commands).getByRole("button", { name: "Row below" }));
    await user.click(within(commands).getByRole("button", { name: "Align right" }));
    expect(noteText(text)).toBe("Intro\n\n| Name | HP |\n| ---: | --- |\n| Goblin | 7 |\n|  |  |\n");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Table commands" })).not.toBeInTheDocument();
    expect(text).toHaveFocus();

    await user.click(button("Table"));
    selectNoteText(text, 2);
    expect(screen.queryByRole("group", { name: "Table commands" })).not.toBeInTheDocument();
    expect(button("Insert")).toBeInTheDocument();
  } finally {
    header.remove();
  }
});

test("Insert table puts in a 2-column, 2-row table with a blank line before it and is refused in code.", async () => {
  const user = userEvent.setup();
  vault("Heading\n```\ncode\n```");
  const { text } = await openEditor(user);

  // Inside code block: aria-disabled with reason in the Insert menu.
  selectNoteText(text, 12);
  await user.click(button("Insert"));
  expect(button("Insert table")).toHaveAttribute("aria-disabled", "true");
  expect(button("Insert table")).toHaveAttribute("title", expect.stringMatching(/code/i));
  await user.keyboard("{Escape}");

  // On Heading line: inserts below with a blank line before it.
  selectNoteText(text, 3);
  await user.click(button("Insert"));
  await user.click(button("Insert table"));
  expect(noteText(text)).toBe("Heading\n\n| Column 1 | Column 2 |\n| --- | --- |\n|  |  |\n\n```\ncode\n```");
});

test("Insert menu works by keyboard, inserts a paired round around a selection as one undo step, and says why it is refused.", async () => {
  const user = userEvent.setup();
  const initial = "---\ntitle: Contest\n---\nIntro.\nThe crowd falls silent.\nAfter.\n```\ncode\n```\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNote %%aside%% end\n";
  vault(initial);
  const { text } = await openEditor(user);

  // Open Insert menu with keyboard, navigate with ArrowDown/ArrowUp/Home/End, Escape returns focus to trigger.
  const trigger = button("Insert");
  trigger.focus();
  await user.keyboard("{Enter}");
  expect(button("Insert round")).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(button("Insert picture or PDF")).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(button("From the Compendium…")).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(button("Insert table")).toHaveFocus();
  await user.keyboard("{End}");
  expect(button("Recap of a fight…")).toHaveFocus();
  await user.keyboard("{Home}");
  expect(button("Insert round")).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("group", { name: "Insert commands" })).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();

  // Refused with its reason; the item stays there and does nothing.
  selectNoteText(text, initial.indexOf("aside") + 1);
  await user.click(trigger);
  expect(button("Insert round")).toHaveAttribute("aria-disabled", "true");
  expect(button("Insert round")).toHaveAttribute("title", expect.stringMatching(/comment/i));
  await user.click(button("Insert round"));
  expect(noteText(text)).toBe(initial);
  await user.keyboard("{Escape}");

  // Selecting prose wraps it as the round's body, leaves all other bytes untouched, and undoes in one step.
  const selStart = initial.indexOf("The crowd falls silent.");
  const selEnd = selStart + "The crowd falls silent.".length;
  selectNoteText(text, selStart, selEnd);
  await user.click(trigger);
  await user.click(button("Insert round"));

  const afterInsert = noteText(text);
  expect(afterInsert).toContain("> [!pair] Round\n> > [!round] Round\n> > The crowd falls silent.\n>\n> > [!ruling] Ruling\n> > ");
  expect(afterInsert.startsWith(initial.slice(0, selStart))).toBe(true);
  expect(afterInsert.endsWith(initial.slice(selEnd))).toBe(true);

  await user.keyboard("{Control>}z{/Control}");
  expect(noteText(text)).toBe(initial);
});

test("Link completion keeps Tab and Enter first inside a table cell.", async () => {
  const user = userEvent.setup();
  const initial = "| NPC | Note |\n| --- | --- |\n|  | ok |\n";
  const { text } = await openLinkEditor(user, initial);
  selectNoteText(text, initial.indexOf("|  |") + 2);
  await user.keyboard("[[[[");
  expect(screen.getByRole("listbox")).toBeInTheDocument();
  await user.keyboard("{Tab}");
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  expect(noteText(text)).toContain("[[");
  expect(noteText(text)).toContain("| ok |");
});
