import fc from "fast-check";
import { describe, expect, test } from "vitest";
import remarkGfm from "../../../client/node_modules/remark-gfm/index.js";
import remarkParse from "../../../client/node_modules/remark-parse/index.js";
import { unified } from "../../../client/node_modules/unified/index.js";
import { scanObsidianSpans } from "./actionScanner.js";
import {
  adjacentCell,
  applySourceSplices,
  deleteTableColumn,
  deleteTableRow,
  describeTableActions,
  insertTableColumn,
  insertTableRow,
  locateTableCell,
  parseTableFromLines,
  setTableColumnAlignment,
  shouldTabAddRow,
  type MarkdownTable,
  type TableAlignment,
  type TableEdit,
  type TableLine,
} from "./markdownTable.js";
import type { ParseResult } from "./types.js";

/**
 * Small test-only line splitter for exercising `parseTableFromLines` and the edit functions on
 * raw Markdown strings without CodeMirror's syntax tree.
 */
function splitRawLines(source: string): TableLine[] {
  const lines: TableLine[] = [];
  let line = 0;
  for (const match of source.matchAll(/[^\r\n]*(?:\r\n|[\r\n]|$)/g)) {
    const raw = match[0];
    if (!raw) break;
    line += 1;
    const bom = Number(match.index === 0 && raw.startsWith("\uFEFF"));
    const body = raw.slice(bom);
    const eolMatch = /(?:\r\n|[\r\n])$/.exec(body);
    const eol = eolMatch ? eolMatch[0] : "";
    const content = eol ? body.slice(0, -eol.length) : body;
    const start = match.index + bom;
    lines.push({
      line,
      lineRange: { start, end: start + content.length },
      fullLineRange: { start, end: match.index + raw.length },
      eol,
      prefix: "",
      rest: content,
    });
  }
  return lines;
}

