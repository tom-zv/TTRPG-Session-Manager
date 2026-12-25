import { expect, test } from "vitest";
import { findPassageLine, findPassageRange, parsePageNumber, passageHash, readPassageHash } from "./linkTarget.js";

const lines = (...text: string[]) => text.join("\r\n");

test("A passage is written into a URL hash once, and a hash that does not decode is taken as written.", () => {
  expect(passageHash("North#Secrets (old)")).toBe("#North%23Secrets%20%28old%29");
  expect(readPassageHash(passageHash("North#Secrets (old)"))).toBe("North#Secrets (old)");
  expect(readPassageHash("#%5Edock")).toBe("^dock");
  expect(readPassageHash("#100%")).toBe("100%");
  expect(readPassageHash("")).toBeUndefined();
});

test("A heading is found ignoring case, punctuation and spaces, the first in the note unless a parent is named.", () => {
  const note = lines(
    "\uFEFF---", "# Secrets in frontmatter", "---",
    "# North", "## Secrets", "%%", "## Hidden", "%%", "```", "## Fenced", "```",
    "# South", "## Secrets", "## The **Dock**, [[Market|the square]] %%ttrpg Bell :: sfx:4%% ##",
  );
  expect(findPassageLine(note, "secrets")).toBe(5);
  expect(findPassageLine(note, "South#Secrets")).toBe(13);
  expect(findPassageLine(note, "north#  SECRETS!")).toBe(5);
  expect(findPassageLine(note, "the dock the square")).toBe(14);
  expect(findPassageLine(note, "South#North")).toBeNull();
  expect(findPassageLine(note, "Hidden")).toBeNull();
  expect(findPassageLine(note, "Fenced")).toBeNull();
  expect(findPassageLine(note, "Secrets in frontmatter")).toBeNull();
  expect(findPassageLine(note, "#")).toBeNull();
});

test("A block ID finds its own line, or the block above when it stands alone.", () => {
  const note = lines(
    "Intro ^intro", "",
    "- one", "- two ^two", "", "- three", "", "^list", "",
    "> quoted", ">", "> more", "", "^quote", "",
    "| a |", "| - |", "| 1 |", "", "^table", "",
    "```", "code ^incode", "", "tail", "```", "", "^fence", "",
    "%% ^commented %%", "`text ^inline`", "",
    "- Gemmy", "    Paperclip", "    ^in-item", "- Unhelpful assistant",
  );
  expect(findPassageLine(note, "^intro")).toBe(1);
  expect(findPassageLine(note, "^TWO")).toBe(4);
  expect(findPassageLine(note, "^list")).toBe(3);
  expect(findPassageLine(note, "^quote")).toBe(10);
  expect(findPassageLine(note, "^table")).toBe(16);
  expect(findPassageLine(note, "^fence")).toBe(22);
  expect(findPassageLine(note, "^incode")).toBeNull();
  expect(findPassageLine(note, "^commented")).toBeNull();
  expect(findPassageLine(note, "^inline")).toBeNull();
  expect(findPassageLine(note, "^in-item")).toBe(33);
  expect(findPassageLine(note, "^nowhere")).toBeNull();
});

test("A heading with a link is found by its target, by what it shows and by both, as Obsidian completes it.", () => {
  const note = lines("## Meet [[Market|the square]]", "## Ask [Ann](https://ann.example)",
    "## Ring %%ttrpg Bell :: sfx:4%%");
  for (const name of ["Meet Market the square", "Meet Market", "Meet the square"]) {
    expect(findPassageLine(note, name)).toBe(1);
  }
  for (const name of ["Ask Ann https://ann.example", "Ask https://ann.example", "Ask Ann"]) {
    expect(findPassageLine(note, name)).toBe(2);
  }
  for (const name of ["Ring ttrpg Bell sfx 4", "Ring"]) expect(findPassageLine(note, name)).toBe(3);
  expect(findPassageLine(lines("## Docks", "### Meet [[Market|the square]]"), "Docks#Meet Market")).toBe(2);
});

test("Apostrophes, hyphens and underscores tell headings apart.", () => {
  const note = lines("## a b", "## a-b", "## a_b", "## Bobs", "## Bob's", "## The _dock_");
  expect(findPassageLine(note, "a-b")).toBe(2);
  expect(findPassageLine(note, "a_b")).toBe(3);
  expect(findPassageLine(note, "Bob's")).toBe(5);
  expect(findPassageLine(note, "The dock")).toBe(6);
});

test("A heading's passage runs to the next heading of the same or a higher level.", () => {
  const source = lines("# North", "## Secrets", "a", "### Deep", "b", "## Stalls", "c", "# South", "## Secrets", "d");
  expect(findPassageRange(source, "Secrets")).toEqual({ start: 2, end: 5 });
  expect(findPassageRange(source, "South#Secrets")).toEqual({ start: 9, end: Number.MAX_SAFE_INTEGER });
  expect(findPassageRange(source, "North")).toEqual({ start: 1, end: 7 });
  expect(findPassageRange(source, "East")).toBeNull();
});

test("A block ID's passage is its paragraph, its list item with what is nested in it, or the whole block above a lone ID.", () => {
  const source = lines(
    "# Dock", // 1
    "", "The water is high", "and cold. ^water", // 4
    "", "- rope", "- crate ^crate", "  - nails", "  - tar", "- oar", // 10
    "", "Then:", "", "- b", "^list", // 15
    "", "> [!note] Tide", "> Comes in at night.", "", "^tide", // 20
    "", "```", "code", "```", "^code", // 25
    "", "| a |", "| - |", "| 1 |", "", "^table", // 31
    "", "- outer", "  - inner", "  ^inner", // 35
  );
  expect(findPassageRange(source, "^water")).toEqual({ start: 3, end: 4 });
  expect(findPassageRange(source, "^crate")).toEqual({ start: 7, end: 9 });
  expect(findPassageRange(source, "^list")).toEqual({ start: 14, end: 15 });
  expect(findPassageRange(source, "^tide")).toEqual({ start: 17, end: 20 });
  expect(findPassageRange(source, "^code")).toEqual({ start: 22, end: 25 });
  expect(findPassageRange(source, "^table")).toEqual({ start: 27, end: 31 });
  expect(findPassageRange(source, "^inner")).toEqual({ start: 34, end: 35 });
});

test("A typed page is a whole number from 1 up; anything else is refused.", () => {
  expect([parsePageNumber("1"), parsePageNumber("12")]).toEqual([1, 12]);
  for (const text of ["0", "-1", "12&x", "text", "1.5", "012", "", "1e3", "9999999"]) expect(parsePageNumber(text)).toBeNull();
});
