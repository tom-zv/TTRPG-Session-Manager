import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, expect, test, vi } from "vitest";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { NoteMarkdown } from "./NoteMarkdown.js";
import { NoteLinkContext, PREVIEW_DELAY } from "./NotePreview.js";

let reads: string[];
beforeEach(() => {
  installLayoutApis();
  installMatchMedia();
  reads = [];
  server.use(http.get("/api/notes/note", ({ request }) => {
    const path = new URL(request.url).searchParams.get("path")!;
    reads.push(path);
    return HttpResponse.json({ path, content: "## Secrets\nThe cellar floods.\n## Other\nno [[Tavern]]", hash: "h" });
  }));
});

const onOpenBeside = vi.fn();

const renderLink = () =>
  renderWithProviders(
    <NoteLinkContext.Provider value={{ onOpenBeside }}>
      <textarea aria-label="Draft" />
      <NoteMarkdown
        path="Session.md"
        content="Ask [[Captain#Secrets]] about [a site](https://example.test) and [[Nobody]]."
        notePaths={["Session.md", "NPCs/Captain.md", "Tavern.md"]}
        assetPaths={[]}
      />
    </NoteLinkContext.Provider>,
    { route: "/notes", sessionToken: "gm-token", user: testUser() },
  );

const rest = () => new Promise(resolve => setTimeout(resolve, PREVIEW_DELAY + 100));
const captain = () => screen.getByRole("link", { name: "Captain" });
const preview = () => screen.queryByRole("dialog", { name: "Preview of Captain › Secrets" });

test("A pointer that passes over a link reads nothing; one that rests shows the passage, and Escape leaves an editor its focus.", async () => {
  const user = userEvent.setup();
  renderLink();
  await user.hover(captain());
  await user.unhover(captain());
  await rest();
  expect(reads).toEqual([]);

  screen.getByRole("textbox", { name: "Draft" }).focus();
  await user.hover(captain());
  const shown = within(await screen.findByRole("dialog", { name: "Preview of Captain › Secrets" }));
  expect(await shown.findByText("The cellar floods.")).toBeVisible();
  expect(shown.queryByText(/^no/)).toBeNull();
  expect(shown.getByText("NPCs")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Draft" })).toHaveFocus();

  await user.keyboard("{Escape}");
  expect(preview()).toBeNull();
  expect(screen.getByRole("textbox", { name: "Draft" })).toHaveFocus();
});

test("After Escape with the pointer on the preview, resting on the link again opens it.", async () => {
  const user = userEvent.setup();
  renderLink();
  await user.hover(captain());
  await user.hover(await screen.findByText("The cellar floods."));
  await user.keyboard("{Escape}");
  expect(preview()).toBeNull();

  await user.hover(screen.getByRole("textbox", { name: "Draft" }));
  await user.hover(captain());
  await waitFor(() => expect(preview()).not.toBeNull());
});

test("From the keyboard, Tab goes through Open and Open beside and on, and Escape keeps the focus on the link.", async () => {
  const user = userEvent.setup();
  renderLink();
  screen.getByRole("textbox", { name: "Draft" }).focus();
  await user.tab();
  expect(captain()).toHaveFocus();
  await waitFor(() => expect(preview()).not.toBeNull());

  await user.tab();
  expect(screen.getByRole("button", { name: "Open" })).toHaveFocus();
  await user.tab({ shift: true });
  expect(captain()).toHaveFocus();
  await user.tab();
  await user.tab();
  expect(screen.getByRole("button", { name: "Open beside" })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole("link", { name: "a site" })).toHaveFocus();
  await waitFor(() => expect(preview()).toBeNull());

  await user.tab({ shift: true });
  await waitFor(() => expect(preview()).not.toBeNull());
  await user.tab();
  await user.keyboard("{Escape}");
  expect(captain()).toHaveFocus();
  await rest();
  expect(preview()).toBeNull();
});

test("Open beside takes the note and its passage along, and a missing note has no preview.", async () => {
  const user = userEvent.setup();
  renderLink();
  await user.hover(screen.getByText("Nobody", { exact: false }));
  await rest();
  expect(screen.queryByRole("dialog")).toBeNull();

  await user.hover(captain());
  await user.click(await screen.findByRole("button", { name: "Open beside" }));
  expect(onOpenBeside).toHaveBeenCalledExactlyOnceWith("NPCs/Captain.md", "Secrets");
  expect(preview()).toBeNull();
});

test("Leaving a link cancels the read of a preview that no longer wants it.", async () => {
  const user = userEvent.setup();
  let cancelled = false;
  server.use(http.get("/api/notes/note", ({ request }) => new Promise<never>(() => {
    request.signal.addEventListener("abort", () => { cancelled = true; });
  })));
  renderLink();

  await user.hover(captain());
  await screen.findByText("Loading…");
  await user.unhover(captain());
  await waitFor(() => expect(cancelled).toBe(true));
});
