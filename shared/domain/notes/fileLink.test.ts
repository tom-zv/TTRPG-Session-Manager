import { expect, test } from "vitest";
import { describePicture, pictureAt, readPictureText, spliceFile } from "./fileLink.js";
import { resolveReference, scanReferences, type VaultPaths } from "./noteReferences.js";

const HARBOR = "Maps/Harbor (night) é.png";
const vault: VaultPaths = {
  notePaths: ["Log.md", "Campaign/Log.md"],
  assetPaths: ["A/town.png", "B/town.png", "Campaign/Maps/deep.png", HARBOR, "Maps/deep.png", "Maps/a]b.png", "Maps/a#1.png", "root.png"],
  pdfPaths: ["Rules.pdf", "A/Map.pdf", "B/Map.pdf", "Odd/a]b.pdf"],
};
const from = "Campaign/Log.md";

const put = (source: string, path: string, more: { description?: string; page?: number; label?: string } = {}, fromPath = from) => {
  const at = source.indexOf("^");
  const last = source.lastIndexOf("^");
  const text = source.replaceAll("^", "");
  return spliceFile(text, { range: { start: at, end: last === at ? at : last - 1 }, path, fromPath, vault, ...more });
};
const text = (result: ReturnType<typeof put>) => (result.ok ? result.value.source : `refused: ${result.error}`);

test("A picture goes in by its name when that is enough, else by its path, and with a description as an encoded Markdown image.", () => {
  expect(text(put("See ^ here", "root.png"))).toBe("See ![[root.png]] here");
  expect(text(put("^", HARBOR))).toBe("![[Harbor (night) é.png]]");
  expect(text(put("^", "B/town.png"))).toBe("![[B/town.png]]");
  expect(text(put("^", HARBOR, { description: " Harbor at night " }))).toBe("![Harbor at night](Harbor%20%28night%29%20%C3%A9.png)");
  expect(text(put("^", "B/town.png", { description: "Töwn (old), 100%" }))).toBe("![Töwn (old), 100%](B/town.png)");
  // No wikilink can hold these names.
  expect(text(put("^", "Maps/a]b.png"))).toBe("![](a%5Db.png)");
  expect(text(put("^", "Maps/a#1.png"))).toBe("![](a%231.png)");
});

test("A path that would mean a file beside the note is written another way.", () => {
  // `Maps/deep.png` from Campaign/ is Campaign/Maps/deep.png for a Markdown image.
  expect(text(put("^", "Maps/deep.png"))).toBe("![[Maps/deep.png]]");
  const written = text(put("^", "Maps/deep.png", { description: "Deep" }));
  expect(written).toBe("![Deep](../Maps/deep.png)");
  const [found] = scanReferences(written).references;
  expect(resolveReference(found!, vault, from)).toMatchObject({ kind: "image", resolution: { path: "Maps/deep.png" } });
});

test("A file of the same name beside the note never takes the place of the chosen one.", () => {
  const beside = "Campaign/Maps/Note.md";
  expect(text(put("^", "Maps/deep.png", {}, beside))).toBe("![[Maps/deep.png]]");
  expect(text(put("^", "Campaign/Maps/deep.png", {}, beside))).toBe("![[deep.png]]");
  expect(text(put("^", "Maps/deep.png", { description: "Deep" }, beside))).toBe("![Deep](Maps/deep.png)");
  expect(text(put("^", "B/Map.pdf", { page: 3 }, "A/Note.md"))).toBe("[[B/Map.pdf#page=3]]");
});

test("A PDF link takes the page and the selected words, with an escaped pipe in a table.", () => {
  expect(text(put("^", "Rules.pdf"))).toBe("[[Rules.pdf]]");
  expect(text(put("Read ^the rules^ now", "Rules.pdf", { page: 12, label: "the rules" }))).toBe("Read [[Rules.pdf#page=12|the rules]] now");
  expect(text(put("^", "B/Map.pdf", { page: 2 }))).toBe("[[B/Map.pdf#page=2]]");
  expect(text(put("| a | b |\n| --- | --- |\n| ^x^ | y |", "Rules.pdf", { label: "x" }))).toContain("| [[Rules.pdf\\|x]] | y |");
  expect(text(put("^", "Odd/a]b.pdf"))).toBe("refused: No link written here would lead to exactly Odd/a]b.pdf");
  expect(text(put("^a|b^", "Rules.pdf", { label: "a|b" }))).toMatch(/^refused/);
});

