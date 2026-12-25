/**
 * Keeps a note's original text in step with the document that shows it. The document has no BOM and
 * every line break as "\n" (`textareaValue`); the source keeps both. Each transaction's own changes
 * are spliced into the source, so bytes nobody touched stay as they were.
 */
import { invertedEffects, isolateHistory } from "@codemirror/commands";
import {
  Annotation, EditorState, MapMode, StateEffect, StateField,
  type ChangeDesc, type ChangeSet, type ChangeSpec, type Extension, type TransactionSpec,
} from "@codemirror/state";
import type { AddedLine } from "shared/domain/notes/sessionLog.js";
import { bomLength, sourceLocator, textareaValue, type LineEnding } from "../../../hooks/useNoteDraft.js";

interface NoteSource {
  text: string;
  /** What an added line break is written as. */
  eol: LineEnding;
}

/** The kind of a line break that a change removed, at its document position once it is back. */
interface RemovedBreak { at: number; kind: string }

const setLineEnding = StateEffect.define<LineEnding>();
/** The source after a change that was made to the source itself, byte for byte. */
const exactSource = StateEffect.define<string>();
/** Whether the source had a BOM before a change that is undone. */
const restoredBom = StateEffect.define<boolean>();
const restoredBreaks = StateEffect.define<readonly RemovedBreak[]>({
  map: (breaks, changes: ChangeDesc) => breaks.flatMap(({ at, kind }) => {
    const moved = changes.mapPos(at, 1, MapMode.TrackAfter);
    return moved === null ? [] : [{ at: moved, kind }];
  }),
});

/** Marks a change that came from outside the editor: a reload, a discard or an adopted refetch. */
export const fromOutside = Annotation.define<boolean>();

function spliceSource(text: string, changes: ChangeSet, eol: LineEnding, breaks: ReadonlyMap<number, string>): string {
  const locate = sourceLocator(text);
  let result = "";
  let copied = 0;
  const append = (piece: string) => {
    // A lone "\r" now followed by "\n" would read as one break instead of two.
    result += result.endsWith("\r") && piece.startsWith("\n") ? "\r" + piece : piece;
  };
  changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    append(text.slice(copied, locate(fromA)));
    copied = locate(toA);
    let at = fromB;
    let first = true;
    for (const line of inserted.iterLines()) {
      if (!first) append(breaks.get(at++) ?? eol);
      first = false;
      append(line);
      at += line.length;
    }
  }, true);
  append(text.slice(copied));
  return result;
}

const sourceField = StateField.define<NoteSource>({
  create: state => ({ text: state.doc.toString(), eol: "\n" }),
  update(value, transaction) {
    let { text, eol } = value;
    let exact: string | undefined;
    let hasBom = bomLength(text) > 0;
    const breaks = new Map<number, string>();
    for (const effect of transaction.effects) {
      if (effect.is(setLineEnding)) eol = effect.value;
      else if (effect.is(exactSource)) exact = effect.value;
      else if (effect.is(restoredBom)) hasBom = effect.value;
      else if (effect.is(restoredBreaks)) for (const { at, kind } of effect.value) breaks.set(at, kind);
    }
    if (exact !== undefined) text = exact;
    else if (transaction.docChanged) {
      const shown = spliceSource(text, transaction.changes, eol, breaks).slice(bomLength(text));
      // One that the document shows at its start needs the file's own before it.
      text = (hasBom || shown.startsWith("\uFEFF") ? "\uFEFF" : "") + shown;
    }
    return text === value.text && eol === value.eol ? value : { text, eol };
  },
});

/** The document does not show the BOM, so undoing a change of the source that put one in or took it away has to be told. */
const keepBom = invertedEffects.of(transaction => {
  if (!transaction.docChanged) return [];
  const before = bomLength(sourceOf(transaction.startState));
  return before === bomLength(sourceOf(transaction.state)) ? [] : [restoredBom.of(before > 0)];
});

/** Undo puts a removed line break back as it was, not as the note's first kind. */
const keepRemovedBreaks = invertedEffects.of(transaction => {
  const { text } = transaction.startState.field(sourceField);
  if (!transaction.docChanged || !text.includes("\r")) return [];
  const locate = sourceLocator(text);
  const removed: RemovedBreak[] = [];
  transaction.changes.iterChangedRanges((fromA, toA) => {
    const start = locate(fromA);
    let shorter = 0;
    for (const match of text.slice(start, locate(toA)).matchAll(/\r\n|\r|\n/g)) {
      removed.push({ at: fromA + match.index - shorter, kind: match[0] });
      shorter += match[0].length - 1;
    }
  });
  return removed.length ? [restoredBreaks.of(removed)] : [];
});

