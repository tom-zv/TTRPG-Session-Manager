import { undo } from "@codemirror/commands";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test } from "vitest";
import type { NoteTreeDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { editorOf, noteText, selectNoteText, setNoteText } from "src/test/noteText.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { Notes } from "../Notes.js";

test("Copy only selected open tasks once, leaving the draft for manual save and Undo", async () => {
  installLayoutApis();
  installMatchMedia(1280);
  const user = userEvent.setup();
  const files = new Map([
    ["Session 3.md", "Intro"],
    ["Session 2.md", "- [ ] Ask Mira\n- [x] Paid\n* [ ] Find **spy**\n\n~~~md\n- [ ] Example\n~~~"],
    ["Earlier.md", "- [ ] Other"],
  ]);
  const tree: NoteTreeDTO = {
    configured: true, vaultId: "fixture-vault", truncated: false,
    notes: [...files.keys()].map(path => ({ path })), assets: [], pdfs: [],
  };
  server.use(
    http.get("/api/notes/tree", () => json(tree)),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json({ path, content: files.get(path), hash: "hash-0" });
    }),
  );
  renderWithProviders(<Notes />, { route: "/notes?note=Session+3.md", user: testUser() });
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const text = await screen.findByRole("textbox", { name: "Note text" });
  const draft = "Intro with unsaved edits";
  setNoteText(text, draft);
  selectNoteText(text, 0, 5);

  async function open() {
    await user.click(screen.getByRole("button", { name: "Insert" }));
    await user.click(screen.getByRole("button", { name: "Copy open tasks…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Copy open tasks" }));
    expect(await dialog.findAllByRole("checkbox")).toHaveLength(2);
    return dialog;
  }

  const dialog = await open();
  const source = dialog.getByRole("combobox", { name: "Previous note" });
  expect(source).toHaveValue("Session 2.md");
  await user.click(dialog.getByRole("checkbox", { name: /Ask Mira/ }));
  await user.selectOptions(source, "Earlier.md");
  expect(await dialog.findByRole("checkbox", { name: /Other/ })).not.toBeChecked();
  await user.selectOptions(source, "Session 2.md");
  await user.click(await dialog.findByRole("checkbox", { name: /Find/ }));
  await user.click(dialog.getByRole("button", { name: "Copy to end" }));
  await waitFor(() => expect(text).toHaveFocus());
  expect(noteText(text)).toBe(draft + "\n\nFrom [[Session 2]]\n\n* [ ] Find **spy**");
  expect(screen.getByText(/waits for your first save/)).toBeInTheDocument();

  const again = await open();
  expect(again.getByRole("checkbox", { name: /Find/ })).toBeDisabled();
  expect(again.getByRole("checkbox", { name: /Ask Mira/ })).toBeEnabled();
  await user.click(again.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(text).toHaveFocus());
  act(() => { undo(editorOf(text)); });
  expect(noteText(text)).toBe(draft);
});