test("Every other byte stays, with a byte-order mark and CRLF, and an insertion never takes a line's opening apart.", () => {
  expect(text(put("\uFEFF# Log\r\n\r\nText ^\r\nend\r\n", "root.png"))).toBe("\uFEFF# Log\r\n\r\nText ![[root.png]]\r\nend\r\n");
  expect(text(put("> [!round] North\r\n^> Text", "root.png"))).toBe("> [!round] North\r\n> ![[root.png]]Text");
  expect(text(put("^> [!round] North", "root.png"))).toBe("> [!round] ![[root.png]]North");
  expect(text(put("-^ [ ] Task", "root.png"))).toBe("- [ ] ![[root.png]]Task");
  expect(text(put("#^# Title", "root.png"))).toBe("## ![[root.png]]Title");
  expect(spliceFile("\uFEFFa", { range: { start: 0, end: 0 }, path: "root.png", fromPath: from, vault }).ok).toBe(false);
});

test.each([
  ["code", "```\n^\n```"],
  ["code in a line", "`a ^ b`"],
  ["properties", "---\ntitle: ^\n---\n"],
  ["a comment", "%% a ^ b %%"],
  ["an HTML comment", "<!-- ^ -->"],
  ["another link", "[[Lo^g]]"],
  ["the row under a table's head", "| a |\n| -^-- |\n| b |"],
  ["the end of a table's row", "| a |\n| --- |\n| b |^"],
  ["a block ID", "Text ^oath".replace("^", "\u0001") + "^"],
])("Nothing is inserted in %s.", (_place, source) => {
  const at = source.indexOf("^");
  const plain = source.replace("^", "").replace("\u0001", "^");
  for (const path of ["root.png", "Rules.pdf"]) {
    expect(spliceFile(plain, { range: { start: at, end: at }, path, fromPath: from, vault }).ok).toBe(false);
  }
});

const describe = (source: string, description: string, fromPath = from) => {
  const result = describePicture(source, source.indexOf("!["), description, vault, fromPath);
  return result.ok ? result.value : `refused: ${result.error}`;
};

test("A description changes only the picture's own text and keeps its width.", () => {
  expect(describe("\uFEFFA\r\n![[Harbor (night) é.png]] b\r\n", "At night")).toBe("\uFEFFA\r\n![At night](Harbor%20%28night%29%20%C3%A9.png) b\r\n");
  expect(describe("![[root.png|300]]", "Root")).toBe("![Root|300](root.png)");
  expect(describe("![[root.png|300x200]]", "Root")).toBe("![Root|300x200](root.png)");
  expect(describe("![[B/town.png]]", "Town")).toBe("![Town](B/town.png)");
  expect(describe("![Old|300](../Maps/deep.png \"T\")", "New")).toBe("![New|300](../Maps/deep.png \"T\")");
  expect(describe("| a |\n| --- |\n| ![[root.png\\|300]] |", "Root")).toBe("| a |\n| --- |\n| ![Root\\|300](root.png) |");
  // Taken as a path from the note's folder, the written name would show another picture.
  expect(describe("![[Maps/deep.png]]", "Deep")).toBe("![Deep](../Maps/deep.png)");
});

test("An empty description takes the words away again, and an unchanged one changes nothing.", () => {
  expect(describe("![Old|300](root.png)", "")).toBe("![|300](root.png)");
  expect(describe("![Old](root.png)", " ")).toBe("![](root.png)");
  expect(describe("![[root.png|Old]]", "")).toBe("![[root.png]]");
  expect(describe("![[root.png|300]]", "")).toBe("![[root.png|300]]");
  expect(describe("![[ root.png |Old]]", "Old")).toBe("![[ root.png |Old]]");
});

test("Marks in a description are written so that they read back as typed; what cannot be written is refused.", () => {
  for (const words of ["a_b _c_ *d* ~~e~~", "back\\slash", "R&amp;D & co", "50% (old) \"q\" > x", "Größe 船"]) {
    const written = describe("![[root.png]]", words);
    expect(pictureAt(written, 0, vault, from)).toEqual({ ok: true, value: { path: "root.png", description: words } });
  }
  for (const words of ["a]b", "a[b", "a|b", "a`b", "<b>", "a\nb", "%%x%%", "==x=="]) expect(describe("![[root.png]]", words)).toMatch(/^refused/);
});

test("A picture that is unclear, missing or gone takes no description.", () => {
  for (const source of ["![[town.png]]", "![[gone.png]]", "![x](gone.png)", "![[Log]]", "![[root.png#x]]", "none ![ "]) {
    expect(describe(source, "Words")).toMatch(/^refused/);
  }
});

test("A picture's text gives its description and width.", () => {
  expect(readPictureText("Harbor|300")).toEqual({ description: "Harbor", width: 300 });
  expect(readPictureText("Harbor|300x200")).toEqual({ description: "Harbor", width: 300 });
  expect(readPictureText("|300")).toEqual({ description: "", width: 300 });
  for (const alt of ["300", "a|b", "Harbor", "x|0"]) expect(readPictureText(alt).width).toBeUndefined();
});
