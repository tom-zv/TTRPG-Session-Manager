import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import type { NoteTreeDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { noteText } from "src/test/noteText.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { NOTE_KEYS } from "../api/query/keys.js";
import { Notes } from "./Notes.js";

const tree: NoteTreeDTO = {
  configured: true, vaultId: "fixture-vault", truncated: false,
  notes: [{ path: "Log.md" }],
  assets: ["A/town.png", "B/town.png", "Maps/harbor map.png"],
};
let file: { path: string; content: string; hash: string };
let saves: { ifMatch: string | null; text: string }[];

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  localStorage.clear();
  localStorage.setItem("ttrpg:notes:autosave", "off");
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: () => "blob:picture", revokeObjectURL: () => {} }));
  saves = [];
  server.use(
    http.get("/api/notes/tree", () => json(tree)),
    http.get("/api/notes/note", () => json(file)),
    http.put("/api/notes/note", async ({ request }) => {
      const ifMatch = request.headers.get("If-Match");
      const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await request.arrayBuffer());
      saves.push({ ifMatch, text });
      if (ifMatch !== `"${file.hash}"`) return apiError(412, "The note changed");
      file = { ...file, content: text, hash: `hash-${saves.length}` };
      return json(file);
    }),
    http.get("/api/notes/asset", () => HttpResponse.arrayBuffer(new ArrayBuffer(8), { headers: { "Content-Type": "image/png" } })),
  );
});

function renderNote(content: string) {
  file = { path: "Log.md", content, hash: "hash-0" };
  renderWithProviders(<Notes />, { route: "/notes?note=Log.md", user: testUser({ isGm: true }) });
  return userEvent.setup();
}
const describeButtons = () => screen.findAllByRole("button", { name: /^Edit description/ });
const dialog = () => within(screen.getByRole("dialog", { name: "Edit description" }));

test("In the reader a picture gets a description at its width, only its own text is saved, and Undo takes it back.", async () => {
  const source = "\uFEFF# Night\r\n\r\n![[A/town.png]] and ![[harbor map.png|300]]\r\n";
  const user = renderNote(source);
  expect(await screen.findByRole("img", { name: "harbor map.png" })).toHaveAttribute("width", "300");

  await user.click((await describeButtons())[1]!);
  const field = dialog().getByLabelText("Description of harbor map.png");
  await waitFor(() => expect(field).toHaveFocus());
  expect(field).toHaveValue("");
  await user.keyboard("Harbor at night{Enter}");

  const described = source.replace("![[harbor map.png|300]]", "![Harbor at night|300](harbor%20map.png)");
  await waitFor(() => expect(saves).toEqual([{ ifMatch: '"hash-0"', text: described }]));
  expect(await screen.findByRole("img", { name: "Harbor at night" })).toHaveAttribute("width", "300");
  expect(screen.queryByRole("dialog")).toBeNull();

  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(saves.at(-1)!.text).toBe(source));
});

test("An empty description takes the words away, and an unwritable one says why without saving.", async () => {
  const user = renderNote("![Old](Maps/harbor%20map.png)");
  await user.click(await screen.findByRole("button", { name: "Edit description of Old" }));
  const field = dialog().getByLabelText("Description of harbor map.png");
  expect(field).toHaveValue("Old");
  await user.clear(field);
  await user.type(field, "a`b{Enter}");
  expect(dialog().getByRole("alert")).toHaveTextContent("A description cannot hold");
  await user.clear(field);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(saves.map(save => save.text)).toEqual(["![](Maps/harbor%20map.png)"]));
});

test("A note changed on disk meanwhile is not overwritten.", async () => {
  const user = renderNote("![[harbor map.png]]");
  await user.click((await describeButtons())[0]!);
  file = { ...file, content: "Newer ![[harbor map.png]]", hash: "hash-newer" };
  await user.type(dialog().getByLabelText("Description of harbor map.png"), "Harbor{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent(/changed/);
  expect(saves.map(save => save.ifMatch)).toEqual(['"hash-0"']);
  expect(file.content).toBe("Newer ![[harbor map.png]]");
});

test("A newer version loaded under the open dialog is not described at the old place.", async () => {
  file = { path: "Log.md", content: "![[harbor map.png]]", hash: "hash-0" };
  const { queryClient } = renderWithProviders(<Notes />, { route: "/notes?note=Log.md", user: testUser({ isGm: true }) });
  const user = userEvent.setup();
  await user.click((await describeButtons())[0]!);
  file = { ...file, content: "![[A/town.png]] ![[harbor map.png]]", hash: "hash-newer" };
  act(() => queryClient.setQueryData(NOTE_KEYS.note("Log.md"), file));
  await user.type(dialog().getByLabelText("Description of harbor map.png"), "Harbor{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent(/changed/);
  expect(saves).toEqual([]);
});

test("Pictures from outside the vault and ones that are a link have no description to edit; an unclear one says why.", async () => {
  const user = renderNote("![out](https://example.org/a.png) [![in|80](Maps/harbor%20map.png)](https://example.org) ![[gone.png]]\n\n![[town.png]]");
  expect(await screen.findByRole("img", { name: "in" })).toHaveAttribute("width", "80");
  const buttons = await describeButtons();
  expect(buttons).toHaveLength(1);
  await user.click(buttons[0]!);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await screen.findByRole("alert")).toHaveTextContent("Several pictures of the vault have this name");
});

test("In the editor the preview's button changes the draft in one undo step.", async () => {
  const user = renderNote("Text\r\n\r\n  ![[harbor map.png]]\r\nEnd");
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const text = await screen.findByRole("textbox", { name: "Note text" });
  await user.click((await describeButtons())[0]!);
  const field = dialog().getByLabelText("Description of harbor map.png");
  await waitFor(() => expect(field).toHaveFocus());
  await user.keyboard("Harbor{Enter}");
  expect(noteText(text)).toBe("Text\n\n  ![Harbor](harbor%20map.png)\nEnd");
  await waitFor(() => expect(text).toHaveFocus());
  await act(() => user.keyboard("{Control>}z{/Control}"));
  expect(noteText(text)).toBe("Text\n\n  ![[harbor map.png]]\nEnd");
  expect(saves).toEqual([]);
});
