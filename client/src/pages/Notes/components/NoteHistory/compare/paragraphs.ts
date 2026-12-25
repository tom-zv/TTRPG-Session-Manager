import type { ChangeSpec, Text } from "@codemirror/state";

/** Lines `from` up to but not including `to`, counted from 1. */
interface Lines { from: number; to: number }

/** A paragraph with the blank lines after it. Blank lines at the start stand behind an empty one. */
interface Block extends Lines {
  text: string;
  /** The first line after the paragraph itself. */
  end: number;
}

/** A paragraph to take: these lines of the right text become `insert`. */
interface Part extends Lines { insert: string[] }

/** Above this many pairs of lines to look at, a change is taken as a whole. */
const MAX_PAIRS = 250_000;
/** Two paragraphs that share this much of their words are one that was edited. */
const ALIKE = 0.4;

const isBlank = (line: string) => line.trim() === "";

function linesOf(text: Text, from: number, to: number): Lines {
  if (from > text.length) return { from: text.lines + 1, to: text.lines + 1 };
  const first = text.lineAt(from).number;
  return { from: first, to: to > from ? text.lineAt(Math.min(to - 1, text.length)).number + 1 : first };
}

const textOf = (text: Text, from: number, to: number): string[] =>
  Array.from({ length: to - from }, (_, index) => text.line(from + index).text);

function blocksOf(text: Text, { from, to }: Lines): Block[] {
  const blocks: Block[] = [];
  let line = from;
  while (line < to) {
    const start = line;
    while (line < to && !isBlank(text.line(line).text)) line++;
    const end = line;
    while (line < to && isBlank(text.line(line).text)) line++;
    blocks.push({ from: start, end, to: line, text: textOf(text, start, end).join("\n") });
  }
  return blocks;
}

/** From 0 to 1: how many of their words two paragraphs share. */
function likeness(a: string, b: string): number {
  if (a === b) return 2;
  const left = a.split(/\s+/).filter(Boolean);
  const rest = new Map<string, number>();
  for (const word of left) rest.set(word, (rest.get(word) ?? 0) + 1);
  const right = b.split(/\s+/).filter(Boolean);
  let shared = 0;
  for (const word of right) {
    const count = rest.get(word) ?? 0;
    if (count > 0) {
      shared++;
      rest.set(word, count - 1);
    }
  }
  return 2 * shared / Math.max(1, left.length + right.length);
}

/** Which paragraph of `a` became which of `b`, in order. Null stands beside one that only one side has. */
function align(a: Block[], b: Block[]): [Block | null, Block | null][] {
  const scores = a.map(one => b.map(other => {
    const score = likeness(one.text, other.text);
    return score >= ALIKE ? score : 0;
  }));
  // best[i][j]: the most that a from i and b from j on can have in common.
  const best = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const score = scores[i]![j]!;
      best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, score > 0 ? score + best[i + 1]![j + 1]! : 0);
    }
  }
  const pairs: [Block | null, Block | null][] = [];
  let onlyA: Block[] = [];
  let onlyB: Block[] = [];
  const flush = () => {
    // As many on both sides were most likely rewritten one by one.
    if (onlyA.length === onlyB.length) onlyA.forEach((block, index) => pairs.push([block, onlyB[index]!]));
    else pairs.push(...onlyA.map(block => [block, null] as [Block, null]), ...onlyB.map(block => [null, block] as [null, Block]));
    onlyA = [];
    onlyB = [];
  };
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    const score = i < a.length && j < b.length ? scores[i]![j]! : 0;
    if (score > 0 && best[i]![j] === score + best[i + 1]![j + 1]!) {
      flush();
      pairs.push([a[i++]!, b[j++]!]);
    } else if (j >= b.length || (i < a.length && best[i]![j] === best[i + 1]![j])) onlyA.push(a[i++]!);
    else onlyB.push(b[j++]!);
  }
  flush();
  return pairs;
}

