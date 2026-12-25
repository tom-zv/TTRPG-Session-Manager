import type { SourceRange } from "./actionScanner.js";
import type { ParseResult } from "./types.js";

export type TableAlignment = "none" | "left" | "center" | "right";
export type TableDirection = "next" | "previous" | "up" | "down";

export interface SourceSplice {
  start: number;
  end: number;
  text: string;
}

/** One line of a candidate GFM table, already split from its container prefix by the caller. */
export interface TableLine {
  /** One-based line number. */
  line: number;
  /** Line bounds excluding its trailing line break. */
  lineRange: SourceRange;
  /** Line bounds including its trailing line break, if present. */
  fullLineRange: SourceRange;
  /** Trailing line break (`"\r\n"`, `"\n"`, `"\r"`, or `""`). */
  eol: string;
  /** Container prefix on this line (e.g. `""`, `"> "`, `"- "`, `"  "`, `"> - "`). */
  prefix: string;
  /** Line text after `prefix` (excluding `eol`). */
  rest: string;
}

export interface TableCell {
  column: number;
  /** Full cell interior between pipes (or row edges when outer pipes are absent). */
  range: SourceRange;
  /** Trimmed cell content, or a zero-width caret range inside an empty cell. */
  contentRange: SourceRange;
}

export interface TableRow {
  /** 0 for the header row, 1..n for body rows. */
  rowIndex: number;
  /** One-based source line number. */
  line: number;
  /** Line bounds excluding its trailing line break, starting after any leading BOM. */
  lineRange: SourceRange;
  /** Line bounds including its trailing line break, if present. */
  fullLineRange: SourceRange;
  eol: string;
  /** Full line text (`prefix + rest`, excluding `eol`). */
  text: string;
  /** Container prefix on this line (e.g. `> `, `- `, `  `, `>   `). */
  prefix: string;
  /** Leading 0–3 spaces between `prefix` and the row content. */
  indent: string;
  hasLeadingPipe: boolean;
  hasTrailingPipe: boolean;
  cells: TableCell[];
}

export interface TableDelimiterRow {
  line: number;
  lineRange: SourceRange;
  fullLineRange: SourceRange;
  eol: string;
  /** Full line text (`prefix + rest`, excluding `eol`). */
  text: string;
  prefix: string;
  indent: string;
  hasLeadingPipe: boolean;
  hasTrailingPipe: boolean;
  cells: TableCell[];
}

export interface MarkdownTable {
  range: SourceRange;
  fullRange: SourceRange;
  columnCount: number;
  alignments: TableAlignment[];
  header: TableRow;
  delimiter: TableDelimiterRow;
  body: TableRow[];
  /** `[header, ...body]` in source order. */
  rows: TableRow[];
  /** Prefix to place on newly inserted rows in this table's container. */
  continuationPrefix: string;
  hasOuterPipes: boolean;
}

export type TableLocation =
  | { kind: "cell"; rowIndex: number; column: number; cell: TableCell }
  | { kind: "delimiter"; column: number; cell: TableCell };

export type TableNavigation =
  | { kind: "cell"; rowIndex: number; column: number; range: SourceRange; contentRange: SourceRange }
  | { kind: "addRow"; afterRowIndex: number };

export interface TableEdit {
  /** Disjoint splices in ascending `start` order against the input coordinate space. */
  splices: SourceSplice[];
  /** Post-edit caret/selection range after applying `splices`. */
  selection: SourceRange;
}

/** Availability and disabled reasons for every table toolbar action at a caret position. */
export interface TableActionState {
  alignment: TableAlignment | null;
  insertRowAbove: string | null;
  insertRowBelow: string | null;
  deleteRow: string | null;
  insertColumnLeft: string | null;
  insertColumnRight: string | null;
  deleteColumn: string | null;
  setAlignment: string | null;
}

interface ParsedRowCells {
  indent: string;
  hasLeadingPipe: boolean;
  hasTrailingPipe: boolean;
  cells: TableCell[];
}

const DELIMITER_CELL = /^:?-+:?$/;
const ATX_HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const THEMATIC_BREAK = /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HTML_TYPE_1_OPEN = /^ {0,3}<(?:pre|script|style|textarea)(?:[ \t>]|$)/i;
const HTML_TYPE_2_OPEN = /^ {0,3}<!--/;
const HTML_TYPE_3_OPEN = /^ {0,3}<\?/;
const HTML_TYPE_4_OPEN = /^ {0,3}<![A-Z]/;
const HTML_TYPE_5_OPEN = /^ {0,3}<!\[CDATA\[/;
const HTML_TYPE_6_OPEN =
  /^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h1|h2|h3|h4|h5|h6|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[ \t>]|\/?>|$)/i;
const HTML_TYPE_7_OPEN =
  /^ {0,3}(?:<[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[A-Za-z_:][A-Za-z0-9_.:-]*(?:[ \t]*=[ \t]*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*[ \t]*\/?>|<\/[A-Za-z][A-Za-z0-9-]*[ \t]*>)[ \t]*$/;
const QUOTE_PREFIX = /^ {0,3}>[ \t]?/;
const LIST_MARKER = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)/;
export const STANDALONE_OBSIDIAN_COMMENT = /^[ \t]*%%(?:(?!%%)[^\r\n])*%%[ \t]*$/;

const REASON_INSERT_ABOVE_HEADER = "Cannot insert a row above the header row";
const REASON_DELETE_HEADER = "Cannot delete the header row";
const REASON_DELETE_DELIMITER = "Cannot delete the delimiter row";
const REASON_DELETE_LAST_COLUMN = "Cannot delete the last column";
const REASON_DELETE_BECOMES_RULE =
  "Cannot delete this column because the remaining header would become a horizontal rule";
const REASON_EXTRA_INSERT_COL = "Cannot insert a column relative to an extra cell beyond the table header";
const REASON_EXTRA_DELETE_COL = "Cannot delete an extra cell beyond the table header columns";
const REASON_EXTRA_ALIGN = "Cannot set alignment on an extra cell beyond the table header columns";

function leadingIndentColumns(text: string): number {
  let col = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === " ") col += 1;
    else if (ch === "\t") col += 4 - (col % 4);
    else break;
  }
  return col;
}

