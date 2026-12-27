import { foldCode } from "@codemirror/language";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { liveHowls, loadAll } from "src/test/audio.js";
import { resetFakeHowls } from "src/test/fakes/howler.js";
import { ambienceModule, playlistModule } from "src/pages/SoundManager/services/AudioService/playback.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { editorOf, noteSelection, noteText, selectNoteText, typeNoteText } from "src/test/noteText.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { rowTargets, type RenderedNote } from "../services/cueTargets.js";
import { NoteView, type NoteIntent } from "./NoteView.js";

vi.mock("howler", async () => (await import("src/test/fakes/howler.js")).howlerModule);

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
    reasons: [] as (string | null)[],
    refuse: undefined as undefined | (() => HttpResponse<never> | Response | Promise<Response>),
    /** Holds each PUT until it settles, so a save stays in flight. */
    hold: undefined as undefined | Promise<void>,
  };
  server.use(
    http.get("/api/notes/note", () => json(state.file)),
    http.put("/api/notes/note", async ({ request }) => {
      const body = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await request.arrayBuffer());
      state.reasons.push(new URL(request.url).searchParams.get("reason"));
      state.saves.push({
        path: new URL(request.url).searchParams.get("path"),
        ifMatch: request.headers.get("If-Match"),
        body,
      });
      await state.hold;
      if (state.refuse) return state.refuse();
      state.file = { path, content: body, hash: `hash-${state.saves.length + 1}` };
      return json(state.file);
    }),
    http.get("/api/audio/folders", () => json([{ id: 2, name: "Doors", type: "sfx", parentId: null }])),
    http.get("/api/audio/files", () => json([{ id: 41, name: "Door Creak", audioType: "sfx", folderId: 2 }])),
    http.get("/api/audio/collections/playlist", () => json([])),
  );
  return state;
}

beforeEach(() => installLayoutApis());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const renderView = () =>
  renderWithProviders(<NoteView path={path} notePaths={[path]} assetPaths={[]} />, {
    route: "/notes",
    user: testUser(),
  });

/** Fills the open dialog with one sound effect and saves it. */
async function saveSoundAction(user: UserEvent, label: string) {
  const dialog = within(screen.getByRole("dialog"));
  const existing = dialog.queryByRole("button", { name: /Edit effect 1/ });
  if (existing) await user.click(existing);
  else await user.click(dialog.getByRole("option", { name: "Sound effect" }));
  await user.click(await dialog.findByRole("treeitem", { name: "Doors" }));
  await user.click(await dialog.findByRole("treeitem", { name: "Door Creak" }));
  await user.clear(dialog.getByRole("textbox", { name: "Label" }));
  await user.type(dialog.getByRole("textbox", { name: "Label" }), label);
  await user.click(dialog.getByRole("button", { name: "Save" }));
}

test("The outline shows readable heading text, nests subsections, and jumps to the selected heading.", async () => {
  const user = userEvent.setup();
  vault([
    "#### Legend",
    "# <font color=\"#4f81bd\">Weapons &amp; Armor</font>",
    "##### The **Blade** ^e514b3",
    "###### History",
    "# Wondrous Items",
    "##### The **Blade**",
  ].join("\r\n"));
  renderView();

  const outline = within(await screen.findByRole("navigation", { name: "On this page" }));
  const roots = outline.getAllByRole("list")[0].querySelectorAll<HTMLLIElement>(":scope > li");
  expect(roots).toHaveLength(3);
  expect(within(roots[0]).getByRole("button", { name: "Legend" })).toBeVisible();
  const weapons = within(roots[1]);
  expect(weapons.getByRole("button", { name: "Weapons & Armor" })).toBeVisible();
  const weaponEntry = weapons.getByRole("button", { name: "The Blade" });
  expect(within(weaponEntry.closest("li")!).getByRole("button", { name: "History" })).toBeVisible();
  const wonders = within(roots[2]);
  expect(wonders.getByRole("button", { name: "Wondrous Items" })).toBeVisible();
  const wondrousEntry = within(wonders.getByRole("list")).getByRole("button", { name: "The Blade" });

  const [weaponHeading, wondrousHeading] = screen.getAllByRole("heading", { level: 5, name: "The Blade" });
  const weaponScroll = vi.spyOn(weaponHeading, "scrollIntoView");
  const wondrousScroll = vi.spyOn(wondrousHeading, "scrollIntoView");
  try {
    await user.click(wondrousEntry);
    expect(wondrousScroll).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    expect(weaponScroll).not.toHaveBeenCalled();
  } finally {
    weaponScroll.mockRestore();
    wondrousScroll.mockRestore();
  }
});

