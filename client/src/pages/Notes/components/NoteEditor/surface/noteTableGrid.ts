/**
 * Shows the note's tables as grids over the unchanged text. Rows stay lines of the document: an element
 * stands around a table's lines, marks around its cells, and the pipes, the padding and the delimiter
 * line are replaced by nothing. What keeps typing inside a cell is in `noteTableGuard.ts`.
 */
import { foldedRanges, forceParsing, syntaxTree } from "@codemirror/language";
import { EditorSelection, RangeSet, StateEffect, StateField, type ChangeDesc, type EditorState, type Extension, type Range, type SelectionRange, type Transaction } from "@codemirror/state";
import { BlockWrapper, Decoration, EditorView, keymap, ViewPlugin, WidgetType, type Command, type DecorationSet } from "@codemirror/view";
import type { SourceRange } from "shared/domain/notes/actionScanner.js";
import { parseTableFromLines, shownCellText, type MarkdownTable, type TableCell, type TableRow } from "shared/domain/notes/markdownTable.js";
import { blockedSpans, isObsidianBlocked, setPreviewSettings, type PreviewHost } from "./notePreviews.js";
import { tableOfNode } from "./noteTable.js";
import styles from "./NoteTableGrid.module.css";

/** The stretch of a cell that shows. For an empty cell, the place of its caret. */
export interface ShownCell { cell: TableCell; from: number; to: number }
export interface GridRow { row: TableRow; cells: ShownCell[] }
export interface GridTable { table: MarkdownTable; rows: GridRow[] }

interface Grid {
  host: PreviewHost;
  sourceMode: boolean;
  tables: readonly GridTable[];
  /** The end of what was typed last. Spaces typed at the end of a cell show up to it. */
  typedTo: number;
  /** The delimiter line the GM is writing. Its table stays text until the caret has left it. */
  writing: number | null;
  /** Column widths by table. They hold still while text is composed. */
  widths: readonly string[];
  lines: DecorationSet;
  cells: DecorationSet;
  wrappers: RangeSet<BlockWrapper>;
  /** What the caret crosses in one step. */
  atoms: DecorationSet;
  /** Drawn during a composition. */
  held: boolean;
}

/** A missing cell of a short row that the caret stands in. The document has no place for it. */
export interface MissingCell { row: number; column: number }
export const setMissingCell = StateEffect.define<MissingCell>();

const hidden = Decoration.replace({});

class EmptyCell extends WidgetType {
  override eq() { return true; }

  toDOM() {
    const anchor = document.createElement("span");
    anchor.textContent = "\u200b";
    return anchor;
  }

  override ignoreEvent() { return false; }
}
const emptyCell = Decoration.widget({ widget: new EmptyCell(), side: 1 });

class CellBreak extends WidgetType {
  override eq() { return true; }
  override get lineBreaks() { return 1; }

  toDOM() {
    const wrap = document.createElement("span");
    wrap.append(document.createElement("br"), "\u200b");
    return wrap;
  }

  override ignoreEvent() { return false; }
}
const cellBreak = Decoration.replace({ widget: new CellBreak() });

class MissingCellWidget extends WidgetType {
  constructor(readonly column: number, readonly kind: string) {
    super();
  }

  override eq(other: MissingCellWidget) { return other.column === this.column && other.kind === this.kind; }

  toDOM(view: EditorView) {
    const cell = document.createElement("span");
    cell.className = this.kind;
    cell.textContent = "\u200b";
    cell.addEventListener("mousedown", event => {
      if (event.button !== 0) return;
      event.preventDefault();
      view.focus();
      const found = rowAt(view.state, view.posAtDOM(cell));
      if (found) enterMissingCell(view, found, this.column);
    });
    return cell;
  }
}

const cellMarks = new Map<string, Decoration>();
function cellMark(kind: string, title?: string): Decoration {
  const key = `${kind}\n${title ?? ""}`;
  let mark = cellMarks.get(key);
  if (!mark) cellMarks.set(key, mark = Decoration.mark({ class: kind, inclusive: true, ...(title && { attributes: { title } }) }));
  return mark;
}
const rowLine = Decoration.line({ class: styles.row });
const delimiterLine = Decoration.line({ class: styles.delimiter });