function isFenceOpen(rest: string): boolean {
  const match = FENCE_OPEN.exec(rest);
  if (!match) return false;
  return !(match[1][0] === "`" && match[2].includes("`"));
}

function isHtmlBlockOpen(rest: string): boolean {
  return (
    HTML_TYPE_1_OPEN.test(rest) ||
    HTML_TYPE_2_OPEN.test(rest) ||
    HTML_TYPE_3_OPEN.test(rest) ||
    HTML_TYPE_4_OPEN.test(rest) ||
    HTML_TYPE_5_OPEN.test(rest) ||
    HTML_TYPE_6_OPEN.test(rest) ||
    HTML_TYPE_7_OPEN.test(rest)
  );
}

/** Finds every unescaped `|` in `text` using GFM's table escape rule (`\\` and `\|`). */
function findUnescapedPipes(text: string): number[] {
  const pipes: number[] = [];
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    if (ch === "\\") {
      if (index + 1 < text.length && (text[index + 1] === "\\" || text[index + 1] === "|")) {
        index += 2;
        continue;
      }
    } else if (ch === "|") {
      pipes.push(index);
    }
    index += 1;
  }
  return pipes;
}

function cellContentRange(raw: string, start: number, hasLeadingPipe: boolean, column: number): SourceRange {
  const trimmed = raw.trim();
  if (trimmed.length > 0) {
    const lead = /^[ \t]*/.exec(raw)![0].length;
    const trail = /[ \t]*$/.exec(raw)![0].length;
    return { start: start + lead, end: start + raw.length - trail };
  }
  const caret =
    raw.length >= 2 || (raw.length === 1 && (column > 0 || hasLeadingPipe))
      ? start + 1
      : start;
  return { start: caret, end: caret };
}

function parseRowCells(rest: string, restStart: number): ParsedRowCells | null {
  if (!rest.trim()) return null;
  const indent = /^( {0,3})/.exec(rest)![1];
  const rowText = rest.slice(indent.length);
  const rowStart = restStart + indent.length;
  const trimmedEnd = rowText.replace(/[ \t]+$/, "");
  if (!trimmedEnd) return null;

  const pipes = findUnescapedPipes(rowText);
  const hasLeadingPipe = pipes.length > 0 && pipes[0] === 0;
  const hasTrailingPipe =
    pipes.length > (hasLeadingPipe ? 1 : 0) && pipes[pipes.length - 1] === trimmedEnd.length - 1;

  const innerPipes = pipes.slice(
    hasLeadingPipe ? 1 : 0,
    hasTrailingPipe ? pipes.length - 1 : pipes.length,
  );
  const startOffset = hasLeadingPipe ? 1 : 0;
  const endOffset = hasTrailingPipe ? trimmedEnd.length - 1 : rowText.length;

  const cells: TableCell[] = [];
  let cellStart = startOffset;
  for (let i = 0; i <= innerPipes.length; i += 1) {
    const cellEnd = i < innerPipes.length ? innerPipes[i] : endOffset;
    const raw = rowText.slice(cellStart, cellEnd);
    const absStart = rowStart + cellStart;
    cells.push({
      column: i,
      range: { start: absStart, end: rowStart + cellEnd },
      contentRange: cellContentRange(raw, absStart, hasLeadingPipe, i),
    });
    cellStart = cellEnd + 1;
  }

  return {
    indent,
    hasLeadingPipe,
    hasTrailingPipe,
    cells,
  };
}

function parseAlignment(trimmedCell: string): TableAlignment | null {
  if (!DELIMITER_CELL.test(trimmedCell)) return null;
  const left = trimmedCell.startsWith(":");
  const right = trimmedCell.endsWith(":");
  if (left && right) return "center";
  if (left) return "left";
  if (right) return "right";
  return "none";
}

function sliceRow(row: Pick<TableRow, "lineRange" | "text">, start: number, end: number): string {
  return row.text.slice(start - row.lineRange.start, end - row.lineRange.start);
}

function isRowLeafBlocker(rest: string): boolean {
  return (
    leadingIndentColumns(rest) >= 4 ||
    ATX_HEADING.test(rest) ||
    THEMATIC_BREAK.test(rest) ||
    STANDALONE_OBSIDIAN_COMMENT.test(rest)
  );
}