test.each([
  { kind: "empty", prefix: "", body: "", separator: "\n" },
  { kind: "BOM only before prose", prefix: "\uFEFF", body: "%%hidden%%\nA room.", separator: "\n" },
  { kind: "frontmatter and mixed endings", prefix: "\uFEFF---\r\ntitle: Inn\n---\r\n", body: "===\n%%hidden%%\r\nA room.", separator: "\r\n\r\n" },
])("Add action saves one block at the start of the body ($kind).", async ({ prefix, body, separator }) => {
  const user = userEvent.setup();
  const state = vault(prefix + body);
  renderView();

  const add = await screen.findByRole("button", { name: "Add action" });
  await waitFor(() => expect(add).toBeEnabled());
  await user.click(add);
  await saveSoundAction(user, "Creak");

  expect(await screen.findByRole("button", { name: "Creak" })).toBeVisible();
  expect(state.saves).toEqual([{
    path, ifMatch: '"hash-1"', body: prefix + "%%ttrpg Creak :: sfx:41%%" + separator + body,
  }]);
});

test("While a top action is saving, neither placement nor the editor can start another write.", async () => {
  const user = userEvent.setup();
  const state = vault("## Inn\n");
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  state.refuse = async () => {
    await pending;
    return apiError(412, "Note changed");
  };
  renderView();
  const section = await screen.findByRole("button", { name: "Add action under Inn" });
  const add = screen.getByRole("button", { name: "Add action" });
  await user.click(add);
  try {
    await saveSoundAction(user, "Creak");
    await waitFor(() => expect(state.saves).toHaveLength(1));
    expect(add).toBeDisabled();
    expect(section).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
  } finally {
    release();
  }
  await screen.findByRole("alert");
  expect(add).toBeEnabled();
});

