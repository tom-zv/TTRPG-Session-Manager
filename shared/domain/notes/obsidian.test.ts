import { expect, test } from "vitest";
import { resolveNoteLink } from "./noteReferences.js";
import { prepareObsidianMarkdown } from "./obsidian.js";
import type { PrepareContext } from "./obsidian.js";

const context: PrepareContext = {
  notePath: "Session/Start.md",
  notePaths: ["Other/Market.md", "Archive/Market.md", "Session/Market.md"],
  assetPaths: ["Images/Market.png", "Session/Market.png"],
  assetUrl: path => "/api/notes/asset?path=" + encodeURIComponent(path),
  noteUrl: (path, heading) => "/notes?note=" + encodeURIComponent(path) + (heading ? "#" + encodeURIComponent(heading) : ""),
  chooseUrl: (candidates, heading) => "choose:" + candidates.map(encodeURIComponent).join("&") + (heading ? "#" + encodeURIComponent(heading) : ""),
};

test("Wikilinks resolve by file name ignoring case; a note in the same folder wins; an alias is shown; a heading goes to the link.", () => {
  expect(resolveNoteLink("market", context.notePaths, context.notePath))
    .toEqual({ status: "resolved", path: "Session/Market.md", how: "same-folder" });
  expect(resolveNoteLink("MARKET.MD", context.notePaths, "Root.md"))
    .toEqual({ status: "ambiguous", candidates: ["Archive/Market.md", "Other/Market.md", "Session/Market.md"] });
  const source = "[[mArKeT#Market Square|the square]] and [[other/MARKET]] and [[Market#^block-1]]";
  expect(prepareObsidianMarkdown(source, context).markdown).toBe(
    "[the square](/notes?note=Session%2FMarket.md#Market%20Square) and " +
    "[other/MARKET](/notes?note=Other%2FMarket.md) and [Market](/notes?note=Session%2FMarket.md#%5Eblock-1)",
  );
  expect(prepareObsidianMarkdown("See [[#Treasure]] or [[#Treasure|the loot]].", context).markdown).toBe(
    "See [Treasure](/notes?note=Session%2FStart.md#Treasure) or [the loot](/notes?note=Session%2FStart.md#Treasure).",
  );
});

test("An unresolved wikilink becomes plain text.", () => {
  expect(resolveNoteLink("Unknown", context.notePaths, context.notePath)).toEqual({ status: "missing" });
  expect(prepareObsidianMarkdown("Find [[Unknown]] or [[Also missing|a clue]].", context).markdown).toBe("Find Unknown or a clue.");
});

test("A missing note keeps a link that creates it, when the reader can create; a missing file stays text.", () => {
  const createUrl = (target: string, embed: boolean) => `create:${target}:${embed}`;
  expect(prepareObsidianMarkdown("[[Vex|the clerk]] ![[Vex]] [[map.pdf]] ![[lost.webp]]", { ...context, createUrl }).markdown)
    .toBe("[the clerk](create:Vex:false) > Embedded note: [Vex](create:Vex:true) map.pdf lost.webp");
});

test("An image embed becomes an image pointing at the asset URL; a missing image becomes its name.", () => {
  const source = "![[market.PNG|300]]\n![[Images/Market.png]]\n![[lost.webp|150]]";
  expect(prepareObsidianMarkdown(source, context).markdown).toBe(
    "![market.PNG\\|300](/api/notes/asset?path=Session%2FMarket.png)\n" +
    "![Market.png](/api/notes/asset?path=Images%2FMarket.png)\nlost.webp",
  );
});

test("A Markdown image is found beside the note, by its bare name anywhere, or by its path from the vault root.", () => {
  const images = { ...context, assetPaths: ["Maps/old map.png", "Maps/Deep/cave.png", "Session/Market.png", "Images/Market.png"] };
  const shown = (source: string) => prepareObsidianMarkdown(source, images).markdown;
  const asset = (path: string) => `(/api/notes/asset?path=${encodeURIComponent(path)}`;
  expect(shown("![m](../Maps/old%20map.png)")).toBe(`![m]${asset("Maps/old map.png")})`);
  expect(shown("![m](old%20map.png 'T')")).toBe(`![m]${asset("Maps/old map.png")} 'T')`);
  expect(shown("![m](Maps/Deep/cave.png)")).toBe(`![m]${asset("Maps/Deep/cave.png")})`);
  expect(shown("![m](Market.png)")).toBe(`![m]${asset("Session/Market.png")})`);
  expect(shown("![m](Deep/cave.png)")).toBe("![m](Deep/cave.png)");
});

test("An embed's words and width go along, and each picture tells where its link starts in the note.", () => {
  const source = "\uFEFFSee ![[Images/Market.png|The square|300x200]] and\r\n%%x%%![m|200](Market.png) ![out](https://example.org/a.png)";
  const { markdown, pictures, sourceOffsets } = prepareObsidianMarkdown(source, context);
  expect(markdown).toContain("See ![The square\\|300x200](/api/notes/asset?path=Images%2FMarket.png) and");
  expect([...pictures].map(([at, from]) => [markdown.slice(at, at + 3), source.slice(from, from + 5)]))
    .toEqual([["![T", "![[Im"], ["![m", "![m|2"]]);
  expect(Math.min(...sourceOffsets)).toBe(-1);
});

test("A note embed becomes a one-line stub with a link.", () => {
  expect(prepareObsidianMarkdown("![[Market]]\nOutside", context).markdown).toBe(
    "> Embedded note: [Market](/notes?note=Session%2FMarket.md)\nOutside",
  );
});

