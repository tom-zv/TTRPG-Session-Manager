import fc from "fast-check";
import { expect, test } from "vitest";
import { countChangedLines, diffRuns } from "./lineDiff.js";

const apply = (left: string[], right: string[]) => {
  const made: string[] = [];
  let at = 0;
  for (const { a, b } of diffRuns(left, right)) {
    made.push(...left.slice(at, a.start), ...right.slice(b.start, b.end));
    at = a.end;
  }
  return [...made, ...left.slice(at)];
};

test("the changed lines turn the old text into the new one, and no line that stayed is counted", () => {
  const lines = fc.array(fc.constantFrom("a", "b", "c", "d"), { maxLength: 14 });
  fc.assert(fc.property(lines, lines, (left, right) => {
    expect(apply(left, right)).toEqual(right);
    // The longest text both have in common stays, whatever its place.
    const common = left.reduce((above, line) => right.reduce<number[]>((row, other, index) =>
      [...row, line === other ? above[index]! + 1 : Math.max(above[index + 1]!, row[index]!)], [0]), new Array<number>(right.length + 1).fill(0)).at(-1)!;
    const removed = diffRuns(left, right).reduce((sum, { a }) => sum + a.end - a.start, 0);
    expect(removed).toBe(left.length - common);
  }));
});

test("a text of thousands of other lines is one change, at once", () => {
  const many = (word: string) => Array.from({ length: 5000 }, (_, index) => `${word} ${index}`);
  expect(diffRuns(["same", ...many("old"), "end"], ["same", ...many("new"), "end"])).toEqual([{ a: { start: 1, end: 5001 }, b: { start: 1, end: 5001 } }]);
});

test("counts lines, not their ends", () => {
  expect(countChangedLines("# Cook\nOld\n", "# Cook\nNew\nMore\n")).toEqual({ added: 2, removed: 1 });
  expect(countChangedLines("a\r\nb\r\n", "a\nb\n")).toEqual({ added: 0, removed: 0 });
  expect(countChangedLines(null, "a\nb\n")).toEqual({ added: 2, removed: 0 });
  expect(countChangedLines("a\nb", null)).toEqual({ added: 0, removed: 2 });
  expect(countChangedLines(null, "")).toEqual({ added: 0, removed: 0 });
});
