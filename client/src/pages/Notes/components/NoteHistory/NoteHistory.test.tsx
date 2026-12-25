import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, expect, test } from "vitest";
import type { NoteDTO, NoteVersionDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { noteText, setNoteText, typeNoteText } from "src/test/noteText.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { NoteView } from "../NoteView.js";
import "./compare/noteCompare.js";

interface Save { ifMatch: string | null; reason: string | null; body: string }

/** The vault's side with a history: a save keeps the text it replaces, and a stale one is refused. */
function vault(path: string, content: string, older: string[] = []) {
  const state = {
    file: { path, content, hash: "hash-0" } as NoteDTO,
    saves: [] as Save[],
    versions: [] as (NoteVersionDTO & { content: string })[],
    problem: null as string | null,
    historyProblem: null as string | null,
  };
  let writes = 0;
  const write = (next: string) => { state.file = { path, content: next, hash: `hash-${++writes}` }; };
  const keep = (text: string, reason: NoteVersionDTO["reason"], outside = false) => {
    const number = state.versions.length;
    const at = new Date(Date.UTC(2026, 11, 20, 12, number)).toISOString();
    state.versions.unshift({ id: `version-${number}`, at, reason, size: text.length, outside, content: text });
  };
  for (const text of older) keep(text, "save");
  server.use(
    http.get("/api/notes/note", () => json(state.file)),
    http.put("/api/notes/note", async ({ request }) => {
      const { searchParams } = new URL(request.url);
      const body = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await request.arrayBuffer());
      const ifMatch = request.headers.get("If-Match");
      state.saves.push({ ifMatch, reason: searchParams.get("reason"), body });
      if (ifMatch !== `"${state.file.hash}"`) return apiError(412, "The note changed");
      keep(state.file.content, searchParams.get("reason") as NoteVersionDTO["reason"]);
      write(body);
      return json({ ...state.file, historyProblem: state.historyProblem });
    }),
    http.get("/api/notes/versions", () =>
      json({ problem: state.problem, versions: state.versions.map(({ content: _content, ...version }) => version) })),
    http.get("/api/notes/versions/:id", ({ params }) => {
      const version = state.versions.find(({ id }) => id === params.id);
      return version ? json({ id: version.id, content: version.content }) : apiError(404, "This note has no such version");
    }),
  );
  /** Another program writes the file. */
  return Object.assign(state, { write, keep });
}

beforeEach(() => installLayoutApis());

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const box = (name: string | RegExp) => screen.findByRole("textbox", { name });

async function openNote(path: string) {
  const view = renderWithProviders(<NoteView path={path} notePaths={[path]} assetPaths={[]} />, { route: "/notes", user: testUser() });
  await waitFor(() => expect(screen.getByRole("button", { name: "Edit" })).toBeEnabled());
  return view;
}

async function edit(user: UserEvent, path: string) {
  await openNote(path);
  await user.click(button("Edit"));
  return screen.getByRole("textbox", { name: "Note text" });
}

const openHistory = async (user: UserEvent) => {
  await user.click(button("History"));
  return screen.findByRole("dialog", { name: "History" });
};

test("A restore saves the old text against the text shown, and the replaced text heads the history, so it can be undone the same way.", async () => {
  const user = userEvent.setup();
  const old = "\uFEFFfirst\r\nline\n";
  const state = vault("A.md", "now", [old, "second"]);
  await openNote("A.md");

  await openHistory(user);
  expect(noteText(await box("The note now"))).toBe("now");
  const versions = within(await screen.findByRole("navigation", { name: "Versions" })).getAllByRole("button");
  expect(versions).toHaveLength(2);
  await user.click(versions[1]!);
  await waitFor(async () => expect(noteText(await box(/^Until/))).toBe("first\nline\n"));
  await user.click(button("Restore this version"));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(state.saves).toEqual([{ ifMatch: '"hash-0"', reason: "restore", body: old }]);

  const dialog = await openHistory(user);
  await waitFor(() => expect(within(dialog).getByText("Restored")).toBeVisible());
  expect(within(within(dialog).getByRole("navigation")).getAllByRole("button")).toHaveLength(3);
  await waitFor(() => expect(button("Restore this version")).toBeEnabled());
  await user.click(button("Restore this version"));
  await waitFor(() => expect(state.saves).toHaveLength(2));
  expect(state.saves[1]).toEqual({ ifMatch: '"hash-1"', reason: "restore", body: "now" });
});