test("Frontmatter, ordinary comments (also multi-line), block ids and highlight marks disappear from the output, and the number of lines is unchanged.", () => {
  const source = ["\uFEFF---", "tags: [market]", "---", "Before %%single%%after", "%%multi", "line", "comment%%", "A ==bright== market ^square-1 %%after id%%", ""].join("\r\n");
  const { markdown, actions } = prepareObsidianMarkdown(source, context);
  expect(markdown).toBe(["", "", "", "Before after", "", "", "", "A bright market", ""].join("\r\n"));
  expect(markdown.split("\n")).toHaveLength(source.split("\n").length);
  expect(actions).toEqual([]);
});

test("Markers become action links numbered in order and the action list matches; a problem becomes an invalid entry.", () => {
  const first = "%%ttrpg Bell [tower] :: sfx:41%%";
  const bad = "%%ttrpg Broken :: sound:4%%";
  const inline = "%%ttrpg Wind :: ambience:5%%";
  const open = "%%ttrpg[%%";
  const wrapped = "this [gate]\r\nopens";
  const close = "%%ttrpg] Open gate :: encounter:dnd5e/12%%";
  const source = `\uFEFF${first}\r\nBefore ${bad} and ${inline}.\r\n${open}${wrapped}${close}`;
  const { markdown, actions } = prepareObsidianMarkdown(source, context);
  expect(markdown).toBe(
    "[Bell \\[tower\\]](ttrpg-action:0)\r\n" +
    "Before [invalid action](ttrpg-action:1) and [Wind](ttrpg-action:2).\r\n" +
    "[this \\[gate\\]\r\nopens](ttrpg-action:3)",
  );
  expect(actions).toMatchObject([
    { kind: "action", form: "block", action: { label: "Bell [tower]", effects: [{ type: "sfx", id: 41 }] } },
    { kind: "invalid", reason: expect.stringMatching(/unknown.*sound/i) },
    { kind: "action", form: "inline", action: { label: "Wind", effects: [{ type: "ambience", id: 5 }] } },
    { kind: "action", form: "link", action: { label: "Open gate", effects: [{ type: "encounter", system: "dnd5e", id: 12 }] } },
  ]);
  expect(actions.map(({ range }) => source.slice(range.start, range.end))).toEqual([first, bad, inline, open + wrapped + close]);
});

test("Text inside code fences and code spans is left exactly as written.", () => {
  const literal = "[[Market]] ![[Market.png]] ![A](Market.png) %% comment %% ==bright== %%ttrpg Bells :: sfx:41%% ^id";
  const source = ["```md", literal, "```", "~~~", literal, "~~~", `Inline \`\`${literal}\`\`.`, "[[Market]]"].join("\r\n");
  const { markdown, actions } = prepareObsidianMarkdown(source, context);
  expect(markdown).toBe(source.slice(0, -"[[Market]]".length) + "[Market](/notes?note=Session%2FMarket.md)");
  expect(actions).toEqual([]);
});

test("A link that could mean several notes asks which, keeping its fragment; an image embed shows the first; a table's escaped pipe is read as an alias.", () => {
  const root = { ...context, notePath: "Root.md" };
  const source = "| [[Market#Stalls\\|stalls]] | ![[Market]] | ![[market.png]] |";
  expect(prepareObsidianMarkdown(source, root).markdown).toBe(
    "| [stalls](choose:Archive%2FMarket.md&Other%2FMarket.md&Session%2FMarket.md#Stalls) | " +
    "> Embedded note: [Market](choose:Archive%2FMarket.md&Other%2FMarket.md&Session%2FMarket.md) | " +
    "![market.png](/api/notes/asset?path=Images%2FMarket.png) |",
  );
  expect(prepareObsidianMarkdown("[[Other/Market\\|there]]", root).markdown).toBe("[there](/notes?note=Other%2FMarket.md)");
});

test("An embed of one existing note is marked for the reader to show, with its passage.", () => {
  const prepared = prepareObsidianMarkdown("![[Market#Stalls]] ![[#Here]] ![[Gone]]", {
    ...context,
    embedUrl: (path, fragment) => "embed:" + encodeURIComponent(path) + (fragment ? "#" + fragment : ""),
  });
  expect(prepared.markdown).toBe("[Market](embed:Session%2FMarket.md#Stalls) [Here](embed:Session%2FStart.md#Here) Gone");
});

test("A link or embed of a PDF leads to that file at a page number, and nothing else of its address goes along.", () => {
  const pdfs: PrepareContext = {
    ...context,
    pdfPaths: ["Rules/Core rules.pdf", "A/Map.pdf", "B/Map.pdf"],
    pdfUrl: (paths, page) => `pdf:${paths.join("&")}:${page}`,
  };
  const shown = (source: string) => prepareObsidianMarkdown(source, pdfs).markdown;
  expect(shown("[[core rules.pdf]] ![[Rules/Core rules.pdf]]")).toBe("[core rules.pdf](pdf:Rules/Core rules.pdf:null) [Rules/Core rules.pdf](pdf:Rules/Core rules.pdf:null)");
  expect(shown("[[Core rules.pdf#page=12|the rules]] [[Core rules.pdf#page=12]]"))
    .toBe("[the rules](pdf:Rules/Core rules.pdf:12) [Core rules.pdf, page 12](pdf:Rules/Core rules.pdf:12)");
  for (const page of ["0", "-1", "twelve", "1.5", ""]) {
    expect(shown(`[[Core rules.pdf#page=${page}|x]]`)).toBe("[x](pdf:Rules/Core rules.pdf:null)");
  }
  expect(shown("[[Core rules.pdf#page=12&zoom=400&toolbar=0|x]]")).toBe("[x](pdf:Rules/Core rules.pdf:12)");
  expect(shown("[[Map.pdf]] [[Gone.pdf]]")).toBe("[Map.pdf](pdf:A/Map.pdf&B/Map.pdf:null) [Gone.pdf](pdf::null)");
});