/** Roughly what a cell shows of its links and cues. Only the column widths depend on it. */
const plainText = (text: string) => shownCellText(text)
  .replace(/%%ttrpg\][^%]*%%|%%ttrpg\[[^%]*%%/g, "")
  .replace(/%%.*?%%/g, "a cue or picture")
  .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");

const measured = new Map<string, readonly [longestLine: number, longestWord: number]>();
function textWidth(text: string): readonly [number, number] {
  let width = measured.get(text);
  if (!width) {
    const plain = plainText(text);
    width = [Math.max(...plain.split("\n").map(line => line.length)), Math.max(...plain.split(/\s+/).map(word => word.length))];
    if (measured.size > 5000) measured.clear();
    measured.set(text, width);
  }
  return width;
}

/** Widths grow in steps, so a column does not move at every key. */
const inSteps = (width: number, most: number) => Math.min(Math.ceil((width + 1) / 4) * 4, most);
/** The room of a cell's padding, in the same unit. */
const PADDING = 4;

/** Column widths from the text of all rows, so they do not depend on which rows are drawn. */
function columnWidths({ rows }: GridTable): string {
  const widest: number[] = [];
  const least: number[] = [];
  for (const { row, cells } of rows) {
    cells.forEach(({ cell }, column) => {
      const start = row.lineRange.start;
      const text = row.text.slice(cell.contentRange.start - start, cell.contentRange.end - start);
      const [line, word] = textWidth(text);
      widest[column] = Math.max(widest[column] ?? 0, line);
      least[column] = Math.max(least[column] ?? 0, word);
    });
  }
  const columns = widest.map((width, column) => `minmax(${inSteps(least[column]!, 16) + PADDING}ch, ${inSteps(width, 64) + PADDING}fr)`);
  const total = widest.reduce((sum, width) => sum + inSteps(width, 64) + PADDING, 0);
  const smallest = least.reduce((sum, width) => sum + inSteps(width, 16) + PADDING, 0);
  const { prefix } = rows[0]!.row;
  const indent = prefix ? `; --indent: ${prefix.length}ch` : "";
  return `--columns: ${columns.join(" ")}; --width: ${total}ch; --least: ${smallest}ch${indent}`;
}

function gridRow(row: TableRow, typedTo: number): GridRow {
  return {
    row,
    cells: row.cells.map(cell => {
      const { start, end } = cell.contentRange;
      const isTyped = typedTo > end && typedTo <= cell.range.end;
      return { cell, from: start === end && isTyped ? typedTo : start, to: isTyped ? typedTo : end };
    }),
  };
}

/** The same table after a change above it. */
function movedTable({ table }: GridTable, start: number, line: number): MarkdownTable | null {
  const by = start - table.range.start;
  const down = line - table.header.line;
  const move = (range: SourceRange) => ({ start: range.start + by, end: range.end + by });
  return parseTableFromLines([table.header, table.delimiter, ...table.body].map(row => ({
    line: row.line + down,
    lineRange: move(row.lineRange),
    fullLineRange: move(row.fullLineRange),
    eol: row.eol,
    prefix: row.prefix,
    rest: row.text.slice(row.prefix.length),
  })));
}

