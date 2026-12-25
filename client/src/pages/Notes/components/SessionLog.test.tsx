import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { undo } from "@codemirror/commands";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NoteOperationsDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { KeyboardShortcutsProvider } from "src/app/contexts/KeyboardShortcutsContext.js";
import { useCampaignSelection } from "src/app/contexts/CampaignSelectionContext.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { editorOf, noteSelection, noteText, selectNoteText, setNoteText } from "src/test/noteText.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { go, RouterProbe } from "src/test/routerProbe.js";
import { setSessionNote } from "../services/sessionNote.js";
import { Notes } from "./Notes.js";

const session = "Session 3.md";
const other = "Other.md";
const scope = { accountId: "1", vaultId: "fixture-vault" };
const LOG = "# Session 3\r\n\r\n## Log\r\n\r\n- 19:00 Start\r\n\r\n## Loot\r\n";
const LOG_WITH = (...lines: string[]) => LOG.replace("- 19:00 Start\r\n", ["- 19:00 Start", ...lines, ""].join("\r\n"));

interface Save { path: string; content: string; base: string; reason: string | null }

function vault() {
  let version = 1;
  const files = new Map([[session, { content: LOG, hash: "hash-1" }], [other, { content: "Other.", hash: "hash-1" }]]);
  const state = {
    files,
    vaultId: "fixture-vault",
    saves: [] as Save[],
    operation: null as NoteOperationsDTO["operation"],
    /** Answers in place of the save, which `write` carries out. */
    onSave: undefined as undefined | ((write: () => Response) => Response),
    write(path: string, content: string) {
      version += 1;
      files.set(path, { content, hash: `hash-${version}` });
    },
  };
  server.use(
    http.get("/api/notes/tree", () => json({
      configured: true, vaultId: state.vaultId, notes: [...files.keys()].map(path => ({ path })), assets: [], truncated: false,
    } satisfies NoteTreeDTO)),
    http.get("/api/notes/operations", () => json({
      vaultId: state.vaultId, mover: "obsidian", setupProblems: [], trashProblems: [], operation: state.operation,
    } satisfies NoteOperationsDTO)),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      const file = files.get(path);
      return file ? json({ path, ...file }) : apiError(404, "Note not found");
    }),
    http.put("/api/notes/note", async ({ request }) => {
      const url = new URL(request.url);
      const save = {
        path: url.searchParams.get("path")!, content: await request.text(),
        base: request.headers.get("If-Match")!.replaceAll('"', ""), reason: url.searchParams.get("reason"),
      };
      state.saves.push(save);
      const write = () => {
        if (files.get(save.path)?.hash !== save.base) return apiError(412, "The note changed");
        state.write(save.path, save.content);
        return json({ path: save.path, ...files.get(save.path)! });
      };
      return state.onSave?.(write) ?? write();
    }),
  );
  return state;
}

const SecondCampaign = () => {
  const { select } = useCampaignSelection();
  return <button onClick={() => select(2)}>Play the second campaign</button>;
};

async function openApp(route = "/encounters") {
  const view = renderWithProviders(
    <KeyboardShortcutsProvider><Notes /><RouterProbe /><SecondCampaign /><input aria-label="Initiative" /></KeyboardShortcutsProvider>,
    { route, user: testUser({ isGm: true }), campaigns: [testCampaign()] },
  );
  // The page asks who is signed in before it offers anything.
  await waitFor(() => expect(view.queryClient.getQueryData(CAMPAIGN_KEYS.list(1))).toBeDefined());
  return view;
}
const pressShortcut = (on: Element = document.body) => act(async () => { fireEvent.keyDown(on, { key: "∆", code: "KeyJ", altKey: true }); });
const dialog = () => screen.getByRole("dialog", { name: "Add to the session log" });
const line = () => within(dialog()).getByRole<HTMLInputElement>("textbox", { name: /What happened/ });
const enter = async (text?: string) => {
  if (text !== undefined) fireEvent.change(line(), { target: { value: text } });
  await act(async () => { fireEvent.submit(line().form!); });
};
/** Opens the field once this session's note is known. */
async function openField() {
  await pressShortcut();
  await within(dialog()).findByText("Session 3");
}
const isClosed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
const problem = () => within(dialog()).findByRole("alert");
const contentOf = (state: ReturnType<typeof vault>, path = session) => state.files.get(path)?.content;
const field = () => screen.getByRole("textbox", { name: "Note text", hidden: true });
async function edit(path = session) {
  await openApp("/notes?" + new URLSearchParams({ note: path }).toString());
  const button = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(button).toBeEnabled());
  await act(async () => { fireEvent.click(button); });
}
const openInNewTab = (name: string) => act(async () => {
  fireEvent.click(within(screen.getByRole("region", { name: "Vault notes" })).getByRole("button", { name }), { ctrlKey: true });
});