test("Adding an action under a heading saves the note with the marker after that heading.", async () => {
  const user = userEvent.setup();
  // The quoted and the underlined heading are rendered too, and must not shift the later ones.
  const content = "> # Quoted\r\n\r\nUnder\r\n=====\r\n\r\n## The **Inn**\r\nA room.\r\n## Cellar\r\nDark.\r\n";
  const state = vault(content);
  renderView();

  expect(await screen.findByRole("button", { name: "Add action under The Inn" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Add action" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Add action under Quoted" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Add action under The Inn" }));
  await saveSoundAction(user, "Creak");

  expect(await screen.findByRole("button", { name: "Creak" })).toBeVisible();
  expect(state.reasons).toEqual(["cue"]);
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
  await user.click(screen.getByRole("button", { name: "Add another effect" }));
  await user.click(screen.getByRole("option", { name: "Sound effect" }));
  await user.click(await screen.findByRole("treeitem", { name: "Doors" }));
  await user.click(await screen.findByRole("treeitem", { name: "Door Creak" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  const relinked = edited.replace("%%ttrpg] :: sfx:7%%", "%%ttrpg] :: sfx:7; sfx:41%%");
  await waitFor(() => expect(state.saves).toHaveLength(2));

  const deleteBroken = await screen.findByRole("button", { name: /^Delete action \(invalid: .*'three'/ });
  await waitFor(() => expect(deleteBroken).toBeEnabled());
  await user.click(deleteBroken);
  await user.click(within(await screen.findByRole("dialog", { name: "Delete action?" })).getByRole("button", { name: "Delete" }));
  const withoutBroken = relinked.replace("%%ttrpg Broken :: playlist:three%%\n", "");
  await waitFor(() => expect(screen.queryByText(/'three'/)).not.toBeInTheDocument());

  const deleteCreak = screen.getByRole("button", { name: "Delete action Creak" });
  await waitFor(() => expect(deleteCreak).toBeEnabled());
  await user.click(deleteCreak);
  await user.click(within(await screen.findByRole("dialog", { name: "Delete action?" })).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Creak" })).not.toBeInTheDocument());

  expect(state.saves.map(({ ifMatch, body }) => ({ ifMatch, body }))).toEqual([
    { ifMatch: '"hash-1"', body: edited },
    { ifMatch: '"hash-2"', body: relinked },
    { ifMatch: '"hash-3"', body: withoutBroken },
    { ifMatch: '"hash-4"', body: withoutBroken.replace("%%ttrpg Creak :: sfx:41%%\n", "") },
  ]);
});

test("A compound cue can change its playlist start, reopen with the edited track and play the saved effects.", async () => {
  const user = userEvent.setup();
  const content = "Start %%ttrpg Arrival :: playlist:3@0; ambience:5@7%% here.";
  const state = vault(content);
  server.use(
    http.get("/api/audio/collections/playlist", () => json([{ id: 3, name: "Tavern" }])),
    http.get("/api/audio/collections/ambience", () => json([{ id: 5, name: "Storm" }])),
    http.get("/api/audio/collections/playlist/3", () => json({
      id: 3, name: "Tavern", items: [
        { id: 1, name: "Opening", position: 0, path: "audio/test/opening.mp3", audioType: "music" },
        { id: 2, name: "Last Call", position: 1, path: "audio/test/last-call.mp3", audioType: "music" },
      ],
    })),
    http.get("/api/audio/collections/ambience/5", () => json({
      id: 5, name: "Storm", items: [{ id: 7, name: "Rain", path: "audio/test/rain.mp3", audioType: "ambience" }],
    })),
  );
  renderView();
  const edit = () => screen.findByRole("button", { name: "Edit action Arrival" });
  try {
    await user.click(await edit());
    await user.click(await screen.findByRole("button", { name: /Edit effect 1.*Tavern/ }));
    await user.click(await screen.findByRole("option", { name: /Last Call.*Track 2/ }));
    expect(await screen.findByText("Rain")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(state.file.content).toBe(content.replace("playlist:3@0", "playlist:3@1")));

    await waitFor(async () => expect(await edit()).toBeEnabled());
    await user.click(await edit());
    expect(await screen.findByText("Track 2 · Last Call")).toBeVisible();
    expect(screen.getByText("Rain")).toBeVisible();
    expect(liveHowls()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: "Arrival" }));
    await waitFor(() => {
      loadAll();
      expect(liveHowls().filter(sound => sound.playing()).map(sound => sound.src[0]).sort())
        .toEqual(["/audio/test/last-call.mp3", "/audio/test/rain.mp3"]);
    });
  } finally {
    playlistModule.stopPlaylist();
    ambienceModule.reset();
    resetFakeHowls();
  }
});

test.each([
  ["Add action", "%%ttrpg Creak :: sfx:41%%\n## Inn\nOld text.\n"],
  ["Add action under Inn", "## Inn\n%%ttrpg Creak :: sfx:41%%\nOld text.\n"],
])("A 412 after %s retains the marker and Reload shows the file's current text without retrying.", async (name, body) => {
  const user = userEvent.setup();
  const state = vault("## Inn\nOld text.\n");
  renderView();
  await screen.findByText("Old text.");
  await user.click(screen.getByRole("button", { name }));
  state.file = { path, content: "## Inn\nWritten in Obsidian.\n", hash: "hash-obsidian" };
  state.refuse = () => apiError(412, "The note changed");

  await saveSoundAction(user, "Creak");

  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Note changed on disk");
  expect(alert).toHaveTextContent("%%ttrpg Creak :: sfx:41%%");
  expect(screen.getByText("Old text.")).toBeVisible();
  expect(state.saves).toEqual([{ path, ifMatch: '"hash-1"', body }]);

  await user.click(within(alert).getByRole("button", { name: "Reload" }));

  expect(await screen.findByText("Written in Obsidian.")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  // The refused edit is not sent again over the other writer's text.
  expect(state.saves).toHaveLength(1);
});

// Review 11-R1: after a refetch the cache holds a consistent text and hash, so the server's If-Match
// would accept the save; only the dialog's own hash stops old offsets landing in new text.
test.each(["Add action", "Add action under Inn"])("%s opened on an older version saves nothing and says the note changed.", async name => {
  const user = userEvent.setup();
  const state = vault("## Inn\nA room.\n");
  const { queryClient } = renderView();
  await screen.findByText("A room.");
  await user.click(screen.getByRole("button", { name }));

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
  const state = vault("%%ttrpg Bell :: sfx:41%%\n");
  renderView();
  const remove = await screen.findByRole("button", { name: "Delete action Bell" });

  await user.click(remove);
  const question = await screen.findByRole("dialog", { name: "Delete action?" });
  expect(question).toHaveTextContent("Bell");
  await user.click(within(question).getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "Bell" })).toBeVisible();
  expect(state.saves).toEqual([]);

  await user.click(remove);
  await user.click(within(await screen.findByRole("dialog", { name: "Delete action?" })).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(state.saves).toHaveLength(1));
  expect(state.saves[0].body).toBe("");
});

const revealSource = [
  "---",                          // 1  frontmatter is not rendered
  "title: Session",               // 2
  "---",                          // 3
  "Before any heading.",          // 4
  "",                             // 5
  "## Notes",                     // 6
  "",                             // 7
  "First notes.",                 // 8
  "",                             // 9
  "> [!tip] Referee aside",       // 10
  "> Keep it moving.",            // 11
  "",                             // 12
  "## Notes",                     // 13 a second heading with the same text
  "",                             // 14
  "- one",                        // 15
  "- two with the phrase",        // 16
  "",                             // 17
  "%% a hidden comment %%",       // 18
  "",                             // 19
  "Last line.",                   // 20
  "",                             // 21
  "| Round | Foe |",              // 22
  "| --- | --- |",                // 23
  "| two | Ogre |",               // 24
].join("\n");

/** Renders the note and returns a way to send it reveal requests and see what each one scrolled to. */
async function renderReveals(content: string) {
  vault(content);
  const revealed: Element[] = [];
  const done: number[] = [];
  const spy = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    revealed.push(this);
  });
  // Stable lists, as the page passes them, so a new request does not re-render the note itself.
  const notePaths = [path];
  const assetPaths: string[] = [];
  const onIntentDone = (token: number) => done.push(token);
  const view = (intent: NoteIntent | null) => (
    <NoteView path={path} notePaths={notePaths} assetPaths={assetPaths} intent={intent} onIntentDone={onIntentDone} />
  );
  const rendered = renderWithProviders(view(null), { route: "/notes", user: testUser() });
  await screen.findByText(content.includes("Last line.") ? "Last line." : "Only prose.");
  const reveal = async (intent: NoteIntent) => {
    const before = revealed.length;
    rendered.rerender(view(intent));
    await waitFor(() => expect(done).toContain(intent.token));
    return revealed.slice(before);
  };
  return { reveal, rerender: (intent: NoteIntent | null) => rendered.rerender(view(intent)), revealed, restore: () => spy.mockRestore() };
}

test("A revealed line scrolls to the rendered block that holds it, including a repeated heading and lines before any heading.", async () => {
  const { reveal, restore } = await renderReveals(revealSource);
  try {
    const [first, second] = screen.getAllByRole("heading", { level: 2, name: "Notes" });
    expect((await reveal({ token: 1, path, kind: "reveal", line: 13 }))[0]).toBe(second);
    expect((await reveal({ token: 2, path, kind: "reveal", line: 6 }))[0]).toBe(first);
    expect((await reveal({ token: 3, path, kind: "reveal", line: 4 }))[0]).toHaveTextContent("Before any heading.");
    expect((await reveal({ token: 4, path, kind: "reveal", line: 16 }))[0]).toHaveTextContent(/^two with the phrase$/);
    expect((await reveal({ token: 5, path, kind: "reveal", line: 11 }))[0]).toHaveTextContent("Keep it moving.");
    expect((await reveal({ token: 7, path, kind: "reveal", line: 24 }))[0]).toBe(screen.getByRole("row", { name: "two Ogre" }));
    // The callout's title line reveals the whole callout.
    expect((await reveal({ token: 6, path, kind: "reveal", line: 10 }))[0]).toBe(screen.getByRole("complementary"));
  } finally {
    restore();
  }
});

test("A line inside hidden frontmatter or a comment reveals the next visible block.", async () => {
  const { reveal, restore } = await renderReveals(revealSource);
  try {
    expect((await reveal({ token: 1, path, kind: "reveal", line: 2 }))[0]).toHaveTextContent("Before any heading.");
    expect((await reveal({ token: 2, path, kind: "reveal", line: 18 }))[0]).toHaveTextContent("Last line.");
  } finally {
    restore();
  }
});

test("A search hit after the last rendered block reveals that block.", async () => {
  const { reveal } = await renderReveals("Only prose.\n\n%% hidden %%");
  expect((await reveal({ token: 1, path, kind: "reveal", line: 3 }))[0]).toBe(screen.getByText("Only prose."));
});

test("Each request reveals once: the same line asked again scrolls again, an unrelated render does not.", async () => {
  const { reveal, rerender, revealed, restore } = await renderReveals("Only prose.\n\nSecond paragraph.");
  try {
    const request: NoteIntent = { token: 1, path, kind: "reveal", line: 3 };
    expect((await reveal(request))[0]).toHaveTextContent("Second paragraph.");
    rerender({ ...request });
    rerender(null);
    expect(revealed).toHaveLength(1);
    expect((await reveal({ ...request, token: 2 }))[0]).toHaveTextContent("Second paragraph.");
    // A request for another note is not this view's.
    rerender({ token: 3, path: "Other.md", kind: "reveal", line: 1 });
    expect(revealed).toHaveLength(2);
  } finally {
    restore();
  }
});

test.each([
  ["the file is unchanged", "hash-1", 200, null],
  ["another writer changed the file", "hash-2", 200, "changed"],
  ["the file is gone", "hash-1", 404, "missing"],
] as const)("A restored draft opens in the editor with its own text and base, and is checked against the vault before any write: %s.", async (_case, diskHash, status, warning) => {
  const user = userEvent.setup();
  const state = vault("Disk text.");
  state.file = { ...state.file, hash: diskHash };
  if (status === 404) server.use(http.get("/api/notes/note", () => apiError(404, "Note not found")));
  const record = {
    version: 1 as const,
    accountId: "1",
    vaultId: "fixture-vault",
    draftId: "draft-7",
    path,
    saved: "Saved text.",
    baseHash: "hash-1",
    draft: "\uFEFFRecovered\r\ntext.",
    revision: 7,
    updatedAt: 0,
  };
  const intent: NoteIntent = { token: 1, path, kind: "restore", record };
  const done = vi.fn();
  const { queryClient } = renderWithProviders(<NoteView path={path} notePaths={[path]} assetPaths={[]} intent={intent} onIntentDone={done} />, {
    route: "/notes",
    user: testUser(),
  });

  const text = await screen.findByRole("textbox", { name: "Note text" });
  expect(noteText(text)).toBe("Recovered\ntext.");
  expect(done).toHaveBeenCalledWith(1);
  // The check has finished once the note's read has settled.
  await waitFor(() => expect(queryClient.getQueryState(NOTE_KEYS.note(path))).toMatchObject({
    fetchStatus: "idle",
    status: status === 404 ? "error" : "success",
  }));
  await act(() => new Promise(resolve => setTimeout(resolve, 0)));
  const shown = screen.queryByText(/changed on disk after this draft was started/)
    ? "changed"
    : screen.queryByText(/no longer in the vault/) ? "missing" : null;
  expect(shown).toBe(warning);
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Reload" }) !== null).toBe(diskHash !== "hash-1");
  expect(state.saves).toEqual([]);

  if (status === 404) return;
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(state.saves).toHaveLength(1));
  // The draft's own base goes with the save, never the hash just read.
  expect(state.saves[0]).toMatchObject({ ifMatch: '"hash-1"', body: record.draft });
});

// ===== Passage continuity between the rendered note and the editor =====

/** Line 1 "# Prep", Round one at 3–17, "## Round two" at 19, its text at 21–35, "## Round three" at 37. */
const longNote = [
  "# Prep",
  "",
  ...Array.from({ length: 8 }, (_, index) => [`Round one, part ${index + 1}.`, ""]).flat(),
  "## Round two",
  "",
  ...Array.from({ length: 8 }, (_, index) => [`Round two, part ${index + 1}.`, ""]).flat(),
  "## Round three",
  "",
  "Last words.",
].join("\n");

const VIEW_TOP = 100;
const VIEW_HEIGHT = 400;
const ROW = 20;

type Place = (line: number, scrollTop: number) => { top: number; left: number };

/** One column: every source line is one row, scrolled by the reader body. */
const oneColumn: Place = (line, scrollTop) => ({ top: VIEW_TOP + line * ROW - scrollTop, left: 0 });

/**
 * jsdom has no layout. The reader body is a 400px view at y=100; each rendered block sits where
 * `place` puts its first line. The text editor has no layout here: its scrolling needs a browser.
 */
function fakeNoteLayout(place: Place = oneColumn) {
  const scrolled = new WeakMap<Element, number>();
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
    return scrolled.get(this) ?? 0;
  });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, value: number) {
    scrolled.set(this, Math.max(0, value));
  });
  const body = () => document.querySelector<HTMLElement>("[data-editing]");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-editing")) return new DOMRect(0, VIEW_TOP, 800, VIEW_HEIGHT);
    if (this.dataset.sourceLine === undefined) return new DOMRect();
    const line = Number(this.dataset.sourceLine);
    const end = Number(this.dataset.sourceEndLine ?? line);
    const { top, left } = place(line, body()?.scrollTop ?? 0);
    return new DOMRect(left, top, 300, ROW * (end - line + 1));
  });
  return { body: () => body() as HTMLElement };
}