function findTables(state: EditorState, typedTo: number, before: readonly GridTable[], changes: ChangeDesc | null): GridTable[] {
  const tables: GridTable[] = [];
  const add = (table: MarkdownTable | null) => {
    if (table) tables.push({ table, rows: table.rows.map(row => gridRow(row, typedTo)) });
  };
  const tree = syntaxTree(state);
  tree.iterate({
    enter(node) {
      if (node.name !== "Table") return !/^(?:Paragraph|FencedCode|CodeBlock|HTMLBlock|CommentBlock|ATXHeading\d|SetextHeading\d)$/.test(node.name);
      if (isObsidianBlocked(state, node.from)) return false;
      const table = tableOfNode(state, node.node);
      // A row cannot be shown apart from the list marker on its line.
      if (table && !/[-*+\d]/.test(table.header.prefix)) add(table);
      return false;
    },
  });
  // Below what is parsed so far, the tables stay as they were.
  for (const grid of tree.length < state.doc.length ? before : []) {
    const { start, end } = grid.table.range;
    if (changes?.touchesRange(start, end)) continue;
    const moved = changes?.mapPos(start, 1) ?? start;
    if (moved > tree.length) add(movedTable(grid, moved, state.doc.lineAt(moved).number));
  }
  return tables;
}

const ESCAPED_OR_BREAK = /\\[\\|]|<br[ \t]*\/?>/gi;

function drawTable(state: EditorState, { table, rows }: GridTable, lines: Range<Decoration>[], marks: Range<Decoration>[], atoms: Range<Decoration>[]) {
  const { columnCount, alignments, delimiter } = table;
  const { length } = state.doc;
  const hide = (list: Range<Decoration>[], from: number, to: number) => { if (from < to) list.push(hidden.range(from, to)); };
  const kindOf = (rowIndex: number, column: number) => {
    const alignment = alignments[column];
    return [
      styles.cell,
      rowIndex === 0 ? styles.head : rowIndex % 2 === 0 && styles.even,
      alignment === "center" ? styles.center : alignment === "right" && styles.right,
      column === 0 && styles.first,
      column === columnCount - 1 && styles.last,
      rowIndex === rows.length - 1 && styles.bottom,
    ].filter(Boolean).join(" ");
  };
  let crossedFrom = Math.max(0, table.range.start - 1);
  rows.forEach(({ row, cells }, index) => {
    const { start, end } = row.lineRange;
    lines.push(rowLine.range(start));
    cells.forEach(({ cell, from, to }, column) => {
      const markFrom = column === 0 ? start : cell.range.start - 1;
      const markTo = column === cells.length - 1 ? end : cell.range.end;
      const extra = column >= columnCount;
      marks.push(cellMark(
        `${extra ? `${styles.cell} ${styles.extra}` : kindOf(index, column)}${from === to ? ` ${styles.empty}` : ""}`,
        extra ? "Not shown in the note: the header has no such column" : undefined,
      ).range(markFrom, markTo));
      hide(lines, markFrom, from);
      hide(lines, to, markTo);
      hide(atoms, crossedFrom, from);
      crossedFrom = to;
      if (from === to) lines.push(emptyCell.range(from));
      for (const match of row.text.slice(from - start, to - start).matchAll(ESCAPED_OR_BREAK)) {
        const at = from + match.index;
        if (match[0] === "\\|") {
          lines.push(hidden.range(at, at + 1));
          atoms.push(hidden.range(at, at + 2));
        } else if (match[0].startsWith("<") && syntaxTree(state).resolveInner(at, 1).name === "HTMLTag") {
          lines.push(cellBreak.range(at, at + match[0].length));
          atoms.push(hidden.range(at, at + match[0].length));
        }
      }
    });
    for (let column = cells.length; column < columnCount; column++) {
      lines.push(Decoration.widget({ widget: new MissingCellWidget(column, kindOf(index, column)), side: 1 + column }).range(end));
    }
  });
  hide(atoms, crossedFrom, Math.min(length, table.range.end + 1));
  lines.push(delimiterLine.range(delimiter.lineRange.start));
  hide(lines, delimiter.lineRange.start, delimiter.lineRange.end);
}

