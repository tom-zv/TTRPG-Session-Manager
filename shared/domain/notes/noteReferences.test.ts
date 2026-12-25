import { expect, test } from "vitest";
import { resolveNoteLink, resolveReference, scanReferences, scanWebLinks, type VaultPaths } from "./noteReferences.js";

const vault: VaultPaths = {
  notePaths: ["Crew/Captain.md", "Fleet/Captain.md", "Fleet/Log.md", "Places/Harbor.md", "case/Map.md", "case/map.md"],
  assetPaths: ["Fleet/flag.png", "Places/dock.png", "Old/dock.png"],
};

const found = (source: string, fromPath = "Fleet/Log.md") => scanReferences(source).references.map(reference => {
  const { kind, resolution } = resolveReference(reference, vault, fromPath);
  const outcome = !resolution ? "unsupported"
    : resolution.status === "resolved" ? resolution.path
      : resolution.status === "ambiguous" ? resolution.candidates.join("|") : "missing";
  return [reference.line, reference.syntax, kind, reference.target, reference.fragment ?? null, outcome];
});

test("A path wins exactly; a bare name takes its own folder, else the only match, else asks; letter case only separates twins.", () => {
  const resolve = (target: string, from = "Root.md") => resolveNoteLink(target, vault.notePaths, from);
  expect(resolve("crew/CAPTAIN")).toEqual({ status: "resolved", path: "Crew/Captain.md", how: "exact" });
  expect(resolve("captain", "Fleet/Log.md")).toEqual({ status: "resolved", path: "Fleet/Captain.md", how: "same-folder" });
  expect(resolve("harbor")).toEqual({ status: "resolved", path: "Places/Harbor.md", how: "unique" });
  expect(resolve("Captain")).toEqual({ status: "ambiguous", candidates: ["Crew/Captain.md", "Fleet/Captain.md"] });
  expect(resolve("map")).toEqual({ status: "resolved", path: "case/map.md", how: "unique" });
  expect(resolve("Map")).toEqual({ status: "resolved", path: "case/Map.md", how: "unique" });
  expect(resolve("MAP")).toEqual({ status: "ambiguous", candidates: ["case/Map.md", "case/map.md"] });
  expect(resolve("Crew/Harbor")).toEqual({ status: "missing" });
});

test("Every occurrence of a link is found with its line, including wikilinks, embeds and relative Markdown destinations.", () => {
  const source = [
    "\uFEFF[[Harbor]] and [[Harbor#Dock|the dock]] and [[#Watch]]",
    "![[flag.png]] ![[Captain#^oath]] ![[charter.pdf]] [[Session v1.5]]",
    "[map](../Places/Harbor.md#Dock%20%26%20Quay) [own](<Captain.md>) [name](Harbor) [root](Places/Harbor.md)",
    "![plan](../Places/dock.png) ![choice](dock.png) ![root](Old/dock.png) ![gone](sunk.png) [out](../../secret.md) [same](#Watch)",
    "[![flag](flag.png)](../Places/Harbor.md) [a",
    "wrapped label](Harbor.md) %%ttrpg[%%ask [[Captain]]%%ttrpg] :: sfx:1%%",
  ].join("\r\n");
  expect(found(source)).toEqual([
    [1, "wikilink", "note", "Harbor", null, "Places/Harbor.md"],
    [1, "wikilink", "note", "Harbor", "Dock", "Places/Harbor.md"],
    [1, "wikilink", "note", "", "Watch", "Fleet/Log.md"],
    [2, "embed", "image", "flag.png", null, "Fleet/flag.png"],
    [2, "embed", "note", "Captain", "^oath", "Fleet/Captain.md"],
    [2, "embed", "file", "charter.pdf", null, "unsupported"],
    [2, "wikilink", "note", "Session v1.5", null, "missing"],
    [3, "markdown", "note", "../Places/Harbor.md", "Dock & Quay", "Places/Harbor.md"],
    [3, "markdown", "note", "Captain.md", null, "Fleet/Captain.md"],
    [3, "markdown", "note", "Harbor", null, "Places/Harbor.md"],
    [3, "markdown", "note", "Places/Harbor.md", null, "Places/Harbor.md"],
    [4, "markdown-image", "image", "../Places/dock.png", null, "Places/dock.png"],
    [4, "markdown-image", "image", "dock.png", null, "Old/dock.png|Places/dock.png"],
    [4, "markdown-image", "image", "Old/dock.png", null, "Old/dock.png"],
    [4, "markdown-image", "image", "sunk.png", null, "missing"],
    [4, "markdown", "note", "../../secret.md", null, "unsupported"],
    [4, "markdown", "note", "", "Watch", "Fleet/Log.md"],
    [5, "markdown", "note", "../Places/Harbor.md", null, "Places/Harbor.md"],
    [5, "markdown-image", "image", "flag.png", null, "Fleet/flag.png"],
    [5, "markdown", "note", "Harbor.md", null, "Places/Harbor.md"],
    [6, "wikilink", "note", "Captain", null, "Fleet/Captain.md"],
  ]);
});