async function renderLongNote(props: { twoColumns?: boolean } = {}) {
  const state = vault(longNote);
  const view = (visible: boolean, activePane = true) => (
    <NoteView path={path} notePaths={[path]} assetPaths={[]} isVisible={visible} isActivePane={activePane} onToggleColumns={() => undefined} {...props} />
  );
  const rendered = renderWithProviders(view(true), { route: "/notes", user: testUser() });
  await screen.findByRole("heading", { name: "Round two" });
  return {
    vault: state,
    setVisible: (visible: boolean) => rendered.rerender(view(visible)),
    setActivePane: (active: boolean) => rendered.rerender(view(true, active)),
  };
}

/** Presses Edit from the keyboard, which leaves the page's text selection alone. */
async function editFromKeyboard(user: UserEvent) {
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  edit.focus();
  await user.keyboard("{Enter}");
  return screen.getByRole("textbox", { name: "Note text" });
}

const lineOffset = (text: HTMLElement, line: string) => noteText(text).indexOf(line);

test("Edit opens the source at the passage in view: its first line gets the caret.", async () => {
  const user = userEvent.setup();
  const layout = fakeNoteLayout();
  await renderLongNote();
  // Round one's last part has scrolled out; Round two's heading is 10px below the top of the view.
  layout.body().scrollTop = 19 * ROW - 10;

  const text = await editFromKeyboard(user);

  expect(text).toHaveFocus();
  expect(noteSelection(text)[0]).toBe(lineOffset(text, "## Round two"));
  expect(noteSelection(text)[1]).toBe(noteSelection(text)[0]);
});