function parseHeaderLine(line: TableLine): TableRow | null {
  if (!line.rest.trim() || isRowLeafBlocker(line.rest)) return null;
  const restStart = line.lineRange.start + line.prefix.length;
  const parsed = parseRowCells(line.rest, restStart);
  if (!parsed) return null;
  // GFM rejects a lone `|` as a table header row.
  if (line.rest.slice(parsed.indent.length).trim() === "|") return null;
  return {
    rowIndex: 0,
    line: line.line,
    lineRange: line.lineRange,
    fullLineRange: line.fullLineRange,
    eol: line.eol,
    text: line.prefix + line.rest,
    prefix: line.prefix,
    indent: parsed.indent,
    hasLeadingPipe: parsed.hasLeadingPipe,
    hasTrailingPipe: parsed.hasTrailingPipe,
    cells: parsed.cells,
  };
}

function parseDelimiterLine(line: TableLine): { row: TableDelimiterRow; alignments: TableAlignment[] } | null {
  if (!line.rest.trim()) return null;
  const restStart = line.lineRange.start + line.prefix.length;
  const parsed = parseRowCells(line.rest, restStart);
  if (!parsed) return null;
  const rowText = line.rest.slice(parsed.indent.length);
  // GFM requires at least one `|` or `:` so a bare `---` stays a setext underline / thematic break.
  if (!rowText.includes("|") && !rowText.includes(":")) return null;

  const fullText = line.prefix + line.rest;
  const alignments: TableAlignment[] = [];
  for (const cell of parsed.cells) {
    const trimmed = fullText.slice(cell.range.start - line.lineRange.start, cell.range.end - line.lineRange.start).trim();
    const alignment = parseAlignment(trimmed);
    if (alignment === null) return null;
    alignments.push(alignment);
  }
  return {
    row: {
      line: line.line,
      lineRange: line.lineRange,
      fullLineRange: line.fullLineRange,
      eol: line.eol,
      text: fullText,
      prefix: line.prefix,
      indent: parsed.indent,
      hasLeadingPipe: parsed.hasLeadingPipe,
      hasTrailingPipe: parsed.hasTrailingPipe,
      cells: parsed.cells,
    },
    alignments,
  };
}

function parseBodyLine(line: TableLine, rowIndex: number): TableRow | null {
  if (!line.rest.trim() || isRowLeafBlocker(line.rest)) return null;
  const restStart = line.lineRange.start + line.prefix.length;
  const parsed = parseRowCells(line.rest, restStart);
  if (!parsed) return null;
  return {
    rowIndex,
    line: line.line,
    lineRange: line.lineRange,
    fullLineRange: line.fullLineRange,
    eol: line.eol,
    text: line.prefix + line.rest,
    prefix: line.prefix,
    indent: parsed.indent,
    hasLeadingPipe: parsed.hasLeadingPipe,
    hasTrailingPipe: parsed.hasTrailingPipe,
    cells: parsed.cells,
  };
}

/**
 * Builds a validated `MarkdownTable` from the lines of a single candidate table block
 * (header, delimiter, and any body rows) supplied by the caller.
 */
export function parseTableFromLines(lines: readonly TableLine[]): MarkdownTable | null {
  if (lines.length < 2) return null;
  const header = parseHeaderLine(lines[0]);
  const delimiter = header ? parseDelimiterLine(lines[1]) : null;
  if (!header || !delimiter || header.cells.length !== delimiter.row.cells.length) return null;

  const body: TableRow[] = [];
  for (let i = 2; i < lines.length; i += 1) {
    const bodyRow = parseBodyLine(lines[i], body.length + 1);
    if (!bodyRow) break;
    body.push(bodyRow);
  }

  const lastRow = body.at(-1) ?? delimiter.row;
  return {
    range: { start: header.lineRange.start, end: lastRow.lineRange.end },
    fullRange: { start: header.fullLineRange.start, end: lastRow.fullLineRange.end },
    columnCount: header.cells.length,
    alignments: delimiter.alignments,
    header,
    delimiter: delimiter.row,
    body,
    rows: [header, ...body],
    continuationPrefix: delimiter.row.prefix,
    hasOuterPipes:
      header.hasLeadingPipe ||
      header.hasTrailingPipe ||
      delimiter.row.hasLeadingPipe ||
      delimiter.row.hasTrailingPipe,
  };
}

function cellAtOffset(cells: readonly TableCell[], offset: number): TableCell {
  if (offset <= cells[0].range.start) return cells[0];
  for (const cell of cells) {
    if (offset >= cell.range.start && offset <= cell.range.end) return cell;
  }
  return cells[cells.length - 1];
}

/** Identifies which header/body cell or delimiter cell holds `offset`. */
export function locateTableCell(table: MarkdownTable, offset: number): TableLocation | null {
  if (offset >= table.delimiter.lineRange.start && offset <= table.delimiter.lineRange.end) {
    const cell = cellAtOffset(table.delimiter.cells, offset);
    return { kind: "delimiter", column: cell.column, cell };
  }
  for (const row of table.rows) {
    if (offset >= row.lineRange.start && offset <= row.lineRange.end) {
      const cell = cellAtOffset(row.cells, offset);
      return { kind: "cell", rowIndex: row.rowIndex, column: cell.column, cell };
    }
  }
  return null;
}

function cellNav(row: TableRow, column: number): TableNavigation {
  const clamped = Math.min(column, row.cells.length - 1);
  const cell = row.cells[clamped];
  return {
    kind: "cell",
    rowIndex: row.rowIndex,
    column: clamped,
    range: cell.range,
    contentRange: cell.contentRange,
  };
}

/**
 * Returns the next, previous, upper or lower cell relative to `offset`, skipping the delimiter row.
 * Moving `"next"` from the last cell of the last row returns `{ kind: "addRow", afterRowIndex }`.
 */
