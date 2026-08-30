import { describe, expect, test } from "vitest";
import { formatReferenceTag, parseInlineTags, parseRichTextBlocks, stripInlineTags, type ReferenceToken } from "./richText.js";

const tableOf = (text: string) => {
  const block = parseRichTextBlocks(text).find(b => b.type === "table");
  if (block?.type !== "table") throw new Error("no table");
  return block;
};

describe("rich text table rows", () => {
  test("pipes inside a {@ tag stay in their cell", () => {
    expect(tableOf("| d4 | Effect |\n| 2 | You cast {@spell Light|XPHB} |").rows).toEqual([["2", "You cast {@spell Light|XPHB}"]]);
  });

  test("a bare unclosed { is text and does not merge the cells after it", () => {
    const table = tableOf("| d4 | Effect | Duration |\n| 1 | The blade glows {s | 1 hour |");
    expect(table.rows).toEqual([["1", "The blade glows {s", "1 hour"]]);
  });

  test("a bare { before a real tag does not break the tag's cell", () => {
    expect(tableOf("| a | b | c |\n| {s | x {@item Rope|XPHB} | y |").rows).toEqual([["{s", "x {@item Rope|XPHB}", "y"]]);
  });

  test("an incomplete {@ run does not merge the cells after it", () => {
    expect(tableOf("| a | b | c |\n| 1 | {@s fire | 3 |").rows).toEqual([["1", "{@s fire", "3"]]);
  });

  test("an incomplete {@ run does not break a later complete tag's cell", () => {
    expect(tableOf("| a | b | c |\n| {@i rope | x {@spell Light|XPHB} | end |").rows)
      .toEqual([["{@i rope", "x {@spell Light|XPHB}", "end"]]);
  });
});

describe("reference tags", () => {
  test.each<[string, ReferenceToken]>([
    ["{@spell Light|XPHB|a glow}", { type: "spell", name: "Light", source: "XPHB", display: "a glow" }],
    ["{@item Rope}", { type: "item", name: "Rope" }],
    ["{@creature Goblin|MM}", { type: "creature", name: "Goblin", source: "MM" }],
    ["{@creature Goblin||the raiders}", { type: "creature", name: "Goblin", display: "the raiders" }],
    ["{@condition prone||knocked down}", { type: "condition", name: "prone", display: "knocked down" }],
    ["{@condition blinded}", { type: "condition", name: "blinded" }],
    ["{@option Runeguard|HB|class}", { type: "option", name: "Runeguard", source: "HB", kind: "class" }],
    ["{@option Alert||feat|a watchful eye}", { type: "option", name: "Alert", kind: "feat", display: "a watchful eye" }],
    ["{@option Alert}", { type: "option", name: "Alert" }],
  ])("%s parses and is written back the same", (tag, token) => {
    expect(parseInlineTags(`See ${tag}.`)).toEqual([{ type: "text", text: "See " }, token, { type: "text", text: "." }]);
    expect(formatReferenceTag(token)).toBe(tag);
  });

  test.each([
    ["an unclosed tag", "Takes {@option Alert|XPHB", "Takes {@option Alert|XPHB"],
    ["a tag without a name", "a {@creature } b {@option |HB|class} c", "a  b class c"],
    ["an unknown tag", "{@deity Torm|Forgotten Realms|the Loyal Fury}", "the Loyal Fury"],
    ["an option tag with an unknown kind", "{@option Alert|XPHB|a feat}", "a feat"],
  ])("%s stays plain text", (_case, text, shown) => {
    expect(parseInlineTags(text)).toEqual([{ type: "text", text: shown }]);
  });

  test("creature and condition tags saved before they were links read as they did", () => {
    expect(stripInlineTags("{@creature goblin|MM|goblins} and {@condition Prone|XPHB} or {@condition prone}")).toBe("goblins and Prone or prone");
  });
});
