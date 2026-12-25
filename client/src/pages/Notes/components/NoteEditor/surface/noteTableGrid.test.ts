import { undo } from "@codemirror/commands";
import { createEvent, fireEvent } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { MarkdownTable } from "shared/domain/notes/markdownTable.js";
import { composeNoteText, editorOf, noteSelection, noteText, selectNoteText } from "src/test/noteText.js";
import { createEditorPlace, type SurfaceSettings } from "../../../services/noteSurface.js";
import { createNoteSurface, insertTableIn, runTableCommand } from "./noteSurface.js";
import { findEditorTableAt } from "./noteTable.js";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

let close = () => undefined as void;
beforeEach(() => { document.body.replaceChildren(); });
afterEach(() => close());

/** Opens a note at the place marked `‸`, or with the text between `⟦` and `⟧` selected. */
function open(marked: string, given: Partial<SurfaceSettings> = {}) {
  const source = marked.replace(/[‸⟦⟧]/g, "");
  const shown = marked.replace(/\r\n/g, "\n");
  const start = shown.search(/[‸⟦]/);
  const end = shown.includes("⟧") ? shown.indexOf("⟧") - 1 : start;
  const place = createEditorPlace();
  const settings: SurfaceSettings = {
    readOnly: false, lineEnding: source.includes("\r\n") ? "\r\n" : "\n", sourceMode: false, imageFor: () => undefined, attributes: {}, ...given,
  };
  const parent = document.body.appendChild(document.createElement("div"));
  const surface = createNoteSurface(parent, place, source, settings);
  close = () => surface.destroy();
  const field = surface.element;
  if (start >= 0) selectNoteText(field, start, end);
  const caret = () => {
    const [at] = noteSelection(field);
    return `${noteText(field).slice(0, at)}‸${noteText(field).slice(at)}`;
  };
  return { source, surface, settings, field, caret, user: userEvent.setup(), shown: () => [...parent.querySelectorAll(".cm-line")].map(line => line.textContent.replaceAll("\u200b", "")) };
}

function paste(field: HTMLElement, text: string) {
  fireEvent(field, createEvent.paste(field, { clipboardData: { getData: (kind: string) => (kind === "text/plain" ? text : ""), files: [] } }));
}

const TABLE = "| A | B |\n| --- | --- |\n| one | two |\n| three | four |";

describe("The grid", () => {
  test("shows cells without pipes, padding, quote marks or the delimiter line, and Source mode shows the Markdown", () => {
    const { field, shown, surface, settings } = open("> | A \\| a | B |\n> | --- | --- |\n> | x<br>y |  |\n");
    expect(shown().slice(0, 3)).toEqual(["A | aB", "", "xy"]);
    surface.configure({ ...settings, sourceMode: true });
    expect(shown().slice(0, 3)).toEqual(noteText(field).split("\n").slice(0, 3));
  });

  test.each([
    ["in code", "```\n| A |\n| --- |\n```"],
    ["in a comment", "%%\n| A |\n| --- |\n%%"],
    ["in frontmatter", "---\n| A |\n| --- |\n---"],
    ["on a list marker's line", "- | A |\n  | --- |"],
  ])("leaves a table %s as text", (_where, source) => {
    expect(open(source).shown()).toEqual(source.split("\n"));
  });

  test("opening, moving and selecting change no byte", async () => {
    const source = "\uFEFFText\r\n\r\nA  |B\r\n---|:-:\r\n x| y \r\n||\r\n";
    const { field, surface, user } = open(source);
    for (let at = 0; at <= noteText(field).length; at++) selectNoteText(field, at);
    await user.keyboard("{Tab}{ArrowLeft}{Home}{End}{ArrowRight}");
    expect(surface.source()).toBe(source);
  });

  test("the delimiter line stays text until the caret has left it", async () => {
    const { field, shown, user } = open("| A | B |\n| --- | ‸\n\nBelow");
    await user.keyboard("---|");
    expect(shown()[1]).toBe("| --- | ---|");
    selectNoteText(field, noteText(field).length);
    expect(shown()[1]).toBe("");
  });

  test.each([
    ["before the first pipe", "‸| A |\n| --- |\n| x |", "| ‸A |\n| --- |\n| x |"],
    ["behind the last pipe", "| A |‸\n| --- |\n| x |", "| A‸ |\n| --- |\n| x |"],
    ["in the delimiter line", "| A |\n| -‸-- |\n| x |", "| A |\n| --- |\n| ‸x |"],
    ["in a quote mark", ">‸ | A |\n> | --- |", "> | ‸A |\n> | --- |"],
    ["between a pipe and its backslash", "| A |\n| --- |\n| x\\‸|y |", "| A |\n| --- |\n| x\\|‸y |"],
  ])("a caret %s goes to text that shows", (_where, marked, expected) => {
    expect(open(marked).caret()).toBe(expected);
  });
});

