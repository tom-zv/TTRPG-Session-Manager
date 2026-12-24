import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { formatActionMarker } from "shared/domain/notes/actionMarker.js";
import { apiError } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { NoteMarkdown } from "./NoteMarkdown.js";

const cue = formatActionMarker({ label: "Song", effects: [{ type: "playlist", id: 3 }] });

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Serves the notes of a small vault and records which were read. */
function vault(notes: Record<string, string>) {
  const reads: string[] = [];
  server.use(http.get("/api/notes/note", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    reads.push(path);
    const content = notes[path];
    return content === undefined
      ? apiError(404, "Note not found")
      : HttpResponse.json({ path, content, hash: "h" });
  }));
  return reads;
}

const renderNote = (path: string, content: string, notePaths: string[], assetPaths: string[] = [], onRendered?: () => void) =>
  renderWithProviders(
    <NoteMarkdown path={path} content={content} notePaths={notePaths} assetPaths={assetPaths} onRendered={onRendered} />,
    { route: "/notes", sessionToken: "gm-token", user: testUser() },
  );

const embed = (title: string) => screen.getByRole("group", { name: `Embedded: ${title}` });

test("An embed shows the passage in place, with its own folder's notes and pictures, and one request for a note shown twice.", async () => {
  const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:vault-image");
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL: vi.fn() }));
  const images: string[] = [];
  server.use(http.get("/api/notes/asset", ({ request }) => {
    images.push(new URL(request.url).searchParams.get("path")!);
    return new HttpResponse("png", { headers: { "Content-Type": "image/png" } });
  }));
  const reads = vault({ "Inn/Tavern.md": "# Tavern\n## Rumours\n[[Captain]] ![map](Map.png)\n## Prices\ndear" });

  renderNote("Session.md", "![[Tavern#Rumours]]\n![[Tavern]]", ["Session.md", "Inn/Tavern.md", "Inn/Captain.md", "Captain.md"], ["Inn/Map.png"]);

  const passage = embed("Tavern › Rumours");
  await within(passage).findByRole("img", { name: "map" });
  expect(within(passage).getByRole("link", { name: "Captain" })).toHaveAttribute("href", "/notes?note=Inn%2FCaptain.md");
  expect(within(passage).queryByText("dear")).toBeNull();
  expect(images[0]).toBe("Inn/Map.png");
  expect(await within(embed("Tavern")).findByText("dear")).toBeVisible();
  expect(reads).toEqual(["Inn/Tavern.md"]);
});

test("A cue in an embed has no button and runs nothing.", async () => {
  vault({ "Tavern.md": `Sing ${cue} and [[Tavern|x]]` });
  renderNote("Session.md", "![[Tavern]]", ["Session.md", "Tavern.md"]);

  const passage = embed("Tavern");
  await userEvent.click(await within(passage).findByTitle(/^Plays/));
  expect(within(passage).queryByRole("button")).toBeNull();
});

test("An embed stops at its own passage, at a depth of three and in a sentence.", async () => {
  vault({
    "A.md": "![[B]]",
    "B.md": "![[A]]\n\n![[C]]",
    "C.md": "![[D]]",
    "D.md": "![[E]]",
    "E.md": "deep",
  });
  renderNote("A.md", "![[B]]\n\n![[A]]\n\nSee ![[E]] here.", ["A.md", "B.md", "C.md", "D.md", "E.md"]);

  expect(await within(embed("B")).findByText("Already shown here.")).toBeVisible();
  // The note inside itself, and again inside the note it embeds.
  await waitFor(() => expect(screen.getAllByText("Already shown here.")).toHaveLength(2));
  expect(await screen.findByText("Not shown: embeds are nested too deeply.")).toBeVisible();
  for (const link of screen.getAllByRole("link", { name: "E" })) expect(link).toHaveAttribute("href", "/notes?note=E.md");
  expect(screen.queryByText("deep")).toBeNull();
});

test("A missing heading, a deleted note and a failed read each keep the link, and a failed read can be tried again.", async () => {
  let fail = true;
  server.use(http.get("/api/notes/note", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    if (path === "Gone.md") return apiError(404, "Note not found");
    if (path === "Big.md") return apiError(413, "Note is larger than 1 MB");
    if (path === "Flaky.md" && fail) return apiError(500, "No");
    return HttpResponse.json({ path, content: "back again", hash: "h" });
  }));
  renderNote("S.md", "![[Big]]\n\n![[Gone]]\n\n![[Flaky]]\n\n![[Here#Nope]]", ["S.md", "Big.md", "Gone.md", "Flaky.md", "Here.md"]);

  expect(await screen.findByText("This note was deleted.")).toBeVisible();
  expect(screen.getByText("This note is too large to show here.")).toBeVisible();
  expect(await screen.findByText("No heading “Nope” in this note.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Gone" })).toBeVisible();
  fail = false;
  await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await within(embed("Flaky")).findByText("back again")).toBeVisible();
});

test("The note's own render is not told about what an embed holds.", async () => {
  vault({ "Tavern.md": `# Rumours\n${cue}` });
  const onRendered = vi.fn();
  const { container } = renderNote("S.md", "![[Tavern]]", ["S.md", "Tavern.md"], [], onRendered);

  await screen.findByRole("heading", { name: "Rumours" });
  await waitFor(() => expect(onRendered).toHaveBeenCalledTimes(1));
  expect(container.querySelectorAll("[data-heading-line], [data-cue-range]")).toHaveLength(0);
});

test("One open note shows fifty embeds and links the rest.", async () => {
  vault({ "A.md": "text" });
  renderNote("S.md", Array.from({ length: 52 }, () => "![[A]]").join("\n\n"), ["S.md", "A.md"]);

  expect(await screen.findAllByText("text")).toHaveLength(50);
  expect(screen.getAllByText("Not shown: this note has too many embeds.")).toHaveLength(2);
});
