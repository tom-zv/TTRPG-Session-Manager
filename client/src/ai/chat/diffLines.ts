import { presentableDiff } from "@codemirror/merge";
import { diffRuns, linesOf, wholeLines } from "shared/domain/ai/lineDiff.js";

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

/**
 * A unified diff three lines around, a mark between places, words marked where one line became one line.
 * The lines come from what the server counts with, so the numbers beside a note are those of its diff.
 */
export function diffLines(before: string | null, after: string | null): DiffLine[] {
  if (!before) return wholeLines(after ?? "").map(text => ({ type: "added", text }));
  if (!after) return wholeLines(before).map(text => ({ type: "removed", text }));
  const left = linesOf(before);
  const right = linesOf(after);
  const places = diffRuns(left, right);

  const lines: DiffLine[] = [];
  const same = (from: number, to: number) => { for (const text of right.slice(from, to)) lines.push({ type: "same", text }); };
  /** The next line of the right text that is not shown yet. */
  let next = 0;
  places.forEach(({ a, b }, index) => {
    const from = Math.max(next, b.start - CONTEXT);
    if (index > 0 && from > next) lines.push({ type: "gap", text: `Line ${from + 1}` });
    same(from, b.start);
    const isOneLine = a.end - a.start === 1 && b.end - b.start === 1;
    const words = isOneLine ? presentableDiff(left[a.start]!, right[b.start]!) : null;
    for (const text of left.slice(a.start, a.end)) {
      lines.push({ type: "removed", text, words: words ? wordsOf(text, words.map(change => ({ from: change.fromA, to: change.toA }))) : undefined });
    }
    for (const text of right.slice(b.start, b.end)) {
      lines.push({ type: "added", text, words: words ? wordsOf(text, words.map(change => ({ from: change.fromB, to: change.toB }))) : undefined });
    }
    next = Math.min(b.end + CONTEXT, places[index + 1]?.b.start ?? right.length);
    same(b.end, next);
  });
  return lines;
}