test("Each link's destination is the text that names its file, without label, fragment, title or brackets.", () => {
  const source = "[[ Harbor #Dock|the dock]] | [[Harbor\\|x]] | ![[flag.png|100]] [[#Watch]] [a](  <../Places/My Harbor.md#Dock>  \"T\") "
    + "[![flag](flag.png)](Harbor.md 'T') [b [c]](Harbor)";
  const named = scanReferences(source).references.map(({ destination }) => source.slice(destination.start, destination.end));
  expect(named).toEqual([" Harbor ", "Harbor", "flag.png", "", "../Places/My Harbor.md", "Harbor.md", "flag.png", "Harbor"]);
});

test("Code, comments, action payloads, escapes and outside addresses are not links; frontmatter, HTML and reference definitions are listed as unsupported.", () => {
  const source = [
    "---",
    'patron: "[[Captain]]"',
    "---",
    "`[[Harbor]]` %% [[Harbor]] %% <!-- [[Harbor]] --> \\[[Harbor]] [web](https://example.com) [mail](mailto:a@b.c) [app](/notes?note=x.md)",
    "```",
    "[[Harbor]] [x](Harbor.md)",
    "```",
    "%%ttrpg [[Harbor]] :: sfx:1%%",
    '<a href="Harbor.md">here</a> <img src="https://example.com/a.png">',
    "[ref]: ../Places/Harbor.md",
    "[^1]: a footnote",
    "%%",
    "[[Harbor]]",
    "%%",
  ].join("\n");
  const { references, unsupported } = scanReferences(source);
  expect(references).toEqual([]);
  expect(unsupported.map(({ syntax, line }) => [syntax, line])).toEqual([
    ["frontmatter", 2], ["html", 9], ["reference-definition", 10],
  ]);
});

test("An unclosed bracket above a long list of links does not slow the scan.", () => {
  // Backtracking would double the time per link, so 40 of them would never finish.
  const links = Array.from({ length: 40 }, (_unused, index) => `- [Track ${index}](Harbor.md)`);
  expect(scanReferences(["[ see also", ...links].join("\n")).references).toHaveLength(40);
});

test("Web and mail addresses are found, bare, angled or behind words, and not in code, comments, pictures or HTML.", () => {
  const source = [
    "See https://a.example/x_(y). (www.b.example), <mailto:vex@c.example> [the [old] site](<https://d.example/e f>)",
    "[file](Harbor.md) [app](obsidian://open) ![map](https://e.example/map.png) `https://code.example`",
    "%% https://hidden.example %% <a href=\"https://html.example\">x</a> [[https://wiki.example]]",
    "[ref]: https://definition.example",
  ].join("\n");
  expect(scanWebLinks(source).map(({ range, label, url }) =>
    [source.slice(range.start, range.end), label ? source.slice(label.start, label.end) : null, url])).toEqual([
    ["https://a.example/x_(y)", null, "https://a.example/x_(y)"],
    ["www.b.example", null, "http://www.b.example"],
    ["<mailto:vex@c.example>", null, "mailto:vex@c.example"],
    ["[the [old] site](<https://d.example/e f>)", "the [old] site", "https://d.example/e f"],
  ]);
});