const TEST_CONTAINER_PREFIX = /^((?: {0,3}>[ \t]?)*)(?:( {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+))?/;

function stripPrefix(line: TableLine, continuationPrefix?: string): { prefix: string; rest: string; continuation: string } | null {
  if (continuationPrefix !== undefined) {
    if (!line.rest.startsWith(continuationPrefix)) return null;
    return { prefix: continuationPrefix, rest: line.rest.slice(continuationPrefix.length), continuation: continuationPrefix };
  }
  const match = TEST_CONTAINER_PREFIX.exec(line.rest)!;
  const quotes = match[1] ?? "";
  const list = match[2] ?? "";
  if (list) {
    const prefix = quotes + list;
    const continuation = quotes + " ".repeat(list.length);
    return { prefix, rest: line.rest.slice(prefix.length), continuation };
  }
  if (quotes) {
    return { prefix: quotes, rest: line.rest.slice(quotes.length), continuation: quotes };
  }
  if (/^   \|/.test(line.rest)) {
    return { prefix: "   ", rest: line.rest.slice(3), continuation: "   " };
  }
  return { prefix: "", rest: line.rest, continuation: "" };
}

function findTableAt(source: string, offset: number): MarkdownTable | null {
  const bom = Number(source.startsWith("\uFEFF"));
  if (!Number.isInteger(offset) || offset < bom || offset > source.length) return null;
  if (source.charAt(offset - 1) === "\r" && source.charAt(offset) === "\n") return null;

  const blocked = scanObsidianSpans(source).filter(
    span =>
      span.kind === "frontmatter" ||
      span.kind === "fence" ||
      span.kind === "unclosedComment" ||
      (span.kind === "comment" && (!span.singleLine || span.standalone)),
  );
  const isBlocked = (line: TableLine) =>
    blocked.some(span => span.start < line.fullLineRange.end && span.end > line.lineRange.start);

  const rawLines = splitRawLines(source);
  for (let i = 0; i + 1 < rawLines.length; i += 1) {
    if (isBlocked(rawLines[i]) || isBlocked(rawLines[i + 1])) continue;
    let first = stripPrefix(rawLines[i]);
    if (!first) continue;
    let second = stripPrefix(rawLines[i + 1], first.continuation);
    if (!second && first.prefix !== "") {
      first = { prefix: "", rest: rawLines[i].rest, continuation: "" };
      second = stripPrefix(rawLines[i + 1], "");
    }
    if (!second) continue;

    const candidate: TableLine[] = [
      { ...rawLines[i], prefix: first.prefix, rest: first.rest },
      { ...rawLines[i + 1], prefix: second.prefix, rest: second.rest },
    ];
    for (let j = i + 2; j < rawLines.length; j += 1) {
      if (isBlocked(rawLines[j])) break;
      const body = stripPrefix(rawLines[j], first.continuation);
      if (!body) break;
      candidate.push({ ...rawLines[j], prefix: body.prefix, rest: body.rest });
    }
    const table = parseTableFromLines(candidate);
    if (!table) continue;
    if (offset >= table.range.start && offset <= table.range.end) return table;
    i += table.body.length + 1;
  }
  return null;
}

const insertRow = (source: string, offset: number, position: "above" | "below") => {
  const table = findTableAt(source, offset);
  return table ? insertTableRow(table, offset, position) : ({ ok: false, error: "Not inside a Markdown table" } as const);
};
const deleteRow = (source: string, offset: number) => {
  const table = findTableAt(source, offset);
  return table ? deleteTableRow(table, offset) : ({ ok: false, error: "Not inside a Markdown table" } as const);
};
const insertCol = (source: string, offset: number, side: "left" | "right") => {
  const table = findTableAt(source, offset);
  return table ? insertTableColumn(table, offset, side) : ({ ok: false, error: "Not inside a Markdown table" } as const);
};
const deleteCol = (source: string, offset: number) => {
  const table = findTableAt(source, offset);
  return table ? deleteTableColumn(table, offset) : ({ ok: false, error: "Not inside a Markdown table" } as const);
};
const alignCol = (source: string, offset: number, alignment: TableAlignment) => {
  const table = findTableAt(source, offset);
  return table ? setTableColumnAlignment(table, offset, alignment) : ({ ok: false, error: "Not inside a Markdown table" } as const);
};

function mustEdit(source: string, result: ParseResult<TableEdit>): { source: string; edit: TableEdit } {
  if (!result.ok) throw new Error(`Expected edit to succeed, got: ${result.error}`);
  return { source: applySourceSplices(source, result.value.splices), edit: result.value };
}

function refusedMatching(pattern: RegExp) {
  return { ok: false as const, error: expect.stringMatching(pattern) };
}

function mustTable(source: string, offset: number): MarkdownTable {
  const table = findTableAt(source, offset);
  if (!table) throw new Error(`Expected table at offset ${offset} in:\n${source}`);
  return table;
}

interface MdastNode {
  type: string;
  value?: string;
  align?: Array<"left" | "right" | "center" | null>;
  children?: MdastNode[];
}

interface RemarkTableSummary {
  align: TableAlignment[];
  rows: string[][];
}

function extractText(node: MdastNode): string {
  if (typeof node.value === "string") return node.value;
  return (node.children ?? []).map(extractText).join("");
}

function parseWithRemarkGfm(markdown: string): RemarkTableSummary[] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown) as unknown as MdastNode;
  const tables: RemarkTableSummary[] = [];
  const walk = (node: MdastNode) => {
    if (node.type === "table") {
      const align: TableAlignment[] = (node.align ?? []).map(a => a ?? "none");
      const rows = (node.children ?? []).map(row =>
        (row.children ?? []).map(cell => extractText(cell)),
      );
      tables.push({ align, rows });
      return;
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return tables;
}

describe("findTableAt and locateTableCell", () => {
  test("finds header, delimiter, body rows, exact cell ranges and column alignments", () => {
    const source = [
      "Intro paragraph.",
      "",
      "| Name | Role | Gold | Notes |",
      "| --- | :--- | :---: | ---: |",
      "| Mira | Scout | 12 | Fast |",
      "| Bram | Guard | 4 | Steady |",
      "",
      "After table.",
    ].join("\n");

    const table = mustTable(source, source.indexOf("Mira"));
    expect(table.columnCount).toBe(4);
    expect(table.alignments).toEqual(["none", "left", "center", "right"]);
    expect(table.header.line).toBe(3);
    expect(table.delimiter.line).toBe(4);
    expect(table.body.map(r => r.line)).toEqual([5, 6]);
    expect(table.rows).toHaveLength(3);

    expect(
      table.header.cells.map(c => source.slice(c.range.start, c.range.end)),
    ).toEqual([" Name ", " Role ", " Gold ", " Notes "]);
    expect(
      table.header.cells.map(c => source.slice(c.contentRange.start, c.contentRange.end)),
    ).toEqual(["Name", "Role", "Gold", "Notes"]);
    expect(
      table.body[0].cells.map(c => source.slice(c.contentRange.start, c.contentRange.end)),
    ).toEqual(["Mira", "Scout", "12", "Fast"]);

    expect(locateTableCell(table, source.indexOf("Scout"))).toMatchObject({
      kind: "cell",
      rowIndex: 1,
      column: 1,
    });
    expect(locateTableCell(table, source.indexOf(":---:"))).toMatchObject({
      kind: "delimiter",
      column: 2,
    });
    expect(findTableAt(source, source.indexOf("Intro"))).toBeNull();
    expect(findTableAt(source, source.indexOf("After"))).toBeNull();
  });

  test("finds tables inside quotes, callouts and list items, keeping each line's prefix on edits", () => {
    const callout = [
      "> [!note] Tavern",
      "> | Item | Cost |",
      "> | --- | ---: |",
      "> | Ale | 2 cp |",
    ].join("\n");
    const calloutTable = mustTable(callout, callout.indexOf("Ale"));
    expect(calloutTable.continuationPrefix).toBe("> ");
    expect(calloutTable.alignments).toEqual(["none", "right"]);
    expect(calloutTable.body[0].prefix).toBe("> ");

    const { source: calloutAdded } = mustEdit(callout, insertRow(callout, callout.indexOf("Ale"), "below"));
    expect(calloutAdded).toBe([
      "> [!note] Tavern",
      "> | Item | Cost |",
      "> | --- | ---: |",
      "> | Ale | 2 cp |",
      "> |  |  |",
    ].join("\n"));

    const listFirstLine = [
      "- | Item | Qty |",
      "  | --- | --- |",
      "  | Rope | 1 |",
    ].join("\n");
    const listTable = mustTable(listFirstLine, listFirstLine.indexOf("Rope"));
    expect(listTable.header.prefix).toBe("- ");
    expect(listTable.continuationPrefix).toBe("  ");

    const { source: listAdded } = mustEdit(
      listFirstLine,
      insertRow(listFirstLine, listFirstLine.indexOf("Item"), "below"),
    );
    expect(listAdded).toBe([
      "- | Item | Qty |",
      "  | --- | --- |",
      "  |  |  |",
      "  | Rope | 1 |",
    ].join("\n"));

    const orderedList = [
      "1. Supplies:",
      "",
      "   | Item | Qty |",
      "   | --- | --- |",
      "   | Torch | 4 |",
    ].join("\n");
    const orderedTable = mustTable(orderedList, orderedList.indexOf("Torch"));
    expect(orderedTable.continuationPrefix).toBe("   ");

    const nestedQuoteList = [
      "> - | A | B |",
      ">   | --- | --- |",
      ">   | 1 | 2 |",
    ].join("\n");
    const nestedTable = mustTable(nestedQuoteList, nestedQuoteList.indexOf("1"));
    expect(nestedTable.header.prefix).toBe("> - ");
    expect(nestedTable.continuationPrefix).toBe(">   ");
  });

  test("ignores table-like syntax in code fences, indented code, frontmatter and Obsidian comments", () => {
    const cases: Array<[string, string, string]> = [
      ["backtick fence", "```\n| a | b |\n| --- | --- |\n| 1 | 2 |\n```\n", "1"],
      ["tilde fence", "~~~\n| a | b |\n| --- | --- |\n| 1 | 2 |\n~~~\n", "1"],
      ["indented code", "    | a | b |\n    | --- | --- |\n    | 1 | 2 |\n", "1"],
      ["frontmatter", "---\nnote: |\n  | a | b |\n  | --- | --- |\n---\n", "a"],
      ["multiline Obsidian comment", "%%\n| a | b |\n| --- | --- |\n| 1 | 2 |\n%%\n", "1"],
      ["unclosed Obsidian comment", "%%\n| a | b |\n| --- | --- |\n| 1 | 2 |\n", "1"],
    ];

    for (const [label, source, needle] of cases) {
      expect([label, findTableAt(source, source.indexOf(needle))]).toEqual([label, null]);
    }
  });

  test("rejects invalid offsets (before BOM, splitting CRLF, past trailing newline)", () => {
    const bomCrlf = "\uFEFF| a | b |\r\n| --- | --- |\r\n";
    expect(findTableAt(bomCrlf, 0)).toBeNull();
    expect(findTableAt(bomCrlf, bomCrlf.indexOf("\r") + 1)).toBeNull();
    expect(findTableAt(bomCrlf, bomCrlf.length)).toBeNull();
    expect(findTableAt(bomCrlf, 1)).not.toBeNull();
  });
});

describe("Keep rules", () => {
  test("keeps untouched cells byte for byte with their exact spaces and minimal splices without tidying other rows", () => {
    const source = [
      "|   Name   |Role|  Gold |",
      "|---| :--- |---:|",
      "|  Mira|Scout   |12|",
      "|Bram   |  Guard|   4  |",
    ].join("\n");

    const { source: afterRow, edit } = mustEdit(source, insertRow(source, source.indexOf("Mira"), "below"));
    expect(edit.splices).toHaveLength(1);
    expect(edit.splices[0].start).toBe(edit.splices[0].end);
    const lines = afterRow.split("\n");
    expect(lines[0]).toBe("|   Name   |Role|  Gold |");
    expect(lines[1]).toBe("|---| :--- |---:|");
    expect(lines[2]).toBe("|  Mira|Scout   |12|");
    expect(lines[3]).toBe("|  |  |  |");
    expect(lines[4]).toBe("|Bram   |  Guard|   4  |");

    const { source: afterCol, edit: colEdit } = mustEdit(
      source,
      insertCol(source, source.indexOf("Role"), "right"),
    );
    // Every splice for column insertion is a pure zero-width insert, deleting 0 bytes of existing cells.
    expect(colEdit.splices).toHaveLength(4);
    for (const s of colEdit.splices) expect(s.start).toBe(s.end);
    const colLines = afterCol.split("\n");
    expect(colLines[0]).toBe("|   Name   |Role|  |  Gold |");
    expect(colLines[1]).toBe("|---| :--- | --- |---:|");
    expect(colLines[2]).toBe("|  Mira|Scout   |  |12|");
    expect(colLines[3]).toBe("|Bram   |  Guard|  |   4  |");
  });

  test("keeps escaped pipes and escaped backslashes verbatim", () => {
    const source = [
      "| Expr | Result |",
      "| --- | --- |",
      "| a\\|b | a\\\\|b |",
      "| a\\\\\\|c | ok |",
    ].join("\n");

    const table = mustTable(source, source.indexOf("Expr"));
    expect(table.body[0].cells.map(c => source.slice(c.contentRange.start, c.contentRange.end))).toEqual([
      "a\\|b",
      "a\\\\",
      "b",
    ]);
    expect(table.body[1].cells.map(c => source.slice(c.contentRange.start, c.contentRange.end))).toEqual([
      "a\\\\\\|c",
      "ok",
    ]);

    const { source: after } = mustEdit(source, insertCol(source, source.indexOf("Expr"), "left"));
    expect(after).toBe([
      "|  | Expr | Result |",
      "| --- | --- | --- |",
      "|  | a\\|b | a\\\\|b |",
      "|  | a\\\\\\|c | ok |",
    ].join("\n"));
  });

  test("keeps wikilink aliases with escaped pipes as single cells", () => {
    const source = [
      "| NPC | Place |",
      "| --- | --- |",
      "| [[Captain\\|Cap]] | [[Harbor#North\\|Docks]] |",
    ].join("\n");

    const table = mustTable(source, source.indexOf("Captain"));
    expect(table.body[0].cells).toHaveLength(2);
    expect(source.slice(table.body[0].cells[0].contentRange.start, table.body[0].cells[0].contentRange.end))
      .toBe("[[Captain\\|Cap]]");

    const { source: after } = mustEdit(source, alignCol(source, source.indexOf("Place"), "right"));
    expect(after).toContain("| [[Captain\\|Cap]] | [[Harbor#North\\|Docks]] |");
    expect(mustTable(after, after.indexOf("Captain")).alignments).toEqual(["none", "right"]);
  });

  test("reads pipes inside code spans the same way GFM does", () => {
    const escapedInCode = "| Code | Note |\n| --- | --- |\n| `a \\| b` | one |\n";
    const escapedTable = mustTable(escapedInCode, escapedInCode.indexOf("Code"));
    expect(escapedTable.body[0].cells).toHaveLength(2);
    expect(parseWithRemarkGfm(escapedInCode)[0].rows[1]).toHaveLength(2);

    const { source: edited } = mustEdit(escapedInCode, insertCol(escapedInCode, escapedInCode.indexOf("Note"), "right"));
    expect(edited).toContain("| `a \\| b` | one |  |");

    // In GFM, an unescaped `|` splits cells even inside backticks, so header count (2) != delimiter (1).
    const unescapedHeader = "| `a | b` |\n| --- |\n| 1 |\n";
    expect(findTableAt(unescapedHeader, unescapedHeader.indexOf("a"))).toBeNull();
    expect(parseWithRemarkGfm(unescapedHeader)).toEqual([]);

    const unescapedBody = "| Code | Note |\n| --- | --- |\n| `a | b` | two |\n";
    expect(mustTable(unescapedBody, unescapedBody.indexOf("Code")).body[0].cells).toHaveLength(3);
    expect(parseWithRemarkGfm(unescapedBody)[0].rows[1]).toHaveLength(3);
  });

  test("keeps cues inside cells intact and does not absorb standalone cues below the table", () => {
    const source = [
      "| Scene | Cue |",
      "| --- | --- |",
      "| Dock | %%ttrpg Tavern :: playlist:3@1; sfx:7%% |",
      "%%ttrpg Bell :: sfx:41%%",
    ].join("\n");

    const table = mustTable(source, source.indexOf("Dock"));
    expect(table.body).toHaveLength(1);
    expect(findTableAt(source, source.indexOf("Bell"))).toBeNull();

    const { source: after } = mustEdit(source, insertRow(source, source.indexOf("Dock"), "below"));
    expect(after).toBe([
      "| Scene | Cue |",
      "| --- | --- |",
      "| Dock | %%ttrpg Tavern :: playlist:3@1; sfx:7%% |",
      "|  |  |",
      "%%ttrpg Bell :: sfx:41%%",
    ].join("\n"));

    // Standalone comment inside a quote also terminates a quoted table.
    const quotedComment = "> | A | B |\n> | --- | --- |\n> %% note %%\n";
    expect(mustTable(quotedComment, quotedComment.indexOf("A")).body).toHaveLength(0);
  });

  test("keeps each line's own break (CRLF, LF, lone CR, mixed), the BOM and a missing last break", () => {
    const source = "\uFEFF| A | B |\r\n| --- | --- |\n| 1 | 2 |\r| 3 | 4 |";

    const { source: afterInsert } = mustEdit(source, insertRow(source, source.indexOf("3"), "below"));
    expect(afterInsert).toBe("\uFEFF| A | B |\r\n| --- | --- |\n| 1 | 2 |\r| 3 | 4 |\r\n|  |  |");
    expect(afterInsert.startsWith("\uFEFF")).toBe(true);
    expect(afterInsert.endsWith("\n")).toBe(false);

    const { source: afterDelete } = mustEdit(afterInsert, deleteRow(afterInsert, afterInsert.length));
    expect(afterDelete).toBe(source);

    const { source: afterAlign } = mustEdit(source, alignCol(source, source.indexOf("B"), "center"));
    expect(afterAlign).toBe("\uFEFF| A | B |\r\n| --- | :---: |\n| 1 | 2 |\r| 3 | 4 |");
  });

  test("keeps tables without outer pipes valid across row, column and alignment edits", () => {
    const source = "A | B\n--- | ---\n1 | 2";
    const table = mustTable(source, source.indexOf("1"));
    expect(table.hasOuterPipes).toBe(false);
    expect(table.columnCount).toBe(2);

    const { source: withCol } = mustEdit(source, insertCol(source, source.indexOf("A"), "right"));
    expect(withCol).toBe("A |  | B\n--- | --- | ---\n1 |  | 2");
    expect(parseWithRemarkGfm(withCol)[0].rows).toHaveLength(2);

    // Deleting down to 1 column on a pipeless table with no alignment adds pipes to the delimiter so it stays a table.
    const { source: oneCol } = mustEdit(source, deleteCol(source, source.indexOf("A")));
    expect(oneCol).toBe(" B\n| --- |\n 2");
    expect(findTableAt(oneCol, oneCol.indexOf("2"))?.columnCount).toBe(1);
    expect(parseWithRemarkGfm(oneCol)[0].rows).toEqual([["B"], ["2"]]);

    // Clearing alignment on a 1-column pipeless table adds pipes to keep it from turning into a setext underline.
    const singleColon = "Name\n:-:\nMira\n";
    const { source: cleared } = mustEdit(singleColon, alignCol(singleColon, 0, "none"));
    expect(cleared).toBe("Name\n| - |\nMira\n");
    expect(parseWithRemarkGfm(cleared)[0]).toEqual({ align: ["none"], rows: [["Name"], ["Mira"]] });
  });
});

describe("Uneven rows", () => {
  test("fills fewer cells only in the row and column being edited, leaving other short rows and extra cells untouched", () => {
    const source = [
      "| A | B | C |",
      "| --- | --- | --- |",
      "| short1 |",
      "| short2 |",
      "| 1 | 2 | 3 | extra |",
    ].join("\n");

    // Editing from header column C leaves both short rows completely untouched and keeps `extra` intact.
    const { source: fromHeader } = mustEdit(source, insertCol(source, source.indexOf("C"), "left"));
    expect(fromHeader).toBe([
      "| A | B |  | C |",
      "| --- | --- | --- | --- |",
      "| short1 |",
      "| short2 |",
      "| 1 | 2 |  | 3 | extra |",
    ].join("\n"));

    // Editing from short1 fills only short1 up to the inserted column; short2 stays untouched.
    const { source: fromShort } = mustEdit(source, insertCol(source, source.indexOf("short1"), "right"));
    expect(fromShort).toBe([
      "| A |  | B | C |",
      "| --- | --- | --- | --- |",
      "| short1 |  |",
      "| short2 |",
      "| 1 |  | 2 | 3 | extra |",
    ].join("\n"));

    // Deleting column C leaves short rows untouched and keeps `extra` in row 3.
    const { source: deleted } = mustEdit(source, deleteCol(source, source.indexOf("C")));
    expect(deleted).toBe([
      "| A | B |",
      "| --- | --- |",
      "| short1 |",
      "| short2 |",
      "| 1 | 2 | extra |",
    ].join("\n"));

    // Deleting column A turns 1-cell short rows into valid empty rows instead of blank lines.
    const { source: deletedFirst } = mustEdit(source, deleteCol(source, source.indexOf("A")));
    expect(deletedFirst).toBe([
      "| B | C |",
      "| --- | --- |",
      "|  |",
      "|  |",
      "| 2 | 3 | extra |",
    ].join("\n"));

    // Column operations invoked from an extra cell beyond the header columns are refused.
    const extraOffset = source.indexOf("extra");
    expect(insertCol(source, extraOffset, "right")).toEqual(refusedMatching(/extra cell/i));
    expect(deleteCol(source, extraOffset)).toEqual(refusedMatching(/extra cell/i));
    expect(alignCol(source, extraOffset, "left")).toEqual(refusedMatching(/extra cell/i));
  });
});

describe("Refuse rules", () => {
  test("refuses deleting the header row, delimiter row, or inserting above the header", () => {
    const source = "| A | B |\n| --- | --- |\n| 1 | 2 |\n";
    expect(deleteRow(source, source.indexOf("A"))).toEqual(refusedMatching(/header/i));
    expect(deleteRow(source, source.indexOf("---"))).toEqual(refusedMatching(/delimiter/i));
    expect(insertRow(source, source.indexOf("A"), "above")).toEqual(refusedMatching(/header/i));
  });

  test("refuses deleting the last remaining column", () => {
    const source = "| Only |\n| --- |\n| val |\n";
    expect(deleteCol(source, source.indexOf("Only"))).toEqual(refusedMatching(/last column/i));
  });

  test("refuses deleting a column when the remaining header would become a horizontal rule (09-R3)", () => {
    for (const rule of ["---", "***", "___", "- - -"]) {
      const source = `${rule} | Keep\n--- | ---\n1 | 2\n`;
      const offset = source.indexOf("Keep");
      expect(deleteCol(source, offset)).toEqual(refusedMatching(/horizontal rule/i));
      const actions = describeTableActions(mustTable(source, offset), offset);
      expect(actions?.deleteColumn).toMatch(/horizontal rule/i);
    }

    // With outer pipes, `| --- |` is still a valid 1-column table header, not a horizontal rule.
    const piped = "| --- | Drop |\n| --- | --- |\n| 1 | 2 |\n";
    const { source: after } = mustEdit(piped, deleteCol(piped, piped.indexOf("Drop")));
    expect(after).toBe("| --- |\n| --- |\n| 1 |\n");
    expect(parseWithRemarkGfm(after)[0].rows).toEqual([["---"], ["1"]]);
  });

  test("refuses anything that is not a valid GFM table", () => {
    const malformed: Array<[string, string, string]> = [
      ["fewer delimiter cells", "| A | B |\n| --- |\n| 1 | 2 |\n", "A"],
      ["more delimiter cells", "| A |\n| --- | --- |\n| 1 |\n", "A"],
      ["setext underline without pipe or colon", "Heading\n---\nBody\n", "Heading"],
      ["bad delimiter token", "| A | B |\n| --- | --x-- |\n| 1 | 2 |\n", "A"],
      ["colon without dash", "| A | B |\n| : | --- |\n| 1 | 2 |\n", "A"],
      ["lone pipe header", "|\n| --- |\n", "|"],
      ["plain paragraph", "Just some prose.\n", "prose"],
    ];

    for (const [label, source, needle] of malformed) {
      const offset = source.indexOf(needle);
      expect([label, findTableAt(source, offset)]).toEqual([label, null]);
    }
  });

  test("describeTableActions reports availability and refusal reasons accurately", () => {
    const source = "| A | B |\n| :--- | ---: |\n| 1 | 2 | extra |\n";
    const table = mustTable(source, source.indexOf("A"));
    expect(describeTableActions(table, source.indexOf("A"))).toEqual({
      alignment: "left",
      insertRowAbove: expect.stringMatching(/header/i),
      insertRowBelow: null,
      deleteRow: expect.stringMatching(/header/i),
      insertColumnLeft: null,
      insertColumnRight: null,
      deleteColumn: null,
      setAlignment: null,
    });
    expect(describeTableActions(table, source.indexOf("2"))).toEqual({
      alignment: "right",
      insertRowAbove: null,
      insertRowBelow: null,
      deleteRow: null,
      insertColumnLeft: null,
      insertColumnRight: null,
      deleteColumn: null,
      setAlignment: null,
    });
    expect(describeTableActions(table, source.indexOf("extra"))).toEqual({
      alignment: null,
      insertRowAbove: null,
      insertRowBelow: null,
      deleteRow: null,
      insertColumnLeft: expect.stringMatching(/extra cell/i),
      insertColumnRight: expect.stringMatching(/extra cell/i),
      deleteColumn: expect.stringMatching(/extra cell/i),
      setAlignment: expect.stringMatching(/extra cell/i),
    });
  });
});

describe("Cell navigation", () => {
  test("navigates next, previous, down and up across header and body, skipping the delimiter row", () => {
    const source = [
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "| 3 | 4 |",
    ].join("\n");
    const table = mustTable(source, source.indexOf("A"));

    expect(adjacentCell(table, source.indexOf("A"), "previous")).toBeNull();
    expect(adjacentCell(table, source.indexOf("A"), "up")).toBeNull();

    const nextFromA = adjacentCell(table, source.indexOf("A"), "next");
    expect(nextFromA).toMatchObject({ kind: "cell", rowIndex: 0, column: 1 });

    // Next from last header cell jumps over delimiter row to body row 1 col 0.
    const nextFromB = adjacentCell(table, source.indexOf("B"), "next");
    expect(nextFromB).toMatchObject({ kind: "cell", rowIndex: 1, column: 0 });
    expect(adjacentCell(table, source.indexOf("1"), "previous")).toMatchObject({
      kind: "cell",
      rowIndex: 0,
      column: 1,
    });

    // Vertical moves skip delimiter row in both directions.
    expect(adjacentCell(table, source.indexOf("B"), "down")).toMatchObject({
      kind: "cell",
      rowIndex: 1,
      column: 1,
    });
    expect(adjacentCell(table, source.indexOf("2"), "up")).toMatchObject({
      kind: "cell",
      rowIndex: 0,
      column: 1,
    });
    expect(adjacentCell(table, source.indexOf("4"), "down")).toBeNull();

    // Tab in the last cell requests adding a row; nowhere else does.
    expect(shouldTabAddRow(table, source.indexOf("3"))).toBe(false);
    expect(shouldTabAddRow(table, source.indexOf("4"))).toBe(true);
    expect(adjacentCell(table, source.indexOf("4"), "next")).toEqual({
      kind: "addRow",
      afterRowIndex: 2,
    });

    // Header-only table: Tab on last header cell also adds a row.
    const headerOnly = "| A | B |\n| --- | --- |\n";
    const hoTable = mustTable(headerOnly, headerOnly.indexOf("B"));
    expect(shouldTabAddRow(hoTable, headerOnly.indexOf("B"))).toBe(true);
    expect(adjacentCell(hoTable, headerOnly.indexOf("B"), "next")).toEqual({
      kind: "addRow",
      afterRowIndex: 0,
    });
  });

  test("clamps vertical moves to available cells on short rows", () => {
    const source = "| A | B | C |\n| --- | --- | --- |\n| only |\n";
    const table = mustTable(source, source.indexOf("C"));
    expect(adjacentCell(table, source.indexOf("C"), "down")).toMatchObject({
      kind: "cell",
      rowIndex: 1,
      column: 0,
    });
  });
});

describe("Insert then delete round-trip restores original bytes", () => {
  const samples = [
    ["standard LF", "| A | B |\n| --- | :---: |\n| 1 | 2 |\n"],
    ["BOM and CRLF", "\uFEFF| A | B |\r\n| --- | --- |\r\n| 1 | 2 |\r\n"],
    ["mixed EOL no final break", "| A | B |\r\n| --- | --- |\n| 1 | 2 |"],
    ["pipeless", "A | B\n--- | ---\n1 | 2\n"],
    ["single column pipeless", "A\n:-:\n1\n"],
    ["leading pipe only", "| A | B\n| --- | ---\n| 1 | 2\n"],
    ["trailing pipe only", "A | B |\n--- | --- |\n1 | 2 |\n"],
    ["callout", "> [!info]\n> | A | B |\n> | --- | --- |\n> | 1 | 2 |\n"],
    ["list item", "- | A | B |\n  | --- | --- |\n  | 1 | 2 |\n"],
    ["uneven rows", "| A | B | C |\n| --- | --- | --- |\n| short |\n| 1 | 2 | 3 | extra |\n"],
    ["header only no final break", "| A | B |\n| --- | --- |"],
  ] as const;

  test.each(samples)("row insert then delete restores exact bytes (%s)", (_name, source) => {
    const startOffset = source.indexOf("A");
    const table = mustTable(source, startOffset);

    const { source: afterHeaderBelow, edit: e1 } = mustEdit(source, insertRow(source, startOffset, "below"));
    const { source: restored1 } = mustEdit(afterHeaderBelow, deleteRow(afterHeaderBelow, e1.selection.start));
    expect(restored1).toBe(source);

    for (const row of table.body) {
      const offset = row.cells[0].contentRange.start;
      for (const pos of ["above", "below"] as const) {
        const { source: inserted, edit } = mustEdit(source, insertRow(source, offset, pos));
        const { source: restored } = mustEdit(inserted, deleteRow(inserted, edit.selection.start));
        expect(restored).toBe(source);
      }
    }
  });

  test.each(samples)("column insert then delete restores exact bytes (%s)", (_name, source) => {
    const table = mustTable(source, source.indexOf("A"));
    for (let col = 0; col < table.columnCount; col += 1) {
      const offset = table.header.cells[col].contentRange.start;
      for (const side of ["left", "right"] as const) {
        const { source: inserted, edit } = mustEdit(source, insertCol(source, offset, side));
        const { source: restored } = mustEdit(inserted, deleteCol(inserted, edit.selection.start));
        expect(restored).toBe(source);
      }
    }
  });
});

describe("Cross-check against remark-gfm", () => {
  test("parsed structure and edited results agree with remark-gfm across varied tables", () => {
    const cases = [
      "| Name | HP |\n| :--- | ---: |\n| Goblin | 7 |\n",
      "Item | Qty\n--- | :-:\nRope | 1\n",
      "> | A | B |\n> | --- | --- |\n> | [[Captain\\|Cap]] | `x \\| y` |\n",
      "- | A | B |\n  | --- | --- |\n  | 1 | 2 |\n",
      "| A | B |\n| --- | --- |\n| 1 |\n| 1 | 2 | 3 |\n",
    ];

    const verifyAgainstRemark = (md: string, offset: number) => {
      const ours = mustTable(md, offset);
      const [gfm] = parseWithRemarkGfm(md);
      expect(gfm).toBeDefined();
      expect(gfm.align).toEqual(ours.alignments);
      expect(gfm.rows).toHaveLength(ours.rows.length);
      for (let r = 0; r < ours.rows.length; r += 1) {
        expect(gfm.rows[r]).toHaveLength(ours.rows[r].cells.length);
      }
    };

    for (const source of cases) {
      const firstCellOffset = mustTable(source, source.search(/[A-Za-z]/)).header.cells[0].contentRange.start;
      verifyAgainstRemark(source, firstCellOffset);

      const { source: r1, edit: e1 } = mustEdit(source, insertRow(source, firstCellOffset, "below"));
      verifyAgainstRemark(r1, e1.selection.start);

      const { source: c1, edit: e2 } = mustEdit(r1, insertCol(r1, e1.selection.start, "right"));
      verifyAgainstRemark(c1, e2.selection.start);

      const { source: a1, edit: e3 } = mustEdit(c1, alignCol(c1, e2.selection.start, "center"));
      verifyAgainstRemark(a1, e3.selection.start);

      const { source: c2, edit: e4 } = mustEdit(a1, deleteCol(a1, e3.selection.start));
      verifyAgainstRemark(c2, e4.selection.start);

      const { source: r2, edit: e5 } = mustEdit(c2, deleteRow(c2, e4.selection.start));
      verifyAgainstRemark(r2, e5.selection.start);
    }
  });
});

type RandomOp =
  | { kind: "insRow"; row: number; pos: "above" | "below" }
  | { kind: "delRow"; row: number }
  | { kind: "insCol"; row: number; col: number; side: "left" | "right" }
  | { kind: "delCol"; row: number; col: number }
  | { kind: "align"; col: number; alignment: TableAlignment };

function assertCellsPreserved(
  op: RandomOp,
  table: MarkdownTable,
  nextTable: MarkdownTable,
  rawCells: string[][],
  nextRaw: string[][],
  rowIndex: number,
  colIndex: number,
): void {
  if (op.kind === "insRow") {
    const insertedIndex = op.pos === "above" ? rowIndex : rowIndex + 1;
    if (nextRaw.length !== rawCells.length + 1) throw new Error("Row count mismatch after insert");
    for (let r = 0; r < rawCells.length; r += 1) {
      const targetR = r < insertedIndex ? r : r + 1;
      if (JSON.stringify(nextRaw[targetR]) !== JSON.stringify(rawCells[r])) {
        throw new Error(`Untouched row ${r} changed on insRow`);
      }
    }
    return;
  }
  if (op.kind === "delRow") {
    if (nextRaw.length !== rawCells.length - 1) throw new Error("Row count mismatch after delete");
    for (let r = 0; r < rawCells.length; r += 1) {
      if (r === rowIndex) continue;
      const targetR = r < rowIndex ? r : r - 1;
      if (JSON.stringify(nextRaw[targetR]) !== JSON.stringify(rawCells[r])) {
        throw new Error(`Untouched row ${r} changed on delRow`);
      }
    }
    return;
  }
  if (op.kind === "insCol") {
    const insertAt = op.side === "left" ? colIndex : colIndex + 1;
    if (nextTable.columnCount !== table.columnCount + 1) throw new Error("Column count mismatch after insert");
    for (let r = 0; r < rawCells.length; r += 1) {
      for (let c = 0; c < rawCells[r].length; c += 1) {
        const shifted = insertAt < rawCells[r].length || r === 0 || r === rowIndex;
        const targetC = shifted && c >= insertAt ? c + 1 : c;
        if (nextRaw[r][targetC] !== rawCells[r][c]) {
          throw new Error(`Untouched cell (${r},${c}) changed on insCol: ${rawCells[r][c]} -> ${nextRaw[r][targetC]}`);
        }
      }
    }
    return;
  }
  if (op.kind === "delCol") {
    if (nextTable.columnCount !== table.columnCount - 1) throw new Error("Column count mismatch after delete");
    for (let r = 0; r < rawCells.length; r += 1) {
      for (let c = 0; c < rawCells[r].length; c += 1) {
        if (c === colIndex) continue;
        const targetC = c < colIndex ? c : c - 1;
        const allowedLeadingSpaceToIndent = colIndex === 0 && !table.rows[r].hasLeadingPipe && c === 1;
        const matches = allowedLeadingSpaceToIndent
          ? nextRaw[r][targetC].trim() === rawCells[r][c].trim()
          : nextRaw[r][targetC] === rawCells[r][c];
        if (!matches) {
          throw new Error(`Untouched cell (${r},${c}) changed on delCol: ${rawCells[r][c]} -> ${nextRaw[r][targetC]}`);
        }
      }
    }
    return;
  }
  if (JSON.stringify(nextRaw) !== JSON.stringify(rawCells)) {
    throw new Error("Cells changed during setTableColumnAlignment");
  }
  if (nextTable.alignments[colIndex] !== op.alignment) {
    throw new Error("Alignment did not update");
  }
}

describe("Randomised property tests", () => {
  const cellTextArb = fc.oneof(
    fc.stringMatching(/^[a-zA-Z0-9]{1,8}$/),
    fc.constant("[[Captain\\|Cap]]"),
    fc.constant("`a \\| b`"),
    fc.constant("a\\|b"),
    fc.constant("%%ttrpg Bell :: sfx:1%%"),
  );

  const paddedCellArb = fc
    .tuple(fc.constantFrom("", " ", "  "), cellTextArb, fc.constantFrom("", " ", "  "))
    .map(([l, text, r]) => `${l}${text}${r}`);

  const tableSpecArb = fc.record({
    bom: fc.boolean(),
    prefixKind: fc.constantFrom<"plain" | "quote" | "list">("plain", "quote", "list"),
    outerPipes: fc.constantFrom<"both" | "none" | "leading" | "trailing">("both", "none", "leading", "trailing"),
    cols: fc.integer({ min: 2, max: 4 }),
    bodyRowWidths: fc.array(fc.integer({ min: -1, max: 1 }), { minLength: 1, maxLength: 4 }),
    trailingEol: fc.boolean(),
    alignments: fc.array(fc.constantFrom<TableAlignment>("none", "left", "center", "right"), {
      minLength: 4,
      maxLength: 4,
    }),
    eols: fc.array(fc.constantFrom("\n", "\r\n"), { minLength: 6, maxLength: 6 }),
    cells: fc.array(paddedCellArb, { minLength: 30, maxLength: 30 }),
  });

  function buildTableNote(spec: {
    bom: boolean;
    prefixKind: "plain" | "quote" | "list";
    outerPipes: "both" | "none" | "leading" | "trailing";
    cols: number;
    bodyRowWidths: number[];
    trailingEol: boolean;
    alignments: TableAlignment[];
    eols: string[];
    cells: string[];
  }): { source: string; before: string; after: string } {
    const leadPipe = spec.outerPipes === "both" || spec.outerPipes === "leading";
    const trailPipe = spec.outerPipes === "both" || spec.outerPipes === "trailing";
    const fmt = (items: string[], isFirst: boolean) => {
      const prefix =
        spec.prefixKind === "quote" ? "> " : spec.prefixKind === "list" ? (isFirst ? "- " : "  ") : "";
      return `${prefix}${leadPipe ? "|" : ""}${items.join("|")}${trailPipe ? "|" : ""}`;
    };

    const delimToken = (a: TableAlignment) =>
      a === "left" ? ":---" : a === "right" ? "---:" : a === "center" ? ":---:" : "---";

    let cursor = 0;
    const take = (n: number) => {
      const slice = spec.cells.slice(cursor, cursor + n);
      cursor += n;
      if (!leadPipe && slice[0]) slice[0] = slice[0].trimStart();
      // Keep a 1-cell pipeless body row from being a bare standalone Obsidian comment.
      if (!leadPipe && !trailPipe && n === 1 && slice[0]?.trim().startsWith("%%")) {
        slice[0] = "solo";
      }
      return slice;
    };

    const lines: string[] = [
      fmt(take(spec.cols), true),
      fmt(spec.alignments.slice(0, spec.cols).map(a => ` ${delimToken(a)} `), false),
    ];
    for (const delta of spec.bodyRowWidths) {
      const width = Math.max(1, spec.cols + delta);
      lines.push(fmt(take(width), false));
    }

    const before = `${spec.bom ? "\uFEFF" : ""}Intro line\n\n`;
    const after = spec.trailingEol ? "\n\nOutro line" : "";
    let tableText = "";
    for (let i = 0; i < lines.length; i += 1) {
      tableText += lines[i];
      if (i < lines.length - 1 || spec.trailingEol) {
        tableText += spec.eols[i % spec.eols.length];
      }
    }
    return { source: before + tableText + after, before, after };
  }

  const opArb: fc.Arbitrary<RandomOp> = fc.oneof(
    fc.record({ kind: fc.constant("insRow" as const), row: fc.nat(5), pos: fc.constantFrom("above" as const, "below" as const) }),
    fc.record({ kind: fc.constant("delRow" as const), row: fc.nat(5) }),
    fc.record({
      kind: fc.constant("insCol" as const),
      row: fc.nat(5),
      col: fc.nat(5),
      side: fc.constantFrom("left" as const, "right" as const),
    }),
    fc.record({ kind: fc.constant("delCol" as const), row: fc.nat(5), col: fc.nat(5) }),
    fc.record({
      kind: fc.constant("align" as const),
      col: fc.nat(5),
      alignment: fc.constantFrom<TableAlignment>("none", "left", "center", "right"),
    }),
  );

  test("random sequences of edits preserve every untouched cell verbatim and keep the table valid", () => {
    let appliedEdits = 0;
    fc.assert(
      fc.property(tableSpecArb, fc.array(opArb, { minLength: 1, maxLength: 8 }), (spec, ops) => {
        const { source: initial, before, after } = buildTableNote(spec);
        let current = initial;
        const tableStart = before.length;

        for (const op of ops) {
          const table = mustTable(current, tableStart);
          const rawCells = table.rows.map(r => r.cells.map(c => current.slice(c.range.start, c.range.end)));
          const rowIndex = op.kind === "align" ? 0 : op.row % table.rows.length;
          const row = table.rows[rowIndex];
          const maxCol = Math.min(table.columnCount, row.cells.length);
          const colIndex =
            op.kind === "insCol" || op.kind === "delCol" || op.kind === "align"
              ? op.col % maxCol
              : 0;
          const offset = row.cells[colIndex].contentRange.start;

          let res: ParseResult<TableEdit>;
          if (op.kind === "insRow") res = insertRow(current, offset, op.pos);
          else if (op.kind === "delRow") res = deleteRow(current, offset);
          else if (op.kind === "insCol") res = insertCol(current, offset, op.side);
          else if (op.kind === "delCol") res = deleteCol(current, offset);
          else res = alignCol(current, offset, op.alignment);

          if (!res.ok) continue;
          appliedEdits += 1;
          const next = applySourceSplices(current, res.value.splices);

          if (!next.startsWith(before) || !next.endsWith(after)) {
            throw new Error("Surrounding note bytes changed");
          }
          const nextTable = mustTable(next, tableStart);
          if (!findTableAt(next, res.value.selection.start)) {
            throw new Error("Post-edit selection landed outside table");
          }
          const nextRaw = nextTable.rows.map(r => r.cells.map(c => next.slice(c.range.start, c.range.end)));
          assertCellsPreserved(op, table, nextTable, rawCells, nextRaw, rowIndex, colIndex);

          current = next;
        }
        return true;
      }),
      { numRuns: 150, seed: 20261225 },
    );
    expect(appliedEdits).toBeGreaterThan(200);
  });
});
