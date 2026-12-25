import { act, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NoteDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import "src/test/noteText.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { putDownCue } from "../services/cueCarry.js";
import { NoteView } from "./NoteView.js";

const path = "Session.md";
const shelved = "%%ttrpg-shelf Creak :: sfx:41%%";

function vault(content: string) {
  const state = { file: { path, content, hash: "hash-0" } as NoteDTO, saves: [] as string[] };
  server.use(
    http.get("/api/notes/note", () => json(state.file)),
    http.put("/api/notes/note", async ({ request }) => {
      const body = await request.text();
      state.saves.push(body);
      state.file = { path, content: body, hash: `hash-${state.saves.length}` };
      return json(state.file);
    }),
    http.get("/api/audio/folders", () => json([{ id: 2, name: "Doors", type: "sfx", parentId: null }])),
    http.get("/api/audio/files", () => json([{ id: 41, name: "Door Creak", audioType: "sfx", folderId: 2 }])),
  );
  return state;
}

const CHAR = 10;
const ROW = 40;

/**
 * jsdom has no layout. Each source line is a 40px row and each character is 10px wide, counted
 * from the start of its text node; no two text nodes of these notes share a line.
 */
function fakeLayout(noteWidth = 600) {
  const lineOf = (node: Node) => {
    const element = node instanceof Element ? node : node.parentElement;
    const block = element?.matches("aside, ul") ? element.closest<HTMLElement>("[data-block-line]") : null;
    if (block) return { start: Number(block.dataset.blockLine), end: Number(block.dataset.blockEnd) };
    const own = element?.closest<HTMLElement>("[data-source-line]") ?? element?.querySelector<HTMLElement>("[data-source-line]");
    return { start: Number(own?.dataset.sourceLine ?? 0), end: Number(own?.dataset.sourceEndLine ?? 0) };
  };
  const rowsAbove = (range: Range) => (range.startContainer.textContent ?? "").slice(0, range.startOffset).split("\n").length - 1;
  Range.prototype.getClientRects = function (this: Range) {
    const top = (lineOf(this.startContainer).start + rowsAbove(this)) * ROW;
    const text = this.startContainer.textContent ?? "";
    const lineStart = text.lastIndexOf("\n", this.startOffset - 1) + 1;
    return [new DOMRect((this.startOffset - lineStart) * CHAR, top, (this.endOffset - this.startOffset) * CHAR, ROW)] as unknown as DOMRectList;
  };
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
    const { start, end } = lineOf(this);
    return [new DOMRect(0, start * ROW, 600, (end - start + 1) * ROW)] as unknown as DOMRectList;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-editing")) return new DOMRect(0, 0, 800, 2000);
    const { start, end } = lineOf(this);
    return this.matches("[data-block-line]") ? new DOMRect(0, start * ROW, 600, (end - start + 1) * ROW) : new DOMRect(0, 0, noteWidth);
  });
  const textAt = (word: string) => {
    const texts = document.createTreeWalker(document.querySelector("[data-columns]")!, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const at = (node as Text).data.indexOf(word);
      if (at >= 0) return { node: node as Text, at };
    }
    throw new Error(`"${word}" is not in the note`);
  };
  let caret: { offsetNode: Node; offset: number } | null = null;
  document.caretPositionFromPoint = () => caret as CaretPosition | null;
  document.elementFromPoint = () => caret?.offsetNode.parentElement ?? null;
  return {
    /** The middle of a word, as the pointer would report it. */
    over: (word: string) => {
      const { node, at } = textAt(word);
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + word.length);
      const [rect] = range.getClientRects();
      caret = { offsetNode: node, offset: at + 1 };
      return { clientX: rect.left + rect.width / 2, clientY: rect.top + ROW / 2 };
    },
    select: (word: string) => {
      const { node, at } = textAt(word);
      act(() => {
        document.getSelection()!.setBaseAndExtent(node, at, node, at + word.length);
        document.dispatchEvent(new Event("selectionchange"));
      });
    },
  };
}

const body = () => document.querySelector<HTMLElement>("[data-editing]")!;

/** jsdom has no DataTransfer; one object goes through the whole drag, as in a browser. */
function drag(cue: HTMLElement, to: HTMLElement, point: { clientX: number; clientY: number } = { clientX: 0, clientY: 0 }) {
  const data = new Map<string, string>();
  const dataTransfer = {
    get types() { return [...data.keys()]; },
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
    dropEffect: "none",
    effectAllowed: "all",
  };
  const send = (type: "dragStart" | "dragOver" | "drop" | "dragEnd", target: HTMLElement) => {
    const event = createEvent[type](target, { dataTransfer });
    for (const [key, value] of Object.entries(point)) Object.defineProperty(event, key, { value });
    fireEvent(target, event);
  };
  send("dragStart", cue);
  send("dragOver", to);
  send("drop", to);
  return dataTransfer;
}

