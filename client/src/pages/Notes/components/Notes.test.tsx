import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test } from "vitest";
import type { NoteDTO, NoteTreeDTO } from "shared/DTO/notes/types.js";
import { apiError, json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { currentUrl, go, RouterProbe } from "src/test/routerProbe.js";
import { Notes } from "./Notes.js";

const atlas = "Campaign/Atlas & Coast.md";
const session = "Campaign/Archive/Session One.md";
const overview = "Overview.md";
const tree: NoteTreeDTO = {
  configured: true,
  notes: ["Atlas Primer.md", session, atlas, overview, "Vault Atlas/Sidebar.md"].map(path => ({ path })),
  assets: [],
  truncated: false,
};

const noteUrl = (path: string) => "/notes?" + new URLSearchParams({ note: path }).toString();
const noteDto = (path: string, content: string): NoteDTO => ({ path, content, hash: "fixture-hash" });
const treeResponse = () => http.get("/api/notes/tree", () => json(tree));
const reader = () => within(screen.getByRole("region", { name: "Selected note" }));

const renderNotes = (route = "/notes", isGm = true) =>
  renderWithProviders(
    <>
      <Notes />
      <RouterProbe />
    </>,
    { route, user: testUser({ isGm }) },
  );

test("A player sees that notes are GM only and no notes request is made.", async () => {
  const requests: string[] = [];
  server.use(
    http.get("/api/notes/tree", ({ request }) => {
      requests.push(request.url);
      return json(tree);
    }),
    http.get("/api/notes/note", ({ request }) => {
      requests.push(request.url);
      return json(noteDto(overview, "GM notes"));
    }),
  );
  renderNotes(noteUrl(overview), false);

  expect(await screen.findByText("Notes are for the GM.")).toBeVisible();
  expect(screen.queryByRole("searchbox", { name: "Filter notes" })).not.toBeInTheDocument();
  expect(requests).toEqual([]);
});

test("When no vault is configured the page explains how to set one up.", async () => {
  server.use(http.get("/api/notes/tree", () => json({ ...tree, configured: false, notes: [] })));
  renderNotes();

  expect(await screen.findByText("NOTES_VAULT_DIR")).toBeVisible();
  expect(screen.getByText("server/.env")).toBeVisible();
});

test("The tree lists the vault's notes grouped by folder.", async () => {
  const user = userEvent.setup();
  server.use(treeResponse());
  renderNotes();

  const finder = within(await screen.findByRole("region", { name: "Vault notes" }));
  const campaign = finder.getByText("Campaign", { selector: "summary" });
  const campaignFolder = campaign.closest("details")!;
  expect(campaignFolder).not.toHaveAttribute("open");
  await user.click(campaign);
  expect(campaignFolder).toHaveAttribute("open");
  expect(within(campaignFolder).getByRole("button", { name: "Atlas & Coast.md" })).toBeVisible();
  const archive = within(campaignFolder).getByText("Archive", { selector: "summary" });
  await user.click(archive);
  expect(within(archive.closest("details")!).getByRole("button", { name: "Session One.md" })).toBeVisible();
  expect(within(campaignFolder).queryByRole("button", { name: "Overview.md" })).not.toBeInTheDocument();
  expect(finder.getByRole("button", { name: "Overview.md" })).toBeVisible();
});

test("Typing in the filter narrows the list to notes whose name matches, ignoring case.", async () => {
  const user = userEvent.setup();
  server.use(treeResponse());
  renderNotes();

  await user.type(await screen.findByRole("searchbox", { name: "Filter notes" }), "aTLAs");

  const finder = within(screen.getByRole("region", { name: "Vault notes" }));
  expect(finder.getByRole("button", { name: "Atlas & Coast.md, Campaign" })).toBeVisible();
  expect(finder.getByRole("button", { name: "Atlas Primer.md" })).toBeVisible();
  expect(finder.getAllByRole("button")).toHaveLength(2);
});

test("Selecting a note shows its text and puts the note in the address.", async () => {
  const user = userEvent.setup();
  server.use(
    treeResponse(),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path");
      return path === atlas || path === overview
        ? json(noteDto(path, path === atlas ? "# Atlas and Coast" : "# Overview"))
        : apiError(404, "Note not found");
    }),
  );
  renderNotes();

  await user.click(await screen.findByRole("button", { name: "Overview.md" }));
  expect(await reader().findByText("# Overview")).toBeVisible();
  expect(currentUrl()).toBe(noteUrl(overview));

  await user.click(screen.getByText("Campaign", { selector: "summary" }));
  const atlasButton = screen.getByRole("button", { name: "Atlas & Coast.md" });
  await user.click(atlasButton);
  expect(await reader().findByText("# Atlas and Coast")).toBeVisible();
  expect(atlasButton).toHaveAttribute("aria-current", "true");
  expect(currentUrl()).toBe(noteUrl(atlas));

  await go(-1);
  expect(await reader().findByText("# Overview")).toBeVisible();
  expect(currentUrl()).toBe(noteUrl(overview));
});

test("Opening the page with a note in the address shows that note.", async () => {
  server.use(
    treeResponse(),
    http.get("/api/notes/note", ({ request }) => {
      const path = new URL(request.url).searchParams.get("path");
      return path === session ? json(noteDto(path, "# Session One")) : apiError(404, "Note not found");
    }),
  );
  renderNotes(noteUrl(session));

  expect(await screen.findByText("# Session One")).toBeVisible();
});

test("Selecting a note again fetches the file again, so changed content shows.", async () => {
  const user = userEvent.setup();
  let content = "# Before editing";
  server.use(treeResponse(), http.get("/api/notes/note", () => json(noteDto(overview, content))));
  renderNotes();

  const button = await screen.findByRole("button", { name: "Overview.md" });
  await user.click(button);
  expect(await reader().findByText("# Before editing")).toBeVisible();

  content = "# After editing";
  await user.click(button);
  expect(await reader().findByText("# After editing")).toBeVisible();
});

test("A note that cannot be loaded shows the server's message.", async () => {
  server.use(treeResponse(), http.get("/api/notes/note", () => apiError(404, "Note not found")));
  renderNotes(noteUrl(overview));

  expect(await screen.findByRole("alert")).toHaveTextContent("Note not found");
});

test("After going to another page and back, the page shows the same note.", async () => {
  const user = userEvent.setup();
  let content = "# Before switching pages";
  let vault = tree;
  server.use(
    http.get("/api/notes/tree", () => json(vault)),
    http.get("/api/notes/note", () => json(noteDto(overview, content))),
  );
  renderNotes();
  await user.click(await screen.findByRole("button", { name: "Overview.md" }));
  expect(await reader().findByText("# Before switching pages")).toBeVisible();

  await go("/compendium?section=items");
  expect(currentUrl()).toBe("/compendium?section=items");
  content = "# After switching pages";
  vault = { ...tree, notes: [...tree.notes, { path: "New note.md" }] };
  await go("/notes");

  expect(await reader().findByText("# After switching pages")).toBeVisible();
  expect(await screen.findByRole("button", { name: "New note.md" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Overview.md" })).toHaveAttribute("aria-current", "true");
  expect(currentUrl()).toBe(noteUrl(overview));
});
