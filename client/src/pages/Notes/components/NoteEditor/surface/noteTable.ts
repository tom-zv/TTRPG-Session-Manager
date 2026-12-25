/**
 * GFM table discovery, keyboard navigation and toolbar edits on top of CodeMirror's syntax tree.
 * Every caret-move check reads only the syntax tree and the lines of the table at the caret.
 */
import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import {
  adjacentCell,
  deleteTableColumn,
  deleteTableRow,
  describeTableActions,
  insertTableColumn,
  insertTableRow,
  parseTableFromLines,
  setTableColumnAlignment,
  STANDALONE_OBSIDIAN_COMMENT,
  type MarkdownTable,
  type TableActionState,
  type TableAlignment,
  type TableEdit,
  type TableLine,
} from "shared/domain/notes/markdownTable.js";
import { buildPairedRoundEdit, type PairedRoundEdit } from "shared/domain/notes/pairedBlock.js";
import type { ParseResult } from "shared/domain/notes/types.js";
import { isObsidianBlocked } from "./notePreviews.js";

export type TableCommand =
  | { kind: "insertRow"; position: "above" | "below" }
  | { kind: "deleteRow" }
  | { kind: "insertColumn"; side: "left" | "right" }
  | { kind: "deleteColumn" }
  | { kind: "align"; alignment: TableAlignment };

export interface EditorTableState {
  inTable: boolean;
  actions: TableActionState | null;
  insertTableDisabledReason: string | null;
}

const CODE_OR_HTML_NODE = /^(?:FencedCode|CodeBlock|HTMLBlock|CommentBlock)$/;
export const CODE_NODE = /^(?:FencedCode|CodeBlock|InlineCode)$/;
export const COMMENT_NODE = /^(?:CommentBlock|Comment)$/;
const CONTAINER_NODE = /^(?:Blockquote|ListItem)$/;
const TABLE_ROW_NODE = /^(?:TableHeader|TableDelimiter|TableRow)$/;

const NEW_TABLE_TEXT = "| Column 1 | Column 2 |\n| --- | --- |\n|  |  |";
const NEW_TABLE_FIRST_CELL_START = 2;
const NEW_TABLE_FIRST_CELL_END = 10;

export function ancestorMatching(node: SyntaxNode | null, pattern: RegExp): SyntaxNode | null {
  for (let current = node; current; current = current.parent) {
    if (pattern.test(current.name)) return current;
  }
  return null;
}

export function treeTo(state: EditorState, upto: number) {
  const existing = syntaxTree(state);
  if (existing.length >= upto) return existing;
  return ensureSyntaxTree(state, upto, 250) ?? existing;
}

function tableNodeAt(state: EditorState, pos: number): SyntaxNode | null {
  const line = state.doc.lineAt(pos);
  const tree = treeTo(state, line.to);
  const direct =
    ancestorMatching(tree.resolveInner(pos, -1), /^Table$/) ??
    ancestorMatching(tree.resolveInner(pos, 1), /^Table$/);
  if (direct) return direct;
  // Caret standing in a container prefix (e.g. `> ` or `- `) on the table's header line.
  const atLineEnd = ancestorMatching(tree.resolveInner(line.to, -1), /^Table$/);
  if (atLineEnd && state.doc.lineAt(atLineEnd.from).number === line.number) return atLineEnd;
  return null;
}

function isInCodeOrHtml(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  const tree = treeTo(state, line.to);
  return (
    ancestorMatching(tree.resolveInner(pos, -1), CODE_OR_HTML_NODE) !== null ||
    ancestorMatching(tree.resolveInner(pos, 1), CODE_OR_HTML_NODE) !== null
  );
}

/** Reads the table of a `Table` node of the syntax tree. */
export function tableOfNode(state: EditorState, tableNode: SyntaxNode): MarkdownTable | null {
  const inContainer = ancestorMatching(tableNode.parent, CONTAINER_NODE) !== null;
  const lines: TableLine[] = [];
  const docLength = state.doc.length;

  for (let child = tableNode.firstChild; child; child = child.nextSibling) {
    if (!TABLE_ROW_NODE.test(child.name)) continue;
    const docLine = state.doc.lineAt(child.from);
    if (lines.length > 0 && docLine.number === lines[lines.length - 1]!.line) continue;
    if (isObsidianBlocked(state, docLine.from)) break;

    const prefixLen = inContainer ? Math.max(0, child.from - docLine.from) : 0;
    const prefix = docLine.text.slice(0, prefixLen);
    const rest = docLine.text.slice(prefixLen);
    if (child.name === "TableRow" && STANDALONE_OBSIDIAN_COMMENT.test(rest)) break;

    const hasEol = docLine.to < docLength;
    lines.push({
      line: docLine.number,
      lineRange: { start: docLine.from, end: docLine.to },
      fullLineRange: { start: docLine.from, end: hasEol ? docLine.to + 1 : docLine.to },
      eol: hasEol ? "\n" : "",
      prefix,
      rest,
    });
  }

  return parseTableFromLines(lines);
}