function build(state: EditorState, given: Pick<Grid, "host" | "sourceMode" | "typedTo">, before?: Grid, changes: ChangeDesc | null = null): Grid {
  const held = given.host.composing && before ? before.widths : null;
  const lines: Range<Decoration>[] = [];
  const marks: Range<Decoration>[] = [];
  const atoms: Range<Decoration>[] = [];
  const wrappers: Range<BlockWrapper>[] = [];
  const widths: string[] = [];
  let writing: number | null = null;
  const { head } = state.selection.main;
  const tables = given.sourceMode ? [] : findTables(state, given.typedTo, before?.tables ?? [], changes).filter(({ table: { delimiter: { lineRange } } }) => {
    if (head < lineRange.start || head > lineRange.end) return true;
    writing = lineRange.start;
    return false;
  });
  tables.forEach((grid, index) => {
    const { range, header } = grid.table;
    drawTable(state, grid, lines, marks, atoms);
    const style = held?.length === tables.length ? held[index]! : columnWidths(grid);
    widths.push(style);
    const kind = header.prefix.includes(">") ? `${styles.table} ${styles.quoted}` : styles.table!;
    wrappers.push(BlockWrapper.create({ tagName: "div", attributes: { class: kind, style } }).range(range.start, range.end));
  });
  return {
    ...given,
    tables,
    writing,
    widths,
    lines: Decoration.set(lines, true),
    cells: Decoration.set(marks, true),
    wrappers: RangeSet.of(wrappers),
    atoms: Decoration.set(atoms, true),
    held: held !== null,
  };
}

function update(value: Grid, transaction: Transaction): Grid {
  const { state, startState, docChanged, changes } = transaction;
  const { host } = value;
  const given = transaction.effects.find(effect => effect.is(setPreviewSettings));
  const sourceMode = given?.is(setPreviewSettings) ? given.value.sourceMode : value.sourceMode;
  const { head } = state.selection.main;
  const typedTo = docChanged ? head : value.typedTo;
  if (sourceMode && value.sourceMode) return value;
  const isStale = docChanged
    || sourceMode !== value.sourceMode
    || syntaxTree(state) !== syntaxTree(startState)
    || state.facet(blockedSpans) !== startState.facet(blockedSpans)
    || (value.held && !host.composing)
    // The caret has left the delimiter line it was writing.
    || (value.writing !== null && transaction.selection !== undefined && state.doc.lineAt(head).from !== value.writing);
  return isStale ? build(state, { host, sourceMode, typedTo }, value, docChanged ? changes : null) : value;
}

/** Each editor starts it with its own host, see `noteTableGrid`. */
const gridField = StateField.define<Grid>({
  create: state => build(state, { host: { events: { current: null }, composing: false }, sourceMode: true, typedTo: -1 }),
  update,
  provide: self => [
    EditorView.decorations.from(self, value => value.lines),
    EditorView.outerDecorations.from(self, value => value.cells),
    EditorView.blockWrappers.from(self, value => value.wrappers),
    EditorView.atomicRanges.of(view => view.state.field(self).atoms),
  ],
});

/** A command may reach past the parser's viewport. Check the next line too, for a header's delimiter. */
export function prepareGridEdit(view: EditorView, all = false): string | null {
  const { state } = view;
  if (state.field(gridField).sourceMode) return null;
  const { doc } = state;
  const upto = all ? doc.length : doc.line(Math.min(doc.lines, doc.lineAt(state.selection.main.to).number + 1)).to;
  return forceParsing(view, upto, 250) ? null : "Still checking the note for tables. Try again in a moment.";
}

/** The tables shown as grids, in the order of the text. */
export const gridTables = (state: EditorState): readonly GridTable[] => state.field(gridField, false)?.tables ?? [];

/** The table whose lines hold `pos`. */
export const gridAt = (state: EditorState, pos: number): GridTable | null =>
  gridTables(state).find(({ table: { range } }) => range.start <= pos && pos <= range.end) ?? null;

export function rowAt(state: EditorState, pos: number): (GridRow & { grid: GridTable }) | null {
  const grid = gridAt(state, pos);
  const row = grid?.rows.find(({ row: { lineRange } }) => lineRange.start <= pos && pos <= lineRange.end);
  return grid && row ? { ...row, grid } : null;
}

