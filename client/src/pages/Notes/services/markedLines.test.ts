import { describe, expect, test } from "vitest";
import { selectedSourceLines } from "./markedLines.js";

describe("the lines of a selection in the reading view", () => {
  const body = () => {
    document.body.innerHTML = `<div><p data-source-line="1" data-source-end-line="2">One two</p>
      <ul data-source-line="4" data-source-end-line="6"><li data-source-line="4" data-source-end-line="4">Four</li><li data-source-line="5" data-source-end-line="6">Five</li></ul>
      <p data-source-line="8" data-source-end-line="8">Eight</p></div>`;
    return document.body.firstElementChild!;
  };
  const text = (selector: string) => document.querySelector(selector)!.firstChild!;
  const range = (from: Node, start: number, to: Node, end: number) => {
    const made = document.createRange();
    made.setStart(from, start);
    made.setEnd(to, end);
    return made;
  };

  test("are those of the blocks with something selected, the innermost of nested ones", () => {
    const container = body();
    expect(selectedSourceLines(container, range(text("li"), 0, text("li"), 4))).toEqual({ from: 4, to: 4 });
    expect(selectedSourceLines(container, range(text("p"), 4, text("li + li"), 2))).toEqual({ from: 1, to: 6 });
  });

  test("do not reach into a block where the selection only ends, as after a triple click", () => {
    const container = body();
    expect(selectedSourceLines(container, range(text("p"), 0, container.querySelector("ul")!, 0))).toEqual({ from: 1, to: 2 });
    expect(selectedSourceLines(container, range(container, 0, container, 0))).toBeNull();
  });
});