test("Edit starts partway through a paragraph when its first two lines have scrolled away.", async () => {
  const layout = fakeNoteLayout();
  vault("# Log\n\nFirst line\nSecond line\nThird line\nFourth line");
  renderView();
  await screen.findByRole("heading", { name: "Log" });
  layout.body().scrollTop = 5 * ROW;

  const text = await editFromKeyboard(userEvent.setup());
  expect(noteSelection(text)[0]).toBe(lineOffset(text, "Third line"));
});

test("Choosing a nested heading in the editor outline opens its folded parent at that heading.", async () => {
  const user = userEvent.setup();
  vault("# Harbor\nArrival\n## Docks\nShips\n# Road");
  renderView();
  await screen.findByRole("heading", { name: "Harbor" });
  const text = await editFromKeyboard(user);
  selectNoteText(text, 0);
  act(() => { expect(foldCode(editorOf(text))).toBe(true); });
  expect(text).not.toHaveTextContent("Docks");

  const outline = within(screen.getByRole("navigation", { name: "On this page" }));
  await user.click(outline.getByRole("button", { name: "Docks" }));
  expect(text).toHaveTextContent("Docks");
  expect(noteSelection(text)[0]).toBe(lineOffset(text, "## Docks"));
});

test("Closing the editor from a header command returns focus to the note heading.", async () => {
  const user = userEvent.setup();
  fakeNoteLayout();
  await renderLongNote();
  await editFromKeyboard(user);

  const back = screen.getByRole("button", { name: "Back to note" });
  back.focus();
  await user.keyboard("{Enter}");

  expect(screen.getByRole("heading", { level: 2, name: "Session" })).toHaveFocus();
});