test("With unsaved changes a restore asks, then puts the old text into the draft as one undo step and saves nothing.", async () => {
  const user = userEvent.setup();
  const state = vault("B.md", "one\r\ntwo\r\n", ["one\r\nold\r\n"]);
  const text = await edit(user, "B.md");
  await typeNoteText(user, text, "mine");

  await openHistory(user);
  await box("Your unsaved text");
  await user.click(button("Restore this version"));
  await user.click(within(await screen.findByRole("dialog", { name: "Replace your unsaved text?" })).getByRole("button", { name: "Cancel" }));
  expect(noteText(text)).toBe("one\ntwo\nmine");

  await user.click(button("Restore this version"));
  await user.click(await screen.findByRole("button", { name: "Replace" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(noteText(text)).toBe("one\nold\n");
  expect(state.saves).toEqual([]);

  act(() => text.focus());
  await user.keyboard("{Control>}z{/Control}");
  expect(noteText(text)).toBe("one\ntwo\nmine");
  await user.keyboard("{Control>}y{/Control}");
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(state.saves).toEqual([{ ifMatch: '"hash-0"', reason: "save", body: "one\r\nold\r\n" }]));
});

test("An old text with a byte order mark is put into the draft and edited there, and the save has that edit at its place.", async () => {
  const user = userEvent.setup();
  const state = vault("E.md", "First line\nEdited", ["\uFEFFFirst line\nSecond line"]);
  const text = await edit(user, "E.md");
  await typeNoteText(user, text, " by me");

  await openHistory(user);
  await box("Your unsaved text");
  await user.click(button("Restore this version"));
  await user.click(await screen.findByRole("button", { name: "Replace" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await typeNoteText(user, text, "NEW ", noteText(text).indexOf("Second"));
  expect(noteText(text)).toBe("First line\nNEW Second line");
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(state.saves.map(({ body }) => body)).toEqual(["\uFEFFFirst line\nNEW Second line"]));
});

test("An old text that differs only in its line endings still replaces the draft's bytes.", async () => {
  const user = userEvent.setup();
  const state = vault("C.md", "one\ntwo\n", ["one\r\ntwo\r\nmine"]);
  const text = await edit(user, "C.md");
  await typeNoteText(user, text, "mine");
  await openHistory(user);
  await box("Your unsaved text");
  expect(await screen.findByText(/Only line endings/)).toBeVisible();
  await user.click(button("Restore this version"));
  await user.click(await screen.findByRole("button", { name: "Replace" }));
  await user.click(button("Save and view"));
  await waitFor(() => expect(state.saves.map(({ body }) => body)).toEqual(["one\r\ntwo\r\nmine"]));
});

test("A restore over a file that changed meanwhile writes nothing and shows the new text.", async () => {
  const user = userEvent.setup();
  const state = vault("D.md", "now", ["old"]);
  await openNote("D.md");
  await openHistory(user);
  await box("The note now");
  state.write("from Obsidian");
  await user.click(button("Restore this version"));
  expect(await screen.findByRole("alert")).toHaveTextContent("changed on disk");
  await waitFor(async () => expect(noteText(await box("The note now"))).toBe("from Obsidian"));
  expect(state.file.content).toBe("from Obsidian");
});

test("A restore whose answer is lost is not called undone, and the comparison shows what the file has now.", async () => {
  const user = userEvent.setup();
  const state = vault("L.md", "now", ["old"]);
  await openNote("L.md");
  await openHistory(user);
  await box("The note now");
  server.use(http.put("/api/notes/note", () => {
    state.write("old");
    return HttpResponse.error();
  }));
  await user.click(button("Restore this version"));
  expect(await screen.findByRole("alert")).toHaveTextContent("not known whether the text was restored");
  await waitFor(async () => expect(noteText(await box("The note now"))).toBe("old"));
});

test("A restore answered with a server error may have worked, and it is said when the file cannot be read again.", async () => {
  const user = userEvent.setup();
  const state = vault("G.md", "now", ["old"]);
  await openNote("G.md");
  await openHistory(user);
  await box("The note now");
  server.use(http.put("/api/notes/note", () => {
    state.write("old");
    return apiError(502, "Bad gateway");
  }));
  server.use(http.get("/api/notes/note", () => apiError(503, "Down")));
  await user.click(button("Restore this version"));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("not known whether the text was restored");
  expect(alert).toHaveTextContent("could not be read again");
  expect(noteText(await box("The note now"))).toBe("now");
});

test("An empty history and a missing backup folder say why.", async () => {
  const user = userEvent.setup();
  const state = vault("E.md", "now");
  await openNote("E.md");
  const dialog = await openHistory(user);
  expect(await within(dialog).findByText("No earlier versions")).toBeVisible();
  expect(dialog).toHaveTextContent("30 days");
  await user.click(button("Close"));
  state.problem = "No backup folder is configured";
  await openHistory(user);
  await waitFor(() => expect(screen.getByRole("dialog")).toHaveTextContent("No backup folder is configured"));
});

test("After a refused save one change is taken from disk and another written by hand; the result is a draft against the text that was shown.", async () => {
  const user = userEvent.setup();
  const state = vault("F.md", "\uFEFFtop\r\nmiddle\r\nend\r\n");
  const text = await edit(user, "F.md");
  act(() => setNoteText(text, "top mine\nmiddle\nend mine\n"));
  state.write("\uFEFFtop disk\r\nmiddle\r\nend disk\r\n");
  await user.click(button("Save and view"));
  await user.click(await screen.findByRole("button", { name: "Compare" }));

  expect(noteText(await box("On disk now"))).toBe("top disk\nmiddle\nend disk\n");
  const mine = await box("Your text");
  await user.click(screen.getByTitle("Take the text on disk, at the change the caret is in"));
  expect(noteText(mine)).toBe("top disk\nmiddle\nend mine\n");
  // Looking at what changed on disk loses nothing.
  await user.click(button("What changed on disk"));
  expect(noteText(await box("When you started"))).toBe("top\nmiddle\nend\n");
  await user.click(button("What changed on disk"));
  const again = await box("Your text");
  expect(noteText(again)).toBe("top disk\nmiddle\nend mine\n");
  await typeNoteText(user, again, "by hand");
  await user.click(button("Use this text"));

  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(noteText(text)).toBe("top disk\nmiddle\nend mine\nby hand");
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  expect(state.saves).toHaveLength(1);

  // The file changes once more: the save is refused again, and the comparison goes on from the result.
  const shownHash = state.file.hash;
  state.write("third");
  await user.click(button("Save and view"));
  await user.click(await screen.findByRole("button", { name: "Compare" }));
  expect(state.saves[1]).toMatchObject({ ifMatch: `"${shownHash}"` });
  expect(state.file.content).toBe("third");
  expect(noteText(await box("Your text"))).toBe("top disk\nmiddle\nend mine\nby hand");
  await user.click(button("Use this text"));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await user.click(button("Save and view"));
  await waitFor(() => expect(state.file.content).toBe("\uFEFFtop disk\r\nmiddle\r\nend mine\r\nby hand"));
});

test("Leaving a comparison changes nothing, and asks once something was changed in it.", async () => {
  const user = userEvent.setup();
  const state = vault("G.md", "start");
  const text = await edit(user, "G.md");
  await typeNoteText(user, text, " mine");
  state.write("disk");
  await user.keyboard("{Control>}s{/Control}");
  await user.click(await screen.findByRole("button", { name: "Compare" }));
  await box("Your text");
  await user.click(button("Cancel"));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(noteText(text)).toBe("start mine");
  expect(screen.getByText(/changed on disk/)).toBeVisible();

  await user.click(button("Compare"));
  await typeNoteText(user, await box("Your text"), "!");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  const question = await screen.findByRole("dialog", { name: "Leave the comparison?" });
  await user.click(within(question).getByRole("button", { name: "Leave" }));
  expect(noteText(text)).toBe("start mine");
  await user.click(button("Save and view"));
  await waitFor(() => expect(state.saves).toHaveLength(2));
  // Still against the text the draft was started from.
  expect(state.saves[1]!.ifMatch).toBe('"hash-0"');
});

test("That the replaced text could not be kept is said once per note.", async () => {
  const user = userEvent.setup();
  const state = vault("H.md", "start");
  state.historyProblem = "The replaced text was not kept in the history. The backup disk is full";
  const text = await edit(user, "H.md");
  await typeNoteText(user, text, " one");
  await user.keyboard("{Control>}s{/Control}");
  expect(await screen.findByText(/The backup disk is full/)).toBeVisible();
  await user.click(button("Dismiss"));
  await typeNoteText(user, text, " two");
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(state.saves).toHaveLength(2));
  await waitFor(() => expect(screen.getByText("Saved")).toBeVisible());
  expect(screen.queryByText(/The backup disk is full/)).not.toBeInTheDocument();
});
