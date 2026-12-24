import { expect, test } from "vitest";
import { findPassageLine, headingLinks, listBlockIds } from "./linkTarget.js";
import { linkTextFor, spliceLink, wikiLink } from "./linkText.js";
import { resolveNoteLink, type VaultPaths } from "./noteReferences.js";

const vault: VaultPaths = {
  notePaths: ["Captain.md", "Crew/Captain.md", "Crew/Log.md", "Fleet/Captain.md", "Fleet/Ship.md", "Fleet/A#1.md", "Harbor.md"],
  assetPaths: [],
};

test("A link names a note by the shortest text that resolves to it from the linking note, or not at all.", () => {
  const text = (path: string, from: string) => linkTextFor(path, from, vault);
  expect(text("Harbor.md", "Fleet/Ship.md")).toBe("Harbor");
  expect(text("Fleet/Captain.md", "Fleet/Ship.md")).toBe("Captain");
  expect(text("Crew/Captain.md", "Fleet/Ship.md")).toBe("Crew/Captain");
  // The same-folder Captain hides the one at the root, and a `#` cannot be written.
  expect(text("Captain.md", "Fleet/Ship.md")).toBeNull();
  expect(text("Fleet/A#1.md", "Fleet/Ship.md")).toBeNull();
  for (const path of ["Crew/Captain.md", "Fleet/Captain.md", "Harbor.md"]) {
    const written = linkTextFor(path, "Crew/Log.md", vault)!;
    expect(resolveNoteLink(written, vault.notePaths, "Crew/Log.md")).toMatchObject({ status: "resolved", path });
  }
});

test("A heading is named by the shortest chain that lands on its own line, and a hidden one by none.", () => {
  const source = [
    "# North", "## Secrets", "### Vault", "# South", "## Secrets", "### Vault",
    "## Secrets", "## [[Market|the square]] `x` |", "## #Inn [old]",
  ].join("\n");
  const found = headingLinks(source);
  expect(found.map(heading => [heading.line, heading.fragment])).toEqual([
    [1, "North"], [2, "Secrets"], [3, "Vault"], [4, "South"], [5, "South#Secrets"], [6, "South#Vault"],
    [7, null], [8, "the square x"], [9, "Inn old"],
  ]);
  const named = found.filter(heading => heading.fragment !== null);
  expect(named.map(heading => findPassageLine(source, heading.fragment!))).toEqual(named.map(heading => heading.line));
});

test("Block IDs are listed with the line a link lands on and an excerpt, skipping code, comments and repeats.", () => {
  const source = [
    "A long oath ^oath", "", "- item", "- second", "", "^list", "", "```", "code ^no", "```",
    "%% hidden ^no2 %%", "again ^OATH",
  ].join("\r\n");
  expect(listBlockIds(source)).toEqual([
    { id: "oath", line: 1, excerpt: "A long oath" },
    { id: "list", line: 3, excerpt: "- item" },
  ]);
});

test("A label equal to the target is left out, a table escapes the pipe and an unwritable label is refused.", () => {
  expect(wikiLink({ target: "Captain", label: "Captain" })).toEqual({ ok: true, value: "[[Captain]]" });
  expect(wikiLink({ target: "Captain", fragment: "^a", label: "her", inTable: true }))
    .toEqual({ ok: true, value: "[[Captain#^a\\|her]]" });
  for (const label of ["a]b", "a[b", "a|b", "a\nb"]) expect(wikiLink({ target: "Captain", label }).ok).toBe(false);
});

const splice = (source: string, at: string, parts: { target: string; label?: string; fragment?: string }, path = "Harbor.md") => {
  const start = source.indexOf(at);
  return spliceLink(source, { range: { start, end: start + at.length }, path, fromPath: "Crew/Log.md", vault, parts });
};

test("A splice keeps every other byte of a BOM and CRLF note with emoji before the link.", () => {
  const source = "\uFEFF# 🐉 Log\r\nSee 🐉 HERE today\nand on\r\n";
  const result = splice(source, "HERE", { target: "Harbor", label: "the docks" });
  expect(result.ok && result.value.source).toBe("\uFEFF# 🐉 Log\r\nSee 🐉 [[Harbor|the docks]] today\nand on\r\n");
});

test("A link in a table row is written with an escaped pipe, the header and a pipeless row included.", () => {
  for (const source of ["| HERE | b |\n|---|---|\n", "| a | b |\n|---|---|\n| HERE | c |\n", "a | b\n--|--\nHERE\n"]) {
    const result = splice(source, "HERE", { target: "Harbor", label: "port" });
    expect(result.ok && result.value.source).toBe(source.replace("HERE", "[[Harbor\\|port]]"));
  }
  const prose = splice("a | b\n\nHERE\n", "HERE", { target: "Harbor", label: "port" });
  expect(prose.ok && prose.value.source).toContain("[[Harbor|port]]");
});

test("A splice that would not read back as that link to that note changes nothing.", () => {
  for (const source of ["`HERE`", "```\nHERE\n```", "%% HERE %%", "---\nx: HERE\n---\n", "\\HERE", "!HERE", "%%ttrpg HERE :: sfx:1%%"]) {
    expect([source, splice(source, "HERE", { target: "Harbor" }).ok]).toEqual([source, false]);
  }
  expect(splice("HERE", "HERE", { target: "Captain" }).ok).toBe(false);
  expect(splice("HERE", "HERE", { target: "Harbor", fragment: "Nowhere" }).ok).toBe(false);
});
