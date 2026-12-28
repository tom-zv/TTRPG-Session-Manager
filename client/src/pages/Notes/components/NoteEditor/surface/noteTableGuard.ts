/**
 * Keeps a table a table while the GM types, pastes, drops and deletes in its grid. Every such change is
 * worked out as new text for the cells it touches, in the one transaction that makes it, so it is one
 * undo step. Templates and search replacements must fit entirely inside individual cells or outside grids.
 */
import { isolateHistory } from "@codemirror/commands";
import { Annotation, EditorSelection, EditorState, StateEffect, Transaction, type ChangeSpec, type Extension, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { completeTableRow, shownCellText, writeTableCells, type CellSplice } from "shared/domain/notes/markdownTable.js";
import type { PreviewHost } from "./notePreviews.js";
import { cellAt, gridAt, gridTables, missingCellAt, rowAt, shownPlace, type GridRow, type GridTable, type ShownCell } from "./noteTableGrid.js";
import { fromOutside } from "./noteSource.js";

/** Makes room for a composition that is about to begin, so it is guarded also when it counts as begun. */
const beforeComposition = Annotation.define<boolean>();

/** Commands and finished links have their own selection and editing rules. */
const isByHand = (transaction: Transaction) =>
  ["input", "delete", "move"].some(kind => transaction.isUserEvent(kind))
  && !["input.tool", "input.complete", "input.replace", "input.indent", "delete.dedent", "input.type.compose", "input.mark"].some(kind => transaction.isUserEvent(kind))
  && !transaction.annotation(fromOutside);

interface Edit { from: number; to: number; insert: string }

interface TouchedCell { row: GridRow; shown: ShownCell; parts: Edit[] }

export const replacementBlocked = StateEffect.define<string>();

/** A literal edit may touch one cell, or no grid at all. Include hidden pipes and the delimiter in the check. */
function literalTarget(state: EditorState, from: number, to: number) {
  const grid = gridTables(state).find(({ table: { range } }) => from <= range.end && to >= range.start);
  if (!grid) return { kind: "outside" } as const;
  const line = state.doc.lineAt(from).number;
  const row = line === grid.table.header.line ? grid.rows[0] : grid.rows[line - grid.table.delimiter.line];
  const shown = row?.cells.find(cell => cell.from <= from && to <= cell.to);
  if (row && shown) return { kind: "cell", row, shown } as const;
  return { kind: "blocked", reason: "This edit would change the table structure. Select text within one cell or use Source mode." } as const;
}

export function templateBlockedReason(state: EditorState) {
  const { from, to } = state.selection.main;
  const target = literalTarget(state, from, to);
  return target.kind === "blocked" ? target.reason : null;
}

const isBlank = (text: string) => /^[ \t>]*$/.test(text);

/** The start of the first line below the table that has text, and whether a blank line comes before it. */
function textBelow({ doc }: EditorState, { table }: GridTable) {
  const last = doc.lineAt(table.range.end).number;
  let number = last + 1;
  while (number <= doc.lines && isBlank(doc.line(number).text)) number++;
  return { from: number <= doc.lines ? doc.line(number).from : doc.length, isApart: number > last + 1 };
}

/** The end of the last line above the table that has text, and whether a blank line follows it. */
function textAbove({ doc }: EditorState, { table }: GridTable) {
  const first = table.header.line;
  let number = first - 1;
  while (number > 0 && isBlank(doc.line(number).text)) number--;
  return { to: number > 0 ? doc.line(number).to : 0, isApart: number < first - 1 };
}

const blankLine = ({ table }: GridTable) => `\n${table.continuationPrefix.trimEnd()}`;

function guarded(transaction: Transaction): Transaction | readonly TransactionSpec[] {
  const { startState: state } = transaction;
  const { main } = state.selection;
  const { doc } = state;
  const isCaretDelete = main.empty && transaction.isUserEvent("delete");
  const search = transaction.isUserEvent("input.replace");
  const literal = search || transaction.isUserEvent("input.tool.template");
  const missing = search ? null : missingCellAt(state);
  const cellText = (insert: string) => literal ? insert : insert.replace(/\n$/, "");

  const edits: Edit[] = [];
  transaction.changes.iterChanges((from, to, _fromB, _toB, inserted) => { edits.push({ from, to, insert: inserted.toString() }); }, true);
  // CodeMirror widens a deleted selection over what the caret crosses at its ends, line breaks included.
  const isWidened = transaction.isUserEvent("delete.selection") && edits.length === 1 && (edits[0]!.from < main.from || edits[0]!.to > main.to);
  if (isWidened) edits.splice(0, 1, { from: main.from, to: main.to, insert: "" });

  const annotations: Annotation<unknown>[] = transaction.annotation(beforeComposition) ? [beforeComposition.of(true)] : [];
  if (literal) annotations.push(isolateHistory.of("full"));
  const userEvent = literal ? transaction.annotation(Transaction.userEvent) : ["input.type", "input.paste", "input.drop", "input", "delete.selection", "delete.cut", "delete.backward", "delete.forward", "delete", "move.drop", "move"]
    .find(kind => transaction.isUserEvent(kind));
  let wrapped: EditorSelection | undefined;
  const instead = (changes: ChangeSpec[], caretIn: (map: (pos: number, assoc: -1 | 1) => number) => number): readonly TransactionSpec[] => {
    const set = state.changes(changes);
    if (search) {
      // Search already selected the next match in the proposed document. Map it through the actual splices.
      const mapping = transaction.changes.invertedDesc.composeDesc(set);
      return [{
        changes: set,
        selection: wrapped ?? transaction.selection?.map(mapping),
        effects: StateEffect.mapEffects(transaction.effects, mapping),
        annotations,
        userEvent,
      }];
    }
    return [{
      changes: set,
      selection: EditorSelection.cursor(caretIn((pos, assoc) => set.mapPos(pos, assoc))),
      effects: transaction.effects,
      annotations,
      userEvent,
      scrollIntoView: true,
    }];
  };

  if (missing && main.empty) {
    if (isCaretDelete) return [];
    const [edit] = edits;
    const found = rowAt(state, missing.row);
    if (found && edits.length === 1 && edit && edit.from === edit.to && !transaction.isUserEvent("input.drop")) {
      const splice = completeTableRow(found.grid.table, found.row, missing.column, cellText(edit.insert));
      return instead([{ from: splice.start, insert: splice.text }], map => map(splice.start, -1) + splice.caret);
    }
  }

  const tables = gridTables(state);
  const touched = new Map<ShownCell, TouchedCell>();
  const outside: ChangeSpec[] = [];
  let caret: { cell: ShownCell } | { pos: number; past: number } | null = null;
  const put = (row: GridRow, shown: ShownCell, part: Edit) => {
    const known = touched.get(shown);
    if (known) known.parts.push(part);
    else touched.set(shown, { row, shown, parts: [part] });
    caret ??= { cell: shown };
  };
  /** Takes the text from the cells of a table between two places. */
  const clear = (grid: GridTable, from: number, to: number) => {
    for (const row of grid.rows) for (const shown of row.cells) {
      const start = Math.max(from, shown.from);
      const end = Math.min(to, shown.to);
      if (start < end) put(row, shown, { from: start, to: end, insert: "" });
    }
  };
  const insertAt = (pos: number, insert: string) => {
    const place = shownPlace(state, pos, true);
    const row = rowAt(state, place)!;
    const shown = cellAt(row, place);
    put(row, shown, { from: place, to: place, insert });
    caret = { cell: shown };
  };

  let reaches = isWidened;
  for (const { from, to, insert } of edits) {
    if (literal) {
      const target = literalTarget(state, from, to);
      if (target.kind === "blocked") return [{ effects: replacementBlocked.of(target.reason) }];
      if (target.kind === "outside") outside.push({ from, to, insert });
      else {
        reaches = true;
        put(target.row, target.shown, { from, to, insert });
      }
      continue;
    }
    const near = tables.filter(({ table: { range } }) => from <= range.end && to >= range.start);
    const above = doc.lineAt(from);
    const over = from === to && !near.length && above.number > 1 ? gridAt(state, above.from - 1) : null;
    if (over && from === above.to && isBlank(above.text) && /^[^\s|]/.test(insert) && transaction.isUserEvent("input")) {
      // On the line right below a table, text would become a row of it.
      reaches = true;
      const added = `\n${above.text}${insert}`;
      outside.push({ from, insert: added });
      caret = { pos: from, past: added.length };
      continue;
    }
    const isWhole = ({ table: { range } }: GridTable) => from <= range.start && to >= range.end;
    const first = near.find(grid => !isWhole(grid) && grid.table.range.start <= from);
    const last = near.find(grid => !isWhole(grid) && grid.table.range.end >= to && grid.table.range.start <= to);
    if (!first && !last) {
      if (from < to || insert) outside.push({ from, to, insert });
      caret ??= { pos: from, past: insert.length };
      continue;
    }
    reaches = true;
    if (isCaretDelete) {
      const home = rowAt(state, main.head);
      if (!home) {
        // Backspace right after a table, or Delete right before it, goes into it.
        const { rows } = (first ?? last)!;
        const place = to <= main.head ? rows.at(-1)!.cells.at(-1)!.to : rows[0]!.cells[0]!.from;
        return [{ selection: EditorSelection.cursor(place), userEvent: "select", scrollIntoView: true }];
      }
      const shown = cellAt(home, main.head);
      const start = Math.max(from, shown.from);
      const end = Math.min(to, shown.to);
      if (start < end) put(home, shown, { from: start, to: end, insert: "" });
      continue;
    }
    if (first) {
      insertAt(from, insert);
      clear(first, from, Math.min(to, first.table.range.end));
      if (first === last) continue;
      // The text below goes, the blank lines beside the table stay.
      const below = textBelow(state, first);
      const end = last ? last.table.range.start : to;
      if (below.from <= end) {
        // Without a blank line, what is left would be the next row.
        const isLeft = last !== undefined || !isBlank(doc.sliceString(end, doc.lineAt(end).to));
        if (!below.isApart && isLeft) outside.push({ from: first.table.range.end, insert: blankLine(first) });
        if (below.from < end) outside.push({ from: below.from, to: end });
      }
    } else if (last) {
      const text = textAbove(state, last);
      const end = Math.max(from, text.to);
      const isLeft = !isBlank(doc.sliceString(above.from, from) + insert);
      const apart = !text.isApart && from < end && isLeft ? blankLine(last) : "";
      if (from < end || insert) outside.push({ from, to: end, insert: insert + apart });
      caret = { pos: from, past: insert.length };
    }
    if (last) clear(last, last.table.range.start, to);
  }
  if (!reaches) return transaction;
  if (!touched.size && !outside.length) return [];

  const written = new Map<ShownCell, CellSplice>();
  const changes: ChangeSpec[] = [...outside];
  const byRow = Map.groupBy(touched.values(), ({ row }) => row.row);
  for (const [row, cells] of byRow) {
    const lineStart = row.lineRange.start;
    const texts = cells.map(({ shown, parts }) => {
      let text = "";
      let at = shown.from;
      let caretAt = -1;
      for (const part of parts.toSorted((a, b) => a.from - b.from || a.to - b.to)) {
        text += row.text.slice(at - lineStart, Math.max(at, part.from) - lineStart) + cellText(part.insert);
        at = Math.max(at, part.to);
        if (caretAt < 0 || part.insert) caretAt = text.length;
      }
      text += row.text.slice(at - lineStart, shown.to - lineStart);
      return { column: shown.cell.column, range: { start: shown.from, end: shown.to }, text, caret: caretAt, shown };
    });
    writeTableCells(row, texts).forEach((splice, index) => {
      written.set(texts[index]!.shown, splice);
      if (splice.start < splice.end || splice.text) changes.push({ from: splice.start, to: splice.end, insert: splice.text });
    });
    // Nothing had to be done differently.
    const [edit] = edits;
    const [only] = texts;
    if (edits.length === 1 && touched.size === 1 && !outside.length && edit && only && edit.from >= only.range.start && edit.to <= only.range.end) {
      const next = state.changes(changes).apply(doc);
      if (next.eq(transaction.newDoc)) return transaction;
      // Replace next wraps to the replacement itself for a sole match. A minimal splice can
      // keep a shared prefix or suffix, so mapping that range would select only the old text.
      const selected = search ? transaction.newSelection.main : null;
      if (selected?.from === edit.from && selected.to === edit.from + edit.insert.length) {
        const end = only.range.start + written.get(only.shown)!.caret;
        const [start] = writeTableCells(row, [{ ...only, caret: edit.from - only.range.start }]);
        wrapped = EditorSelection.single(only.range.start + start!.caret, end);
      }
    }
  }
  const at = caret as { cell: ShownCell } | { pos: number; past: number } | null;
  return instead(changes, map => {
    if (!at) return map(main.head, -1);
    if ("pos" in at) return map(at.pos, -1) + at.past;
    return map(at.cell.from, -1) + written.get(at.cell)!.caret;
  });
}

/** A caret placed in hidden text goes to the nearest place that shows. */
function settled(transaction: Transaction): Transaction | readonly TransactionSpec[] {
  const { startState, newSelection: { main } } = transaction;
  if (!main.empty) return transaction;
  const place = shownPlace(startState, main.head, main.head >= startState.selection.main.head);
  if (place === main.head) return transaction;
  return [transaction, { selection: EditorSelection.cursor(place, main.assoc, undefined, main.goalColumn) }];
}

/** Whether a selection takes in more than text of one cell, in a table that stays. */
function crossesCells(state: EditorState, from: number, to: number): boolean {
  if (from === to) return false;
  return gridTables(state).some(({ table: { range }, rows }) =>
    from <= range.end && to >= range.start && !(from <= range.start && to >= range.end)
    && !rows.some(({ cells }) => cells.some(cell => cell.from <= from && to <= cell.to)));
}

/**
 * A composition writes into the page itself, so what it starts on has to be one cell with text of its own.
 * Its key comes first. Once it has begun, only a selection can still be cleared: a new cell under it
 * would mix up its text.
 */
function makeRoom(view: EditorView, hasBegun: boolean) {
  const { state } = view;
  const { from, to, empty } = state.selection.main;
  if (state.readOnly) return;
  const annotations = beforeComposition.of(true);
  const missing = empty && !hasBegun ? missingCellAt(state) : null;
  const found = missing && rowAt(state, missing.row);
  if (missing && found) {
    const { start, text, caret } = completeTableRow(found.grid.table, found.row, missing.column, "");
    view.dispatch({ changes: { from: start, insert: text }, selection: { anchor: start + caret }, userEvent: "input.type.compose", annotations });
  } else if (crossesCells(state, from, to)) {
    view.dispatch({ changes: { from, to }, userEvent: "delete.selection", annotations });
  }
}

export const tableGuard = (host: PreviewHost): Extension => [
  EditorState.transactionFilter.of(transaction => {
    if (!gridTables(transaction.startState).length) return transaction;
    if (!transaction.docChanged) return transaction.selection ? settled(transaction) : transaction;
    if (transaction.isUserEvent("input.replace") || transaction.isUserEvent("input.tool.template")) return guarded(transaction);
    // Bold and italic never break a table, and they place their own selection. A missing cell has no words to mark.
    if (transaction.isUserEvent("input.mark")) return missingCellAt(transaction.startState) ? [] : transaction;
    if (transaction.startState.readOnly || !isByHand(transaction)) return transaction;
    return host.composing && !transaction.annotation(beforeComposition) ? transaction : guarded(transaction);
  }),
  // Text typed over several cells clears them. It is not kept as the words of a link.
  EditorView.inputHandler.of((view, from, to, _text, insert) => {
    if (view.state.readOnly || host.composing || !crossesCells(view.state, from, to)) return false;
    view.dispatch(insert());
    return true;
  }),
  EditorView.clipboardOutputFilter.of((text, state) => {
    const { from, to } = state.selection.main;
    const found = rowAt(state, from);
    const shown = found && cellAt(found, from);
    return shown && shown.from <= from && to <= shown.to ? shownCellText(text) : text;
  }),
  EditorView.domEventHandlers({
    keydown: (event, view) => {
      if (event.keyCode === 229 && !view.composing) makeRoom(view, false);
      return false;
    },
    compositionstart: (_event, view) => {
      makeRoom(view, true);
      return false;
    },
  }),
];