beforeEach(() => {
  installLayoutApis();
  localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(2026, 11, 25, 20, 15), toFake: ["Date"] });
  setSessionNote(scope, 1, session);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Session log", () => {
  test("A line typed over another section goes into the file with its time, and the focus returns to that section", async () => {
    const state = vault();
    await openApp();
    const initiative = screen.getByRole("textbox", { name: "Initiative" });
    initiative.focus();
    await pressShortcut(initiative);
    await within(dialog()).findByText("Session 3");
    expect(line()).toHaveFocus();
    await enter("  Mira opens the crypt ");
    await isClosed();
    expect(state.saves).toEqual([{ path: session, content: LOG_WITH("- 20:15 Mira opens the crypt"), base: "hash-1", reason: "autosave" }]);
    expect(initiative).toHaveFocus();
    expect(screen.getByText("Added to Session 3")).toBeInTheDocument();
  });

  test("An empty line is not sent, and Escape closes the field but keeps what was typed", async () => {
    const state = vault();
    await openApp();
    await openField();
    await enter("   ");
    expect(dialog()).toBeInTheDocument();
    fireEvent.change(line(), { target: { value: "Half a thought" } });
    fireEvent.keyDown(line(), { key: "Escape" });
    await isClosed();
    expect(state.saves).toEqual([]);
    await openField();
    expect(line()).toHaveValue("Half a thought");
  });

  test("Two quick presses of Enter add the line once", async () => {
    const state = vault();
    await openApp();
    await openField();
    fireEvent.change(line(), { target: { value: "Once" } });
    const { form } = line();
    await act(async () => {
      fireEvent.submit(form!);
      fireEvent.submit(form!);
    });
    await isClosed();
    expect(contentOf(state)).toBe(LOG_WITH("- 20:15 Once"));
  });

  test("A note changed on disk in between is read again, and holds that change and the line", async () => {
    const state = vault();
    state.onSave = write => {
      state.onSave = undefined;
      state.write(session, LOG_WITH("- 20:00 From Obsidian"));
      return write();
    };
    await openApp();
    await openField();
    await enter("Mine");
    await isClosed();
    expect(contentOf(state)).toBe(LOG_WITH("- 20:00 From Obsidian", "- 20:15 Mine"));
  });

  test("A note that never stops changing keeps the line in the field, with the time it was opened", async () => {
    const state = vault();
    state.onSave = () => apiError(412, "The note changed");
    await openApp();
    await openField();
    await enter("Kept");
    expect(await problem()).toHaveTextContent("keeps changing on disk");
    expect(state.saves).toHaveLength(4);
    expect(line()).toHaveValue("Kept");
    vi.setSystemTime(new Date(2026, 11, 25, 20, 30));
    state.onSave = undefined;
    await enter();
    await isClosed();
    expect(contentOf(state)).toBe(LOG_WITH("- 20:15 Kept"));
  });

  test("A save that was written but whose answer was lost puts the line in the note once", async () => {
    const state = vault();
    state.onSave = write => {
      state.onSave = undefined;
      write();
      return apiError(502, "Bad gateway");
    };
    await openApp();
    await openField();
    await enter("Once");
    await isClosed();
    expect(state.saves).toHaveLength(1);
    expect(contentOf(state)).toBe(LOG_WITH("- 20:15 Once"));
  });

  test("After saves without any answer the line is held to its note, and trying again finds it written there", async () => {
    const state = vault();
    let late = () => {};
    state.onSave = write => {
      late = () => void write();
      return apiError(502, "Bad gateway");
    };
    await openApp();
    await openField();
    await enter("Once");
    expect(await problem()).toHaveTextContent("not known whether the line was saved");
    expect(line()).toHaveAttribute("readonly");
    // The request arrived after all.
    late();
    state.onSave = undefined;
    const { length } = state.saves;
    await act(async () => { fireEvent.click(within(dialog()).getByRole("button", { name: "Try again" })); });
    await isClosed();
    expect(state.saves).toHaveLength(length);
    expect(contentOf(state)).toBe(LOG_WITH("- 20:15 Once"));
  });

  test("A vault that is busy keeps the line and says why", async () => {
    const state = vault();
    state.onSave = () => apiError(409, "A move is under way");
    await openApp();
    await openField();
    await enter("Kept");
    expect(await problem()).toHaveTextContent("A move is under way");
    expect(line()).toHaveValue("Kept");
    expect(contentOf(state)).toBe(LOG);
  });

  test("A line goes to the note under the name it was moved to", async () => {
    const state = vault();
    const moved = "Played/Session 3.md";
    await openApp();
    await openField();
    state.files.set(moved, state.files.get(session)!);
    state.files.delete(session);
    state.operation = {
      kind: "move", id: "op-1", source: session, destination: moved, state: "verified", phase: null, filesDone: 1, filesTotal: 1,
      moves: [{ from: session, to: moved }], startedAt: "2026-12-25T10:00:00.000Z", finishedAt: "2026-12-25T10:00:05.000Z", backupId: "b",
      linksChecked: 0, message: null, problems: [],
    };
    await enter("Follows");
    await isClosed();
    expect(state.saves.map(({ path }) => path)).toEqual([moved]);
    expect(contentOf(state, moved)).toBe(LOG_WITH("- 20:15 Follows"));
  });

  test("A session note that is gone is said, and the line waits for the note chosen instead", async () => {
    const state = vault();
    await openApp();
    await openField();
    state.files.delete(session);
    await enter("Waits");
    await within(dialog()).findByText(/no longer in the vault/);
    expect(state.saves).toEqual([]);
    await act(async () => { fireEvent.click(within(dialog()).getByRole("option", { name: /Other/ })); });
    await enter();
    await isClosed();
    expect(contentOf(state, other)).toContain("- 20:15 Waits");
  });

  test("Each campaign has its own note, and one without asks for it", async () => {
    const state = vault();
    server.use(http.get("/api/campaigns", () => json({ campaigns: [testCampaign(), testCampaign({ id: 2, name: "Second" })] })));
    await openApp();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Play the second campaign" })); });
    await pressShortcut();
    await act(async () => { fireEvent.click(await within(dialog()).findByRole("option", { name: /Other/ })); });
    await enter("Second table");
    await isClosed();
    expect(contentOf(state, other)).toContain("- 20:15 Second table");
    expect(contentOf(state)).toBe(LOG);
  });

  test("Another vault asks for a note of its own", async () => {
    const state = vault();
    await openApp();
    await openField();
    state.vaultId = "another-vault";
    await enter("Not here");
    await within(dialog()).findByText(/in another vault/);
    expect(state.saves).toEqual([]);
    expect(line()).toHaveValue("Not here");
  });

  test("Another vault with a note of its own shows that note before the line goes into it", async () => {
    const state = vault();
    setSessionNote({ ...scope, vaultId: "another-vault" }, 1, other);
    await openApp();
    await openField();
    state.vaultId = "another-vault";
    await enter("Look first");
    expect(await problem()).toHaveTextContent("Another vault is connected now");
    expect(within(dialog()).getByText("Other")).toBeVisible();
    expect(state.saves).toEqual([]);
    await enter();
    await isClosed();
    expect(state.saves.map(({ path }) => path)).toEqual([other]);
  });

  test("The menu of a note makes it this session's note", async () => {
    vault();
    await openApp("/notes");
    fireEvent.focus(within(await screen.findByRole("region", { name: "Vault notes" })).getByRole("button", { name: "Other" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Actions for Other" })); });
    await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: "Use as this session's note" })); });
    await pressShortcut();
    expect(await within(dialog()).findByText("Other")).toBeInTheDocument();
  });
});

