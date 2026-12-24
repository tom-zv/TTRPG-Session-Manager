import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { findPassageRange } from "shared/domain/notes/linkTarget.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { NoteMarkdown } from "./NoteMarkdown.js";

const showPassage = (content: string, fragment: string) =>
  renderWithProviders(
    <NoteMarkdown
      path="Tavern.md"
      content={content}
      notePaths={["Tavern.md"]}
      assetPaths={[]}
      passage={{ range: findPassageRange(content, fragment) }}
    />,
    { route: "/notes", sessionToken: "gm-token", user: testUser() },
  );

const shown = (container: HTMLElement) => container.textContent?.replace(/\s+/g, " ").trim();

test("A heading inside a column keeps only its section, and a link defined outside it still works.", () => {
  const { container } = showPassage([
    "# Tavern",
    '<div class="column-layout">',
    '<div class="left-column">',
    "",
    "## Rumours",
    "",
    "Ask [the clerk][clerk].",
    "",
    "</div>",
    "</div>",
    "",
    "## Prices",
    "",
    "Ale is dear.",
    "",
    "[clerk]: https://example.test/clerk",
  ].join("\n"), "Rumours");

  expect(screen.getByRole("heading", { level: 2, name: "Rumours" })).toBeVisible();
  expect(screen.getByRole("link", { name: "the clerk" })).toHaveAttribute("href", "https://example.test/clerk");
  expect(shown(container)).toBe("Rumours Ask the clerk.");
});

test("A block in a list shows its item with what is nested in it, numbered as in the note.", () => {
  const content = ["1. rope", "2. crate ^crate", "   - nails", "3. oar"].join("\n");
  const { container } = showPassage(content, "^crate");

  expect(shown(container)).toBe("crate nails");
  expect(container.querySelector("ol")).toHaveAttribute("start", "2");
});

test("A long preview stops after a number of blocks and says so.", () => {
  const { container } = renderWithProviders(
    <NoteMarkdown path="Tavern.md" content={"one\n\ntwo\n\nthree"} notePaths={[]} assetPaths={[]} passage={{ range: null, limit: 2 }} />,
    { route: "/notes", sessionToken: "gm-token", user: testUser() },
  );

  expect(shown(container)).toBe("one two The preview stops here. Open the note to read the rest.");
});

test("Nothing in a passage can be found again by the note around it.", () => {
  const { container } = showPassage(
    ["## Here", "", "> [!note] Tide", "> [[Tavern]] and text", "", "| a |", "| - |", "| 1 |", "", "```action", "```"].join("\n"),
    "Here",
  );

  const marked = [...container.querySelectorAll("*")].flatMap(element =>
    element.getAttributeNames().filter(name => /^data-(source|heading|block|text|span|cue-range)/.test(name)));
  expect(marked).toEqual([]);
});