/** The cell of a row that holds `pos`, hidden text included: a pipe belongs to the cell after it. */
export const cellAt = ({ cells }: GridRow, pos: number): ShownCell =>
  cells.findLast(({ cell }, column) => column === 0 || cell.range.start <= pos) ?? cells[0]!;

/** The nearest place to `pos` where a caret shows, or `pos` itself outside the grids. */
export function shownPlace(state: EditorState, pos: number, forward: boolean): number {
  const grid = gridAt(state, pos);
  if (!grid) return pos;
  // A fold that hides the table has its own edges.
  let folded = false;
  foldedRanges(state).between(grid.table.range.start, grid.table.range.end, () => { folded = true; });
  if (folded) return pos;
  const found = rowAt(state, pos);
  if (!found) {
    const [header, below] = grid.rows;
    return forward && below ? below.cells[0]!.from : header!.cells.at(-1)!.to;
  }
  const { from, to } = cellAt(found, pos);
  let place = Math.min(Math.max(pos, from), to);
  if (from < place && place < to) {
    state.field(gridField).atoms.between(place, place, (start, end) => {
      if (start < place && place < end) place = forward ? end : start;
    });
  }
  return place;
}

const missingCellField = StateField.define<MissingCell | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setMissingCell)) return effect.value;
      // Source mode has no such cells.
      if (effect.is(setPreviewSettings) && effect.value.sourceMode) return null;
    }
    return transaction.docChanged || transaction.selection ? null : value;
  },
  provide: self => EditorView.decorations.from(self, value => (value
    ? Decoration.set(Decoration.line({ class: styles.atMissing, attributes: { style: `--missing: ${value.column + 1}` } }).range(value.row))
    : Decoration.none)),
});
export const missingCellAt = (state: EditorState) => state.field(missingCellField, false) ?? null;

/** Puts the caret into a cell that the row's text does not have. Nothing is written until something is typed. */
function enterMissingCell(view: EditorView, { row, cells }: GridRow, column: number) {
  view.dispatch({
    selection: EditorSelection.cursor(cells.at(-1)!.to),
    effects: setMissingCell.of({ row: row.lineRange.start, column }),
    userEvent: "select",
    scrollIntoView: true,
  });
}

const select = (view: EditorView, selection: SelectionRange) => {
  view.dispatch({ selection, userEvent: "select", scrollIntoView: true });
  return true;
};

/** Where the caret stands, when that is in a grid. */
function place({ state }: EditorView) {
  const { main } = state.selection;
  const found = rowAt(state, main.head);
  if (!found) return null;
  const missing = missingCellAt(state);
  const shown = cellAt(found, main.head);
  return { found, shown, missing, column: missing?.column ?? shown.cell.column, columnCount: found.grid.table.columnCount };
}

/** Steps through the missing cells of a short row, which the document knows nothing about. */
const missingStep = (forward: boolean, atEdge: boolean): Command => view => {
  const at = place(view);
  if (!at || view.composing || !view.state.selection.main.empty && atEdge) return false;
  const { found, missing, column, columnCount } = at;
  const count = found.cells.length;
  if (forward) {
    const isLast = column >= count - 1 && column + 1 < columnCount;
    if (!isLast || (atEdge && !missing && view.state.selection.main.head !== found.cells.at(-1)!.to)) return false;
    enterMissingCell(view, found, column + 1);
    return true;
  }
  if (!missing) return false;
  if (column - 1 >= count) enterMissingCell(view, found, column - 1);
  else {
    const { from, to } = found.cells.at(-1)!;
    select(view, atEdge ? EditorSelection.cursor(to) : EditorSelection.range(from, to));
  }
  return true;
};

