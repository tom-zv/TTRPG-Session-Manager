import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { NoteImagesDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { noteText, selectNoteText } from "src/test/noteText.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { Notes } from "../Notes.js";

const tree: NoteTreeDTO = {
  configured: true, vaultId: "fixture-vault", truncated: false,
  notes: [{ path: "Campaign/Session 3.md" }],
  assets: ["Campaign/crest.png", "Maps/East/town.png", "Maps/harbor map.png", "Maps/West/town.png"],
  pdfs: ["Rules/Core rules.pdf"],
};
const image = { size: 1000, modifiedAt: "2026-12-01T10:00:00.000Z" };
const images: NoteImagesDTO = {
  vaultId: "fixture-vault", complete: true, incompleteReason: null,
  images: [{ ...image, path: "Maps/harbor map.png", uses: [{ path: "A.md", line: 1, excerpt: "" }, { path: "B.md", line: 2, excerpt: "" }] }],
};

/** Brings elements into view, which jsdom never does by itself. */
const observed = new Map<Element, () => void>();
class FakeIntersectionObserver {
  constructor(private readonly callback: IntersectionObserverCallback) {}
  observe(target: Element) {
    observed.set(target, () => this.callback([{ isIntersecting: true, target } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver));
  }
  disconnect() {}
}

let file: { path: string; content: string; hash: string };
let saves: string[];
let pictures: string[];
let answerImages: () => void;

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  localStorage.clear();
  localStorage.setItem("ttrpg:notes:autosave", "off");
  observed.clear();
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: () => "blob:picture", revokeObjectURL: () => {} }));
  saves = [];
  pictures = [];
  const answered = new Promise<void>(resolve => { answerImages = resolve; });
  server.use(
    http.get("/api/notes/tree", () => json(tree)),
    http.get("/api/notes/note", () => json(file)),
    http.put("/api/notes/note", async ({ request }) => {
      saves.push(new TextDecoder("utf-8", { ignoreBOM: true }).decode(await request.arrayBuffer()));
      file = { ...file, content: saves.at(-1)!, hash: `hash-${saves.length}` };
      return json(file);
    }),
    http.get("/api/notes/images", async () => {
      await answered;
      return json(images);
    }),
    http.get("/api/notes/asset", ({ request }) => {
      pictures.push(new URL(request.url).searchParams.get("path")!);
      return HttpResponse.arrayBuffer(new ArrayBuffer(8), { headers: { "Content-Type": "image/png" } });
    }),
  );
});

async function openPicker(content: string, at: number, end = at) {
  const user = userEvent.setup();
  file = { path: "Campaign/Session 3.md", content, hash: "hash-0" };
  renderWithProviders(<Notes />, { route: "/notes?note=Campaign%2FSession+3.md", user: testUser({ isGm: true }) });
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const text = await screen.findByRole("textbox", { name: "Note text" });
  selectNoteText(text, at, end);
  const insert = screen.getByRole("button", { name: "Insert" });
  insert.focus();
  await user.keyboard("{Enter}{ArrowDown}");
  expect(screen.getByRole("button", { name: "Insert picture or PDF" })).toHaveFocus();
  return { user, text };
}
const options = () => screen.getAllByRole("option").map(option => option.textContent);
const active = () => screen.getByRole("option", { selected: true });

