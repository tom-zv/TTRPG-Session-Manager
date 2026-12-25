import { describe, expect, test } from "vitest";
import { deleteAction, wrapAsLink } from "./actionEdit.js";
import { scanActions, type FoundCompendiumReference } from "./actionScanner.js";
import { prepareObsidianMarkdown } from "./obsidian.js";
import { insertReference, moveReference, replaceReference, rewordReference } from "./referenceEdit.js";
import type { CompendiumReference, ParseResult } from "./types.js";

const captain: CompendiumReference = { kind: "creature", name: "Bandit Captain", source: "MM" };
const open = "%%ttrpg[%%";
const pair = (words: string, close = "creature:Bandit Captain|MM") => `${open}${words}%%ttrpg] :: ${close}%%`;

function value<T>(result: ParseResult<T>): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}
const reference = (text: string, index = 0) =>
  scanActions(text).actions.filter((found): found is FoundCompendiumReference => found.form === "reference")[index]!;
/** Refers `words` of the text, or puts them in where `|` stands. */
function refer(marked: string, words = "Bandit Captain", to = captain) {
  const [before, selected, after] = marked.includes("«") ? marked.split(/[«»]/) : [marked.split("‸")[0]!, "", marked.split("‸")[1]!];
  const start = before!.length;
  return insertReference(before! + selected! + after!, { start, end: start + selected!.length }, words, to);
}
const read = (text: string) => prepareObsidianMarkdown(text, {
  notePath: "a.md", notePaths: ["Vex.md"], assetPaths: [], assetUrl: path => path, noteUrl: path => path, chooseUrl: () => "",
}).markdown;

describe("Reading a reference", () => {
  test.each([
    ["creature:Bandit Captain|MM", captain],
    ["creature:Bandit Captain\\|MM", captain],
    [" item: Potion of Healing (Greater) | DMG ", { kind: "item", name: "Potion of Healing (Greater)", source: "DMG" }],
    ["spell:Bigby's Hand", { kind: "spell", name: "Bigby's Hand" }],
  ])("“%s” is the record's kind, name and source.", (close, expected) => {
    const text = `See ${pair("the captain", close)} now`;
    const { actions, problems } = scanActions(text);
    expect(problems).toEqual([]);
    expect(actions).toEqual([{
      form: "reference", reference: expected, range: { start: 4, end: text.length - 4 },
      open: { start: 4, end: 4 + open.length },
      wrapped: { start: 4 + open.length, end: 4 + open.length + "the captain".length },
      close: { start: 4 + open.length + "the captain".length, end: text.length - 4 },
    }]);
  });

  test.each([
    ["beside an effect", pair("x", "creature:Orc; sfx:41"), /alone/],
    ["before an effect it follows", pair("x", "sfx:41; creature:Orc"), /alone/],
    ["twice", pair("x", "creature:Orc; spell:Fly"), /one reference/i],
    ["with a label", `${open}x%%ttrpg] Boss :: creature:Orc%%`, /label/],
    ["without a name", pair("x", "creature:|MM"), /empty/],
    ["with two bars", pair("x", "creature:Orc|MM|2"), /source/],
    ["on its own line", "%%ttrpg Orc :: creature:Orc%%", /wrap words/],
    ["in a sentence", "An %%ttrpg Orc :: creature:Orc%% waits", /wrap words/],
    ["in the margin", "An orc %%ttrpg-side Orc :: creature:Orc%%", /wrap words/],
    ["on the shelf", "%%ttrpg-shelf Orc :: creature:Orc%%", /wrap words/],
    ["of no words", pair(" "), /empty/],
  ])("A reference %s is an invalid marker that says why.", (_where, text, reason) => {
    const { actions, problems } = scanActions(text);
    expect(actions).toEqual([]);
    expect(problems[0]!.reason).toMatch(reason);
  });

  test("Several references and a cue of one line are found in order, and the reader is told which is which.", () => {
    const text = `${pair("He")} casts ${pair("it", "spell:Fly")} %%ttrpg Bells :: sfx:41%%`;
    expect(scanActions(text).actions.map(({ form }) => form)).toEqual(["reference", "reference", "inline"]);
    expect(read(text)).toBe("[He](ttrpg-reference:0) casts [it](ttrpg-reference:1) [Bells](ttrpg-action:2)");
  });
});