function partsOf(left: Text, a: Block[], b: Block[], end: number): Part[] {
  const pairs = align(a, b);
  const parts: Part[] = [];
  pairs.forEach(([mine, other], index) => {
    if (mine && other) {
      // The blank lines stay: without them the next paragraph would run into this one.
      if (mine.text !== other.text) parts.push({ from: other.from, to: other.end, insert: textOf(left, mine.from, mine.end) });
    } else if (other) {
      if (other.text !== "") parts.push({ from: other.from, to: other.to, insert: [] });
    } else if (mine && mine.text !== "") {
      const next = pairs.slice(index + 1).find(pair => pair[1])?.[1];
      const before = pairs.slice(0, index).findLast(pair => pair[1])?.[1];
      const insert = textOf(left, mine.from, mine.to);
      if (next && mine.to === mine.end) insert.push("");
      if (before && before.text !== "" && before.to === before.end) insert.unshift("");
      const at = next?.from ?? end;
      parts.push({ from: at, to: at, insert });
    }
  });
  return parts;
}

/** What is not alike in two texts, line by line. Blank lines hardly count. */
function distance(a: string[], b: string[]): number {
  const weigh = (line: string) => isBlank(line) ? 0.1 : 1;
  let above = [0];
  for (const line of b) above.push(above.at(-1)! + weigh(line));
  for (const one of a) {
    const row = [above[0]! + weigh(one)];
    b.forEach((other, j) => {
      const without = Math.min(above[j + 1]! + weigh(one), row[j]! + weigh(other));
      row.push(one === other ? Math.min(without, above[j]!) : without);
    });
    above = row;
  }
  return above.at(-1)!;
}

function replaceLines(text: Text, { from, to, insert }: Part): ChangeSpec {
  const added = insert.join("\n");
  if (from === to) {
    return from > text.lines ? { from: text.length, insert: `\n${added}` } : { from: text.line(from).from, insert: `${added}\n` };
  }
  if (insert.length > 0) return { from: text.line(from).from, to: text.line(to - 1).to, insert: added };
  if (to <= text.lines) return { from: text.line(from).from, to: text.line(to).from };
  return { from: from > 1 ? text.line(from - 1).to : 0, to: text.length };
}

/**
 * The edit of `right` that takes one paragraph of a change from `left`: the one at `caret`, else the
 * next, else the last. The comparison counts neighbouring paragraphs as one change, also when each
 * was changed by somebody else, and taking all of it would drop a paragraph nobody pointed at.
 * Null when the whole change is to be taken: it is about one paragraph or none, or cannot be told apart.
 */
export function takeParagraph(
  left: Text,
  right: Text,
  { fromA, toA, fromB, toB }: { fromA: number; toA: number; fromB: number; toB: number },
  caret: number,
): ChangeSpec | null {
  const source = linesOf(left, fromA, toA);
  const lines = linesOf(right, fromB, toB);
  if ((source.to - source.from) * (lines.to - lines.from) > MAX_PAIRS) return null;
  const parts = partsOf(left, blocksOf(left, source), blocksOf(right, lines), lines.to);
  // Then nothing else is in the change but blank lines, which belong to it.
  if (parts.length < 2) return null;
  const at = right.lineAt(Math.min(caret, right.length)).number;
  const part = parts.find(({ from, to }) => from <= at && at < to) ?? parts.find(({ from }) => from >= at) ?? parts.at(-1)!;
  // Among repeated paragraphs one step could undo another. Each has to come closer to the left text,
  // as a whole while the notes are short enough to look at that.
  const all = left.lines * right.lines <= MAX_PAIRS;
  const wanted = all ? { from: 1, to: left.lines + 1 } : source;
  const old = all ? { from: 1, to: right.lines + 1 } : lines;
  const goal = textOf(left, wanted.from, wanted.to);
  const before = textOf(right, old.from, old.to);
  const after = [...before.slice(0, part.from - old.from), ...part.insert, ...before.slice(part.to - old.from)];
  return distance(goal, after) < distance(goal, before) - 1e-6 ? replaceLines(right, part) : null;
}
