import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NoteChangesDTO, NoteTreeDTO, NoteVersionDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { composeNoteText, noteSelection, noteText, selectNoteText, setNoteText } from "src/test/noteText.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { go, RouterProbe } from "src/test/routerProbe.js";
import { draftRecoveryStore } from "../services/draftRecovery.js";
import { Notes } from "./Notes.js";

const first = "First.md";
const second = "Second.md";
const scope = { accountId: String(testUser().id), vaultId: "fixture-vault" };
const FAR_FUTURE = 10_000;

interface Save { path: string; content: string; base: string; reason: string | null }
type Answer = Response | Promise<Response> | undefined;

/** Files with a hash per version, and what `/changes` tells next. */
function vault(older = "Earlier.") {
  let version = 1;
  const previous: NoteVersionDTO = {
    id: "version-0", at: "2026-12-20T12:00:00Z", reason: "save", size: older.length, outside: false,
  };
  const files = new Map([[first, "One."], [second, "Two."]].map(([path, content]) => [path!, { content: content!, hash: "hash-1" }]));
  const state = {
    files,
    saves: [] as Save[],
    reads: [] as string[],
    checks: 0,
    /** The notes each check asked about. */
    asked: [] as string[][],
    changes: null as Partial<NoteChangesDTO> | null,
    /** Runs in place of the save when it answers. */
    onSave: undefined as undefined | ((save: Save, write: () => Response) => Answer),
    write(path: string, content: string) {
      version += 1;
      files.set(path, { content, hash: `hash-${version}` });
    },
    /** A change from outside, told by the next check. */
    edit(path: string, content: string) {
      state.write(path, content);
      state.changes = { changed: [path] };
    },
  };
  server.use(
    http.get("/api/notes/versions", () => json({ problem: null, versions: [previous] })),
    http.get("/api/notes/versions/:id", ({ params }) => params.id === previous.id
      ? json({ id: previous.id, content: older })
      : apiError(404, "This note has no such version")),
    http.get("/api/notes/tree", () => json({
      configured: true, vaultId: "fixture-vault", notes: [...files.keys()].map(path => ({ path })), assets: [], truncated: false,
    } satisfies NoteTreeDTO)),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      state.reads.push(path);
      const file = files.get(path);
      return file ? json({ path, ...file }) : apiError(404, "Note not found");
    }),
    http.put("/api/notes/note", async ({ request }) => {
      const url = new URL(request.url);
      const save: Save = {
        path: url.searchParams.get("path")!,
        content: await request.text(),
        base: request.headers.get("If-Match")!.replaceAll('"', ""),
        reason: url.searchParams.get("reason"),
      };
      state.saves.push(save);
      const write = () => {
        if (files.get(save.path)?.hash !== save.base) return apiError(412, "The note changed");
        state.write(save.path, save.content);
        return json({ path: save.path, ...files.get(save.path)! });
      };
      return (await state.onSave?.(save, write)) ?? write();
    }),
    http.post("/api/notes/changes", async ({ request }) => {
      state.checks += 1;
      state.asked.push((await request.json() as { open: string[] }).open);
      const answer = state.changes;
      state.changes = null;
      return json({ vaultId: "fixture-vault", cursor: "c", changed: [], added: [], removed: [], rescan: false, ...answer } satisfies NoteChangesDTO);
    }),
  );
  return state;
}

const field = () => screen.getByRole("textbox", { name: "Note text", hidden: true });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
/** Lets the clock run, and what it started answer. */
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const press = (name: string | RegExp) => act(async () => { fireEvent.click(button(name)); });
const saveByHand = () => act(async () => { fireEvent.keyDown(field(), { key: "s", ctrlKey: true }); });
const isSaved = () => waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument());
const storedDrafts = () => {
  const read = draftRecoveryStore.list(scope);
  return read.ok ? read.value.map(({ draft }) => draft) : null;
};
const later = <T,>() => Promise.withResolvers<T>();

async function openNotes(path = first) {
  const view = renderWithProviders(<><Notes /><RouterProbe /></>, {
    route: "/notes?" + new URLSearchParams({ note: path }).toString(),
    user: testUser({ isGm: true }),
  });
  await waitFor(() => expect(button("Edit")).toBeEnabled());
  return view;
}
async function openEditor(path = first) {
  const view = await openNotes(path);
  await press("Edit");
  return view;
}
const followLink = (path: string) => act(async () => {
  fireEvent.click(within(screen.getByRole("region", { name: "Vault notes" })).getByRole("button", { name: path.replace(".md", "") }));
});
/** The next save is written, unless `write` is off, and its answer is lost. */
const loseAnswer = (state: ReturnType<typeof vault>, isWritten = true) => {
  state.onSave = (_save, write) => {
    state.onSave = undefined;
    if (isWritten) write();
    return apiError(502, "Bad gateway");
  };
};
/** The next save waits for the returned function. */
const slowSave = (state: ReturnType<typeof vault>) => {
  const answer = later<void>();
  state.onSave = async (_save, write) => {
    state.onSave = undefined;
    await answer.promise;
    return write();
  };
  return () => act(async () => answer.resolve());
};
const isPaused = () => waitFor(() => expect(screen.getByText("Autosave paused")).toBeInTheDocument());
const openInNewTab = async (path: string) => {
  const row = within(screen.getByRole("region", { name: "Vault notes" })).getByRole("button", { name: path.replace(".md", "") });
  await act(async () => { fireEvent.click(row, { ctrlKey: true }); });
};

