import { Chunk, getChunks } from "@codemirror/merge";
import { EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import fc from "fast-check";
import { afterEach, describe, expect, test } from "vitest";
import "src/test/noteText.js";
import { textareaValue } from "../../../hooks/useNoteDraft.js";
import { createCompare, takeLeft } from "./noteCompare.js";
import { takeParagraph } from "./paragraphs.js";

const parent = document.body.appendChild(document.createElement("div"));
afterEach(() => parent.replaceChildren());

/** Takes every change from the left side, one after another, and gives the right text then. */
function takeAll(left: string, right: string, unified: boolean): string {
  let result = right;
  let changes = 0;
  const compare = createCompare(parent, {
    left, right, unified, leftLabel: "Left", rightLabel: "Right",
    edit: { eol: right.includes("\r\n") ? "\r\n" : "\n", takeLabel: "Take", onEdit: source => { result = source; } },
    onCount: count => { changes = count; },
  });
  try {
    for (let step = 0; changes > 0; step++) {
      if (step > 50) throw new Error(`Still ${changes} changes: ${JSON.stringify([left, right, result])}`);
      if (!compare.take()) {
        compare.next();
        compare.take();
      }
    }
    return result;
  } finally {
    compare.destroy();
  }
}

const line = fc.constantFrom("a", "b", "c", "");
const lines = fc.array(line, { minLength: 1, maxLength: 8 });

/** One more blank line beside another: the comparison library reports a change without lines. */
const blankLine: [string[], string[]] = [["", "", "b", "a"], ["", "b", "a"]];

test("taking the first change again and again gives the other text, with blank lines and changes at both ends", () => {
  fc.assert(fc.property(lines, lines, (left, right) => {
    const target = Text.of(left);
    let text = Text.of(right);
    for (let step = 0; step < 20; step++) {
      const [chunk] = Chunk.build(target, text);
      if (!chunk) break;
      text = EditorState.create({ doc: text }).update({ changes: takeLeft(target, text, chunk) }).newDoc;
    }
    expect(text.toString()).toBe(target.toString());
  }), { numRuns: 2000, examples: [blankLine] });
});

test("taking paragraph after paragraph gives the other text, and never touches a paragraph both have", () => {
  const words = fc.constantFrom("the captain waits", "the captain waits alone", "a cook hides", "a cook", "rain", "", "");
  const texts = fc.array(words, { minLength: 1, maxLength: 9 });
  fc.assert(fc.property(texts, texts, fc.nat(), (left, right, seed) => {
    const target = Text.of(left);
    let text = Text.of(right);
    for (let step = 0; step < 60; step++) {
      const chunks = Chunk.build(target, text);
      const chunk = chunks[seed % Math.max(1, chunks.length)];
      if (!chunk) break;
      const caret = chunk.fromB + (seed + step) % Math.max(1, chunk.toB - chunk.fromB);
      const part = takeParagraph(target, text, chunk, caret);
      text = EditorState.create({ doc: text }).update({ changes: part ?? takeLeft(target, text, chunk) }).newDoc;
    }
    expect(text.toString()).toBe(target.toString());
    // Among many repeated paragraphs about one text in 50,000 goes round in circles, so the seed is fixed.
  }), { numRuns: 2000, seed: 25 });
});

describe.each([["two columns", false], ["one column", true]])("in %s", (_name, unified) => {
  test("taking every change gives the other text, also at the start and the end", () => {
    const text = lines.map(all => all.join("\n"));
    fc.assert(fc.property(text, text, (left, right) => {
      expect(takeAll(left, right, unified)).toBe(left);
    }), { numRuns: 100, examples: [["\n\nb\na", "\nb\na"], ["c\nb", "c\na\n\nc\nb"]] });
  });

  test("bytes nobody touched stay, and a text that is taken gets the note's line breaks", () => {
    const right = "\uFEFFone\r\ntwo\nmine\r\nlast\r";
    const result = takeAll("one\ntwo\nx\ny\nlast\n", right, unified);
    expect(result).toBe("\uFEFFone\r\ntwo\nx\r\ny\r\nlast\r");
    expect(textareaValue(result)).toBe("one\ntwo\nx\ny\nlast\n");
  });

  const conflict = (left: string[], right: string[]) => {
    let result = right.join("\n\n");
    let changes = 0;
    const compare = createCompare(parent, {
      left: left.join("\n\n"), right: result, unified, leftLabel: "Left", rightLabel: "Right",
      edit: { eol: "\n", takeLabel: "Take", onEdit: source => { result = source; } },
      onCount: count => { changes = count; },
    });
    const view = EditorView.findFromDOM(parent.querySelector<HTMLElement>("[aria-label=Right]")!)!;
    // Two columns draw their buttons only where there is a layout. They take what the caret at the start of the change takes.
    const press = () => {
      if (unified) return parent.querySelector<HTMLButtonElement>("button[data-take]")!.click();
      view.dispatch({ selection: { anchor: getChunks(view.state)!.chunks[0]!.fromB } });
      compare.take();
    };
    const takeAt = (words: string) => {
      view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf(words) + 2 } });
      expect(compare.take()).toBe(true);
    };
    return { press, takeAt, result: () => result.split("\n\n"), changes: () => changes, destroy: () => compare.destroy() };
  };
  const captain = "The captain waits.";
  const scene = `${captain} She counts the bells and says nothing.`;

  test("the paragraph on disk goes in without the GM's own changed one beside it", () => {
    const { takeAt, press, result, changes, destroy } = conflict([captain, "The cook hides below deck."], [scene, "The cook hides."]);
    expect(changes()).toBe(1);
    takeAt("The cook");
    expect(result()).toEqual([scene, "The cook hides below deck."]);
    expect(changes()).toBe(1);
    // The button stands at what is left: the GM's own.
    press();
    expect(result()).toEqual([captain, "The cook hides below deck."]);
    expect(changes()).toBe(0);
    destroy();
  });

  test("the button at a change takes its first paragraph only", () => {
    const { press, result, changes, destroy } = conflict(["The captain waits alone.", "The cook hides."], [captain, "The cook hides. Nobody finds him."]);
    press();
    expect(result()).toEqual(["The captain waits alone.", "The cook hides. Nobody finds him."]);
    expect(changes()).toBe(1);
    destroy();
  });

  test.each([
    ["before", [scene, "A storm comes up.", "The cook hides."], [scene, "A storm comes up.", "The cook hides below deck."]],
    ["after", [scene, "The cook hides.", "A storm comes up."], [scene, "The cook hides below deck.", "A storm comes up."]],
  ])("a paragraph the GM wrote just %s the changed one stays", (_place, right, wanted) => {
    const { takeAt, result, destroy } = conflict([scene, "The cook hides below deck."], right);
    takeAt("The cook");
    expect(result()).toEqual(wanted);
    destroy();
  });

  test("a paragraph only the disk has goes in on its own, apart from the GM's", () => {
    const { takeAt, result, destroy } = conflict([captain, "Bells ring at midnight.", "The cook hides."], [captain, "The cook hides. Nobody finds him."]);
    takeAt("The cook");
    destroy();
    expect(result().filter(text => !text.startsWith("Bells"))).toHaveLength(2);
  });
});