test.each(["pointer", "keyboard"] as const)("Save and view by %s returns focus to the note heading once the save has finished.", async method => {
  const user = userEvent.setup();
  fakeNoteLayout();
  const { vault: state } = await renderLongNote();
  const text = await editFromKeyboard(user);
  await typeNoteText(user, text, " more");
  let release = () => undefined as void;
  state.hold = new Promise<void>(resolve => { release = resolve; });

  const saveAndView = screen.getByRole("button", { name: "Save and view" });
  if (method === "pointer") await user.click(saveAndView);
  else {
    saveAndView.focus();
    await user.keyboard("{Enter}");
  }
  // The button is disabled while the save runs. Browsers drop focus from a control that becomes disabled; jsdom does not.
  await waitFor(() => expect(screen.getByRole("button", { name: "Save and view" })).toBeDisabled());
  (document.activeElement as HTMLElement).blur();
  expect(document.body).toHaveFocus();
  release();

  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull());
  expect(screen.getByRole("heading", { level: 2, name: "Session" })).toHaveFocus();
});

test("Save and view leaves focus alone when the GM moved it elsewhere during the save.", async () => {
  const user = userEvent.setup();
  fakeNoteLayout();
  const { vault: state } = await renderLongNote();
  const text = await editFromKeyboard(user);
  await typeNoteText(user, text, " more");
  let release = () => undefined as void;
  state.hold = new Promise<void>(resolve => { release = resolve; });
  const other = document.createElement("button");
  document.body.append(other);

  await user.click(screen.getByRole("button", { name: "Save and view" }));
  (document.activeElement as HTMLElement).blur();
  other.focus();
  release();

  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull());
  expect(other).toHaveFocus();
  other.remove();
});