const renderView = (notePaths = [path]) =>
  renderWithProviders(<NoteView path={path} notePaths={notePaths} assetPaths={[]} />, { route: "/notes", user: testUser() });
const shelf = () => within(screen.getByRole("complementary", { name: "Cue shelf" }));

beforeEach(() => installLayoutApis());
afterEach(() => {
  act(putDownCue);
  vi.restoreAllMocks();
  document.getSelection()?.removeAllRanges();
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(document, "caretPositionFromPoint");
  Reflect.deleteProperty(document, "elementFromPoint");
});

test.each([
  { kind: "a name", text: "Past Keeper of the Bell, onward.", word: "Bell", written: "Past %%ttrpg[%%Keeper of the Bell%%ttrpg] Creak :: sfx:41%%, onward." },
  { kind: "a word before an entity", text: "An \\*old\\* hall &amp; tower.", word: "hall", written: "An \\*old\\* %%ttrpg[%%hall%%ttrpg] Creak :: sfx:41%% &amp; tower." },
  { kind: "a later line of a callout", text: "> [!tip] Knock\n> A slow bell\n> Loud hinges", word: "hinges", written: "> [!tip] Knock\n> A slow bell\n> Loud %%ttrpg[%%hinges%%ttrpg] Creak :: sfx:41%%" },
  { kind: "an item of a tight list", text: "- A cold hearth\n- Ash", word: "hearth", written: "- A cold %%ttrpg[%%hearth%%ttrpg] Creak :: sfx:41%%\n- Ash" },
])("A shelf cue dropped on $kind links exactly those words in the source, and Undo puts the note back.", async ({ text, word, written }) => {
  const user = userEvent.setup();
  const source = `${text}\n\n${shelved}\n`;
  const state = vault(source);
  const layout = fakeLayout();
  renderView();
  await screen.findByText(new RegExp(word));

  drag(shelf().getByRole("button", { name: "Creak" }), body(), layout.over(word));

  await waitFor(() => expect(state.saves).toEqual([`${written}\n\n`]));
  expect(await screen.findByRole("button", { name: "Creak" })).toHaveTextContent(word);
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(state.saves[1]).toBe(source));
});

test("A cue dropped beside a word too small to link goes between the words and never into an escape.", async () => {
  const state = vault(`An \\*old\\* hall.\n\n${shelved}\n`);
  const layout = fakeLayout();
  renderView();
  await screen.findByText(/hall/);

  drag(shelf().getByRole("button", { name: "Creak" }), body(), layout.over("An"));

  await waitFor(() => expect(state.saves).toEqual(["An %%ttrpg Creak :: sfx:41%%\\*old\\* hall.\n\n"]));
});

test("A cue dropped to the right of a line stands beside it, where the note leaves room for that.", async () => {
  const state = vault(`The floor gives way.\n\nNext.\n\n${shelved}\n`);
  const layout = fakeLayout(832);
  renderView();
  await screen.findByText(/floor/);

  const { clientY } = layout.over("way");
  drag(shelf().getByRole("button", { name: "Creak" }), body(), { clientX: 700, clientY });

  await waitFor(() => expect(state.saves).toEqual(["The floor gives way.%%ttrpg-side Creak :: sfx:41%%\n\nNext.\n\n"]));
  expect(await screen.findByRole("button", { name: "Creak" })).toBeEnabled();
});

test("A cue dragged out of the text onto the shelf leaves its phrase behind and still plays from there.", async () => {
  const state = vault("The %%ttrpg[%%iron door%%ttrpg] Creak :: sfx:41%% waits.\n");
  fakeLayout();
  const user = userEvent.setup();
  renderView();
  await user.click(await screen.findByRole("button", { name: "Show cue shelf" }));

  drag(screen.getByRole("button", { name: "Creak" }), screen.getByRole("complementary", { name: "Cue shelf" }));

  await waitFor(() => expect(state.saves).toEqual([`The iron door waits.\n\n${shelved}\n`]));
  expect(await shelf().findByRole("button", { name: "Creak" })).toBeEnabled();
});

test("A reference to the Compendium moves to other words only: its old words stay, and neither a gap nor the shelf takes it.", async () => {
  const user = userEvent.setup();
  const source = "Then %%ttrpg[%%he%%ttrpg] :: creature:Orc|MM%% meets.\r\n\r\nOnly Orla.\r\n\r\n%%ttrpg-shelf Creak :: sfx:41%%\r\n";
  const state = vault(source);
  const layout = fakeLayout();
  renderView();
  const reference = await screen.findByRole("button", { name: "he" });

  drag(reference, shelf().getByRole("button", { name: "Creak" }));
  act(putDownCue);
  drag(reference, body(), { clientX: 700, clientY: layout.over("Orla").clientY });
  act(putDownCue);
  expect(state.saves).toEqual([]);
  drag(reference, body(), layout.over("Orla"));

  const moved = source.replace("%%ttrpg[%%he%%ttrpg] :: creature:Orc|MM%%", "he").replace("Orla", "%%ttrpg[%%Orla%%ttrpg] :: creature:Orc|MM%%");
  await waitFor(() => expect(state.saves).toEqual([moved]));
  expect(await screen.findByText("Linked “Orla”")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(state.saves[1]).toBe(source));
});

