import { undo } from "@codemirror/commands";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NoteTreeDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { editorOf, noteSelection, noteText, selectNoteText, typeNoteText } from "src/test/noteText.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { NOTE_KEYS } from "../../api/query/keys.js";
import { NoteView } from "../NoteView.js";
import { PdfLinksContext } from "../NotePdf.js";

const path = "Fleet/Log.md";
const tree: NoteTreeDTO = {
  configured: true,
  vaultId: "vault-1",
  notes: ["Crew/Captain.md", "Crew/Map.md", "Old/Map.md", path, "Harbor.md"].map(notePath => ({ path: notePath })),
  assets: [],
  pdfs: ["Charter.pdf"],
  truncated: false,
};
const harbor = "# Harbor\nAsk [[Crew/Captain]].\n## Market\nStalls.\n";
const content = [
  "\uFEFF# Log", "[[Captain#Secrets|the captain]] [words](../Harbor.md#Market) ![[Harbor]]", "[site](https://a.example/x) www.b.example",
  "[[Map]] [[Nowhere]] ![[Charter.pdf#page=3]]", "[[#Docks]] [[Log]]", "filler", "## Docks", "end",
].join("\r\n");

beforeEach(() => {
  localStorage.setItem("ttrpg:notes:autosave", "off");
  installMatchMedia();
  installLayoutApis();
});
afterEach(() => vi.restoreAllMocks());

async function openEditor(text: string = content) {
  const saves: string[] = [];
  server.use(
    http.get("/api/notes/note", ({ request }) => {
      const asked = new URL(request.url).searchParams.get("path");
      return json(asked === path ? { path, content: text, hash: "hash-1" } : { path: asked, content: harbor, hash: "hash-2" });
    }),
    http.put("/api/notes/note", async ({ request }) => {
      const saved = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await request.arrayBuffer());
      saves.push(saved);
      return json({ path, content: saved, hash: "hash-3" });
    }),
  );
  const user = userEvent.setup();
  const onOpenNewTab = vi.fn();
  const onOpenBeside = vi.fn();
  const openPdf = vi.fn();
  const view = renderWithProviders(
    <PdfLinksContext.Provider value={{ pdfPaths: tree.pdfs, open: openPdf }}>
      <NoteView path={path} notePaths={tree.notes.map(note => note.path)} assetPaths={[]} onOpenNewTab={onOpenNewTab} onOpenBeside={onOpenBeside} />
    </PdfLinksContext.Provider>,
    { route: "/notes", user: testUser() },
  );
  view.queryClient.setQueryData(NOTE_KEYS.tree(), tree);
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).toBeEnabled());
  await user.click(edit);
  const field = screen.getByRole("textbox", { name: "Note text" });
  /** The shown words of the link that reads `words`. */
  const link = (words: string) => [...field.querySelectorAll<HTMLElement>("[data-link]")].find(found => found.textContent === words)!;
  const click = (words: string, init: MouseEventInit = {}) => {
    const target = link(words);
    fireEvent.mouseDown(target, init);
    fireEvent.mouseUp(target, init);
  };
  return { user, field, link, click, saves, onOpenNewTab, onOpenBeside, openPdf };
}

