/** A run of lines, from 0, `end` not in it. */
export interface LineRun { start: number; end: number }
/** Lines `a` of the old text became lines `b` of the new one. One of the two can be empty. */
export interface LineChange { a: LineRun; b: LineRun }

/** With more lines changed than this, everything between the first and the last is taken for one change. */
const MAX_STEPS = 1000;

export const linesOf = (text: string): string[] => text.split(/\r?\n/);

/** The fewest changed lines that make `right` of `left` (Myers), as runs. */
export function diffRuns(left: readonly string[], right: readonly string[]): LineChange[] {
  let head = 0;
  while (head < left.length && head < right.length && left[head] === right[head]) head += 1;
  let tail = 0;
  while (tail < left.length - head && tail < right.length - head && left[left.length - 1 - tail] === right[right.length - 1 - tail]) tail += 1;
  const width = left.length - head - tail;
  const height = right.length - head - tail;
  if (width === 0 && height === 0) return [];
  const all: LineChange = { a: { start: head, end: head + width }, b: { start: head, end: head + height } };
  if (width === 0 || height === 0) return [all];

  /** The furthest `x` on each diagonal, after every step. */
  const steps: Map<number, number>[] = [];
  let furthest = new Map([[1, 0]]);
  search: for (let step = 0; ; step += 1) {
    if (step > MAX_STEPS) return [all];
    steps.push(furthest);
    furthest = new Map(furthest);
    for (let k = -step; k <= step; k += 2) {
      const isDown = k === -step || (k !== step && furthest.get(k - 1)! < furthest.get(k + 1)!);
      let x = isDown ? furthest.get(k + 1)! : furthest.get(k - 1)! + 1;
      while (x < width && x - k < height && left[head + x] === right[head + x - k]) x += 1;
      furthest.set(k, x);
      if (x >= width && x - k >= height) break search;
    }
  }

  const changes: LineChange[] = [];
  let x = width;
  let y = height;
  for (let step = steps.length - 1; step > 0; step -= 1) {
    const before = steps[step]!;
    const k = x - y;
    const isDown = k === -step || (k !== step && before.get(k - 1)! < before.get(k + 1)!);
    const fromX = before.get(isDown ? k + 1 : k - 1)!;
    const fromY = fromX - (isDown ? k + 1 : k - 1);
    const a = { start: head + fromX, end: head + fromX + (isDown ? 0 : 1) };
    const b = { start: head + fromY, end: head + fromY + (isDown ? 1 : 0) };
    const next = changes.at(-1);
    if (next && next.a.start === a.end && next.b.start === b.end) {
      next.a.start = a.start;
      next.b.start = b.start;
    } else changes.push({ a, b });
    x = fromX;
    y = fromY;
  }
  return changes.reverse();
}

/** How many lines a text has when all of it is new or gone. The end of the last line starts no other. */
export const wholeLines = (text: string): string[] => (text === "" ? [] : linesOf(text.replace(/\r?\n$/, "")));

export function countChangedLines(before: string | null, after: string | null): { added: number; removed: number } {
  if (!before || !after) return { added: wholeLines(after ?? "").length, removed: wholeLines(before ?? "").length };
  const runs = diffRuns(linesOf(before), linesOf(after));
  const sum = (side: "a" | "b") => runs.reduce((total, run) => total + run[side].end - run[side].start, 0);
  return { added: sum("b"), removed: sum("a") };
}