beforeEach(() => {
  installLayoutApis();
  // Requests are answered in the clock of the test runner.
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Autosave", () => {
  test("Two edits within two seconds make one save with both, which moves neither caret nor focus and leaves no recovery copy", async () => {
    const state = vault();
    await openEditor();
    setNoteText(field(), "One. More");
    await pass(1500);
    setNoteText(field(), "One. More text.");
    selectNoteText(field(), 4, 8);
    await pass(1500);
    expect(state.saves).toEqual([]);
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    await pass(600);
    await isSaved();
    expect(state.saves).toEqual([{ path: first, content: "One. More text.", base: "hash-1", reason: "autosave" }]);
    expect(noteSelection(field())).toEqual([4, 8]);
    expect(field()).toHaveFocus();
    expect(storedDrafts()).toEqual([]);
  });

  test("A note left by a tab change during the countdown is saved with its whole text, in one request", async () => {
    const state = vault();
    await openEditor();
    setNoteText(field(), "One. Left behind.");
    await openInNewTab(second);
    await waitFor(() => expect(state.saves).toHaveLength(1));
    await pass(FAR_FUTURE);
    expect(state.saves).toEqual([{ path: first, content: "One. Left behind.", base: "hash-1", reason: "autosave" }]);
  });

  test("What is typed during a slow save goes with the next one, on the hash the first gave", async () => {
    const state = vault();
    const answer = later<void>();
    state.onSave = async (_save, write) => {
      state.onSave = undefined;
      await answer.promise;
      return write();
    };
    await openEditor();
    setNoteText(field(), "One. A");
    await pass(2100);
    await waitFor(() => expect(state.saves).toHaveLength(1));
    expect(screen.getByText("Saving…")).toBeInTheDocument();
    setNoteText(field(), "One. A and B");
    await saveByHand();
    await pass(3000);
    expect(state.saves).toHaveLength(1);
    await act(async () => answer.resolve());
    await waitFor(() => expect(state.saves).toHaveLength(2));
    await isSaved();
    expect(state.saves[1]).toMatchObject({ content: "One. A and B", base: "hash-2" });
    await pass(FAR_FUTURE);
    expect(state.saves).toHaveLength(2);
    expect(noteText(field())).toBe("One. A and B");
  });

  test("A check that names the note while its save is under way shows no notice and puts no older text back", async () => {
    const state = vault();
    const answer = later<void>();
    state.onSave = async (_save, write) => {
      state.onSave = undefined;
      const done = write();
      state.changes = { changed: [first] };
      await answer.promise;
      return done;
    };
    await openEditor();
    setNoteText(field(), "One. Mine.");
    await pass(2100);
    await waitFor(() => expect(state.saves).toHaveLength(1));
    const { checks } = state;
    await pass(6000);
    await waitFor(() => expect(state.checks).toBeGreaterThan(checks));
    expect(screen.queryByText(/changed on disk/)).toBeNull();
    setNoteText(field(), "One. Mine. More.");
    await act(async () => answer.resolve());
    await waitFor(() => expect(state.saves).toHaveLength(2), { timeout: 3000 });
    await isSaved();
    expect(screen.queryByText(/changed on disk/)).toBeNull();
    expect(state.files.get(first)?.content).toBe("One. Mine. More.");
    expect(noteText(field())).toBe("One. Mine. More.");
  });

  test("A save that was written but whose answer was lost counts as saved, and is no conflict with the GM's own text", async () => {
    const state = vault();
    state.onSave = (_save, write) => {
      state.onSave = undefined;
      write();
      // The next check reads the text before the save is tried again.
      state.changes = { changed: [first] };
      return apiError(502, "Bad gateway");
    };
    await openEditor();
    await pass(2000);
    setNoteText(field(), "One. Written.");
    await pass(2100);
    await waitFor(() => expect(screen.getByText("Autosave paused")).toBeInTheDocument());
    expect(screen.getByText(/the save failed, next try in 5 s/)).toBeInTheDocument();
    const reads = state.reads.length;
    await pass(3000);
    await waitFor(() => expect(state.reads.length).toBeGreaterThan(reads));
    expect(screen.queryByText(/changed on disk/)).toBeNull();
    await pass(2200);
    await isSaved();
    expect(state.saves).toHaveLength(1);
    expect(screen.queryByText(/changed on disk/)).toBeNull();
    setNoteText(field(), "One. Written. On.");
    await pass(2100);
    await isSaved();
    expect(state.saves[1]).toMatchObject({ content: "One. Written. On.", base: "hash-2" });
  });

  test("A save that never reached the file is sent again after 5, 15 and 60 seconds, and typing does not hurry it", async () => {
    const state = vault();
    state.onSave = () => apiError(503, "Down");
    await openEditor();
    setNoteText(field(), "One. Kept.");
    await pass(2100);
    await waitFor(() => expect(state.saves).toHaveLength(1));
    await waitFor(() => expect(screen.getByText(/next try in 5 s/)).toBeInTheDocument());
    setNoteText(field(), "One. Kept too.");
    await pass(4000);
    expect(state.saves).toHaveLength(1);
    await pass(1500);
    await waitFor(() => expect(screen.getByText(/next try in 15 s/)).toBeInTheDocument());
    expect(state.saves).toHaveLength(2);
    await pass(15_500);
    await waitFor(() => expect(screen.getByText(/next try in 60 s/)).toBeInTheDocument());
    state.onSave = undefined;
    await pass(61_000);
    await isSaved();
    expect(state.files.get(first)?.content).toBe("One. Kept too.");
  });

  test("After a 412 nothing is sent any more; text, base hash and recovery copy stay", async () => {
    const state = vault();
    await openEditor();
    setNoteText(field(), "One. Mine.");
    state.write(first, "Theirs.");
    await pass(2100);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/changed on disk/));
    expect(screen.getByText("Autosave paused")).toBeInTheDocument();
    setNoteText(field(), "One. Mine, longer.");
    await pass(FAR_FUTURE);
    await openInNewTab(second);
    await pass(FAR_FUTURE);
    expect(state.saves).toHaveLength(1);
    expect(state.files.get(first)?.content).toBe("Theirs.");
    const kept = draftRecoveryStore.list(scope);
    expect(kept.ok && kept.value).toMatchObject([{ draft: "One. Mine, longer.", baseHash: "hash-1" }]);
  });

  test("A recovered draft is not sent by itself, not after ten seconds and a tab change, until the GM saves it once", async () => {
    const state = vault();
    expect(draftRecoveryStore.checkpoint({
      ...scope, draftId: "draft-1", path: first, revision: 3, draft: "One. Recovered.", saved: "One.", baseHash: "hash-1", updatedAt: Date.now(),
    }).ok).toBe(true);
    await openNotes();
    await press("Restore");
    await waitFor(() => expect(noteText(field())).toBe("One. Recovered."));
    await pass(FAR_FUTURE);
    setNoteText(field(), "One. Recovered, and more.");
    await openInNewTab(second);
    await pass(FAR_FUTURE);
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: /First/ })); });
    await pass(FAR_FUTURE);
    expect(state.saves).toEqual([]);
    expect(screen.getByText(/waits for your first save/)).toBeInTheDocument();
    await saveByHand();
    await isSaved();
    expect(state.saves).toMatchObject([{ content: "One. Recovered, and more.", base: "hash-1", reason: "save" }]);
    setNoteText(field(), "One. By itself.");
    await pass(2100);
    await waitFor(() => expect(state.saves).toHaveLength(2));
  });

  test("Text being composed holds the save back until the word is finished", async () => {
    const state = vault();
    await openEditor();
    selectNoteText(field(), 4);
    const end = await composeNoteText(field(), "かな");
    await pass(FAR_FUTURE);
    expect(state.saves).toEqual([]);
    await end();
    await pass(2500);
    await isSaved();
    expect(state.saves).toMatchObject([{ content: "One.かな" }]);
  });

  test("Switched off during the countdown nothing is sent, Ctrl+S still saves, and switched on again it saves", async () => {
    const state = vault();
    await openEditor();
    setNoteText(field(), "One. A");
    await pass(1000);
    await press("Autosave");
    expect(button("Autosave")).toHaveAttribute("aria-pressed", "false");
    await pass(FAR_FUTURE);
    expect(state.saves).toEqual([]);
    expect(noteText(field())).toBe("One. A");
    await saveByHand();
    await isSaved();
    expect(state.saves).toHaveLength(1);
    setNoteText(field(), "One. AB");
    await pass(FAR_FUTURE);
    expect(state.saves).toHaveLength(1);
    await press("Autosave");
    await pass(2100);
    await waitFor(() => expect(state.saves).toHaveLength(2));
  });

  test("Files being moved hold the save back for five seconds", async () => {
    const state = vault();
    state.onSave = () => {
      state.onSave = undefined;
      return json({ error: "Busy", code: "vault-busy" }, 409);
    };
    await openEditor();
    setNoteText(field(), "One. A");
    await pass(2100);
    await waitFor(() => expect(screen.getByText(/files are being moved, next try in 5 s/)).toBeInTheDocument());
    await pass(5100);
    await isSaved();
    expect(state.saves).toHaveLength(2);
  });

  test("A template's own text is not saved by itself, and is once something was typed in it", async () => {
    const state = vault();
    state.files.set("Templates/Session.md", { content: "# {{title}}", hash: "hash-t" });
    server.use(http.post("/api/notes/note", async ({ request }) => {
      const { path } = await request.json() as { path: string };
      state.files.set(path, { content: "", hash: "hash-new" });
      return json({ path, ...state.files.get(path)! }, 201);
    }));
    await openNotes();
    await press("New note…");
    const form = within(screen.getByRole("form", { name: "New note" }));
    fireEvent.change(form.getByLabelText("Template"), { target: { value: "Templates/Session.md" } });
    fireEvent.change(form.getByLabelText("Name"), { target: { value: "Third" } });
    await act(async () => { fireEvent.click(form.getByRole("button", { name: "Create" })); });
    await waitFor(() => expect(noteText(field())).toBe("# Third"));
    await pass(FAR_FUTURE);
    expect(state.saves).toEqual([]);
    expect(screen.getByText(/nothing was typed in the template yet/)).toBeInTheDocument();
    setNoteText(field(), "# Third time");
    await pass(2100);
    await isSaved();
    expect(state.saves).toMatchObject([{ path: "Third.md", content: "# Third time", base: "hash-new" }]);
  });

  test("Text taken from a comparison waits for the GM, and so does the draft that undo brings back after it was saved", async () => {
    const state = vault();
    await openEditor();
    setNoteText(field(), "Mine.");
    state.write(first, "Theirs.");
    await pass(2100);
    await press("Compare");
    await screen.findByRole("button", { name: "Use this text" });
    await press("Use this text");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await pass(FAR_FUTURE);
    expect(state.saves).toHaveLength(1);
    setNoteText(field(), "Both.");
    await saveByHand();
    await isSaved();
    expect(state.files.get(first)?.content).toBe("Both.");
    setNoteText(field(), "Mine.");
    await pass(FAR_FUTURE);
    expect(state.files.get(first)?.content).toBe("Both.");
    expect(screen.getByText("Autosave paused")).toBeInTheDocument();
  });
});