test("Move places a cue with the keyboard alone, and Escape puts it back.", async () => {
  const user = userEvent.setup();
  const state = vault(`One.\n\nTwo.\n\nThree.\n\n${shelved}\n`);
  fakeLayout();
  renderView();
  const move = await screen.findByRole("button", { name: "Move action Creak" });

  move.focus();
  await user.keyboard("{Enter}{ArrowDown}");
  expect(screen.getByText(/^Placing/)).toBeVisible();
  await user.keyboard("{Escape}");
  expect(screen.queryByText(/^Placing/)).not.toBeInTheDocument();
  expect(state.saves).toEqual([]);

  await user.keyboard("{Enter}{ArrowDown}{ArrowDown}{Enter}");

  await waitFor(() => expect(state.saves).toEqual(["One.\n\n%%ttrpg Creak :: sfx:41%%\n\nTwo.\n\nThree.\n\n"]));
  await waitFor(() => expect(screen.getByRole("button", { name: "Creak" })).toHaveFocus());
});

test("Selected text becomes a cue with one press on a shelf cue; text that cuts through bold offers nothing.", async () => {
  const user = userEvent.setup();
  const state = vault(`They wait eleven days.\n\nA **bold one** here.\n\n${shelved}\n`);
  const layout = fakeLayout();
  renderView();
  await screen.findByText(/eleven/);

  const [bold, after] = ["old one", " here."].map(text => screen.getByText((_, element) => element?.tagName === "P" && element.textContent!.includes(text)));
  act(() => {
    document.getSelection()!.setBaseAndExtent(bold.querySelector("strong")!.firstChild!, 2, after.lastChild!, 4);
    document.dispatchEvent(new Event("selectionchange"));
  });
  expect(screen.queryByRole("button", { name: "Make cue" })).not.toBeInTheDocument();

  layout.select("eleven days");
  expect(screen.getByRole("button", { name: "Make cue" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Link to Creak from the shelf" }));
  await waitFor(() => expect(state.saves).toEqual([
    "They wait %%ttrpg[%%eleven days%%ttrpg] Creak :: sfx:41%%.\n\nA **bold one** here.\n\n",
  ]));
});

test("A cue picked up before the note changed on disk is not written into the new text.", async () => {
  const user = userEvent.setup();
  const state = vault(`One.\n\nTwo.\n\n${shelved}\n`);
  fakeLayout();
  const { queryClient } = renderView();
  await user.click(await screen.findByRole("button", { name: "Move action Creak" }));

  state.file = { path, content: `New.\n\n${state.file.content}`, hash: "other" };
  await act(() => queryClient.refetchQueries({ queryKey: NOTE_KEYS.note(path) }));
  await screen.findByText("New.");
  await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");

  expect(state.saves).toEqual([]);
});

test("Make link writes a link over the selected words only, with Undo; a cut through emphasis offers Edit at passage.", async () => {
  const user = userEvent.setup();
  const state = vault("Meet the Captain today.\n\n**Bo**ld words here.\n");
  const { queryClient } = renderView([path, "Crew/Captain.md"]);
  queryClient.setQueryData(NOTE_KEYS.tree(), {
    configured: true, vaultId: "v", notes: [{ path: "Session.md" }, { path: "Crew/Captain.md" }], assets: [], truncated: false,
  });
  const layout = fakeLayout();
  const paragraph = await screen.findByText("Meet the Captain today.");
  act(() => layout.select("Captain"));

  await user.click(screen.getByRole("button", { name: "Make link" }));
  await user.type(screen.getByRole("combobox"), "capt");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(state.saves).toEqual(["Meet the [[Captain]] today.\n\n**Bo**ld words here.\n"]));
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(state.saves.at(-1)).toBe("Meet the Captain today.\n\n**Bo**ld words here.\n"));
  expect(paragraph).toBeDefined();

  act(() => {
    const bold = document.querySelector("strong")!;
    document.getSelection()!.setBaseAndExtent(bold.firstChild!, 0, bold.parentElement!.lastChild!, 4);
    document.dispatchEvent(new Event("selectionchange"));
  });
  expect(screen.queryByRole("button", { name: "Make link" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Make cue" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Edit at passage" }));
  expect(screen.getByRole("textbox", { name: "Note text" })).toHaveFocus();
});
