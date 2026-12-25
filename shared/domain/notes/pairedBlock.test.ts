import { describe, expect, test } from "vitest";
import { isFoundAction, scanActions } from "./actionScanner.js";
import { buildPairedRoundEdit, formatPairedRoundBlock, insertPairedRound } from "./pairedBlock.js";

function mustInsert(text: string, start: number, end: number = start) {
  const result = insertPairedRound(text, start, end);
  if (!result.ok) throw new Error(`Expected insert to succeed, got: ${result.error}`);
  return result.value;
}

/** `|` is the caret, `[` and `]` the first and last bracket, are the selection. */
function marks(marked: string) {
  const caret = marked.indexOf("|");
  if (caret >= 0) return { note: marked.slice(0, caret) + marked.slice(caret + 1), start: caret, end: caret };
  // The marker of a linked phrase has brackets of its own.
  const start = marked.search(/\[(?!%)/);
  const end = marked.lastIndexOf("]");
  return { note: marked.slice(0, start) + marked.slice(start + 1, end) + marked.slice(end + 1), start, end: end - 1 };
}

describe("insertPairedRound", () => {
  test("inserts at the start of an empty note with the caret selecting the outer title", () => {
    const result = mustInsert("", 0);
    expect(result.text).toBe(formatPairedRoundBlock("").text);
    expect(result.text.slice(result.selection.start, result.selection.end)).toBe("Round");
    expect(result.text.slice(0, result.selection.start)).toBe("> [!pair] ");
  });

  test("inserts at the start, middle, and end of a note with blank lines where Markdown needs them", () => {
    const note = "Intro paragraph.\n\nOutro paragraph.";

    // Start of note: blank line after block, intro untouched.
    const atStart = mustInsert(note, 0);
    expect(atStart.text).toBe(formatPairedRoundBlock("").text + "\n\n" + note);

    // Middle blank line: blank lines on both sides, intro and outro untouched.
    const blankOffset = note.indexOf("\n\n") + 1;
    const atMiddle = mustInsert(note, blankOffset);
    expect(atMiddle.text).toBe("Intro paragraph.\n\n" + formatPairedRoundBlock("").text + "\n\nOutro paragraph.");

    // End of note: blank line before block, no trailing blank line.
    const atEnd = mustInsert(note, note.length);
    expect(atEnd.text).toBe(note + "\n\n" + formatPairedRoundBlock("").text);
  });

  test("turns selected text into the round body while keeping every byte outside the selection", () => {
    const note = "Before.\nThe crowd falls silent.\nA horn sounds.\nAfter.";
    const start = note.indexOf("The crowd");
    const end = note.indexOf("\nAfter.");

    const result = mustInsert(note, start, end);
    expect(result.text).toBe(
      [
        "Before.",
        "",
        "> [!pair] Round",
        "> > [!round] Round",
        "> > The crowd falls silent.",
        "> > A horn sounds.",
        ">",
        "> > [!ruling] Ruling",
        "> > ",
        "",
        "After.",
      ].join("\n"),
    );
    expect(result.text.slice(result.selection.start, result.selection.end)).toBe("Round");
  });

  test("preserves untouched bytes around a mid-line selection", () => {
    const note = "Alpha. The moving target. Omega.";
    const start = note.indexOf("The moving target.");
    const end = start + "The moving target.".length;

    const edit = buildPairedRoundEdit(note, start, end);
    expect(edit.ok).toBe(true);
    if (!edit.ok) return;
    expect(edit.value.from).toBe(start);
    expect(edit.value.to).toBe(end);
    const next = note.slice(0, edit.value.from) + edit.value.insert + note.slice(edit.value.to);
    expect(next.startsWith("Alpha. \n\n> [!pair] Round\n")).toBe(true);
    expect(next.endsWith("\n\n Omega.")).toBe(true);
  });

  test("preserves CRLF line endings and a leading BOM", () => {
    const note = "\uFEFFIntro.\r\nOutro.\r\n";
    const offset = note.indexOf("Outro.");
    const result = mustInsert(note, offset);

    expect(result.text.startsWith("\uFEFFIntro.\r\n\r\n> [!pair] Round\r\n")).toBe(true);
    expect(result.text.endsWith("> > \r\n\r\nOutro.\r\n")).toBe(true);
    expect(result.text.replace(/\r\n/g, "")).not.toContain("\n");
  });

  test.each([
    ["properties", "---\ntitle: Con|test\n---\nBody\n", /properties/],
    ["a code block", "Intro\n```\ncode| line\n```\n", /code/],
    ["an unclosed code block", "Intro\n```\ncode|", /code/],
    ["code in a line", "Run `echo| hi` now.\n", /code/],
    ["a comment", "Before %%secret| note%% after.\n", /comment/],
    ["a selection that cuts a comment", "[Before %%secret] note%% after.\n", /comment/],
    ["a selection with a code block", "[Intro\n```\ncode\n```\nMore]\n", /code block/],
    ["a selection that cuts a linked phrase", "Hit %%ttrpg[%%the [big gong%%ttrpg] :: sfx:1%%] now\n", /cue/],
    ["a selection inside a quote", "> foo [bar] baz\n", /whole quote/],
    ["a selection that ends inside a quote", "[Text\n\n> foo\n> bar]\n> baz\n", /whole quote/],
  ])("refuses %s", (_, marked, reason) => {
    const { note, start, end } = marks(marked);
    expect(insertPairedRound(note, start, end)).toEqual({ ok: false, error: expect.stringMatching(reason) });
  });

  test.each([
    ["Use `x`|\nNext\n", "Use `x`\n\n", "\n\nNext\n"],
    ["```\ncode\n```|\nNext\n", "```\ncode\n```\n\n", "\n\nNext\n"],
  ])("goes below a line that ends with code: %j", (marked, before, after) => {
    const { note, start } = marks(marked);
    expect(mustInsert(note, start).text).toBe(before + formatPairedRoundBlock("").text + after);
  });

  test.each([
    "The crowd falls silent. %%ttrpg Drums :: playlist:12%%",
    "%%ttrpg Drums :: playlist:12%%",
    "Roll `1d20` now, %%a secret%% then",
    "Hit %%ttrpg[%%the big\ngong%%ttrpg] :: sfx:1%% now",
    "| A | B |\n| --- | --- |\n| 1 | %%ttrpg-side Bell :: sfx:2%% |",
    "> [!note] Whole callout\n> with text",
  ])("takes in a selection with its cues, code and tables: %j", body => {
    const note = `Before.\n\n${body}\n\nAfter.`;
    const start = note.indexOf(body);
    const { text } = mustInsert(note, start, start + body.length);
    expect(text).toBe(`Before.\n\n${formatPairedRoundBlock(body).text}\n\nAfter.`);
    const effects = (source: string) => scanActions(source).actions.filter(isFoundAction).map(({ form, action }) => [form, action.effects]);
    expect(effects(text)).toEqual(effects(note));
    expect(scanActions(text).problems).toEqual([]);
  });

  test.each([
    ["the pair's title", "> [!pair] Round| 1\n> > [!round] Target\n> > Text.\n>\n> > [!ruling] Ruling\n> > DC 14."],
    ["the round's text", "> [!pair] Round 1\n> > [!round] Target\n> > Te|xt.\n>\n> > [!ruling] Ruling\n> > DC 14."],
    ["the start of an inner line", "> [!pair] Round 1\n|> > [!round] Target\n> > Text."],
    ["a callout", "> [!note] No|te\n> Text."],
    ["a line that carries on a quote", "> A quote\nthat go|es on\nfor long"],
  ])("goes below the whole quote from %s", (_, marked) => {
    const { note, start } = marks(marked);
    expect(mustInsert(note, start).text).toBe(`${note}\n\n${formatPairedRoundBlock("").text}`);
    expect(mustInsert(`${note}\n# Next`, start).text).toBe(`${note}\n\n${formatPairedRoundBlock("").text}\n\n# Next`);
    expect(mustInsert(`${note}\n\n> Another`, start).text).toBe(`${note}\n\n${formatPairedRoundBlock("").text}\n\n> Another`);
  });
});
