import { history, redo, undo } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import fc from "fast-check";
import { expect, test } from "vitest";
import { textareaValue } from "../../../hooks/useNoteDraft.js";
import { adoptSource, editSource, noteSource, sourceOf } from "./noteSource.js";

const open = (text: string, eol: "\r\n" | "\n" = "\n") =>
  EditorState.create({ doc: textareaValue(text), extensions: [noteSource(text, eol), history({ newGroupDelay: 0 })] });

const apply = (state: EditorState, spec: TransactionSpec) => state.update(spec).state;
const run = (state: EditorState, command: typeof undo) => {
  let next = state;
  command({ state, dispatch: transaction => { next = transaction.state; } });
  return next;
};

const documents = {
  "a byte order mark": "\uFEFF# Inn\n\nText\n",
  "Windows breaks": "# Inn\r\n\r\nText\r\n",
  "old Mac breaks": "one\rtwo\r\rthree\r",
  "mixed breaks": "one\r\ntwo\nthree\rfour\n\r\nfive",
  "no final break": "one\r\ntwo",
  "an emoji before a cue": "🐉🏰 %%ttrpg Bell :: sfx:41%%\r\nend",
  "combining marks": "Re\u0301union n\u0303 👩‍👩‍👧\r\n",
  "tabs and trailing spaces": "\t- a  \r\n\t\t- b\t \n  \n",
};

test.each(Object.entries(documents))("With %s, the untouched text is the same and one added character changes only its place.", (_name, text) => {
  const state = open(text);
  expect(sourceOf(state)).toBe(text);
  for (let at = 0; at <= state.doc.length; at++) {
    // The place in the source, found without the code under test.
    let offset = Number(text.startsWith("\uFEFF"));
    while (textareaValue(text.slice(0, offset)).length < at || (text[offset] === "\n" && text[offset - 1] === "\r")) offset++;
    expect(sourceOf(apply(state, { changes: { from: at, insert: "x" } }))).toBe(text.slice(0, offset) + "x" + text.slice(offset));
  }
});

test("Added breaks take the note's line ending, and undo brings removed breaks back in their own.", () => {
  const text = "one\r\ntwo\nthree\rfour";
  let state = open(text, "\r\n");
  state = apply(state, { changes: { from: 3, to: 13, insert: "\nnew\n" } });
  expect(sourceOf(state)).toBe("one\r\nnew\r\nfour".replace("\r\nfour", "\r\n\rfour"));
  state = run(state, undo);
  expect(sourceOf(state)).toBe(text);
  expect(sourceOf(run(run(state, redo), undo))).toBe(text);
});

test.each([
  ["deleting what stood between them", "a\rX\nb", { from: 2, to: 3 }, "a\r\r\nb", "a\n\nb"],
  ["adding a break after a lone one", "a\rb", { from: 2, insert: "\n" }, "a\r\r\nb", "a\n\nb"],
  ["several places in one edit", "a\rX\nb\rY\nc", [{ from: 2, to: 3 }, { from: 6, to: 7 }], "a\r\r\nb\r\r\nc", "a\n\nb\n\nc"],
])("A lone old Mac break and a line feed stay two breaks after %s.", (_name, text, changes, source, shown) => {
  const before = open(text);
  const after = apply(before, { changes });
  expect(sourceOf(after)).toBe(source);
  expect(after.doc.toString()).toBe(shown);
  expect(textareaValue(sourceOf(after))).toBe(shown);
});

const word = fc.constantFrom("a", "b", " ", "**", "🐉", "e\u0301", "\t", "\uFEFF", "%%", "- ");
const ending = fc.constantFrom("\n", "\r\n", "\r");
const textOf = (...breaks: fc.Arbitrary<string>[]) => fc.array(fc.oneof(word, word, ...breaks), { maxLength: 30 }).map(parts => parts.join(""));
const step = fc.oneof(
  { weight: 5, arbitrary: fc.record({ kind: fc.constant("edit" as const), from: fc.nat(), length: fc.nat(6), text: textOf(ending) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constantFrom("undo" as const, "redo" as const) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("action" as const), from: fc.nat(), text: textOf(ending) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("replace" as const), text: textOf(ending) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("mark" as const) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("outside" as const), text: textOf(ending), from: fc.nat() }) },
);

