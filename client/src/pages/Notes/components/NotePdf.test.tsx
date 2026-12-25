import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { NoteTreeDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { Notes } from "./Notes.js";

const tree: NoteTreeDTO = {
  configured: true, vaultId: "fixture-vault", truncated: false, assets: [], notes: [{ path: "Log.md" }, { path: "Town.md" }],
  pdfs: ["A/Map.pdf", "B/Map.pdf", "Rules/Core rules.pdf"],
};
const NOTE = "/notes?note=Log.md";
let content: string;
let asked: string[];
let blobs: Blob[];
const revokeObjectURL = vi.fn();

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  localStorage.clear();
  asked = [];
  blobs = [];
  revokeObjectURL.mockClear();
  vi.stubGlobal("URL", Object.assign(class extends URL {}, {
    createObjectURL: (blob: Blob) => `blob:${blobs.push(blob)}`,
    revokeObjectURL,
  }));
  server.use(
    http.get("/api/notes/tree", () => json(tree)),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path")!;
      return json({ path, content: path === "Log.md" ? content : "Text", hash: "hash" });
    }),
    http.get("/api/notes/asset", ({ request }) => {
      asked.push(new URL(request.url).searchParams.get("path")!);
      // The type a browser would run as a page, if the client believed it.
      return HttpResponse.text("%PDF-1.4", { headers: { "Content-Type": "text/html" } });
    }),
  );
});

const renderNotes = () => renderWithProviders(<><Notes /><RouterProbe /></>, { route: NOTE, user: testUser({ isGm: true }) });
const dialog = () => screen.getByRole("dialog");

test("A link to a page of a PDF opens it there over the note, and Back closes it and lets the document go.", async () => {
  content = "Text [[Core rules.pdf#page=12&zoom=400|the rules]] after";
  renderNotes();

  fireEvent.click(await screen.findByRole("link", { name: "the rules" }));
  expect(await screen.findByTitle("Core rules.pdf")).toHaveAttribute("src", "blob:1#page=12");
  expect(asked).toEqual(["Rules/Core rules.pdf"]);
  expect(blobs[0]!.type).toBe("application/pdf");
  expect(within(dialog()).getByRole("link", { name: "Open in new tab" })).toHaveAttribute("href", "blob:1#page=12");
  expect(within(dialog()).getByRole("link", { name: "Download" })).toHaveAttribute("download", "Core rules.pdf");
  expect(revokeObjectURL).not.toHaveBeenCalled();

  await go(-1);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(currentUrl()).toBe(NOTE);
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:1");
  expect(screen.getByRole("link", { name: "the rules" })).toBeVisible();
});

test("Closing a PDF takes one step back, gives the link the focus and stays on the note.", async () => {
  const user = userEvent.setup();
  content = "[the rules](Rules/Core%20rules.pdf#page=3)";
  renderNotes();
  await user.click(await screen.findByRole("link", { name: "the rules" }));
  expect(await screen.findByTitle("Core rules.pdf")).toHaveAttribute("src", "blob:1#page=3");

  await user.keyboard("{Escape}");

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(currentUrl()).toBe(NOTE);
  await waitFor(() => expect(screen.getByRole("link", { name: "the rules" })).toHaveFocus());
});

test("Two PDFs of one name ask which, and a missing one is no link.", async () => {
  const user = userEvent.setup();
  content = "[[Map.pdf#page=2]] and [[Gone.pdf]]";
  renderNotes();

  await user.click(await screen.findByRole("link", { name: "Map.pdf, page 2" }));
  expect(screen.queryByRole("link", { name: /Gone/ })).toBeNull();
  expect(screen.getByText(/Gone\.pdf/)).toHaveTextContent("(missing PDF)");
  const chooser = await screen.findByRole("dialog", { name: "Which PDF?" });
  await user.click(within(chooser).getByRole("button", { name: /B/ }));

  expect(await screen.findByTitle("Map.pdf")).toHaveAttribute("src", "blob:1#page=2");
  expect(asked).toEqual(["B/Map.pdf"]);
});

test("A PDF that cannot be read says why.", async () => {
  server.use(http.get("/api/notes/asset", () => apiError(415, "This file is not a PDF")));
  content = "[[Core rules.pdf]]";
  renderNotes();
  fireEvent.click(await screen.findByRole("link", { name: "Core rules.pdf" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Core rules.pdf could not be shown: This file is not a PDF");
  expect(blobs).toEqual([]);
});

test("A browser without a PDF viewer keeps the two links.", async () => {
  Object.defineProperty(navigator, "pdfViewerEnabled", { value: false, configurable: true });
  onTestFinished(() => { Reflect.deleteProperty(navigator, "pdfViewerEnabled"); });
  content = "[[Core rules.pdf]]";
  renderNotes();
  fireEvent.click(await screen.findByRole("link", { name: "Core rules.pdf" }));
  expect(await screen.findByRole("link", { name: "Download" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Open in new tab" })).toBeVisible();
  expect(screen.queryByTitle("Core rules.pdf")).toBeNull();
});