test("By keyboard alone a picture is found, described and put at the caret as one undo step, and saved with every other byte.", async () => {
  const source = "\uFEFF# Night\r\n\r\nThe ship lands.\r\n";
  const at = "# Night\n\nThe ship lands.".length;
  const { user, text } = await openPicker(source, at);
  await user.keyboard("{Enter}");

  const search = await screen.findByRole("combobox", { name: "Search by name or folder" });
  expect(search).toHaveFocus();
  // The files beside the note come first, and pictures are only fetched once they come into view.
  expect(options()[0]).toContain("crest.png");
  expect(pictures).toEqual([]);
  await user.keyboard("harbor");
  expect(options()).toEqual(["harbor map.pngMaps"]);
  act(() => [...observed].filter(([element]) => active().contains(element)).forEach(([, show]) => show()));
  await waitFor(() => expect(pictures).toEqual(["Maps/harbor map.png"]));
  answerImages();
  expect(await screen.findByText("Used in 2 notes")).toBeVisible();

  // Tab goes there in a browser; without layout the dialog finds nothing to tab to.
  act(() => screen.getByLabelText("Description").focus());
  await user.keyboard("Harbor at night{Enter}");

  expect(screen.queryByRole("dialog")).toBeNull();
  const link = "![Harbor at night](harbor%20map.png)";
  expect(noteText(text)).toBe(`# Night\n\nThe ship lands.${link}\n`);
  await waitFor(() => expect(text).toHaveFocus());

  await user.keyboard("{Control>}z{/Control}");
  expect(noteText(text)).toBe("# Night\n\nThe ship lands.\n");
  await user.keyboard("{Control>}y{/Control}");
  await user.keyboard("{Control>}s{/Control}");
  await waitFor(() => expect(saves).toEqual([source.replace("lands.", `lands.${link}`)]));
});

test("Arrows choose between files of one name, and the link names the chosen one by its path.", async () => {
  const { user, text } = await openPicker("See\n\n", 5);
  await user.keyboard("{Enter}");
  await user.keyboard("town");
  expect(active()).toHaveTextContent("Maps/East");
  await user.keyboard("{ArrowDown}");
  expect(active()).toHaveTextContent("Maps/West");
  expect(screen.getByRole("combobox")).toHaveAttribute("aria-activedescendant", active().id);
  await user.keyboard("{Enter}");
  expect(noteText(text)).toBe("See\n\n![[Maps/West/town.png]]");
  // The picture shows under its line, though it is named from the vault's root.
  await waitFor(() => expect(pictures).toContain("Maps/West/town.png"));
});

test("A PDF takes the selected words and a page; a page that is no number is refused and nothing goes in.", async () => {
  const { user, text } = await openPicker("Read the rules now", 5, 15);
  await user.keyboard("{Enter}");
  await user.keyboard("core");
  expect(screen.getByText("The link will read “the rules”.")).toBeVisible();
  const page = screen.getByLabelText("Page");
  for (const wrong of ["0", "-1", "12&x", "text"]) {
    fireEvent.change(page, { target: { value: wrong } });
    await user.click(screen.getByRole("button", { name: "Insert" }));
    expect(screen.getByRole("alert")).toHaveTextContent("A page is a whole number from 1 up. Nothing was inserted.");
  }
  expect(noteText(text)).toBe("Read the rules now");
  fireEvent.change(page, { target: { value: "12" } });
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Insert" }));
  expect(noteText(text)).toBe("Read [[Core rules.pdf#page=12|the rules]] now");
});

test("Escape puts nothing in and gives the text its focus back; a refused description says why and stays open.", async () => {
  const { user, text } = await openPicker("Text", 4);
  await user.keyboard("{Enter}");
  act(() => screen.getByLabelText("Description").focus());
  await user.keyboard("a`b");
  expect(screen.getByLabelText("Description")).toHaveValue("a`b");
  await user.keyboard("{Enter}");
  expect(screen.getByRole("alert")).toHaveTextContent("A description cannot hold");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(text).toHaveFocus());
  expect(noteText(text)).toBe("Text");
});

test.each([
  ["code", "```\ncode\n```\n", 6, /code/],
  ["indented code", "Text\n\n    code\n", 12, /code/],
  ["properties", "---\ntitle: x\n---\n", 8, /properties/],
  ["a comment", "a %%hidden%% b", 6, /comment/],
  ["a link's address", "[a](https://example.org) b", 10, /link/],
  ["HTML", "<div>\ntext\n</div>\n", 8, /HTML/],
])("Inside %s the menu says why nothing can be inserted.", async (_place, content, at, reason) => {
  const { user } = await openPicker(content, at);
  const item = screen.getByRole("button", { name: "Insert picture or PDF" });
  expect(item).toHaveAttribute("aria-disabled", "true");
  expect(item).toHaveAttribute("title", expect.stringMatching(reason));
  await user.click(item);
  expect(screen.queryByRole("combobox")).toBeNull();
});