/** A byte order mark that lands at the start would read as the file's own, which is never shown. */
const dropStrayBom = EditorState.transactionFilter.of(transaction => {
  if (!transaction.docChanged || transaction.newDoc.sliceString(0, 1) !== "\uFEFF") return transaction;
  if (sourceOf(transaction.startState).startsWith("\uFEFF") || transaction.effects.some(effect => effect.is(exactSource))) return transaction;
  const [marks] = /^\uFEFF+/.exec(transaction.newDoc.toString())!;
  return [transaction, { changes: { from: 0, to: marks.length }, sequential: true }];
});

export const noteSource = (text: string, eol: LineEnding): Extension => [
  dropStrayBom,
  sourceField.init(() => ({ text, eol })),
  keepBom,
  keepRemovedBreaks,
];

export const sourceOf = (state: EditorState) => state.field(sourceField).text;
export const lineEndingOf = (state: EditorState) => state.field(sourceField).eol;
export const withLineEnding = (eol: LineEnding): TransactionSpec => ({ effects: setLineEnding.of(eol) });

const shownBreaks = (part: string) => part.replace(/\r\n?/g, "\n");

/** Whether a cut at `at` would split a surrogate pair or a "\r\n". */
const splitsPair = (text: string, at: number) => {
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  return (before === 13 && after === 10) || (before >= 0xd800 && before < 0xdc00 && after >= 0xdc00 && after < 0xe000);
};

/** How much of the start and the end two texts share. */
function commonEnds(a: string, b: string): { head: number; tail: number } {
  const shorter = Math.min(a.length, b.length);
  let head = 0;
  while (head < shorter && a.charCodeAt(head) === b.charCodeAt(head)) head++;
  while (head > 0 && (splitsPair(a, head) || splitsPair(b, head))) head--;
  let tail = 0;
  while (tail < shorter - head && a.charCodeAt(a.length - 1 - tail) === b.charCodeAt(b.length - 1 - tail)) tail++;
  while (tail > 0 && (splitsPair(a, a.length - tail) || splitsPair(b, b.length - tail))) tail--;
  return { head, tail };
}

/**
 * An edit that was worked out on the source, such as an inserted action: the source becomes exactly
 * `next` and the document takes the same change. One undo step of its own. The BOM is left out of the
 * comparison, because the document never has it: only the source tells whether there is one.
 */
export function editSource(state: EditorState, next: string): TransactionSpec {
  const text = sourceOf(state);
  const source = text.slice(bomLength(text));
  const wanted = next.slice(bomLength(next));
  const { head, tail } = commonEnds(source, wanted);
  return {
    changes: {
      from: shownBreaks(source.slice(0, head)).length,
      to: state.doc.length - shownBreaks(source.slice(source.length - tail)).length,
      insert: shownBreaks(wanted.slice(head, wanted.length - tail)),
    },
    effects: exactSource.of(next),
    annotations: isolateHistory.of("full"),
  };
}

/** `added` put into the source at `at`, giving `source`: one undo step that leaves the caret and the selection with their text. */
export const insertInSource = (state: EditorState, { source, at, added }: AddedLine): TransactionSpec => ({
  changes: { from: textareaValue(sourceOf(state).slice(0, at)).length, insert: state.toText(shownBreaks(added)) },
  effects: exactSource.of(source),
  annotations: isolateHistory.of("full"),
  userEvent: "input.tool",
});

/** The changes that turn `before` into `after`, leaving the lines at the `keep` offsets alone if both have them. */
function changesKeeping(before: string, after: string, keep: readonly number[], base = 0): ChangeSpec[] {
  const { head, tail } = commonEnds(before, after);
  if (head + tail === before.length && before.length === after.length) return [];
  const from = head;
  const to = before.length - tail;
  const replaced = `\n${before.slice(from, to)}\n`;
  const inserted = `\n${after.slice(head, after.length - tail)}\n`;
  for (const at of keep) {
    if (at < from || at > to) continue;
    const start = before.lastIndexOf("\n", at - 1) + 1;
    const lineEnd = before.indexOf("\n", at);
    const end = lineEnd < 0 ? before.length : lineEnd;
    if (start < from || end > to || !before.slice(start, end).trim()) continue;
    const line = `\n${before.slice(start, end)}\n`;
    const found = inserted.indexOf(line);
    if (found < 0 || inserted.indexOf(line, found + 1) >= 0 || replaced.indexOf(line) !== replaced.lastIndexOf(line)) continue;
    const there = head + found;
    const length = end - start;
    return [
      ...changesKeeping(before.slice(0, start), after.slice(0, there), keep, base),
      ...changesKeeping(before.slice(end), after.slice(there + length), keep.map(offset => offset - end), base + end),
    ];
  }
  return [{ from: base + from, to: base + to, insert: after.slice(head, after.length - tail) }];
}

/** Shows `next`, a text from outside, keeping the lines around `keep` (caret, top of the view) in place. */
export function adoptSource(state: EditorState, next: string, keep: readonly number[]): TransactionSpec {
  return {
    changes: changesKeeping(state.doc.toString(), textareaValue(next), keep),
    effects: exactSource.of(next),
    annotations: fromOutside.of(true),
  };
}