describe("History with autosave on", () => {
  const restoreVersion = async () => {
    await press("History");
    await waitFor(() => expect(button("Restore this version")).toBeEnabled());
    await press("Restore this version");
  };
  const replaceDraft = async (draft = "My draft.") => {
    await openEditor();
    setNoteText(field(), draft);
    await restoreVersion();
    await press("Replace");
  };
  const closeHistory = () => act(async () => {
    fireEvent.click(within(screen.getByRole("dialog", { name: "History" })).getByText("Close"));
  });
  const shortcut = (key: string) => act(async () => { fireEvent.keyDown(field(), { key, ctrlKey: true }); });

  test("A version restored over unsaved text stays in the browser through a tab switch and asks before leaving", async () => {
    const state = vault();
    await replaceDraft();
    expect(noteText(field())).toBe("Earlier.");
    await pass(FAR_FUTURE);
    expect(state.saves).toEqual([]);
    await isPaused();
    expect(screen.getByText(/this text waits for your first save/)).toBeInTheDocument();
    expect(storedDrafts()).toEqual(["Earlier."]);

    await openInNewTab(second);
    await pass(FAR_FUTURE);
    await act(async () => { fireEvent.click(screen.getByRole("tab", { name: /First/ })); });
    await pass(FAR_FUTURE);
    expect(state.saves).toEqual([]);
    // Following an already open note would only select its tab.
    await press("Close Second");
    await followLink(second);
    expect(await screen.findByRole("dialog", { name: "Leave unsaved note?" })).toBeVisible();
    expect(state.saves).toEqual([]);
  });

  test("Undo and Redo wait for Save, including Undo back to the displaced draft after saving the version", async () => {
    const state = vault();
    state.files.set(first, { content: "One.\r\n", hash: "hash-1" });
    await replaceDraft("My\ndraft.");
    await shortcut("z");
    expect(noteText(field())).toBe("My\ndraft.");
    await pass(FAR_FUTURE);
    expect(state.saves).toEqual([]);
    await shortcut("y");
    expect(noteText(field())).toBe("Earlier.");
    await pass(FAR_FUTURE);
    expect(state.saves).toEqual([]);
    await saveByHand();
    await isSaved();
    expect(state.saves).toEqual([{ path: first, content: "Earlier.", base: "hash-1", reason: "save" }]);

    await shortcut("z");
    expect(noteText(field())).toBe("My\ndraft.");
    await pass(FAR_FUTURE);
    await isPaused();
    expect(state.saves).toHaveLength(1);
    expect(state.files.get(first)?.content).toBe("Earlier.");
    await saveByHand();
    await isSaved();
    expect(state.files.get(first)?.content).toBe("My\r\ndraft.");
    setNoteText(field(), "Next edit.");
    await pass(2100);
    await isSaved();
    expect(state.saves.slice(1)).toMatchObject([
      { content: "My\r\ndraft.", base: "hash-2", reason: "save" },
      { content: "Next edit.", base: "hash-3", reason: "autosave" },
    ]);
  });

  test.each(["before", "after"])("Restoring the last saved text keeps Undo and the original hash when the file changes %s Replace", async when => {
    const state = vault("One.");
    await openEditor();
    setNoteText(field(), "My draft.");
    const changeOnDisk = async () => {
      const reads = state.reads.length;
      state.edit(first, "External.");
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      await waitFor(() => expect(state.reads.length).toBeGreaterThan(reads));
      await pass(500);
    };
    if (when === "before") await changeOnDisk();
    await restoreVersion();
    await press("Replace");
    if (when === "after") await changeOnDisk();
    await pass(FAR_FUTURE);
    expect(noteText(field())).toBe("One.");
    expect(storedDrafts()).toEqual(["One."]);
    await shortcut("z");
    expect(noteText(field())).toBe("My draft.");
    await shortcut("y");
    expect(noteText(field())).toBe("One.");
    await pass(FAR_FUTURE);
    expect(state.saves).toEqual([]);
    await saveByHand();
    await screen.findByText(/Your changes were not saved/);
    expect(state.saves).toEqual([{ path: first, content: "One.", base: "hash-1", reason: "save" }]);
    expect(state.files.get(first)?.content).toBe("External.");
    expect(noteText(field())).toBe("One.");
    expect(storedDrafts()).toEqual(["One."]);
  });

  test("Restoring the last saved text asks before leaving until the GM saves it", async () => {
    const state = vault("One.");
    await replaceDraft();
    await pass(FAR_FUTURE);
    expect(storedDrafts()).toEqual(["One."]);
    await shortcut("z");
    expect(noteText(field())).toBe("My draft.");
    await shortcut("y");
    expect(noteText(field())).toBe("One.");
    await isPaused();
    await followLink(second);
    await screen.findByRole("dialog", { name: "Leave unsaved note?" });
    await press("Cancel");
    expect(state.saves).toEqual([]);
    await saveByHand();
    await isSaved();
    expect(state.saves).toEqual([{ path: first, content: "One.", base: "hash-1", reason: "save" }]);
    expect(storedDrafts()).toEqual([]);
    expect(button("Discard")).toBeDisabled();
  });

  test("The last saved text restored from History is recoverable after a page reload even when the file moved on", async () => {
    const state = vault("One.");
    const view = await openEditor();
    setNoteText(field(), "My draft.");
    await pass(500);
    expect(storedDrafts()).toEqual(["My draft."]);
    await restoreVersion();
    await press("Replace");
    // Keep a recovery copy even between accepting the version and the next checkpoint.
    expect(storedDrafts()).toHaveLength(1);
    await pass(500);
    expect(storedDrafts()).toEqual(["One."]);
    view.unmount();
    state.write(first, "External.");
    await openNotes();
    await press("Restore");
    await screen.findByText(/changed on disk after this draft was started/);
    await pass(FAR_FUTURE);
    expect(noteText(field())).toBe("One.");
    expect(storedDrafts()).toEqual(["One."]);
    expect(state.saves).toEqual([]);
    expect(button("Discard")).toBeEnabled();
  });

  test("Finding the base after a lost answer still sends the version the GM chose to save", async () => {
    const state = vault("One.");
    loseAnswer(state, false);
    await openEditor();
    setNoteText(field(), "My draft.");
    await pass(2100);
    await isPaused();
    await restoreVersion();
    await press("Replace");
    await saveByHand();
    await isSaved();
    expect(state.saves).toMatchObject([
      { content: "My draft.", reason: "autosave" },
      { content: "One.", base: "hash-1", reason: "save" },
    ]);
    expect(storedDrafts()).toEqual([]);
  });

  test("Save refuses to overwrite a file changed after Replace and keeps the restored draft", async () => {
    const state = vault();
    await replaceDraft();
    state.write(first, "Changed outside.");
    await saveByHand();
    expect(await screen.findByRole("alert")).toHaveTextContent(/changed on disk/);
    await pass(FAR_FUTURE);
    expect(state.saves).toEqual([{ path: first, content: "Earlier.", base: "hash-1", reason: "save" }]);
    expect(state.files.get(first)?.content).toBe("Changed outside.");
    expect(noteText(field())).toBe("Earlier.");
    expect(storedDrafts()).toEqual(["Earlier."]);
  });

  test.each(["My draft.", "Earlier."])("An autosave of %s already under way cannot confirm the restored version", async sent => {
    const state = vault();
    const answer = slowSave(state);
    await openEditor();
    setNoteText(field(), sent);
    await pass(2100);
    await waitFor(() => expect(state.saves).toHaveLength(1));
    if (sent === "Earlier.") setNoteText(field(), "My draft.");
    await restoreVersion();
    await press("Replace");
    await answer();
    await isPaused();
    await pass(FAR_FUTURE);
    expect(state.saves).toMatchObject([{ content: sent, reason: "autosave" }]);
    expect(state.files.get(first)?.content).toBe(sent);
    expect(noteText(field())).toBe("Earlier.");
    expect(screen.getByText(/this text waits for your first save/)).toBeInTheDocument();
    expect(storedDrafts()).toEqual(["Earlier."]);
  });

  test.each(["A\r\nB", "\uFEFFA\nB"])("A replacement with identical shown text keeps its exact bytes in recovery only (%j)", async older => {
    const state = vault(older);
    await replaceDraft("A\nB");
    await pass(FAR_FUTURE);
    expect(noteText(field())).toBe("A\nB");
    expect(storedDrafts()).toEqual([older]);
    expect(state.saves).toEqual([]);
    await isPaused();
  });

  test("Cancel leaves the original draft free to autosave after History closes", async () => {
    const state = vault();
    await openEditor();
    setNoteText(field(), "My draft.");
    await restoreVersion();
    await press("Cancel");
    expect(state.saves).toEqual([]);
    expect(noteText(field())).toBe("My draft.");
    await closeHistory();
    await pass(2100);
    await isSaved();
    expect(state.saves).toMatchObject([{ content: "My draft.", reason: "autosave" }]);
  });

  test.each(["saving", "composing"])("Replace leaves the draft alone if the editor is %s", async mode => {
    const state = vault();
    await openEditor();
    const text = field();
    setNoteText(text, "My draft.");
    await restoreVersion();
    // The modal normally keeps keys and composition out of the editor. Exercise its last guard directly.
    const answer = mode === "saving" ? slowSave(state) : null;
    if (answer) {
      await saveByHand();
      await screen.findByText("Saving…");
    } else {
      fireEvent.compositionStart(text);
    }
    await press("Replace");
    expect(screen.getByRole("alert")).toHaveTextContent(/editor is not ready/);
    expect(noteText(text)).toBe("My draft.");
    expect(screen.queryByText(/waits for your first save/)).toBeNull();
    expect(state.files.get(first)?.content).toBe("One.");
    if (answer) await answer();
    else fireEvent.compositionEnd(text);
    await closeHistory();
    await pass(FAR_FUTURE);
    await isSaved();
    expect(state.saves).toMatchObject([{ content: "My draft.", reason: answer ? "save" : "autosave" }]);
  });

  test("A clean editor restores directly, with no second write", async () => {
    const state = vault();
    await openEditor();
    await restoreVersion();
    await waitFor(() => expect(noteText(field())).toBe("Earlier."));
    await pass(FAR_FUTURE);
    expect(state.saves).toEqual([{ path: first, content: "Earlier.", base: "hash-1", reason: "restore" }]);
    expect(storedDrafts()).toEqual([]);
  });
});