export function adjacentCell(
  table: MarkdownTable,
  offset: number,
  direction: TableDirection,
): TableNavigation | null {
  const loc = locateTableCell(table, offset);
  if (!loc) return null;

  if (direction === "next") {
    if (loc.kind === "delimiter") {
      return table.body.length > 0 ? cellNav(table.body[0], 0) : { kind: "addRow", afterRowIndex: 0 };
    }
    const row = table.rows[loc.rowIndex];
    if (loc.column + 1 < row.cells.length) return cellNav(row, loc.column + 1);
    if (loc.rowIndex + 1 < table.rows.length) return cellNav(table.rows[loc.rowIndex + 1], 0);
    return { kind: "addRow", afterRowIndex: loc.rowIndex };
  }

  if (direction === "previous") {
    if (loc.kind === "delimiter") return cellNav(table.header, table.header.cells.length - 1);
    if (loc.column > 0) return cellNav(table.rows[loc.rowIndex], loc.column - 1);
    if (loc.rowIndex > 0) {
      const prev = table.rows[loc.rowIndex - 1];
      return cellNav(prev, prev.cells.length - 1);
    }
    return null;
  }

  if (direction === "down") {
    if (loc.kind === "delimiter") return table.body.length > 0 ? cellNav(table.body[0], loc.column) : null;
    return loc.rowIndex + 1 < table.rows.length ? cellNav(table.rows[loc.rowIndex + 1], loc.column) : null;
  }

  if (loc.kind === "delimiter") return cellNav(table.header, loc.column);
  return loc.rowIndex > 0 ? cellNav(table.rows[loc.rowIndex - 1], loc.column) : null;
}

/** True when pressing Tab at `offset` is in the last cell of the table and should append a new row. */
export function shouldTabAddRow(table: MarkdownTable, offset: number): boolean {
  return adjacentCell(table, offset, "next")?.kind === "addRow";
}

/** Applies disjoint ascending source splices to `source`. */
export function applySourceSplices(source: string, splices: readonly SourceSplice[]): string {
  if (splices.length === 0) return source;
  let result = "";
  let cursor = 0;
  for (const splice of splices) {
    if (splice.start < cursor || splice.end < splice.start || splice.end > source.length) {
      throw new RangeError("Source splices must be sorted, disjoint and within bounds");
    }
    result += source.slice(cursor, splice.start) + splice.text;
    cursor = splice.end;
  }
  return result + source.slice(cursor);
}

function mapOffset(offset: number, splices: readonly SourceSplice[]): number {
  let delta = 0;
  for (const splice of splices) {
    if (splice.end <= offset) {
      delta += splice.text.length - (splice.end - splice.start);
    } else if (splice.start < offset) {
      return splice.start + delta + splice.text.length;
    } else {
      break;
    }
  }
  return offset + delta;
}

function applyRowSplice(row: Pick<TableRow, "lineRange" | "text">, splice: SourceSplice | null): string {
  if (!splice) return row.text;
  const relStart = splice.start - row.lineRange.start;
  const relEnd = splice.end - row.lineRange.start;
  return row.text.slice(0, relStart) + splice.text + row.text.slice(relEnd);
}

function selectionInSplicedRow(
  row: TableRow,
  rowSplice: SourceSplice | null,
  allSplices: readonly SourceSplice[],
  targetColumn: number,
  fallbackOffset: number,
): SourceRange {
  let nextLineStart = row.lineRange.start;
  for (const splice of allSplices) {
    if (splice.start < row.lineRange.start) {
      nextLineStart += splice.text.length - (splice.end - splice.start);
    } else {
      break;
    }
  }
  const nextText = applyRowSplice(row, rowSplice);
  const nextRest = nextText.slice(row.prefix.length);
  const parsed = parseRowCells(nextRest, nextLineStart + row.prefix.length);
  if (!parsed || parsed.cells.length === 0) {
    const mapped = mapOffset(fallbackOffset, allSplices);
    return { start: mapped, end: mapped };
  }
  const cell = parsed.cells[Math.min(targetColumn, parsed.cells.length - 1)];
  return cell.contentRange;
}

function buildEmptyRowText(prefix: string, indent: string, columnCount: number): string {
  // GFM requires leading and trailing pipes for empty outer cells.
  return `${prefix}${indent}|${"  |".repeat(columnCount)}`;
}

function tableEol(table: MarkdownTable, preferred?: string, defaultEol = "\n"): string {
  if (preferred) return preferred;
  return table.header.eol || table.delimiter.eol || defaultEol;
}

/** What a cell is to hold instead of the text in `range`, and where the caret stands in it. */
export interface CellText {
  column: number;
  /** A stretch of the cell without its pipes, usually its content range. */
  range: SourceRange;
  text: string;
  caret: number;
}

export interface CellSplice extends SourceSplice {
  /** Where the caret goes, counted from the start of the cell's `range`, in the new text. */
  caret: number;
  /** The start of the cell's `range` before the edit. */
  from: number;
}

/** Puts a backslash before every pipe that has none, so none of them ends the cell. */
function escapeCellPipes(text: string): string {
  let escaped = "";
  let copied = 0;
  for (const pipe of findUnescapedPipes(text)) {
    escaped += `${text.slice(copied, pipe)}\\`;
    copied = pipe;
  }
  return escaped + text.slice(copied);
}