describe("Typing keeps the table", () => {
  test.each([
    ["a pipe", "| A |\n| --- |\n| x‸ |", "|", "| A |\n| --- |\n| x\\|‸ |"],
    ["a pipe after a typed backslash", "| A |\n| --- |\n| x‸ |", "\\|", "| A |\n| --- |\n| x\\|‸ |"],
    ["a pipe after two backslashes", "| A |\n| --- |\n| x\\\\‸ |", "|", "| A |\n| --- |\n| x\\\\\\|‸ |"],
    ["a backslash before the pipe that ends the cell", "|A|B|\n|-|-|\n|x‸|y|", "\\", "|A|B|\n|-|-|\n|x\\‸ |y|"],
    ["a line break", "| A |\n| --- |\n| x‸y |", "{Shift>}{Enter}{/Shift}", "| A |\n| --- |\n| x<br>‸y |"],
    ["a list mark in a row without outer pipes", "A | B\n--- | ---\n‸x | y", "- ", "A | B\n--- | ---\n| - ‸x | y"],
    ["text right below a table", "| A |\n| --- |\n‸\nText", "Hi", "| A |\n| --- |\n\nHi‸\nText"],
  ])("types %s", async (_what, marked, keys, expected) => {
    const { user, caret } = open(marked);
    await user.keyboard(keys);
    expect(caret()).toBe(expected);
  });

  test("a pasted pipe is escaped and a pasted line break becomes <br>, in one undo step that gives the bytes back", () => {
    const { field, source, surface } = open("| A | B |\r\n| --- | --- |\r\n| x‸ | y |\r\n");
    paste(field, "1|2\n3\\|4\n");
    expect(surface.source()).toBe("| A | B |\r\n| --- | --- |\r\n| x1\\|2<br>3\\|4 | y |\r\n");
    undo(editorOf(field));
    expect(surface.source()).toBe(source);
  });

  test.each([
    ["Backspace at the start of a cell", "| A | B |\n| --- | --- |\n| x | ‸y |", "{Backspace}", "| A | B |\n| --- | --- |\n| x | ‸y |"],
    ["Delete at the end of a cell", "| A | B |\n| --- | --- |\n| x‸ | y |", "{Delete}", "| A | B |\n| --- | --- |\n| x‸ | y |"],
    ["Delete at the end of the last cell", `${TABLE.replace("four", "four‸")}\n\nText`, "{Delete}", `${TABLE.replace("four", "four‸")}\n\nText`],
    ["Backspace right after a table", `${TABLE}\n‸\nText`, "{Backspace}", `${TABLE.replace("four", "four‸")}\n\nText`],
    ["Delete right before a table", `Text\n‸\n${TABLE}`, "{Delete}", `Text\n\n${TABLE.replace("A", "‸A")}`],
    ["clearing a cell", "| A |\n| --- |\n| ⟦x⟧ |", "{Backspace}", "| A |\n| --- |\n| ‸ |"],
    ["clearing the first cell of a row without outer pipes", "A | B\n--- | ---\n⟦x⟧ | y", "{Delete}", "A | B\n--- | ---\n| ‸ | y"],
    ["clearing the last cell of such a row", "A | B\n--- | ---\nx | ⟦y⟧", "{Delete}", "A | B\n--- | ---\nx | ‸ |"],
    ["clearing the only cell of such a row", "A | B\n--- | ---\n⟦x⟧", "{Delete}", "A | B\n--- | ---\n| ‸ |"],
    ["a selection over cells and rows", TABLE.replace("two", "⟦two").replace("three", "three⟧"), "{Delete}", TABLE.replace("two", "‸").replace("three", "")],
    ["typing over cells", TABLE.replace("one", "⟦one").replace("two", "two⟧"), "z", TABLE.replace("one", "z‸").replace("two", "")],
    ["the whole table", `Text\n\n⟦${TABLE}⟧\n\nEnd`, "{Delete}", "Text\n\n‸\n\nEnd"],
    ["from the text above into a cell", `So⟦me\n\n${TABLE.replace("A", "A⟧")}`, "{Delete}", `So‸\n\n${TABLE.replace("A", "")}`],
    ["from the line right above, which keeps apart", `So⟦me\n${TABLE.replace("A", "A⟧")}`, "{Delete}", `So‸\n\n${TABLE.replace("A", "")}`],
    ["from a cell into the text below", `${TABLE.replace("four", "⟦four")}\n\nSo⟧me`, "{Delete}", `${TABLE.replace("four", "‸")}\n\nme`],
    ["from a cell into a heading right below", `${TABLE.replace("four", "⟦four")}\n## ⟧Next`, "{Delete}", `${TABLE.replace("four", "‸")}\n\nNext`],
    ["from one table into another", `${TABLE.replace("four", "⟦four")}\n\nText\n\n${TABLE.replace("A", "A⟧")}`, "{Delete}", `${TABLE.replace("four", "‸")}\n\n${TABLE.replace("A", "")}`],
    ["over cells in a quote", "> | A | B |\n> | --- | --- |\n> | ⟦x | y⟧ |", "{Delete}", "> | A | B |\n> | --- | --- |\n> | ‸ |  |"],
  ])("deletes: %s", async (_what, marked, keys, expected) => {
    const { field, source, caret, user } = open(marked);
    await user.keyboard(keys);
    expect(caret()).toBe(expected);
    undo(editorOf(field));
    expect(noteText(field)).toBe(source);
  });

  test("text typed into a missing cell completes the row in one undo step", async () => {
    const { field, source, caret, user } = open("| A | B | C |\n| --- | --- | --- |\n| x‸ |\n");
    await user.keyboard("{Tab}{Tab}");
    expect(noteText(field)).toBe(source);
    await user.keyboard("|");
    expect(caret()).toBe("| A | B | C |\n| --- | --- | --- |\n| x |  | \\|‸ |\n");
    undo(editorOf(field));
    expect(noteText(field)).toBe(source);
  });

  test("a composition, a command and an edit of the source are left as they are", async () => {
    const { field, surface, source } = open("| A |\n| --- |\n| x‸ |\n");
    const end = await composeNoteText(field, "a|b");
    expect(noteText(field)).toContain("| xa|b |");
    await end();
    surface.editSource(source.replace("x", "a|b"));
    expect(surface.source()).toBe(source.replace("x", "a|b"));
    surface.replace(0, 0, "| ");
    expect(surface.source()).toBe(`| ${source.replace("x", "a|b")}`);
  });

  test("table commands leave the caret in a cell that shows", () => {
    const { field, surface, caret } = open("‸");
    insertTableIn(surface);
    for (const command of [{ kind: "insertRow", position: "below" }, { kind: "insertColumn", side: "right" }, { kind: "deleteRow" }, { kind: "deleteColumn" }] as const) {
      expect(runTableCommand(surface, command).ok).toBe(true);
      const at = caret();
      selectNoteText(field, noteSelection(field)[0]);
      expect(caret()).toBe(at);
    }
  });

  test("bold over several cells marks each cell", async () => {
    const { field, user } = open("| A | B |\n| --- | --- |\n| ⟦x | y⟧ |");
    await user.keyboard("{Control>}b{/Control}");
    expect(noteText(field)).toBe("| A | B |\n| --- | --- |\n| **x** | **y** |");
  });

  test.each([
    ["words of a cell", "| A |\n| --- |\n| one ⟦two⟧ |", "| A |\n| --- |\n| one **two** |"],
    ["the word at the caret", "| A |\n| --- |\n| one t‸wo |", "| A |\n| --- |\n| one **two** |"],
    ["words over several cells", "| A | B |\n| --- | --- |\n| ⟦one | two⟧ |", "| A | B |\n| --- | --- |\n| **one** | **two** |"],
    ["several lines", "⟦one\ntwo⟧", "**one**\n**two**"],
    ["an empty cell", "| A | B |\n| --- | --- |\n| ‸ | two |", "| A | B |\n| --- | --- |\n| **** | two |"],
  ])("Ctrl+B marks %s, and pressed again takes the marks back", async (_what, marked, bold) => {
    const { source, surface, user } = open(marked);
    await user.keyboard("{Control>}b{/Control}");
    expect(surface.source()).toBe(bold);
    await user.keyboard("{Control>}b{/Control}");
    expect(surface.source()).toBe(source);
  });

  test("Ctrl+B in a missing cell leaves the cell before it alone", async () => {
    const { source, surface, user } = open("| A | B |\n| --- | --- |\n| on‸e");
    await user.keyboard("{Tab}{Control>}b{/Control}");
    expect(surface.source()).toBe(source);
  });

  test("copies the shown text of one cell, and Markdown over several", () => {
    const copied = (marked: string) => {
      const { field } = open(marked);
      const setData = vi.fn<(kind: string, text: string) => void>();
      fireEvent(field, createEvent.copy(field, { clipboardData: { setData, clearData: vi.fn() } }));
      close();
      return setData.mock.calls[0]?.[1];
    };
    expect(copied("| A | B |\n| --- | --- |\n| ⟦x\\|y<br>z⟧ | w |")).toBe("x|y\nz");
    expect(copied("| A | B |\n| --- | --- |\n| ⟦x\\|y | w⟧ |")).toBe("x\\|y | w");
  });
});