describe("Text brought back while the outcome of a save is not known", () => {
  test("After a lost answer the undone text stays, is kept in this browser, and is saved over the one that was written", async () => {
    const state = vault();
    loseAnswer(state);
    await openEditor();
    await pass(2000);
    setNoteText(field(), "On");
    await pass(2100);
    await isPaused();
    setNoteText(field(), "One.");
    state.changes = { changed: [first] };
    const reads = state.reads.length;
    await pass(3000);
    await waitFor(() => expect(state.reads.length).toBeGreaterThan(reads));
    await pass(100);
    expect(noteText(field())).toBe("One.");
    expect(storedDrafts()).toEqual(["One."]);
    expect(screen.queryByText(/changed on disk/)).toBeNull();
    await pass(2200);
    await isSaved();
    expect(state.saves).toMatchObject([{ content: "On", base: "hash-1" }, { content: "One.", base: "hash-2" }]);
    expect(state.files.get(first)?.content).toBe("One.");
    expect(storedDrafts()).toEqual([]);
  });

  test("After a save that never arrived the undone text ends clean without another write", async () => {
    const state = vault();
    loseAnswer(state, false);
    await openEditor();
    setNoteText(field(), "On");
    await pass(2100);
    await isPaused();
    setNoteText(field(), "One.");
    await pass(5500);
    await isSaved();
    await pass(FAR_FUTURE);
    expect(state.saves).toHaveLength(1);
    expect(storedDrafts()).toEqual([]);
    expect(button("Discard")).toBeDisabled();
  });

  test.each([["Back to note", () => press("Back to note")], ["another note", () => followLink(second)]])(
    "During a slow save, %s waits for it and sends the undone text", async (_name, leave) => {
      const state = vault();
      const answer = slowSave(state);
      await openEditor();
      setNoteText(field(), "");
      await pass(2100);
      await waitFor(() => expect(state.saves).toHaveLength(1));
      setNoteText(field(), "One.");
      expect(screen.getByText("Saving…")).toBeInTheDocument();
      await leave();
      expect(field()).toBeInTheDocument();
      await answer();
      await waitFor(() => expect(screen.queryByRole("textbox", { name: "Note text", hidden: true })).toBeNull());
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(state.saves).toMatchObject([{ content: "" }, { content: "One.", base: "hash-2" }]);
      expect(state.files.get(first)?.content).toBe("One.");
    },
  );

  test("A slow save that outlasts the wait brings the question, and leaving keeps the undone text in this browser", async () => {
    const state = vault();
    const answer = slowSave(state);
    await openEditor();
    setNoteText(field(), "");
    await pass(2100);
    setNoteText(field(), "One.");
    await followLink(second);
    await pass(2200);
    const question = screen.getByRole("dialog", { name: "Leave unsaved note?" });
    await act(async () => { fireEvent.click(within(question).getByRole("button", { name: "Leave" })); });
    await answer();
    await pass(1000);
    expect(state.saves).toHaveLength(1);
    expect(storedDrafts()).toEqual(["One."]);
    // Restored, it is still text that is in no file.
    await press("Restore");
    await waitFor(() => expect(noteText(field())).toBe("One."));
    await pass(FAR_FUTURE);
    expect(noteText(field())).toBe("One.");
    expect(state.files.get(first)?.content).toBe("");
    expect(storedDrafts()).toEqual(["One."]);
    expect(screen.getByText("Autosave paused")).toBeInTheDocument();
  });

  test("A foreign text found after a lost answer is a conflict, and is not written over", async () => {
    const state = vault();
    loseAnswer(state);
    await openEditor();
    setNoteText(field(), "On");
    await pass(2100);
    await isPaused();
    state.write(first, "Theirs.");
    setNoteText(field(), "One.");
    await pass(5500);
    expect(await screen.findByRole("alert")).toHaveTextContent(/changed on disk/);
    await saveByHand();
    await pass(FAR_FUTURE);
    expect(state.saves).toHaveLength(1);
    expect(state.files.get(first)?.content).toBe("Theirs.");
    expect(noteText(field())).toBe("One.");
    expect(button("Compare")).toBeEnabled();
  });

  test("Autosave switched off while the file is read after a refused save sends nothing more, although an earlier text had arrived", async () => {
    const state = vault();
    loseAnswer(state, false);
    await openEditor();
    setNoteText(field(), "One. A");
    await pass(2100);
    await isPaused();
    setNoteText(field(), "One. A and B");
    const read = later<void>();
    let reads = 0;
    // The first text reaches the file late: after it was looked at, before the next one is sent.
    server.use(http.get("/api/notes/note", async () => {
      reads += 1;
      if (reads > 1) await read.promise;
      return json({ path: first, ...state.files.get(first)! });
    }));
    state.onSave = (_save, write) => {
      state.onSave = undefined;
      state.write(first, "One. A");
      return write();
    };
    await pass(5100);
    await waitFor(() => expect(reads).toBe(2));
    await press("Autosave");
    await act(async () => read.resolve());
    await pass(FAR_FUTURE);
    expect(state.saves.map(({ content }) => content)).toEqual(["One. A", "One. A and B"]);
    expect(state.files.get(first)?.content).toBe("One. A");
    expect(noteText(field())).toBe("One. A and B");
    await saveByHand();
    await waitFor(() => expect(state.files.get(first)?.content).toBe("One. A and B"));
  });

  test.each([
    ["discarded", async () => {
      await press("Back to note");
      await act(async () => { fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Discard" })); });
    }],
    ["autosave is switched off", () => press("Autosave")],
  ])("While the file is read after a lost answer the text is not sent once it is %s", async (_name, stop) => {
    const state = vault();
    loseAnswer(state, false);
    await openEditor();
    setNoteText(field(), "Gone.");
    await pass(2100);
    await isPaused();
    const read = later<void>();
    let isAsked = false;
    server.use(http.get("/api/notes/note", async () => {
      isAsked = true;
      await read.promise;
      return json({ path: first, ...state.files.get(first)! });
    }));
    await pass(5100);
    await waitFor(() => expect(isAsked).toBe(true));
    await stop();
    await act(async () => read.resolve());
    await pass(FAR_FUTURE);
    expect(state.saves).toHaveLength(1);
    expect(state.files.get(first)?.content).toBe("One.");
  });

  test("After a 412 on text that was undone the editor takes the file, says nothing of it, and saves what is typed next", async () => {
    const state = vault();
    const answer = slowSave(state);
    await openEditor();
    setNoteText(field(), "On");
    await pass(2100);
    await waitFor(() => expect(state.saves).toHaveLength(1));
    setNoteText(field(), "One.");
    state.write(first, "Theirs.");
    await answer();
    await waitFor(() => expect(noteText(field())).toBe("Theirs."));
    expect(screen.queryByRole("alert")).toBeNull();
    setNoteText(field(), "Theirs. Mine.");
    await pass(2100);
    await isSaved();
    expect(state.files.get(first)?.content).toBe("Theirs. Mine.");
  });
});

describe("Leaving with autosave on", () => {
  test("Another note opens once the draft is saved, without a question", async () => {
    const state = vault();
    await openEditor();
    setNoteText(field(), "One. A");
    await act(async () => { fireEvent.click(within(screen.getByRole("region", { name: "Vault notes" })).getByRole("button", { name: "Second" })); });
    expect(await screen.findByText("Two.")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(state.files.get(first)?.content).toBe("One. A");
    expect(state.saves).toHaveLength(1);
  });

  test("A followed address opens once the draft is saved, without a question", async () => {
    const state = vault();
    await openNotes(second);
    await act(async () => { fireEvent.click(within(screen.getByRole("region", { name: "Vault notes" })).getByRole("button", { name: "First" })); });
    await screen.findByText("One.");
    await press("Edit");
    setNoteText(field(), "One. A");
    await go(-1);
    expect(await screen.findByText("Two.")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(state.saves).toHaveLength(1);
  });

  test("A save that takes longer than two seconds brings the question", async () => {
    const state = vault();
    const answer = later<void>();
    state.onSave = async (_save, write) => {
      await answer.promise;
      return write();
    };
    await openEditor();
    setNoteText(field(), "One. A");
    await act(async () => { fireEvent.click(within(screen.getByRole("region", { name: "Vault notes" })).getByRole("button", { name: "Second" })); });
    await pass(1500);
    expect(screen.queryByRole("dialog")).toBeNull();
    await pass(700);
    expect(screen.getByRole("dialog", { name: "Leave unsaved note?" })).toBeVisible();
    expect(noteText(field())).toBe("One. A");
    await act(async () => answer.resolve());
  });

  test("A save already sent when its tab is left still ends as saved, and its recovery copy goes", async () => {
    const state = vault();
    const answer = slowSave(state);
    await openEditor();
    setNoteText(field(), "One. A");
    await saveByHand();
    await followLink(second);
    await pass(2200);
    await act(async () => { fireEvent.click(within(screen.getByRole("dialog", { name: "Leave unsaved note?" })).getByRole("button", { name: "Leave" })); });
    expect(storedDrafts()).toEqual(["One. A"]);
    await answer();
    await waitFor(() => expect(storedDrafts()).toEqual([]));
    expect(state.files.get(first)?.content).toBe("One. A");
    expect(screen.queryByRole("alert")).toBeNull();
    await followLink(first);
    await waitFor(() => expect(screen.getByText("One. A")).toBeVisible());
  });

  test("A Ctrl+S that waits for the autosave before it is not sent any more once its tab was left, and the text stays recoverable", async () => {
    const state = vault();
    const answer = slowSave(state);
    await openEditor();
    setNoteText(field(), "One. A");
    await pass(2100);
    setNoteText(field(), "One. A and B");
    await saveByHand();
    await followLink(second);
    await pass(2200);
    const question = screen.getByRole("dialog", { name: "Leave unsaved note?" });
    await act(async () => { fireEvent.click(within(question).getByRole("button", { name: "Leave" })); });
    await answer();
    await pass(FAR_FUTURE);
    expect(state.saves.map(({ content }) => content)).toEqual(["One. A"]);
    expect(storedDrafts()).toEqual(["One. A and B"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("The question before going back to the note goes away once the slow save has worked", async () => {
    const state = vault();
    const answer = slowSave(state);
    await openEditor();
    setNoteText(field(), "One. A");
    await press("Back to note");
    await pass(2200);
    expect(screen.getByRole("dialog", { name: "Discard changes?" })).toBeVisible();
    await answer();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(noteText(field())).toBe("One. A");
    expect(state.files.get(first)?.content).toBe("One. A");
  });

  test("Closing the page asks only when the draft cannot be saved by itself", async () => {
    vault();
    await openEditor();
    setNoteText(field(), "One. A");
    const closing = () => {
      const event = new Event("beforeunload", { cancelable: true });
      act(() => { window.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    expect(closing()).toBe(false);
    await isSaved();
    await press("Autosave");
    setNoteText(field(), "One. B");
    expect(closing()).toBe(true);
  });
});

describe("Changes on disk", () => {
  test("A clean reader and a clean editor show the new text", async () => {
    const state = vault();
    await openNotes();
    state.edit(first, "Changed outside.");
    await pass(5100);
    expect(await screen.findByText("Changed outside.")).toBeVisible();
    await press("Edit");
    state.edit(first, "Changed outside. Again.");
    await pass(5100);
    await waitFor(() => expect(noteText(field())).toBe("Changed outside. Again."));
    expect(screen.getByRole("button", { name: "Discard" })).toBeDisabled();
  });

  test("A draft keeps its text and base, and the notice comes before any save was refused", async () => {
    const state = vault();
    localStorage.setItem("ttrpg:notes:autosave", "off");
    await openEditor();
    setNoteText(field(), "One. Mine.");
    state.edit(first, "Theirs.");
    await pass(5100);
    expect(await screen.findByText(/changed on disk after you started writing/)).toBeVisible();
    for (const name of ["Compare", "Reload", "Copy my text"]) expect(button(name)).toBeEnabled();
    expect(noteText(field())).toBe("One. Mine.");
    await saveByHand();
    await waitFor(() => expect(state.saves).toMatchObject([{ base: "hash-1" }]));
    expect(state.files.get(first)?.content).toBe("Theirs.");
  });

  test("With autosave on a change on disk stops the save before it is sent", async () => {
    const state = vault();
    await openEditor();
    await pass(4500);
    setNoteText(field(), "One. Mine.");
    state.edit(first, "Theirs.");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(await screen.findByText(/changed on disk after you started writing/)).toBeVisible();
    await pass(FAR_FUTURE);
    expect(state.saves).toEqual([]);
    expect(screen.getByText(/Autosave paused: the file changed on disk/)).toBeInTheDocument();
  });

  test("A removed note closes its clean editor, keeps a draft with a notice, and one that comes back is read again", async () => {
    const state = vault();
    await openNotes();
    const old = state.files.get(first)!;
    state.files.delete(first);
    state.changes = { removed: [first] };
    await pass(5100);
    expect(await screen.findByText("Note not found")).toBeVisible();
    state.files.set(first, { ...old, content: "Back again.", hash: "hash-9" });
    state.changes = { added: [first] };
    await pass(5100);
    expect(await screen.findByText("Back again.")).toBeVisible();
    await press("Edit");
    setNoteText(field(), "Back again. Mine.");
    state.files.delete(first);
    state.changes = { removed: [first] };
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.getByText("Autosave paused")).toBeInTheDocument());
    await pass(FAR_FUTURE);
    expect(noteText(field())).toBe("Back again. Mine.");
    expect(state.saves).toEqual([]);
  });

  test("It asks every five seconds, not while the browser tab is hidden, and less often after errors", async () => {
    const state = vault();
    let visibility: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    await openNotes();
    await waitFor(() => expect(state.checks).toBe(1));
    await pass(5100);
    await waitFor(() => expect(state.checks).toBe(2));
    visibility = "hidden";
    await pass(20_000);
    expect(state.checks).toBe(2);
    visibility = "visible";
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await waitFor(() => expect(state.checks).toBe(3));
    let failed = 0;
    server.use(http.post("/api/notes/changes", () => {
      failed += 1;
      return apiError(503, "Down");
    }));
    await pass(5100);
    await waitFor(() => expect(failed).toBe(1));
    await pass(9000);
    expect(failed).toBe(1);
    await pass(1500);
    await waitFor(() => expect(failed).toBe(2));
    await pass(15_000);
    expect(failed).toBe(2);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(failed).toBe(3));
  });

  test("Discard after a change on disk goes on from the new file", async () => {
    const state = vault();
    await openEditor();
    await pass(4500);
    setNoteText(field(), "One. Mine.");
    state.edit(first, "Theirs.");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await screen.findByText(/changed on disk after you started writing/);
    await press("Discard");
    expect(noteText(field())).toBe("Theirs.");
    setNoteText(field(), "Theirs. More.");
    await pass(2100);
    await isSaved();
    expect(state.saves).toMatchObject([{ content: "Theirs. More.", base: "hash-2" }]);
  });

  test("A text the server refuses is not sent again, whatever is typed", async () => {
    const state = vault();
    state.onSave = () => apiError(413, "The note is too large");
    await openEditor();
    setNoteText(field(), "One. Long.");
    await pass(2100);
    await waitFor(() => expect(screen.getByText(/Autosave paused: The note is too large/)).toBeInTheDocument());
    setNoteText(field(), "One. Longer.");
    await pass(FAR_FUTURE);
    expect(state.saves).toHaveLength(1);
  });

  test("An open dialog holds back a newer file until it closes", async () => {
    const state = vault();
    await openEditor();
    await press("Insert action");
    await screen.findByRole("dialog");
    const reads = state.reads.length;
    state.edit(first, "Theirs.");
    await pass(5100);
    await waitFor(() => expect(state.reads.length).toBeGreaterThan(reads));
    await pass(200);
    expect(noteText(field())).toBe("One.");
    await press("Insert action");
    await waitFor(() => expect(noteText(field())).toBe("Theirs."));
  });

  test("A note that is gone at a save and back before the next check still waits for the GM", async () => {
    const state = vault();
    await openEditor();
    setNoteText(field(), "One. Mine.");
    const file = state.files.get(first)!;
    state.files.delete(first);
    state.onSave = () => {
      state.onSave = undefined;
      return apiError(404, "Note not found");
    };
    await pass(2100);
    await isPaused();
    state.files.set(first, file);
    state.changes = { changed: [first] };
    await pass(5100);
    await waitFor(() => expect(screen.getByText(/waits for your first save/)).toBeInTheDocument());
    await pass(FAR_FUTURE);
    expect(state.saves).toHaveLength(1);
  });

  test("A tab whose address names no note is left out of the check", async () => {
    const state = vault();
    renderWithProviders(<Notes />, { route: "/notes?note=Session", user: testUser({ isGm: true }) });
    await screen.findByRole("region", { name: "Vault notes" });
    await openInNewTab(first);
    await screen.findByText("One.");
    await pass(5100);
    await waitFor(() => expect(state.asked.at(-1)).toEqual([first]));
    expect(state.asked.flat()).not.toContain("Session");
  });

  test("A list that fails after it was read is asked for again, and an edit begun meanwhile autosaves once the GM saved it", async () => {
    const state = vault();
    await openEditor();
    setNoteText(field(), "One. Kept.");
    let isDown = true;
    server.use(http.get("/api/notes/tree", () => (isDown
      ? apiError(503, "Down")
      : json({ configured: true, vaultId: "fixture-vault", notes: [first, second].map(path => ({ path })), assets: [], truncated: false }))));
    state.changes = { rescan: true };
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.getAllByText(/vault cannot be verified/).length).toBeGreaterThan(0));
    // The first editor is still there, out of sight.
    const shownField = () => screen.getByRole("textbox", { name: "Note text" });
    await openInNewTab(second);
    await waitFor(() => expect(button("Edit")).toBeEnabled());
    await press("Edit");
    setNoteText(shownField(), "Two. A");
    isDown = false;
    await pass(5200);
    // The first draft was only waiting for the vault.
    await waitFor(() => expect(state.files.get(first)?.content).toBe("One. Kept."), { timeout: 3000 });
    await pass(2100);
    expect(state.files.get(second)?.content).toBe("Two.");
    expect(screen.getByText(/waits for your first save/)).toBeInTheDocument();
    await act(async () => { fireEvent.keyDown(shownField(), { key: "s", ctrlKey: true }); });
    await waitFor(() => expect(state.files.get(second)?.content).toBe("Two. A"));
    await waitFor(() => expect(shownField()).toHaveAttribute("contenteditable", "true"));
    setNoteText(shownField(), "Two. AB");
    await pass(2100);
    await waitFor(() => expect(state.files.get(second)?.content).toBe("Two. AB"));
  });
});
