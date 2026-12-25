import { describe, expect, test } from "vitest";
import { answerBlocks } from "./answerBlocks.js";

const TABLE = "| a | b |\n| - | - |\n| 1 | 2 |";
const CODE = "```js\nlet a;\n\nlet b;\n```";
const LIST = "1. one\n\n2. two\n\n   more of two";

describe("answerBlocks", () => {
  test("cuts at empty lines, and keeps code, tables and lists whole", () => {
    expect(answerBlocks(`# Title\n\nWords\nand more\n\n${CODE}\n\n${TABLE}\n\n${LIST}\n\nEnd`).map(block => block.trim()))
      .toEqual(["# Title", "Words\nand more", CODE, TABLE, LIST, "End"]);
  });

  test("is never taken in by a code block that shows another", () => {
    const nested = "````md\n```\n\ninner\n```\n\nstill code\n````";
    expect(answerBlocks(`${nested}\n\nAfter`).map(block => block.trim())).toEqual([nested, "After"]);
  });

  test("while an answer grows letter by letter, only the last block changes", () => {
    const whole = `# Title\n\nWords\n\n${CODE}\n\n${TABLE}\n\n$$\na\n\nb\n$$\n\n${LIST}\n\nEnd`;
    let before: string[] = [];
    for (let length = 1; length <= whole.length; length++) {
      const now = answerBlocks(whole.slice(0, length));
      const settled = before.slice(0, now.length > before.length ? before.length - 1 : -1).map(block => block.trimEnd());
      expect(now.slice(0, settled.length).map(block => block.trimEnd())).toEqual(settled);
      before = now;
    }
    expect(before).toHaveLength(7);
  });

  test("has nothing to draw for an empty answer", () => { expect(answerBlocks("\n\n")).toEqual([]); });
});
