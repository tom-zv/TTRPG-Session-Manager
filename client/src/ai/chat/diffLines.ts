import { Chunk, presentableDiff } from "@codemirror/merge";
import { Text } from "@codemirror/state";

export interface DiffWord { text: string; isChanged: boolean }
export type DiffLine =
  | { type: "gap"; text: string }
  | { type: "same" | "added" | "removed"; text: string; words?: DiffWord[] };

const CONTEXT = 3;

const wordsOf = (line: string, ranges: { from: number; to: number }[]): DiffWord[] => {
  const words: DiffWord[] = [];
  let at = 0;
  for (const { from, to } of ranges) {
    if (from > at) words.push({ text: line.slice(at, from), isChanged: false });
    if (to > from) words.push({ text: line.slice(from, to), isChanged: true });
    at = to;
  }
  if (at < line.length) words.push({ text: line.slice(at), isChanged: false });
  return words;
};

/** A unified diff three lines around, a mark between places, words marked where one line became one line. */
export function diffLines(before: string | null, after: string | null): DiffLine[] {
  if (!before) return (after ?? "").replace(/\n$/, "").split("\n").map(text => ({ type: "added", text }));
  if (!after) return before.replace(/\n$/, "").split("\n").map(text => ({ type: "removed", text }));
  const left = Text.of(before.split(/\r?\n/));
  const right = Text.of(after.split(/\r?\n/));
  const places = Chunk.build(left, right, { scanLimit: 500, timeout: 500 }).map(chunk => {
    const span = (text: Text, from: number, to: number) => {
      const start = from > text.length ? text.lines + 1 : text.lineAt(from).number;
      const end = to > from ? text.lineAt(Math.min(to - 1, text.length)).number + 1 : start;
      return { start, end };
    };
    return { a: span(left, chunk.fromA, chunk.toA), b: span(right, chunk.fromB, chunk.toB) };
  });

  const lines: DiffLine[] = [];
  /** The next line of the right text that is not shown yet. */
  let next = 1;
  places.forEach(({ a, b }, index) => {
    const from = Math.max(next, b.start - CONTEXT);
    if (index > 0 && from > next) lines.push({ type: "gap", text: `Line ${from}` });
    for (let line = from; line < b.start; line++) lines.push({ type: "same", text: right.line(line).text });
    const isOneLine = a.end - a.start === 1 && b.end - b.start === 1;
    const one = isOneLine ? presentableDiff(left.line(a.start).text, right.line(b.start).text) : [];
    for (let line = a.start; line < a.end; line++) {
      const { text } = left.line(line);
      lines.push({ type: "removed", text, words: isOneLine ? wordsOf(text, one.map(change => ({ from: change.fromA, to: change.toA }))) : undefined });
    }
    for (let line = b.start; line < b.end; line++) {
      const { text } = right.line(line);
      lines.push({ type: "added", text, words: isOneLine ? wordsOf(text, one.map(change => ({ from: change.fromB, to: change.toB }))) : undefined });
    }
    const until = Math.min(b.end + CONTEXT, (places[index + 1]?.b.start ?? right.lines + 1));
    for (let line = b.end; line < until; line++) lines.push({ type: "same", text: right.line(line).text });
    next = until;
  });
  return lines;
}