/** The text of a cell as it is shown: without the backslash of its pipes, and with its line breaks. */
export function shownCellText(text: string): string {
  return text.replace(/\\([\\|])/g, (whole, escaped: string) => (escaped === "|" ? "|" : whole)).replace(/<br[ \t]*\/?>/gi, "\n");
}

/** The shortest splice that turns `before`, which starts at `start`, into `after`. */
function shortestSplice(start: number, before: string, after: string): SourceSplice {
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head += 1;
  if (/[\uD800-\uDBFF]/.test(before[head - 1] ?? "")) head -= 1;
  let tail = 0;
  while (tail < shorter - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  if (/[\uDC00-\uDFFF]/.test(before[before.length - tail] ?? "")) tail -= 1;
  return { start: start + head, end: start + before.length - tail, text: after.slice(head, after.length - tail) };
}

/**
 * Writes new text into cells of one row, so that the row keeps its cells: pipes are escaped, line
 * breaks become `<br>`, and a row without outer pipes gets the one that an empty cell at its edge,
 * or a start such as `# `, needs.
 */
export function writeTableCells(row: TableRow, cells: readonly CellText[]): CellSplice[] {
  const written = cells.map(({ column, range, text, caret }) => {
    const inCell = (part: string) => part.replace(/\r\n|\r|\n/g, "<br>");
    const before = escapeCellPipes(inCell(text.slice(0, caret)));
    let next = escapeCellPipes(inCell(text));
    // The pipe that ends the cell must not be escaped by a backslash before it.
    if (endsWithOddBackslashes(next) && sliceRow(row, range.end, range.end + 1) === "|") next += " ";
    return { column, range, next, caret: before.length, lead: "" };
  });
  const last = written.find(({ column }) => column === row.cells.length - 1);
  if (last && !row.hasTrailingPipe && !last.next.trim()) last.next += " |";
  const first = written.find(({ column }) => column === 0);
  if (first && !row.hasLeadingPipe) {
    const rest = row.text.slice(row.prefix.length);
    const at = first.range.start - row.lineRange.start - row.prefix.length;
    const nextRest = rest.slice(0, at) + first.next + rest.slice(at + first.range.end - first.range.start);
    const isEmpty = !first.next.trim() || (first === last && first.next === " |");
    if (isEmpty || startsUnsafeWithoutLeadingPipe(nextRest)) first.lead = "| ";
  }
  return written.map(({ range, next, caret, lead }) => ({
    ...shortestSplice(range.start, sliceRow(row, range.start, range.end), lead + next),
    from: range.start,
    caret: lead.length + caret,
  }));
}

/** Gives a row with too few cells the missing ones, with `text` in the one at `column`. */
export function completeTableRow(table: MarkdownTable, row: TableRow, column: number, text: string): CellSplice {
  const last = row.cells.at(-1)!;
  const from = row.hasTrailingPipe ? last.range.end + 1 : last.contentRange.end;
  const content = escapeCellPipes(text.replace(/\r\n|\r|\n/g, "<br>"));
  let added = row.hasTrailingPipe ? "" : " |";
  let caret = 0;
  for (let missing = row.cells.length; missing < table.columnCount; missing += 1) {
    if (missing === column) caret = added.length + 1 + content.length;
    added += missing === column && content ? ` ${content} |` : "  |";
  }
  return { start: from, end: from, text: added, from, caret };
}

/** Inserts an empty row above or below the row at `offset`. */
export function insertTableRow(
  table: MarkdownTable,
  offset: number,
  position: "above" | "below",
  defaultEol = "\n",
): ParseResult<TableEdit> {
  const loc = locateTableCell(table, offset);
  if (!loc) return { ok: false, error: "Not inside a Markdown table" };

  if (position === "above" && (loc.kind === "delimiter" || loc.rowIndex === 0)) {
    return { ok: false, error: REASON_INSERT_ABOVE_HEADER };
  }

  const refRow = loc.kind === "delimiter" ? table.delimiter : table.rows[loc.rowIndex];
  const rowText = buildEmptyRowText(table.continuationPrefix, refRow.indent, table.columnCount);
  const firstCellCaretOffset = table.continuationPrefix.length + refRow.indent.length + 2;

  if (position === "above") {
    const targetRow = table.rows[loc.kind === "cell" ? loc.rowIndex : 1];
    const eol = tableEol(table, targetRow.eol, defaultEol);
    const splice: SourceSplice = {
      start: targetRow.lineRange.start,
      end: targetRow.lineRange.start,
      text: rowText + eol,
    };
    const caret = splice.start + firstCellCaretOffset;
    return { ok: true, value: { splices: [splice], selection: { start: caret, end: caret } } };
  }

  const anchor =
    loc.kind === "delimiter" || loc.rowIndex === 0
      ? table.delimiter
      : table.rows[loc.rowIndex];

  if (anchor.eol) {
    const splice: SourceSplice = {
      start: anchor.fullLineRange.end,
      end: anchor.fullLineRange.end,
      text: rowText + anchor.eol,
    };
    const caret = splice.start + firstCellCaretOffset;
    return { ok: true, value: { splices: [splice], selection: { start: caret, end: caret } } };
  }

  const eol = tableEol(table, undefined, defaultEol);
  const splice: SourceSplice = {
    start: anchor.lineRange.end,
    end: anchor.lineRange.end,
    text: eol + rowText,
  };
  const caret = splice.start + eol.length + firstCellCaretOffset;
  return { ok: true, value: { splices: [splice], selection: { start: caret, end: caret } } };
}

/** Deletes the body row at `offset`. Refuses deleting the header or delimiter row. */
export function deleteTableRow(table: MarkdownTable, offset: number): ParseResult<TableEdit> {
  const loc = locateTableCell(table, offset);
  if (!loc) return { ok: false, error: "Not inside a Markdown table" };
  if (loc.kind === "delimiter") return { ok: false, error: REASON_DELETE_DELIMITER };
  if (loc.rowIndex === 0) return { ok: false, error: REASON_DELETE_HEADER };

  const row = table.rows[loc.rowIndex];
  const prevLine = loc.rowIndex === 1 ? table.delimiter : table.rows[loc.rowIndex - 1];
  const splice: SourceSplice = row.eol
    ? { start: row.fullLineRange.start, end: row.fullLineRange.end, text: "" }
    : { start: prevLine.lineRange.end, end: row.fullLineRange.end, text: "" };

  const nextRow = table.rows[loc.rowIndex + 1] ?? table.rows[loc.rowIndex - 1];
  const nextCell = nextRow.cells[Math.min(loc.column, nextRow.cells.length - 1)];
  const selection: SourceRange = {
    start: mapOffset(nextCell.contentRange.start, [splice]),
    end: mapOffset(nextCell.contentRange.end, [splice]),
  };
  return { ok: true, value: { splices: [splice], selection } };
}

function endsWithOddBackslashes(text: string): boolean {
  let count = 0;
  for (let i = text.length - 1; i >= 0 && text[i] === "\\"; i -= 1) count += 1;
  return count % 2 === 1;
}

function insertColumnOnRow(
  row: TableRow | TableDelimiterRow,
  insertAt: number,
  isDelimiter: boolean,
  padToInsert: boolean,
): SourceSplice | null {
  const cellCount = row.cells.length;

  if (insertAt > cellCount) {
    if (!padToInsert) return null;
    const extraCount = insertAt - cellCount + 1;
    const lastCell = row.cells[cellCount - 1];
    if (row.hasTrailingPipe) {
      return {
        start: lastCell.range.end,
        end: lastCell.range.end,
        text: "|  ".repeat(extraCount),
      };
    }
    const lastRaw = sliceRow(row, lastCell.range.start, lastCell.range.end);
    const guard = endsWithOddBackslashes(lastRaw) ? " " : "";
    return {
      start: lastCell.range.end,
      end: lastCell.range.end,
      text: `${guard}${"|  ".repeat(extraCount)}|`,
    };
  }

  if (insertAt === 0) {
    const start = row.cells[0].range.start;
    if (row.hasLeadingPipe) {
      return { start, end: start, text: isDelimiter ? " --- |" : "  |" };
    }
    return { start, end: start, text: isDelimiter ? "--- |" : "|  |" };
  }

  if (insertAt < cellCount) {
    const start = row.cells[insertAt].range.start;
    return { start, end: start, text: isDelimiter ? " --- |" : "  |" };
  }

  // insertAt === cellCount (appending right after this row's last cell).
  const lastCell = row.cells[cellCount - 1];
  if (row.hasTrailingPipe) {
    return {
      start: lastCell.range.end,
      end: lastCell.range.end,
      text: isDelimiter ? "| --- " : "|  ",
    };
  }
  const lastRaw = sliceRow(row, lastCell.range.start, lastCell.range.end);
  const guard = endsWithOddBackslashes(lastRaw) ? " " : "";
  return {
    start: lastCell.range.end,
    end: lastCell.range.end,
    text: isDelimiter ? `${guard}| ---` : `${guard}|  |`,
  };
}

/** Inserts an empty column to the left or right of the column at `offset`. */
export function insertTableColumn(
  table: MarkdownTable,
  offset: number,
  side: "left" | "right",
): ParseResult<TableEdit> {
  const loc = locateTableCell(table, offset);
  if (!loc) return { ok: false, error: "Not inside a Markdown table" };

  if (loc.column >= table.columnCount) {
    return { ok: false, error: REASON_EXTRA_INSERT_COL };
  }
  const insertAt = side === "left" ? loc.column : loc.column + 1;
  const activeRowIndex = loc.kind === "cell" ? loc.rowIndex : 0;

  const splices: SourceSplice[] = [];
  let activeRowSplice: SourceSplice | null = null;
  const add = (splice: SourceSplice | null, isActive = false) => {
    if (splice) splices.push(splice);
    if (isActive) activeRowSplice = splice;
  };

  add(insertColumnOnRow(table.header, insertAt, false, true), activeRowIndex === 0);
  add(insertColumnOnRow(table.delimiter, insertAt, true, true));

  for (const row of table.body) {
    const isActive = row.rowIndex === activeRowIndex;
    const isShortUntargeted = insertAt >= row.cells.length && !isActive && row.cells.length < table.columnCount;
    if (isShortUntargeted) continue;
    add(insertColumnOnRow(row, insertAt, false, isActive), isActive);
  }

  const selection = selectionInSplicedRow(
    table.rows[activeRowIndex],
    activeRowSplice,
    splices,
    insertAt,
    offset,
  );
  return { ok: true, value: { splices, selection } };
}

function startsUnsafeWithoutLeadingPipe(text: string): boolean {
  if (!text.trim()) return true;
  if (leadingIndentColumns(text) >= 4) return true;
  return (
    ATX_HEADING.test(text) ||
    THEMATIC_BREAK.test(text) ||
    QUOTE_PREFIX.test(text) ||
    LIST_MARKER.test(text) ||
    STANDALONE_OBSIDIAN_COMMENT.test(text) ||
    isFenceOpen(text) ||
    isHtmlBlockOpen(text)
  );
}

function deleteColumnOnRow(
  row: TableRow | TableDelimiterRow,
  column: number,
  delimiter: TableDelimiterRow,
  isDelimiter: boolean,
  isHeader: boolean,
  willBecomeSingleColumn: boolean,
): SourceSplice | null {
  if (column >= row.cells.length) return null;

  // Short 1-cell body row when deleting column 0: keep a valid empty body row.
  if (row.cells.length === 1) {
    const cell = row.cells[0];
    if (row.hasLeadingPipe && row.hasTrailingPipe) {
      return { start: cell.range.start, end: cell.range.end, text: "  " };
    }
    const contentStart = row.lineRange.start + row.prefix.length + row.indent.length;
    return { start: contentStart, end: row.lineRange.end, text: "|  |" };
  }

  const cell = row.cells[column];
  const isFirst = column === 0;
  const isLast = column === row.cells.length - 1;

  // Keep a surviving 1-column delimiter row valid GFM (must contain `|` or `:`).
  if (isDelimiter && willBecomeSingleColumn) {
    const surviving = row.cells[isFirst ? 1 : 0];
    const survivingText = sliceRow(row, surviving.range.start, surviving.range.end);
    if (!row.hasLeadingPipe && !row.hasTrailingPipe && !survivingText.includes(":")) {
      const contentStart = row.lineRange.start + row.prefix.length + row.indent.length;
      const trimmed = survivingText.trim();
      return { start: contentStart, end: row.lineRange.end, text: `| ${trimmed} |` };
    }
  }

  if (isFirst) {
    const nextCell = row.cells[1];
    const nextRaw = sliceRow(row, nextCell.range.start, nextCell.range.end);
    const cellEmpty = !sliceRow(row, cell.range.start, cell.range.end).trim();
    const nextEmpty = !nextRaw.trim();

    // If a pipeless table gained a synthetic leading pipe for an empty col 0, remove it cleanly.
    if (
      !isDelimiter &&
      !delimiter.hasLeadingPipe &&
      row.hasLeadingPipe &&
      cellEmpty &&
      !nextEmpty &&
      !/^[ \t]/.test(nextRaw) &&
      !startsUnsafeWithoutLeadingPipe(nextRaw) &&
      row.hasTrailingPipe === delimiter.hasTrailingPipe
    ) {
      return { start: cell.range.start - 1, end: cell.range.end + 1, text: "" };
    }

    if (isDelimiter && !row.hasLeadingPipe && leadingIndentColumns(row.indent + nextRaw) >= 4) {
      // Prevent accumulated spaces from pushing a pipeless delimiter row to 4+ columns (indented code).
      return { start: cell.range.start, end: nextCell.contentRange.start, text: "" };
    }

    if (!isDelimiter && !row.hasLeadingPipe) {
      // Keep the pipe between col 0 and col 1 if removing it would make col 1 blank, a block starter,
      // reach 4+ leading columns (indented code), or widen a list marker's content indent.
      const widensListPrefix = row.prefix !== delimiter.prefix && /^[ \t]/.test(nextRaw);
      const becomesIndentedCode = leadingIndentColumns(row.indent + nextRaw) >= 4;
      if (startsUnsafeWithoutLeadingPipe(nextRaw) || widensListPrefix || becomesIndentedCode) {
        if (nextEmpty && row.cells.length === 2 && !row.hasTrailingPipe) {
          const contentStart = row.lineRange.start + row.prefix.length + row.indent.length;
          return { start: contentStart, end: row.lineRange.end, text: "|  |" };
        }
        return { start: cell.range.start, end: cell.range.end, text: "" };
      }
      if (willBecomeSingleColumn && isHeader && nextRaw.trim() === "|") {
        return { start: cell.range.start, end: cell.range.end, text: "" };
      }
    }

    return { start: cell.range.start, end: cell.range.end + 1, text: "" };
  }

  if (isLast) {
    const prevCell = row.cells[column - 1];
    const prevRaw = sliceRow(row, prevCell.range.start, prevCell.range.end);
    const cellEmpty = !sliceRow(row, cell.range.start, cell.range.end).trim();
    const prevEmpty = !prevRaw.trim();

    // If a pipeless table gained a synthetic trailing pipe for an empty last col, remove it cleanly.
    if (
      !isDelimiter &&
      !delimiter.hasTrailingPipe &&
      row.hasTrailingPipe &&
      cellEmpty &&
      !prevEmpty &&
      row.hasLeadingPipe === delimiter.hasLeadingPipe
    ) {
      return { start: cell.range.start - 1, end: cell.range.end + 1, text: "" };
    }

    if (!isDelimiter && !row.hasTrailingPipe) {
      if (prevEmpty) {
        if (row.cells.length === 2 && !row.hasLeadingPipe) {
          const contentStart = row.lineRange.start + row.prefix.length + row.indent.length;
          return { start: contentStart, end: row.lineRange.end, text: "|  |" };
        }
        // Keep the separator pipe as a trailing pipe so an empty new last cell stays a cell in GFM.
        return { start: cell.range.start, end: cell.range.end, text: "" };
      }
      // Keep the separator pipe so a single surviving cue/comment cell does not become a standalone comment line.
      if (row.cells.length === 2 && !row.hasLeadingPipe && STANDALONE_OBSIDIAN_COMMENT.test(prevRaw)) {
        return { start: cell.range.start, end: cell.range.end, text: "" };
      }
    }

    return { start: cell.range.start - 1, end: cell.range.end, text: "" };
  }

  // Strictly interior column: remove the cell and the pipe right after it.
  return { start: cell.range.start, end: cell.range.end + 1, text: "" };
}

function deleteColumnRefusal(table: MarkdownTable, column: number): string | null {
  if (table.columnCount <= 1) return REASON_DELETE_LAST_COLUMN;
  if (column >= table.columnCount) return REASON_EXTRA_DELETE_COL;
  if (table.columnCount === 2) {
    const headerSplice = deleteColumnOnRow(table.header, column, table.delimiter, false, true, true);
    const nextHeaderRest = applyRowSplice(table.header, headerSplice).slice(table.header.prefix.length);
    if (THEMATIC_BREAK.test(nextHeaderRest)) return REASON_DELETE_BECOMES_RULE;
  }
  return null;
}

/** Deletes the column at `offset`. Refuses deleting the last column or turning the header into a rule. */
export function deleteTableColumn(table: MarkdownTable, offset: number): ParseResult<TableEdit> {
  const loc = locateTableCell(table, offset);
  if (!loc) return { ok: false, error: "Not inside a Markdown table" };

  const refusal = deleteColumnRefusal(table, loc.column);
  if (refusal) return { ok: false, error: refusal };

  const column = loc.column;
  const activeRowIndex = loc.kind === "cell" ? loc.rowIndex : 0;
  const willBecomeSingleColumn = table.columnCount === 2;

  const splices: SourceSplice[] = [];
  let activeRowSplice: SourceSplice | null = null;
  const add = (splice: SourceSplice | null, isActive = false) => {
    if (splice) splices.push(splice);
    if (isActive) activeRowSplice = splice;
  };

  add(deleteColumnOnRow(table.header, column, table.delimiter, false, true, willBecomeSingleColumn), activeRowIndex === 0);
  add(deleteColumnOnRow(table.delimiter, column, table.delimiter, true, false, willBecomeSingleColumn));
  for (const row of table.body) {
    add(deleteColumnOnRow(row, column, table.delimiter, false, false, willBecomeSingleColumn), row.rowIndex === activeRowIndex);
  }

  const targetColumn = Math.min(column, table.columnCount - 2);
  const selection = selectionInSplicedRow(
    table.rows[activeRowIndex],
    activeRowSplice,
    splices,
    targetColumn,
    offset,
  );
  return { ok: true, value: { splices, selection } };
}

/** Sets the GFM alignment of the column at `offset`. */
export function setTableColumnAlignment(
  table: MarkdownTable,
  offset: number,
  alignment: TableAlignment,
): ParseResult<TableEdit> {
  const loc = locateTableCell(table, offset);
  if (!loc) return { ok: false, error: "Not inside a Markdown table" };
  if (loc.column >= table.columnCount) {
    return { ok: false, error: REASON_EXTRA_ALIGN };
  }

  const delimCell = table.delimiter.cells[loc.column];
  const current = sliceRow(table.delimiter, delimCell.contentRange.start, delimCell.contentRange.end);
  const dashes = current.replace(/:/g, "") || "---";

  let replacement: string;
  switch (alignment) {
    case "left":
      replacement = `:${dashes}`;
      break;
    case "right":
      replacement = `${dashes}:`;
      break;
    case "center":
      replacement = `:${dashes}:`;
      break;
    case "none":
      // A 1-column pipeless table needs pipes when removing colons so it does not turn into a setext underline.
      replacement =
        table.columnCount === 1 && !table.delimiter.hasLeadingPipe && !table.delimiter.hasTrailingPipe
          ? `| ${dashes} |`
          : dashes;
      break;
  }

  const splices: SourceSplice[] =
    replacement === current
      ? []
      : [{ start: delimCell.contentRange.start, end: delimCell.contentRange.end, text: replacement }];

  const caret = mapOffset(offset, splices);
  return { ok: true, value: { splices, selection: { start: caret, end: caret } } };
}

/** Reports which table toolbar commands are available at `offset` and the refusal reason for any that are not. */
export function describeTableActions(table: MarkdownTable, offset: number): TableActionState | null {
  const loc = locateTableCell(table, offset);
  if (!loc) return null;
  const inExtra = loc.column >= table.columnCount;
  return {
    alignment: inExtra ? null : table.alignments[loc.column] ?? null,
    insertRowAbove: loc.kind === "delimiter" || loc.rowIndex === 0 ? REASON_INSERT_ABOVE_HEADER : null,
    insertRowBelow: null,
    deleteRow:
      loc.kind === "delimiter"
        ? REASON_DELETE_DELIMITER
        : loc.rowIndex === 0
          ? REASON_DELETE_HEADER
          : null,
    insertColumnLeft: inExtra ? REASON_EXTRA_INSERT_COL : null,
    insertColumnRight: inExtra ? REASON_EXTRA_INSERT_COL : null,
    deleteColumn: deleteColumnRefusal(table, loc.column),
    setAlignment: inExtra ? REASON_EXTRA_ALIGN : null,
  };
}