describe("Session log with the note being edited", () => {
  test("The line joins the draft without moving the caret, is saved with it, and undo takes back only the line", async () => {
    const state = vault();
    await edit();
    const draft = LOG.replaceAll("\r\n", "\n").replace("# Session 3", "# Session 3, the crypt");
    setNoteText(field(), draft);
    selectNoteText(field(), 2, 9);
    await openField();
    await enter("In the draft");
    await isClosed();
    expect(state.saves.at(-1)?.content.replaceAll("\r\n", "\n")).toBe(draft.replace("- 19:00 Start\n", "- 19:00 Start\n- 20:15 In the draft\n"));
    expect(noteSelection(field())).toEqual([2, 9]);
    act(() => { undo(editorOf(field())); });
    expect(noteText(field())).toBe(draft);
  });

  test("With autosave off the field says that the line is in the draft and not saved", async () => {
    localStorage.setItem("ttrpg:notes:autosave", "off");
    const state = vault();
    await edit();
    await openField();
    await enter("Only in the draft");
    await within(dialog()).findByText("In your draft, not saved yet.");
    expect(noteText(field())).toContain("- 20:15 Only in the draft");
    expect(state.saves).toEqual([]);
    expect(contentOf(state)).toBe(LOG);
  });

  test("A draft in a tab out of sight takes the line, and undo there takes back only the line", async () => {
    localStorage.setItem("ttrpg:notes:autosave", "off");
    const state = vault();
    await edit();
    const draft = noteText(field()).replace("Loot", "Treasure");
    setNoteText(field(), draft);
    await openInNewTab("Other");
    await openField();
    await enter("From afar");
    await within(dialog()).findByText("In your draft, not saved yet.");
    expect(within(dialog()).getByRole("button", { name: "Done" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await isClosed();
    expect(state.saves).toEqual([]);
    await go("/notes?" + new URLSearchParams({ note: session }).toString());
    await waitFor(() => expect(noteText(field())).toBe(draft.replace("- 19:00 Start\n", "- 19:00 Start\n- 20:15 From afar\n")));
    act(() => { undo(editorOf(field())); });
    expect(noteText(field())).toBe(draft);
  });
});
