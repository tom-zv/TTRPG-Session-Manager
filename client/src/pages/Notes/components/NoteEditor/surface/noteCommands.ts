/** Markdown keys: Enter in lists and quotes, Tab on list lines, bold and italic. */
import { insertNewline, isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type ChangeSpec, type EditorState, type Line } from "@codemirror/state";
import type { Command, KeyBinding } from "@codemirror/view";
import { findEditorTableAt, tableEnter, tableShiftEnter, tableTab } from "./noteTable.js";

const LINE_START = /^((?:[ \t]*>)*[ \t]*)(?:([-*+]|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?)?/;

/** Quote marks, indentation and list marker a line starts with. */
function lineStart(text: string) {
  const [whole, lead, marker, number, delimiter, gap, task] = LINE_START.exec(text)!;
  return { whole, lead: lead!, marker, number, delimiter, gap: gap ?? "", task };
}

const inCode = (state: EditorState, position: number) => {
  for (let node = syntaxTree(state).resolveInner(position, -1); node.parent; node = node.parent) {
    if (/^(?:FencedCode|CodeBlock|HTMLBlock|CommentBlock)$/.test(node.name)) return true;
  }
  return false;
};

/** Continues a list, task list or quote on the next line; on an empty item it ends it. */
const continueMarkup: Command = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const { from, to } = state.selection.main;
  const line = state.doc.lineAt(from);
  const start = lineStart(line.text);
  if ((!start.marker && !start.lead.includes(">")) || from < line.from + start.whole.length || inCode(state, from)) return false;

  if (from === to && !line.text.slice(start.whole.length).trim()) {
    // An empty item gives up its marker, an empty quote line its innermost mark.
    const kept = start.marker
      ? start.lead.replace(/[ \t]+$/, spaces => (start.lead.includes(">") ? spaces.slice(0, 1) : ""))
      : start.lead.replace(/>[ \t]*$/, "");
    dispatch(state.update({ changes: { from: line.from + kept.length, to: line.to }, userEvent: "input", scrollIntoView: true }));
    return true;
  }
  const marker = start.number === undefined ? start.marker ?? "" : `${Number(start.number) + 1}${start.delimiter}`;
  const task = start.task ? start.task.replace(/\[.\]/, "[ ]") : "";
  dispatch(state.update({
    ...state.replaceSelection(`\n${start.lead}${marker}${start.gap}${task}`),
    userEvent: "input",
    scrollIntoView: true,
  }));
  return true;
};

const selectedLines = ({ doc, selection: { main } }: EditorState): Line[] => {
  const lines = [doc.lineAt(main.from)];
  while (lines.at(-1)!.to < main.to) lines.push(doc.line(lines.at(-1)!.number + 1));
  // A selection that ends at the start of a line does not hold that line.
  if (lines.length > 1 && lines.at(-1)!.from === main.to) lines.pop();
  return lines;
};

/** What one level is: a tab where the note's lists use tabs, else the width of the item above. */
function levelAt(state: EditorState, line: Line): string {
  let above = 2;
  for (let number = line.number - 1; number > 0 && line.number - number < 200; number--) {
    const start = lineStart(state.doc.line(number).text);
    if (!start.marker) break;
    if (/\t$/.test(start.lead)) return "\t";
    above = start.number === undefined ? 2 : start.marker.length + 1;
    if (!/[ ]$/.test(start.lead.replace(/^.*> ?/, ""))) break;
  }
  return /\t$/.test(lineStart(line.text).lead) ? "\t" : " ".repeat(above);
}

const indentList = (deeper: boolean): Command => ({ state, dispatch }) => {
  const lines = selectedLines(state).filter(line => lineStart(line.text).marker && !inCode(state, line.to));
  if (!lines.length || state.readOnly) return false;
  const level = levelAt(state, lines[0]!);
  const changes = lines.flatMap((line): ChangeSpec[] => {
    const { lead } = lineStart(line.text);
    const quote = /^(?:[ \t]*>)*/.exec(lead)![0];
    const from = line.from + quote.length + Number(quote !== "" && lead[quote.length] === " ");
    if (deeper) return [{ from, insert: level }];
    const indent = /^(?:\t| {1,4})/.exec(lead.slice(from - line.from))?.[0] ?? "";
    const width = indent === "\t" ? 1 : Math.min(indent.length, level === "\t" ? 4 : level.length);
    return width ? [{ from, to: from + width }] : [];
  });
  // The key belongs to the list line also when there is nothing left to take away.
  if (changes.length) dispatch(state.update({ changes, userEvent: deeper ? "input.indent" : "delete.dedent" }));
  return true;
};