/** Up and down keep to the column, also where a row has no such cell. */
const verticalStep = (forward: boolean): Command => view => {
  const at = place(view);
  const { main } = view.state.selection;
  if (!at || view.composing || !main.empty) return false;
  const { found: { grid, row }, missing, column, columnCount } = at;
  const next = missing ? null : view.moveVertically(main, forward);
  // Another line of the same cell.
  if (next && next.head !== main.head && next.head >= row.lineRange.start && next.head <= row.lineRange.end) return false;
  const target = grid.rows[row.rowIndex + (forward ? 1 : -1)];
  if (target && column >= target.cells.length && column < columnCount) {
    enterMissingCell(view, target, column);
    return true;
  }
  if (!missing || !target) return false;
  return select(view, EditorSelection.cursor(target.cells[column]!.from));
};

const cellEdge = (end: boolean, extend: boolean): Command => view => {
  const at = place(view);
  if (!at) return false;
  const { main } = view.state.selection;
  const head = end ? at.shown.to : at.shown.from;
  return select(view, extend ? EditorSelection.range(main.anchor, head) : EditorSelection.cursor(head));
};

const gridKeys = keymap.of([
  { key: "Tab", run: missingStep(true, false), shift: missingStep(false, false) },
  { key: "ArrowRight", run: missingStep(true, true) },
  { key: "ArrowLeft", run: missingStep(false, true) },
  { key: "ArrowDown", run: verticalStep(true) },
  { key: "ArrowUp", run: verticalStep(false) },
  { key: "Home", mac: "Cmd-ArrowLeft", run: cellEdge(false, false), shift: cellEdge(false, true) },
  { key: "End", mac: "Cmd-ArrowRight", run: cellEdge(true, false), shift: cellEdge(true, true) },
]);

/** Keeps the caret in sight in a table wider than the note, and its place through a redraw. */
const sideways = ViewPlugin.define(view => {
  const known = new WeakSet<Element>();
  let places: { from: number; left: number }[] = [];
  const frames = () => [...view.contentDOM.querySelectorAll<HTMLElement>(`.${styles.table}`)];
  let follow = false;
  const measure = () => view.requestMeasure({
    key: known,
    read: () => frames().map(frame => {
      const from = view.posAtDOM(frame);
      let left = known.has(frame) ? frame.scrollLeft : places.find(place => place.from === from)?.left ?? 0;
      const room = frame.scrollWidth - frame.clientWidth;
      const { head } = view.state.selection.main;
      if (follow && room > 0 && frame.contains(view.domAtPos(head).node)) {
        const caret = view.coordsAtPos(head);
        const box = frame.getBoundingClientRect();
        const at = caret && caret.left - box.left + frame.scrollLeft;
        if (at !== null && at < left + 24) left = Math.max(0, at - 24);
        else if (at !== null && at > left + box.width - 24) left = Math.min(room, at - box.width + 48);
      }
      return { frame, from, left };
    }),
    write: found => {
      follow = false;
      for (const { frame, left } of found) {
        known.add(frame);
        if (Math.abs(frame.scrollLeft - left) > 1) frame.scrollLeft = left;
      }
      const drawn = new Set(found.map(({ from }) => from));
      places = [...places.filter(({ from }) => !drawn.has(from)), ...found.flatMap(({ from, left }) => (left ? [{ from, left }] : []))];
    },
  });
  const scrolled = ({ target }: Event) => {
    if (!(target instanceof HTMLElement) || !known.has(target)) return;
    const from = view.posAtDOM(target);
    places = [...places.filter(place => place.from !== from), { from, left: target.scrollLeft }];
  };
  view.contentDOM.addEventListener("scroll", scrolled, true);
  return {
    update({ docChanged, selectionSet, viewportChanged, changes }) {
      if (docChanged) places = places.map(({ from, left }) => ({ from: changes.mapPos(from, 1), left }));
      if (!view.state.field(gridField).tables.length) return;
      follow ||= docChanged || selectionSet;
      if (follow || viewportChanged) measure();
    },
    destroy: () => view.contentDOM.removeEventListener("scroll", scrolled, true),
  };
});

export const tableGrid = (host: PreviewHost, { sourceMode }: { sourceMode: boolean }): Extension => [
  gridField.init(state => build(state, { host, sourceMode, typedTo: -1 })),
  missingCellField,
  gridKeys,
  sideways,
];