test("A click follows each link where the reader's leads, without moving the caret, and the draft and its undo stay.", async () => {
  const openWindow = vi.spyOn(window, "open").mockReturnValue(null);
  const { user, field, click, saves, onOpenNewTab, openPdf } = await openEditor();
  await typeNoteText(user, field, " more");
  const caret = noteSelection(field)[0];
  const draft = noteText(field);

  click("the captain");
  expect(onOpenNewTab).toHaveBeenLastCalledWith("Crew/Captain.md", false, "Secrets");
  click("words");
  expect(onOpenNewTab).toHaveBeenLastCalledWith("Harbor.md", false, "Market");
  click("Harbor");
  expect(onOpenNewTab).toHaveBeenLastCalledWith("Harbor.md", false, undefined);
  click("site");
  expect(openWindow).toHaveBeenLastCalledWith("https://a.example/x", "_blank", "noopener,noreferrer");
  click("www.b.example", { button: 1 });
  expect(openWindow).toHaveBeenLastCalledWith("http://www.b.example", "_blank", "noopener,noreferrer");
  click("Charter.pdf");
  expect(openPdf).toHaveBeenLastCalledWith("Charter.pdf", 3, field);
  expect(noteSelection(field)[0]).toBe(caret);
  expect(onOpenNewTab).toHaveBeenCalledTimes(3);

  click("Map");
  await user.click(within(await screen.findByRole("dialog", { name: "Which note?" })).getByRole("button", { name: "Map, Old" }));
  expect(onOpenNewTab).toHaveBeenLastCalledWith("Old/Map.md", false, undefined);
  click("Nowhere");
  const create = await screen.findByRole("dialog", { name: "Create note" });
  expect(create).toHaveTextContent("Nowhere");
  await user.click(within(create).getByRole("button", { name: "Cancel" }));
  // The note itself: its passage takes the caret there.
  click("Docks");
  expect(noteSelection(field)[0]).toBe(noteText(field).indexOf("## Docks"));
  expect(onOpenNewTab).toHaveBeenCalledTimes(4);

  expect(noteText(field)).toBe(draft);
  act(() => { undo(editorOf(field)); });
  expect(noteText(field)).toBe(draft.replace(/ more$/, ""));
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(saves).toHaveLength(1));
  // Following changed no byte; only the undone typing was ever new.
  expect(saves[0]).toBe(content);
});

test("With its text showing or in Source mode a click places the caret; Ctrl+click and Alt+Enter follow.", async () => {
  const { user, field, click, onOpenNewTab } = await openEditor();
  selectNoteText(field, noteText(field).indexOf("captain"));
  click("the captain");
  expect(onOpenNewTab).not.toHaveBeenCalled();
  click("the captain", { ctrlKey: true });
  expect(onOpenNewTab).toHaveBeenCalledTimes(1);
  await user.keyboard("{Alt>}{Enter}{/Alt}");
  expect(onOpenNewTab).toHaveBeenCalledTimes(2);

  selectNoteText(field, 0);
  await user.click(screen.getByRole("button", { name: "Source" }));
  click("[words](../Harbor.md#Market)");
  expect(onOpenNewTab).toHaveBeenCalledTimes(2);
  click("[words](../Harbor.md#Market)", { metaKey: true });
  expect(onOpenNewTab).toHaveBeenLastCalledWith("Harbor.md", false, "Market");
});

test("Resting on a link shows the passage; its buttons and its own links never replace the edited tab, and typing closes it.", async () => {
  const { user, field, link, saves, onOpenNewTab, onOpenBeside } = await openEditor();
  selectNoteText(field, 0);
  const rest = async () => {
    fireEvent.pointerOver(link("words"));
    return screen.findByRole("dialog", { name: /^Preview of Harbor/ });
  };
  let card = await rest();
  expect(await within(card).findByText("Stalls.")).toBeVisible();
  await user.click(within(card).getByRole("button", { name: "Open" }));
  expect(onOpenNewTab).toHaveBeenLastCalledWith("Harbor.md", false, "Market");
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.pointerLeave(field);
  card = await rest();
  await user.click(within(card).getByRole("button", { name: "Open beside" }));
  expect(onOpenBeside).toHaveBeenLastCalledWith("Harbor.md", "Market");

  fireEvent.pointerLeave(field);
  card = await rest();
  await user.click(within(card).getByRole("button", { name: "Edit link" }));
  expect(noteSelection(field)[0]).toBe(noteText(field).indexOf("words]"));
  expect(field).toHaveFocus();

  selectNoteText(field, 0);
  fireEvent.pointerLeave(field);
  await rest();
  await typeNoteText(user, field, "x", 0);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saves).toEqual([]);
});

test("A link in the card opens in a new tab.", async () => {
  const { field, link, onOpenNewTab } = await openEditor("end [[Harbor]]");
  selectNoteText(field, 0);
  fireEvent.pointerOver(link("Harbor"));
  const card = await screen.findByRole("dialog", { name: "Preview of Harbor" });
  // The pointer goes over to the card, so the link has no hover when its link is followed.
  fireEvent.pointerLeave(field);
  fireEvent.click(await within(card).findByRole("link", { name: "Crew/Captain" }));
  expect(onOpenNewTab).toHaveBeenLastCalledWith("Crew/Captain.md", false, undefined);
  fireEvent.pointerOver(link("Harbor"));
  expect(await screen.findByRole("dialog", { name: "Preview of Harbor" })).toBeVisible();
});