/** The stretch of a selected line that can take a mark: not its list or heading marker, nor outer spaces. */
function markable(line: Line, from: number, to: number): { from: number; to: number } | null {
  const lead = lineStart(line.text).whole.length;
  const heading = /^#{1,6}[ \t]+/.exec(line.text.slice(lead))?.[0].length ?? 0;
  let start = Math.max(from, line.from + lead + heading);
  let end = Math.min(to, line.to);
  while (start < end && /\s/.test(line.text[start - line.from]!)) start++;
  while (end > start && /\s/.test(line.text[end - 1 - line.from]!)) end--;
  return start < end ? { from: start, to: end } : null;
}

/** A mark cannot reach from one table cell into the next. */
function markableParts(state: EditorState, line: Line): { from: number; to: number }[] {
  const table = findEditorTableAt(state, line.to);
  if (!table) return [line];
  const cells = table.rows.find(row => row.line === line.number)?.cells ?? [];
  return cells.map(({ contentRange: { start, end } }) => ({ from: start, to: end }));
}

/** How many `*` stand on both sides of a range, inside it or around it. */
function starsAround(text: string, from: number, to: number) {
  const inside = Math.min(/^\**/.exec(text.slice(from, to))![0].length, /\**$/.exec(text.slice(from, to))![0].length);
  const outside = Math.min(/\**$/.exec(text.slice(0, from))![0].length, /^\**/.exec(text.slice(to))![0].length);
  return { inside: inside * 2 < to - from ? inside : 0, outside };
}

const toggleMark = (mark: "**" | "*"): Command => ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const { main } = state.selection;
  const has = (stars: number) => (mark === "**" ? stars === 2 || stars >= 3 : stars === 1 || stars >= 3);
  let ranges: { from: number; to: number }[];
  if (main.empty) {
    const word = state.wordAt(main.head);
    if (!word) {
      const { text, from } = state.doc.lineAt(main.head);
      const { outside } = starsAround(text, main.head - from, main.head - from);
      const change = has(outside)
        ? { changes: [{ from: main.head - mark.length, to: main.head + mark.length }] }
        : { changes: { from: main.head, insert: mark + mark }, selection: { anchor: main.head + mark.length } };
      dispatch(state.update({ ...change, userEvent: "input.mark", annotations: isolateHistory.of("before") }));
      return true;
    }
    ranges = [word];
  } else {
    ranges = selectedLines(state).flatMap(line => markableParts(state, line).flatMap(({ from, to }) =>
      markable(line, Math.max(main.from, from), Math.min(main.to, to)) ?? []));
  }
  if (!ranges.length) return true;
  const parts = ranges.map(range => {
    const line = state.doc.lineAt(range.from);
    return { ...range, ...starsAround(line.text, range.from - line.from, range.to - line.from) };
  });
  const width = mark.length;
  const off = parts.every(part => has(part.inside) || has(part.outside));
  const changes = parts.flatMap(({ from, to, inside, outside }): ChangeSpec[] => {
    if (!off) return has(inside) || has(outside) ? [] : [{ from, insert: mark }, { from: to, insert: mark }];
    return has(inside)
      ? [{ from, to: from + width }, { from: to - width, to }]
      : [{ from: from - width, to: from }, { from: to, to: to + width }];
  });
  const set = state.changes(changes);
  // The marked words stay selected, without the marks and spaces around them. Of several stretches the marks
  // are selected too: they stand on both sides of each, and the next press has to find them all.
  const side = parts.length > 1 ? -1 : 1;
  const start = set.mapPos(parts[0]!.from, side);
  const end = set.mapPos(parts.at(-1)!.to, side === 1 ? -1 : 1);
  const selection = main.empty
    ? EditorSelection.cursor(set.mapPos(main.head, main.head === ranges[0]!.to ? -1 : 1))
    : main.anchor < main.head ? EditorSelection.range(start, end) : EditorSelection.range(end, start);
  dispatch(state.update({ changes: set, selection, userEvent: "input.mark", annotations: isolateHistory.of("full") }));
  return true;
};

export const markdownKeys: readonly KeyBinding[] = [
  // A table comes first: its header can stand on a list item's own line, which the list keys would split or indent.
  {
    key: "Enter",
    run: view => view.state.readOnly || tableEnter(view) || continueMarkup(view) || insertNewline(view),
    shift: view => view.state.readOnly || tableShiftEnter(view) || insertNewline(view),
  },
  { key: "Tab", run: tableTab("next"), shift: tableTab("previous") },
  { key: "Tab", run: indentList(true), shift: indentList(false) },
  { key: "Mod-b", run: toggleMark("**"), preventDefault: true },
  { key: "Mod-i", run: toggleMark("*"), preventDefault: true },
];