describe("Writing a reference", () => {
  test("Selected words are wrapped, or the name goes in at the caret; every other byte stays, mark and line breaks too.", () => {
    expect(value(refer("\uFEFFOld\r\n\nAsk «the captain», then\r\nleave\n"))).toEqual({
      source: `\uFEFFOld\r\n\nAsk ${pair("the captain")}, then\r\nleave\n`,
      range: { start: 11, end: 11 + pair("the captain").length },
    });
    expect(value(refer("\uFEFFAsk ‸\r\n")).source).toBe(`\uFEFFAsk ${pair("Bandit Captain")}\r\n`);
  });

  test("In a table the bar is escaped, so the row keeps its cells, and it reads back the same.", () => {
    const { source } = value(refer("| Who | Where |\n| --- | --- |\n| «Vane» | Dock |\n"));
    expect(source).toBe(`| Who | Where |\n| --- | --- |\n| ${pair("Vane", "creature:Bandit Captain\\|MM")} | Dock |\n`);
    expect(reference(source).reference).toEqual(captain);
    expect(value(replaceReference(source, reference(source), { kind: "spell", name: "Fly", source: "PHB" })))
      .toBe(`| Who | Where |\n| --- | --- |\n| ${pair("Vane", "spell:Fly\\|PHB")} | Dock |\n`);
    expect(refer("| Who | Where |\n| --- | --- |\n| «Vane | Dock» |\n").ok).toBe(false);
  });

  test("It stands behind list, quote and round marks, and around a whole highlight.", () => {
    expect(value(refer("‸- a guard")).source).toBe(`- ${pair("Bandit Captain")}a guard`);
    expect(value(refer("> [!pair] Fight\n> > [!round] Round\n> > «The captain» acts")).source)
      .toBe(`> [!pair] Fight\n> > [!round] Round\n> > ${pair("The captain")} acts`);
    expect(value(refer("Beware ==«the captain»==!")).source).toBe(`Beware ${pair("==the captain==")}!`);
  });

  test.each([
    ["code", "```\na «b» c\n```"], ["inline code", "`a «b» c`"], ["properties", "---\na: «b»\n---\n"],
    ["the front of properties", "‸---\na: b\n---\n"], ["the end of an HTML comment", "<!-- a --‸> b"],
    ["an Obsidian comment", "%%a «b» c%%"], ["an HTML comment", "<!-- a «b» c -->"],
    ["another reference", `${open}a «b» c%%ttrpg] :: spell:Fly%%`], ["a cue's words", `${open}a «b» c%%ttrpg] :: sfx:41%%`],
    ["a part of a link", "[[Ve«x]] and» on"], ["two paragraphs", "a «b\n\nc» d"], ["no words", "a« »b"],
    ["a backslash before", "a \\«b»"], ["a list mark", "«- b»"], ["a percent sign", "a «50%» b"],
  ])("Refused, with a reason: %s.", (_where, marked) => {
    const result = refer(marked);
    expect(result.ok).toBe(false);
  });

  test.each(["A%%B", "A::B", "A; B", "A|B", "A\nB", "A\\", "All of 100%", " "])("The name “%s” is refused, not altered.", name => {
    expect(refer("See «him»", "x", { kind: "item", name })).toMatchObject({ ok: false, error: expect.stringMatching(/name/) });
    expect(refer("See «him»", "x", { kind: "item", name: "Rope", source: name }).ok).toBe(name === " ");
  });
});

describe("Changing a reference", () => {
  const text = `\uFEFFA ${pair("  the captain ")} and\r\n${pair("Fly", "spell:Fly")}\n`;

  test("Another record, other words and removing change only their own bytes.", () => {
    const found = reference(text);
    const orc: CompendiumReference = { kind: "creature", name: "Orc" };
    expect(value(replaceReference(text, found, orc))).toBe(text.replace("creature:Bandit Captain|MM", "creature:Orc"));
    expect(value(rewordReference(text, found, "Vane"))).toBe(text.replace("the captain", "Vane"));
    expect(value(rewordReference(text, found, "the captain"))).toBe(text);
    expect(value(deleteAction(text, found))).toBe(`\uFEFFA   the captain  and\r\n${pair("Fly", "spell:Fly")}\n`);
  });

  test("Words that would end the pair or make a link of their own are refused.", () => {
    for (const words of ["", "a%%b", "a\nb", "50%", "a <!-- b", "[[Vex]]", "`a"]) {
      // A lone backtick stays what it is as long as nothing after it closes it.
      expect([words, rewordReference(`${text} \`code\``, reference(text), words).ok]).toEqual([words, words === "`a"]);
    }
    expect(rewordReference(pair("a") + " `", reference(pair("a")), "`a").ok).toBe(false);
  });

  test("Words over two quoted lines are offered on one line, and stay as they are when nothing is changed.", () => {
    const quoted = `> ${pair("the\r\n> captain")} acts`;
    expect(value(rewordReference(quoted, reference(quoted), "the captain"))).toBe(quoted);
    expect(value(rewordReference(quoted, reference(quoted), "Vane"))).toBe(`> ${pair("Vane")} acts`);
  });

  test("It moves to another phrase, before or after it, and leaves its words; nowhere else.", () => {
    const line = `Then ${pair("he")} meets Orla.\r\n`;
    const at = (words: string) => ({ at: "phrase" as const, start: line.indexOf(words), end: line.indexOf(words) + words.length });
    expect(value(moveReference(line, reference(line), at("Orla")))).toBe(`Then he meets ${pair("Orla")}.\r\n`);
    expect(value(moveReference(line, reference(line), at("Then")))).toBe(`${pair("Then")} he meets Orla.\r\n`);
    expect(moveReference(line, reference(line), { at: "row", offset: 0 }).ok).toBe(false);
    expect(moveReference(line, reference(line), { at: "shelf" }).ok).toBe(false);
  });

  test("A pair that is no longer there, or now says something else, is not touched.", () => {
    const found = reference(text);
    for (const now of [`New. ${text}`, text.replace("Captain|MM", "Captive|MM")]) {
      expect(replaceReference(now, found, captain).ok).toBe(false);
      expect(rewordReference(now, found, "Vane").ok).toBe(false);
      expect(deleteAction(now, found).ok).toBe(false);
      expect(moveReference(now, found, { at: "phrase", start: 1, end: 2 }).ok).toBe(false);
    }
  });

  test("A cue cannot be put around a reference.", () => {
    expect(wrapAsLink(text, 1, text.length - 1, { label: "", effects: [{ type: "sfx", id: 41 }] }).ok).toBe(false);
  });
});