test("Save and view does not focus the heading when another pane became active during the save.", async () => {
  const user = userEvent.setup();
  fakeNoteLayout();
  const { vault: state, setActivePane } = await renderLongNote();
  const text = await editFromKeyboard(user);
  await typeNoteText(user, text, " more");
  let release = () => undefined as void;
  state.hold = new Promise<void>(resolve => { release = resolve; });

  await user.click(screen.getByRole("button", { name: "Save and view" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Save and view" })).toBeDisabled());
  (document.activeElement as HTMLElement).blur();
  // The GM pressed a non-focusable part of the other pane: focus stays on the body, this pane is visible but inactive.
  setActivePane(false);
  release();

  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Note text" })).toBeNull());
  expect(screen.getByRole("heading", { level: 2, name: "Session" })).not.toHaveFocus();
  expect(document.body).toHaveFocus();
});

test("Closing a restored missing note does not carry its editor passage onto the next note.", async () => {
  const user = userEvent.setup();
  const layout = fakeNoteLayout();
  const nextPath = "Other.md";
  server.use(http.get("/api/notes/note", ({ request }) => {
    const requested = new URL(request.url).searchParams.get("path");
    return requested === path
      ? apiError(404, "Note not found")
      : json({ path: nextPath, content: longNote, hash: "other-hash" });
  }));
  const record = {
    version: 1 as const,
    accountId: "1",
    vaultId: "fixture-vault",
    draftId: "draft-missing",
    path,
    saved: longNote,
    baseHash: "missing-hash",
    draft: longNote,
    revision: 1,
    updatedAt: 0,
  };
  const intent: NoteIntent = { token: 1, path, kind: "restore", record };
  const view = (notePath: string) => (
    <NoteView
      path={notePath}
      notePaths={[path, nextPath]}
      assetPaths={[]}
      intent={notePath === path ? intent : null}
    />
  );
  const rendered = renderWithProviders(view(path), { route: "/notes", user: testUser() });
  const text = await screen.findByRole("textbox", { name: "Note text" });
  selectNoteText(text, noteText(text).length);

  await user.click(screen.getByRole("button", { name: "Back to note" }));
  rendered.rerender(view(nextPath));
  await screen.findByRole("heading", { name: "Round two" });

  expect(layout.body().scrollTop).toBe(0);
});

test("Text the GM selected in the rendered note picks the passage, as long as it is in view.", async () => {
  const user = userEvent.setup();
  const layout = fakeNoteLayout();
  await renderLongNote();
  layout.body().scrollTop = 19 * ROW;
  // jsdom moves the selection to a focused button, as browsers do not: select once Edit has focus.
  const selectThenEdit = async (paragraph: string) => {
    const edit = await screen.findByRole("button", { name: "Edit" });
    await waitFor(() => expect(edit).toBeEnabled());
    edit.focus();
    document.getSelection()?.collapse(screen.getByText(paragraph).firstChild, 3);
    await user.keyboard("{Enter}");
    return screen.getByRole("textbox", { name: "Note text" });
  };

  let text = await selectThenEdit("Round two, part 4.");
  expect(noteSelection(text)[0]).toBe(lineOffset(text, "Round two, part 4."));
  await user.click(screen.getByRole("button", { name: "Back to note" }));

  // Scrolled away from the selection, the first block in view counts again.
  layout.body().scrollTop = 37 * ROW;
  text = await selectThenEdit("Round one, part 1.");
  expect(noteSelection(text)[0]).toBe(lineOffset(text, "## Round three"));
});

test.each([
  ["side by side, the first heading in view", true, "## Round two"],
  ["in one column, the first block in view", false, "Round one, part 4."],
])("Coming from columns %s starts the editor.", async (_case, twoColumns, line) => {
  const user = userEvent.setup();
  // The left column shows the end of Round one (from line 9); the right column starts at Round two.
  fakeNoteLayout(source => source < 19
    ? { top: VIEW_TOP + (source - 9) * ROW, left: 0 }
    : { top: VIEW_TOP + (source - 19) * ROW, left: 420 });
  await renderLongNote({ twoColumns });

  const text = await editFromKeyboard(user);
  expect(noteSelection(text)[0]).toBe(lineOffset(text, line));
});

test("An open edit keeps its own caret and selection when its pane is hidden and shown again.", async () => {
  const user = userEvent.setup();
  const layout = fakeNoteLayout();
  const { setVisible } = await renderLongNote();
  layout.body().scrollTop = 19 * ROW;
  const text = await editFromKeyboard(user);
  // Straight after Edit, before any scroll event: the passage it opened at is what comes back.
  setVisible(false);
  setVisible(true);
  expect(noteSelection(text)[0]).toBe(lineOffset(text, "## Round two"));

  selectNoteText(text, 5, 9);

  setVisible(false);
  setVisible(true);

  const shown = screen.getByRole("textbox", { name: "Note text" });
  expect(noteSelection(shown)).toEqual([5, 9]);
});

test("While editing, the outline lists the draft's own headings and moves the caret to the one picked.", async () => {
  const user = userEvent.setup();
  fakeNoteLayout();
  await renderLongNote();
  const text = await editFromKeyboard(user);
  const outline = () => within(screen.getByRole("navigation", { name: "On this page" }));

  await typeNoteText(user, text, "\n## Round four");
  expect(await outline().findByRole("button", { name: "Round four" })).toBeVisible();

  await user.click(outline().getByRole("button", { name: "Round three" }));
  expect(text).toHaveFocus();
  expect(noteSelection(text)[0]).toBe(lineOffset(text, "## Round three"));
});

test("An embed's headings and cues are not part of the note around it: not its outline, nor a place for a cue.", async () => {
  const content = ["## Before", "![[Tavern]]", "## After"].join("\n\n");
  server.use(http.get("/api/notes/note", ({ request }) => {
    const asked = new URL(request.url).searchParams.get("path");
    return json(asked === path
      ? { path, content, hash: "hash-1" }
      : { path: asked, content: "## Rumours\n%%ttrpg Song :: playlist:3%%\n", hash: "hash-2" });
  }));
  renderWithProviders(<NoteView path={path} notePaths={[path, "Tavern.md"]} assetPaths={[]} />, {
    route: "/notes",
    user: testUser(),
  });
  const outline = within(await screen.findByRole("navigation", { name: "On this page" }));
  await screen.findByRole("heading", { name: "Rumours" });

  expect(outline.getAllByRole("button").map(button => button.textContent)).toEqual(["Before", "After"]);
  const sheet = screen.getByRole("heading", { name: "Before" }).closest<HTMLElement>("[data-source-line]")!.parentElement!.parentElement!;
  const rendered: RenderedNote = { container: sheet, content, markdown: content, sourceOffsets: [] };
  // Before and after each of the three blocks of the note, and nothing inside the embed.
  expect(rowTargets(rendered).map(target => target.placement)).toHaveLength(4);
});

test("The outline closes by itself without room for it, can be opened all the same, and comes back with the room.", async () => {
  const observers = new Set<() => void>();
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly callback: () => void) { observers.add(callback); }
    observe() {}
    unobserve() {}
    disconnect() { observers.delete(this.callback); }
  });
  let width = 1000;
  const offsetWidth = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(() => width);
  const resize = (next: number) => act(() => {
    width = next;
    observers.forEach(measure => measure());
  });
  try {
    vault("# One\n\n## Two\n");
    const user = userEvent.setup();
    renderView();
    const outline = () => screen.queryByRole("navigation", { name: "On this page" });
    await waitFor(() => expect(outline()).toBeInTheDocument());
    resize(923);
    expect(outline()).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show note outline" }));
    expect(outline()).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Hide note outline" }));
    expect(outline()).not.toBeInTheDocument();
    resize(924);
    expect(outline()).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Hide note outline" }));
    resize(800);
    resize(1000);
    expect(outline()).not.toBeInTheDocument();
  } finally {
    offsetWidth.mockRestore();
    vi.unstubAllGlobals();
  }
});