/**
 * Finds the GFM table containing `pos` using CodeMirror's syntax tree and the cached Obsidian
 * blocked spans, without scanning the whole note.
 */
export function findEditorTableAt(state: EditorState, pos: number): MarkdownTable | null {
  if (pos < 0 || pos > state.doc.length) return null;
  if (isObsidianBlocked(state, pos)) return null;

  const tableNode = tableNodeAt(state, pos);
  if (!tableNode) return null;
  if (isObsidianBlocked(state, tableNode.from)) return null;

  const table = tableOfNode(state, tableNode);
  if (!table) return null;
  if (pos < table.range.start || pos > table.range.end) return null;
  return table;
}

/** Reports whether the caret is in a table and which toolbar commands are available. */
export function editorTableState(state: EditorState): EditorTableState {
  const { head, from, to } = state.selection.main;
  const table = findEditorTableAt(state, head);
  if (table && from >= table.range.start && to <= table.range.end) {
    return {
      inTable: true,
      actions: describeTableActions(table, head),
      insertTableDisabledReason: "Already inside a table",
    };
  }
  if (isObsidianBlocked(state, head) || isInCodeOrHtml(state, head)) {
    return {
      inTable: false,
      actions: null,
      insertTableDisabledReason: "Cannot insert a table inside code, frontmatter, or a comment",
    };
  }
  return {
    inTable: false,
    actions: null,
    insertTableDisabledReason: null,
  };
}

function dispatchTableEdit(view: EditorView, edit: TableEdit) {
  view.dispatch({
    changes: edit.splices.map(splice => ({ from: splice.start, to: splice.end, insert: splice.text })),
    selection: EditorSelection.range(edit.selection.start, edit.selection.end),
    userEvent: "input.tool",
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
  });
}

function selectRange(view: EditorView, start: number, end: number) {
  view.dispatch({
    selection: EditorSelection.range(start, end),
    userEvent: "select",
    scrollIntoView: true,
  });
}

function activeTableForKeys(view: EditorView): { table: MarkdownTable; head: number } | null {
  if (view.state.readOnly || view.composing || view.compositionStarted) return null;
  const { from, to, head } = view.state.selection.main;
  const table = findEditorTableAt(view.state, head);
  if (!table || from < table.range.start || to > table.range.end) return null;
  return { table, head };
}

/** Moves to the next/previous cell (selecting its text); Tab in the last cell appends a row. */
export const tableTab = (direction: "next" | "previous") => (view: EditorView): boolean => {
  const found = activeTableForKeys(view);
  if (!found) return false;
  const nav = adjacentCell(found.table, found.head, direction);
  if (!nav) return direction === "previous";
  if (nav.kind === "cell") {
    selectRange(view, nav.contentRange.start, nav.contentRange.end);
    return true;
  }
  const inserted = insertTableRow(found.table, found.head, "below");
  if (!inserted.ok) return true;
  dispatchTableEdit(view, inserted.value);
  return true;
};

/**
 * Moves to the cell below. From the last row it leaves the table, to a place with a blank line
 * before it: text on the line right after a table is one more row of it.
 */
export function tableEnter(view: EditorView): boolean {
  const found = activeTableForKeys(view);
  if (!found) return false;
  const { table, head } = found;
  const nav = adjacentCell(table, head, "down");
  if (nav?.kind === "cell") {
    selectRange(view, nav.contentRange.start, nav.contentRange.end);
    return true;
  }
  const { doc } = view.state;
  const last = doc.lineAt(table.range.end);
  const quoted = table.continuationPrefix.includes(">");
  const isBlank = (text: string) => (quoted ? /^[ \t>]*$/ : /^[ \t]*$/).test(text);
  const blank = last.number < doc.lines ? doc.line(last.number + 1) : null;
  let from = last.to;
  let insert = `\n${table.continuationPrefix}`.repeat(2);
  if (blank && isBlank(blank.text)) {
    if (blank.number < doc.lines) {
      const next = doc.line(blank.number + 1);
      const caret = isBlank(next.text) ? next.to : next.from + /^[ \t>]*/.exec(next.text)![0].length;
      selectRange(view, caret, caret);
      return true;
    }
    from = blank.to;
    insert = `\n${blank.text}`;
  }
  view.dispatch({
    changes: { from, insert },
    selection: EditorSelection.cursor(from + insert.length),
    userEvent: "input.tool",
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
  });
  return true;
}

/** Shift+Enter breaks the line inside a cell. */
export function tableShiftEnter(view: EditorView): boolean {
  const found = activeTableForKeys(view);
  if (!found) return false;
  const { from, to } = view.state.selection.main;
  const { start, end } = found.table.delimiter.lineRange;
  if (to < start || from > end) view.dispatch(view.state.replaceSelection("<br>"), { userEvent: "input", scrollIntoView: true });
  return true;
}

