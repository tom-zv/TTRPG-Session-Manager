import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NoteImagesDTO, NoteOperationsDTO, NoteTrashPreviewDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentUrl, RouterProbe } from "src/test/routerProbe.js";
import { Notes } from "./Notes.js";

const vaultId = "fixture-vault";
const tree: NoteTreeDTO = { configured: true, vaultId, truncated: false, assets: [], notes: [{ path: "Log.md" }, { path: "Town.md" }] };
let images: NoteImagesDTO;
let operations: NoteOperationsDTO;
let scans: number;
let pictures: string[];
let previews: unknown[];

/** Brings elements into view, which jsdom never does by itself. */
const observed = new Map<Element, () => void>();
class FakeIntersectionObserver {
  constructor(private readonly callback: IntersectionObserverCallback) {}
  observe(target: Element) {
    observed.set(target, () => this.callback([{ isIntersecting: true, target } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver));
  }
  disconnect() {}
}

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
  localStorage.clear();
  observed.clear();
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  scans = 0;
  pictures = [];
  previews = [];
  operations = { vaultId, mover: "obsidian", setupProblems: [], trashProblems: [], operation: null };
  const image = { size: 45_000, modifiedAt: "2026-12-01T10:00:00.000Z" };
  images = {
    vaultId, complete: true, incompleteReason: null,
    images: [
      { ...image, path: "Maps/cave.png", uses: [] },
      { ...image, path: "Maps/ruin.png", uses: [] },
      {
        ...image, path: "Maps/town.png",
        uses: [{ path: "Log.md", line: 3, excerpt: "![[town.png]]" }, { path: "Town.md", line: 1, excerpt: "![[town.png]]" }, { path: "Board.canvas", line: 0, excerpt: "Maps/town.png" }],
      },
    ],
  };
  server.use(
    http.get("/api/notes/tree", () => json(tree)),
    http.get("/api/notes/operations", () => json(operations)),
    http.get("/api/notes/note", ({ request }) => json({ path: new URL(request.url).searchParams.get("path")!, content: "Text", hash: "hash" })),
    http.get("/api/notes/images", () => {
      scans++;
      return json(images);
    }),
    http.get("/api/notes/asset", ({ request }) => {
      pictures.push(new URL(request.url).searchParams.get("path")!);
      return json({}, 404);
    }),
    http.post("/api/notes/operations/preview", async ({ request }) => {
      const body = await request.json() as { sources: string[] };
      previews.push(body);
      return json({
        kind: "trash", id: "op-1", affected: body.sources, links: [], warnings: [], blockers: [], needsSetup: false,
        entries: body.sources.map(path => ({ path, kind: "image", notes: 0, images: 1, others: 0, folders: 0 })),
      } satisfies NoteTrashPreviewDTO);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function openImages() {
  const user = userEvent.setup();
  renderWithProviders(<><Notes /><RouterProbe /></>, { route: "/notes", user: testUser({ isGm: true }) });
  await user.click(await screen.findByRole("button", { name: "More" }));
  await user.click(await screen.findByRole("menuitem", { name: "Images" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Images" }));
  await dialog.findByRole("list", { name: "Images" });
  return { user, dialog };
}

test("Unused images are listed first, none chosen, and the chosen ones are asked about together", async () => {
  const { user, dialog } = await openImages();
  const boxes = dialog.getAllByRole("checkbox");
  expect(boxes).toHaveLength(2);
  for (const box of boxes) expect(box).not.toBeChecked();
  await user.click(dialog.getByRole("button", { name: "Move to trash" }));
  expect(previews).toEqual([]);
  for (const box of boxes) await user.click(box);
  await user.click(dialog.getByRole("button", { name: "Move to trash (2)" }));
  const asked = within(await screen.findByRole("dialog", { name: "Move 2 files to trash" }));
  expect(await asked.findByText("No other note links to it.")).toBeVisible();
  expect(previews).toEqual([{ kind: "trash", vaultId, sources: ["Maps/cave.png", "Maps/ruin.png"] }]);
  expect(scans).toBe(1);
});

test("A chosen image that the filter hides is not sent", async () => {
  const { user, dialog } = await openImages();
  const filter = dialog.getByRole("button", { name: "Possibly unused" });
  await user.click(filter);
  await user.click(dialog.getByRole("checkbox", { name: /town\.png/ }));
  await user.click(dialog.getByRole("checkbox", { name: /cave\.png/ }));
  await user.click(filter);
  await user.click(dialog.getByRole("button", { name: "Move to trash (1)" }));
  await waitFor(() => expect(previews).toEqual([expect.objectContaining({ sources: ["Maps/cave.png"] })]));
});

test("The uses of an image open their note", async () => {
  const { user, dialog } = await openImages();
  await user.click(dialog.getByRole("button", { name: "Possibly unused" }));
  await user.click(dialog.getByText("Used in 2 notes and 1 canvas"));
  expect(dialog.queryByRole("button", { name: /Board\.canvas/ })).toBeNull();
  await user.click(dialog.getByRole("button", { name: "Town.md, line 1" }));
  await waitFor(() => expect(currentUrl()).toContain("note=Town.md"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("When something could not be read no image is called unused", async () => {
  images = { ...images, complete: false, incompleteReason: "Secret.md cannot be read" };
  const { dialog } = await openImages();
  expect(dialog.getByText(/Secret\.md cannot be read/)).toBeVisible();
  expect(dialog.queryByText("Possibly unused")).toBeNull();
  expect(dialog.getAllByText("Use unknown").length).toBeGreaterThan(1);
});

test("A picture is loaded only once it comes into view", async () => {
  await openImages();
  expect(pictures).toEqual([]);
  act(() => [...observed.values()][1]!());
  await waitFor(() => expect(pictures).toEqual(["Maps/ruin.png"]));
});

test("Without a backup folder the images are shown and cannot be chosen", async () => {
  operations.trashProblems = ["No backup folder is set"];
  const { dialog } = await openImages();
  expect(await dialog.findByText(/No backup folder is set/)).toBeVisible();
  for (const box of dialog.getAllByRole("checkbox")) expect(box).toBeDisabled();
});