test("any typing, pasting and deleting inside a cell keeps the rows, the columns and the other cells", () => {
  const texts = (table: MarkdownTable) => table.rows.map(({ cells, text, lineRange }) =>
    cells.map(({ contentRange }) => text.slice(contentRange.start - lineRange.start, contentRange.end - lineRange.start)));
  const word = fc.stringMatching(/^[a-c#>\\| -]{0,5}$/);
  const source = fc.record({
    eol: fc.constantFrom("\n", "\r\n"),
    prefix: fc.constantFrom("", "> "),
    outer: fc.boolean(),
    rows: fc.array(fc.tuple(fc.constantFrom("a", "b\\|c", "d e"), fc.constantFrom("x", "y\\\\", "**z**")), { minLength: 1, maxLength: 3 }),
  }).map(({ eol, prefix, outer, rows }) => ["A | B", "--- | ---", ...rows.map(row => row.join(" | "))]
    .map(row => prefix + (outer ? `| ${row} |` : row)).join(eol));
  const edit = fc.record({ row: fc.nat(3), column: fc.nat(1), from: fc.nat(8), length: fc.nat(8), text: word, kind: fc.constantFrom("input.type", "input.paste", "delete.selection") });

  fc.assert(fc.property(source, fc.array(edit, { minLength: 1, maxLength: 5 }), (text, edits) => {
    const { field, surface } = open(text);
    const view = editorOf(field);
    let done = 0;
    for (const { row, column, from, length, text: typed, kind } of edits) {
      const before = findEditorTableAt(view.state, 0)!;
      const at = row % before.rows.length;
      const { start, end } = before.rows[at]!.cells[column]!.contentRange;
      const first = Math.min(start + from, end);
      const insert = kind === "delete.selection" ? "" : typed;
      const last = Math.min(first + length, end);
      if (first === last && !insert) continue;
      view.dispatch({ selection: { anchor: first, head: last } });
      view.dispatch({ ...view.state.replaceSelection(insert), userEvent: kind });
      done++;
      const after = findEditorTableAt(view.state, 0);
      const wanted = texts(before);
      const now = after && texts(after);
      if (now) wanted[at]![column] = now[at]![column]!;
      expect(now).toEqual(wanted);
    }
    for (let step = 0; step < done; step++) undo(view);
    expect(surface.source()).toBe(text);
    close();
    close = () => undefined;
  }), { numRuns: 150 });
});