/** Executes a table toolbar edit as one atomic transaction and undo step. */
export function runEditorTableCommand(view: EditorView, command: TableCommand): ParseResult<void> {
  if (view.state.readOnly || view.composing || view.compositionStarted) {
    return { ok: false, error: "The note cannot be edited right now" };
  }
  const { head } = view.state.selection.main;
  const table = findEditorTableAt(view.state, head);
  if (!table) return { ok: false, error: "Not inside a Markdown table" };

  let result: ParseResult<TableEdit>;
  switch (command.kind) {
    case "insertRow":
      result = insertTableRow(table, head, command.position);
      break;
    case "deleteRow":
      result = deleteTableRow(table, head);
      break;
    case "insertColumn":
      result = insertTableColumn(table, head, command.side);
      break;
    case "deleteColumn":
      result = deleteTableColumn(table, head);
      break;
    case "align":
      result = setTableColumnAlignment(table, head, command.alignment);
      break;
  }
  if (!result.ok) return result;
  dispatchTableEdit(view, result.value);
  view.focus();
  return { ok: true, value: undefined };
}

/** Inserts a 2-column, 2-row GFM table at an empty line or below the caret's line. */
export function insertEditorTable(view: EditorView): ParseResult<void> {
  if (view.state.readOnly || view.composing || view.compositionStarted) {
    return { ok: false, error: "The note cannot be edited right now" };
  }
  const state = editorTableState(view.state);
  if (state.insertTableDisabledReason) {
    return { ok: false, error: state.insertTableDisabledReason };
  }

  const { doc } = view.state;
  const line = doc.lineAt(view.state.selection.main.head);
  let from: number;
  let to: number;
  let lead: string;

  if (line.text.trim() === "") {
    if (line.number === 1 || doc.line(line.number - 1).text.trim() === "") {
      from = line.from;
      to = line.to;
      lead = "";
    } else {
      from = line.to;
      to = line.to;
      lead = "\n";
    }
  } else {
    from = line.to;
    to = line.to;
    lead = "\n\n";
  }

  // Text on the line right after a table would become one more row of it.
  const touchesNext = line.number < doc.lines && doc.line(line.number + 1).text.trim() !== "";
  const insert = lead + NEW_TABLE_TEXT + (touchesNext ? "\n" : "");
  const tableStart = from + lead.length;
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.range(
      tableStart + NEW_TABLE_FIRST_CELL_START,
      tableStart + NEW_TABLE_FIRST_CELL_END,
    ),
    userEvent: "input.tool",
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
  });
  view.focus();
  return { ok: true, value: undefined };
}

/** What Insert round does at the selection. The menu shows its error as the reason, so the two always agree. */
function roundEdit(state: EditorState): ParseResult<PairedRoundEdit> {
  const { from, to, empty } = state.selection.main;
  for (const pos of [from, to]) {
    const table = findEditorTableAt(state, pos);
    if (table && (empty || (pos > table.range.start && pos < table.range.end))) {
      return { ok: false, error: "Cannot insert a round inside a table" };
    }
  }
  const built = buildPairedRoundEdit(state.doc.toString(), from, to, "\n");
  if (!built.ok) return built;
  // Code and HTML comments that only the Markdown parser knows, such as code in a list item or a quote.
  for (const pos of [from, to, built.value.from, built.value.to]) {
    const tree = treeTo(state, state.doc.lineAt(pos).to);
    for (const [pattern, name] of [[CODE_NODE, "code"], [COMMENT_NODE, "a comment"]] as const) {
      const node = ancestorMatching(tree.resolveInner(pos, -1), pattern);
      if (node && node.from < pos && pos < node.to) return { ok: false, error: `Cannot insert a round inside ${name}` };
    }
  }
  return built;
}

/** Why Insert round is refused at the selection, or null. Reads the whole note: ask when the menu opens. */
export function editorRoundBlockedReason(state: EditorState): string | null {
  const edit = roundEdit(state);
  return edit.ok ? null : edit.error;
}

/** Inserts a paired round/ruling callout block at the caret or around the selection as one undo step. */
export function insertEditorRound(view: EditorView): ParseResult<void> {
  if (view.state.readOnly || view.composing || view.compositionStarted) {
    return { ok: false, error: "The note cannot be edited right now" };
  }
  const built = roundEdit(view.state);
  if (!built.ok) return built;
  const { from: spliceFrom, to: spliceTo, insert, selection } = built.value;
  view.dispatch({
    changes: { from: spliceFrom, to: spliceTo, insert },
    selection: EditorSelection.range(selection.start, selection.end),
    userEvent: "input.tool",
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
  });
  view.focus();
  return { ok: true, value: undefined };
}