test("After any run of edits, undos, inserted actions, replaced texts and outside changes the document is what the source shows.", () => {
  fc.assert(fc.property(textOf(ending), fc.constantFrom("\n" as const, "\r\n" as const), fc.array(step, { maxLength: 40 }), (text, eol, steps) => {
    let state = open(text, eol);
    for (const action of steps) {
      const before = sourceOf(state);
      const { length } = state.doc;
      // The exact text an inserted action or an outside change must leave.
      let wanted: string | null = null;
      if (action.kind === "edit") {
        const from = action.from % (length + 1);
        state = apply(state, { changes: { from, to: Math.min(length, from + action.length), insert: state.toText(action.text) } });
      } else if (action.kind === "action") {
        const bom = Number(before.startsWith("\uFEFF"));
        const at = bom + action.from % (before.length - bom + 1);
        wanted = before.slice(0, at) + "[" + action.text + "]" + before.slice(at);
        state = apply(state, editSource(state, wanted));
      } else if (action.kind === "replace" || action.kind === "mark") {
        wanted = action.kind === "replace" ? action.text : before.startsWith("\uFEFF") ? before.slice(1) : "\uFEFF" + before;
        state = apply(state, editSource(state, wanted));
      } else if (action.kind === "outside") {
        wanted = action.text;
        state = apply(state, adoptSource(state, wanted, [action.from % (length + 1)]));
      } else {
        state = run(state, action.kind === "undo" ? undo : redo);
      }
      expect(wanted ?? sourceOf(state)).toBe(sourceOf(state));
      expect(state.doc.toString()).toBe(textareaValue(sourceOf(state)));
      // The editor forgets its undo history with every text from outside.
      if (action.kind === "outside") state = open(action.text, eol);
    }
  }), { numRuns: 1500 });
});

test.each([
  ["a text with a byte order mark over one without", "First\nEdited", "\uFEFFFirst\nSecond"],
  ["a text without a byte order mark over one with it", "\uFEFFFirst\nEdited", "First\nSecond"],
  ["the same text with a byte order mark", "First\nSecond", "\uFEFFFirst\nSecond"],
  ["the same text without its byte order mark", "\uFEFFFirst\nSecond", "First\nSecond"],
  ["the old text with its byte order mark behind something new", "\uFEFFa", "x\uFEFFa"],
  ["Windows breaks and a byte order mark over neither", "First\nEdited\nend", "\uFEFFFirst\r\nSecond\r\nend"],
])("After putting in %s, undo, redo and the next edit change the bytes where the editor shows it.", (_name, text, next) => {
  const typeAtEnd = (state: EditorState) => apply(state, { changes: { from: state.doc.length, insert: "!" } });
  const before = open(text);
  const put = apply(before, editSource(before, next));
  expect(put.doc.toString()).toBe(textareaValue(next));
  expect(sourceOf(typeAtEnd(put))).toBe(next + "!");
  expect(sourceOf(apply(put, { changes: { from: 0, insert: "N" } }))).toBe((next.startsWith("\uFEFF") ? "\uFEFFN" : "N") + next.replace(/^\uFEFF/, ""));
  // A mark alone changes nothing the editor shows, so it is no step to undo.
  if (textareaValue(text) === textareaValue(next)) return;
  const undone = run(put, undo);
  expect(sourceOf(undone)).toBe(text);
  expect(sourceOf(typeAtEnd(undone))).toBe(text + "!");
  const redone = run(undone, redo);
  expect(redone.doc.toString()).toBe(textareaValue(next));
  expect(sourceOf(redone)).toBe(next);
  expect(sourceOf(typeAtEnd(redone))).toBe(next + "!");
});

test("A redo that leaves a second byte order mark at the start keeps the text and the bytes together, although the first one was taken away.", () => {
  let state = open("\uFEFFa\uFEFFb");
  state = run(apply(state, { changes: { from: 0, to: 1 } }), undo);
  state = run(apply(state, editSource(state, "a\uFEFFb")), redo);
  expect(state.doc.toString()).toBe(textareaValue(sourceOf(state)));
  state = apply(state, { changes: { from: state.doc.length, insert: "!" } });
  expect(sourceOf(state).endsWith("\uFEFFb!")).toBe(true);
});

test("Undoing every edit gives the first bytes back, in notes with Windows and Unix breaks mixed.", () => {
  const pair = fc.constantFrom("\n", "\r\n");
  fc.assert(fc.property(textOf(pair), fc.array(fc.record({ from: fc.nat(), length: fc.nat(6), text: textOf(pair) }), { maxLength: 20 }), (text, edits) => {
    let state = open(text);
    for (const { from, length, text: insert } of edits) {
      const at = from % (state.doc.length + 1);
      state = apply(state, { changes: { from: at, to: Math.min(state.doc.length, at + length), insert: state.toText(insert) } });
    }
    for (let count = 0; count < edits.length; count++) state = run(state, undo);
    expect(sourceOf(state)).toBe(text);
  }), { numRuns: 1000 });
});

test("A text from outside moves the caret with its line, although lines before and after it changed.", () => {
  let state = open("top\nmiddle\nkeep me\nbelow\nend");
  const caret = state.doc.toString().indexOf("me");
  state = apply(state, { selection: { anchor: caret } });
  const next = "new top\r\nadded\r\nkeep me\r\nchanged\r\nlast";
  state = apply(state, adoptSource(state, next, [caret]));
  expect(sourceOf(state)).toBe(next);
  expect(state.selection.main.head).toBe(state.doc.toString().indexOf("me"));
});
