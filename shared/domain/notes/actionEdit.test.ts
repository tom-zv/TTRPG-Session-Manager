import { describe, expect, test } from "vitest";
import {
  deleteAction,
  deleteRange,
  insertBlockAction,
  insertInlineAction,
  moveAction,
  placeAction,
  replaceAction,
  replaceProblem,
  wrapAsLink,
} from "./actionEdit.js";
import { isFoundAction, listHeadings, scanActions } from "./actionScanner.js";
import type { NoteAction, ParseResult } from "./types.js";

const bell: NoteAction = { label: "Bell", effects: [{ type: "sfx", id: 41 }] };
const tavern: NoteAction = {
  label: "Tavern",
  effects: [{ type: "playlist", id: 3, trackIndex: 1 }, { type: "encounter", system: "dnd5e", id: 12 }],
};

function value(result: ParseResult<string>): string {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

const found = (text: string, index = 0) => scanActions(text).actions.filter(isFoundAction)[index];
const afterHeading = (text: string) => listHeadings(text)[0].insertOffset;

test("Inserting a block action puts the marker on its own line after the heading and leaves every other byte alone.", () => {
  const text = "﻿---\ntitle: x\n---\n## Inn  \nA quiet room. \n\n";
  const result = value(insertBlockAction(text, afterHeading(text), bell));

  expect(result).toBe("﻿---\ntitle: x\n---\n## Inn  \n%%ttrpg Bell :: sfx:41%%\nA quiet room. \n\n");
  // Frontmatter must stay first, and a block marker needs a line of its own.
  expect(insertBlockAction(text, 1, bell).ok).toBe(false);
  expect(insertBlockAction(text, text.indexOf("quiet"), bell).ok).toBe(false);
  expect(insertBlockAction("```\ncode\n```\n", 4, bell).ok).toBe(false);
  expect(insertBlockAction("```\nunclosed\n", 13, bell).ok).toBe(false);
  expect(insertBlockAction("%%\nhidden\n%%\n", 3, bell).ok).toBe(false);
});

test("Inserting at the end of a file that has no final line break still puts the marker on its own line.", () => {
  const text = "Intro\n## Inn";

  expect(value(insertBlockAction(text, afterHeading(text), bell))).toBe("Intro\n## Inn\n%%ttrpg Bell :: sfx:41%%");
});

test("A note with Windows line endings gets Windows line endings in what is inserted.", () => {
  const text = "## Inn\r\nRoom\r\n";

  expect(value(insertBlockAction(text, afterHeading(text), bell))).toBe(
    "## Inn\r\n%%ttrpg Bell :: sfx:41%%\r\nRoom\r\n",
  );
  const unended = "Intro\r\n## Inn";
  expect(value(insertBlockAction(unended, unended.length, bell))).toBe(
    "Intro\r\n## Inn\r\n%%ttrpg Bell :: sfx:41%%",
  );
});

test("A block action inserted above a --- or === line gets a blank line after it, so that line does not turn it into a heading.", () => {
  const rule = "## Inn\n---\nRoom\n";
  expect(value(insertBlockAction(rule, afterHeading(rule), bell))).toBe(
    "## Inn\n%%ttrpg Bell :: sfx:41%%\n\n---\nRoom\n",
  );
  const equals = "## Inn\r\n  ===  \r\n";
  expect(value(insertBlockAction(equals, afterHeading(equals), bell))).toBe(
    "## Inn\r\n%%ttrpg Bell :: sfx:41%%\r\n\r\n  ===  \r\n",
  );
  // A list item, a table row or indented code is not an underline: one line break as usual.
  for (const below of ["- item\n", "|---|---|\n", "    ---\n"]) {
    const text = `## Inn\n${below}`;
    expect(value(insertBlockAction(text, afterHeading(text), bell))).toBe(`## Inn\n%%ttrpg Bell :: sfx:41%%\n${below}`);
  }
});

test("Wrapping a phrase adds the opening and closing markers around exactly that phrase, and scanning the result finds a link action with that phrase.", () => {
  const text = "Ring the old bell now.";
  const start = text.indexOf("the");
  const end = text.indexOf(" now");
  const result = value(wrapAsLink(text, start, end, { ...bell, label: "the old bell" }));

  expect(result).toBe("Ring %%ttrpg[%%the old bell%%ttrpg] :: sfx:41%% now.");
  expect(found(result)).toMatchObject({ form: "link", action: { label: "the old bell", effects: bell.effects } });
  expect(result.slice(found(result).wrapped!.start, found(result).wrapped!.end)).toBe("the old bell");
  expect(value(wrapAsLink(text, start, end, bell))).toBe(
    "Ring %%ttrpg[%%the old bell%%ttrpg] Bell :: sfx:41%% now.",
  );
});

describe("Wrapping is refused for an empty selection, a selection across a blank line, one cutting through another marker, and one inside a code fence.", () => {
  const marked = "one %%ttrpg A :: sfx:1%% two";
  const linked = "%%ttrpg[%%old gate%%ttrpg] :: sfx:1%% and more";
  test.each([
    ["empty", "one two", 3, 3],
    ["only spaces", "one two", 3, 4],
    ["across a blank line", "one\n\ntwo", 0, 8],
    ["across a blank Windows line", "one\r\n \r\ntwo", 0, 11],
    ["cutting into a marker", marked, 0, 10],
    ["containing a marker", marked, 0, marked.length],
    ["inside a link", linked, linked.indexOf("old"), linked.indexOf("old") + 3],
    ["inside a code fence", "```\none two\n```\n", 4, 7],
    ["containing a code fence", "a\n```\nx\n```\nb", 0, 13],
    ["inside inline code", "a `one two` b", 3, 6],
  ])("%s", (_name, text, start, end) => {
    expect(wrapAsLink(text, start, end, bell).ok).toBe(false);
  });
});

test("Replacing an action changes only that marker and keeps its form.", () => {
  const text = [
    "%%ttrpg One :: sfx:1%%",
    "say %%ttrpg Two :: sfx:2%% here",
    "the %%ttrpg[%%gate%%ttrpg] Three :: sfx:3%% opens",
  ].join("\r\n");

  expect(value(replaceAction(text, found(text, 0), tavern))).toBe(
    text.replace("%%ttrpg One :: sfx:1%%", "%%ttrpg Tavern :: playlist:3@1; encounter:dnd5e/12%%"),
  );
  const inline = value(replaceAction(text, found(text, 1), bell));
  expect(inline).toBe(text.replace("Two :: sfx:2", "Bell :: sfx:41"));
  expect(found(inline, 1).form).toBe("inline");
  const link = value(replaceAction(text, found(text, 2), bell));
  expect(link).toBe(text.replace("Three :: sfx:3", "Bell :: sfx:41"));
  expect(found(link, 2).form).toBe("link");
  // A link without a label of its own uses the wrapped text.
  expect(value(replaceAction(text, found(text, 2), { ...bell, label: "" }))).toBe(
    text.replace("] Three :: sfx:3", "] :: sfx:41"),
  );
  // An action read from another version of the text is not written over this one.
  expect(replaceAction("moved\n" + text, found(text, 0), bell).ok).toBe(false);
  expect(replaceAction(text.replace("One", "Uno"), found(text, 0), bell).ok).toBe(false);
});

test("Deleting a block action removes its line; deleting an inline action removes the marker and one space; deleting a link keeps its phrase.", () => {
  const block = "a\r\n  %%ttrpg One :: sfx:1%%  \r\nb\r\n";
  expect(value(deleteAction(block, found(block)))).toBe("a\r\nb\r\n");
  const last = "a\n%%ttrpg One :: sfx:1%%";
  expect(value(deleteAction(last, found(last)))).toBe("a");

  for (const [text, expected] of [
    ["say %%ttrpg A :: sfx:1%% here", "say here"],
    ["say it %%ttrpg A :: sfx:1%%.", "say it."],
    ["say%%ttrpg A :: sfx:1%% here", "say here"],
    ["a %%ttrpg A :: sfx:1%%b", "a b"],
  ]) {
    expect(value(deleteAction(text, found(text)))).toBe(expected);
  }

  const link = "the %%ttrpg[%%old gate%%ttrpg] Gate :: sfx:3%% opens";
  expect(value(deleteAction(link, found(link)))).toBe("the old gate opens");
  expect(deleteAction("moved " + link, found(link)).ok).toBe(false);

  // A reported stray marker goes alone; the phrase it opened stays.
  const stray = "the %%ttrpg[%%old gate opens";
  expect(value(deleteRange(stray, scanActions(stray).problems[0].range))).toBe("the old gate opens");
  expect(deleteRange(stray, { start: 0, end: 3 }).ok).toBe(false);
});

test("An action the validator refuses (two playlists, no effects, empty label) is not inserted and returns the reason.", () => {
  const refused: [NoteAction, string][] = [
    [{ label: "Two", effects: [{ type: "playlist", id: 1 }, { type: "playlist", id: 2 }] }, "At most one playlist per action"],
    [{ label: "None", effects: [] }, "An action needs at least one effect"],
    [{ label: " ", effects: bell.effects }, "Label must not be empty"],
  ];
  for (const [action, error] of refused) {
    expect(insertBlockAction("text", 0, action)).toEqual({ ok: false, error });
    expect(insertInlineAction("text", 2, action)).toEqual({ ok: false, error });
  }
  expect(wrapAsLink("text", 0, 4, refused[0][0])).toEqual({ ok: false, error: refused[0][1] });
  const text = "%%ttrpg Bell :: sfx:41%%";
  expect(replaceAction(text, found(text), refused[1][0])).toEqual({ ok: false, error: refused[1][1] });
});

test("Every result scans back (with `scanActions`) to the action that was written.", () => {
  const written = (result: ParseResult<string>) => scanActions(value(result));
  const clean = (result: ParseResult<string>, form: string) => {
    expect(written(result)).toMatchObject({ actions: [{ form, action: tavern }], problems: [] });
  };

  clean(insertBlockAction("", 0, tavern), "block");
  clean(insertBlockAction("﻿text", 1, tavern), "block");
  clean(insertInlineAction("some text", 4, tavern), "inline");
  clean(wrapAsLink("some text", 0, 4, tavern), "link");
  const old = "x %%ttrpg Old :: sfx:1%%";
  clean(replaceAction(old, found(old), tavern), "inline");
  // Repairing reported markers: a typo, a refused link pair, and a stray opener.
  for (const [text, form] of [
    ["%%ttrpg Typo :: playlist:three%%", "block"],
    ["a %%ttrpg[%%gate%%ttrpg] Tavern :: playlist:three%% b", "link"],
    ["a %%ttrpg[%%gate", "inline"],
  ]) {
    const problems = scanActions(text).problems;
    for (const problem of form === "link" ? problems : problems.slice(0, 1)) {
      clean(replaceProblem(text, problem, tavern), form);
    }
  }
  // A place where the marker would not be read as one is refused.
  expect(insertInlineAction("a `code` b", 4, tavern).ok).toBe(false);
  expect(insertInlineAction("a %%note%% b", 5, tavern).ok).toBe(false);
  expect(insertInlineAction("a %% unclosed", 8, tavern).ok).toBe(false);
});

describe("placing and moving actions", () => {
  const marker = "%%ttrpg Bell :: sfx:41%%";
  const shelved = "%%ttrpg-shelf Bell :: sfx:41%%";
  const at = (text: string, word: string) => ({ at: "phrase" as const, start: text.indexOf(word), end: text.indexOf(word) + word.length });

  test("A row placed between two paragraphs gets blank lines, so neither paragraph takes it in.", () => {
    const tight = "One.\r\n- rope\r\n";
    expect(value(placeAction(tight, { at: "row", offset: tight.indexOf("-") }, bell))).toBe(
      `One.\r\n\r\n${marker}\r\n\r\n- rope\r\n`,
    );
    expect(value(placeAction("One.", { at: "row", offset: 4 }, bell))).toBe(`One.\n\n${marker}`);
  });

  test("Moving a row up, down and onto its own place leaves no extra blank lines behind.", () => {
    const text = `One.\n\n${marker}\n\nTwo.\n\nThree.\n`;
    const down = value(moveAction(text, found(text), { at: "row", offset: text.indexOf("Three") }));
    expect(down).toBe(`One.\n\nTwo.\n\n${marker}\n\nThree.\n`);
    expect(value(moveAction(down, found(down), { at: "row", offset: down.indexOf("Two") }))).toBe(text);
    expect(value(moveAction(text, found(text), { at: "row", offset: text.indexOf("Two") }))).toBe(text);
  });

  test("A cue goes from the shelf onto a phrase and back without changing the rest of the note.", () => {
    const text = "The iron door.\n";
    const onShelf = value(placeAction(text, { at: "shelf" }, bell));
    expect(onShelf).toBe(`${text}\n${shelved}\n`);
    expect(found(onShelf)).toMatchObject({ form: "shelf", action: bell });

    const linked = value(moveAction(onShelf, found(onShelf), at(onShelf, "iron door")));
    expect(linked).toBe("The %%ttrpg[%%iron door%%ttrpg] Bell :: sfx:41%%.\n\n");
    expect(value(moveAction(linked, found(linked), { at: "shelf" }))).toBe(onShelf);
  });

  test("A cue beside a line keeps its form when edited and becomes any other form when moved.", () => {
    const text = "The floor gives way.\n";
    const beside = value(placeAction(text, { at: "side", offset: text.indexOf(" way") }, bell));
    expect(beside).toBe("The floor gives%%ttrpg-side Bell :: sfx:41%% way.\n");
    expect(found(beside)).toMatchObject({ form: "side", action: bell });
    expect(value(replaceAction(beside, found(beside), { ...bell, label: "Gong" }))).toBe(
      "The floor gives%%ttrpg-side Gong :: sfx:41%% way.\n",
    );
    expect(value(moveAction(beside, found(beside), { at: "text", offset: beside.indexOf("floor") }))).toBe(
      `The ${marker}floor gives way.\n`,
    );
    expect(value(deleteAction(beside, found(beside)))).toBe(text);

    // A second one goes below the first, and dropping either on its own line changes nothing.
    const both = value(placeAction(beside, { at: "side", offset: text.indexOf(" way") }, { ...bell, label: "Gong" }));
    expect(both).toBe("The floor gives%%ttrpg-side Bell :: sfx:41%%%%ttrpg-side Gong :: sfx:41%% way.\n");
    expect(value(moveAction(beside, found(beside), { at: "side", offset: text.indexOf(" way") }))).toBe(beside);
  });

  test("The shelf keeps its order, also when text was written after it.", () => {
    const text = `Intro\n\n${shelved}\nLater ${marker}\n`;
    const result = value(moveAction(text, found(text, 1), { at: "shelf" }));
    expect(result).toBe(`Intro\n\n${shelved}\n${shelved}\nLater\n`);
  });

  test("A link named by its phrase takes the next phrase's name, and a label of its own stays.", () => {
    const unnamed = "%%ttrpg[%%door%%ttrpg] :: sfx:41%% and gate";
    const moved = value(moveAction(unnamed, found(unnamed), at(unnamed, "gate")));
    expect(moved).toBe("door and %%ttrpg[%%gate%%ttrpg] :: sfx:41%%");
    expect(value(moveAction(unnamed, found(unnamed), { at: "text", offset: unnamed.length }))).toBe(
      "door and gate%%ttrpg door :: sfx:41%%",
    );
  });

  test("A placement inside a highlight takes in or clears all of it, so its == never shows.", () => {
    const text = "See ==the iron door== now";
    expect(value(placeAction(text, at(text, "iron"), bell))).toBe(
      "See %%ttrpg[%%==the iron door==%%ttrpg] Bell :: sfx:41%% now",
    );
    expect(value(placeAction(text, { at: "text", offset: text.indexOf("iron") }, bell))).toBe(
      `See ==the iron door==${marker} now`,
    );
  });

  test("A move with offsets from an older text is refused.", () => {
    const text = `One ${marker}\n\nTwo\n`;
    const stale = found(text);
    expect(moveAction("New line\n" + text, stale, { at: "shelf" }).ok).toBe(false);
  });

  test("Cues inserted, moved and deleted inside a nested pair callout keep the quote marks of their place.", () => {
    const pair = [
      "> [!pair] Round 1",
      "> > [!round] The moving target",
      "> > First line.",
      "> > Second line.",
      ">",
      "> > [!ruling] Ruling",
      "> > DC 14 Perception.",
      "",
    ].join("\n");
    const gong: NoteAction = { label: "Gong", effects: [{ type: "sfx", id: 9 }] };

    // Row inserted between two lines inside a nested round gets `> > ` and quoted blank separators.
    const withRow = value(placeAction(pair, { at: "row", offset: pair.indexOf("> > Second line.") }, bell));
    expect(withRow).toBe(
      [
        "> [!pair] Round 1",
        "> > [!round] The moving target",
        "> > First line.",
        "> >",
        `> > ${marker}`,
        "> >",
        "> > Second line.",
        ">",
        "> > [!ruling] Ruling",
        "> > DC 14 Perception.",
        "",
      ].join("\n"),
    );
    expect(found(withRow).form).toBe("block");

    // Dropping beside a block cue inside a round (before or after) keeps `> > `.
    const besideBefore = value(placeAction(withRow, { at: "beside", offset: withRow.indexOf(`> > ${marker}`) }, gong));
    expect(besideBefore).toContain(`> > %%ttrpg Gong :: sfx:9%%\n> > ${marker}\n`);
    const afterLine = withRow.indexOf(`> > ${marker}\n`) + `> > ${marker}\n`.length;
    const besideAfter = value(placeAction(withRow, { at: "beside", offset: afterLine }, gong));
    expect(besideAfter).toContain(`> > ${marker}\n> > %%ttrpg Gong :: sfx:9%%\n`);

    // Moving the block cue inside the round to the shelf removes its quoted line and extra quoted blank line.
    const movedToShelf = value(moveAction(withRow, found(withRow), { at: "shelf" }));
    expect(movedToShelf).toBe(
      [
        "> [!pair] Round 1",
        "> > [!round] The moving target",
        "> > First line.",
        "> >",
        "> > Second line.",
        ">",
        "> > [!ruling] Ruling",
        "> > DC 14 Perception.",
        "",
        shelved,
        "",
      ].join("\n"),
    );

    // Deleting a block cue inside a nested quote removes the whole quoted marker line (no stray `> >`).
    const deleted = value(deleteAction(withRow, found(withRow)));
    expect(deleted).not.toContain(marker);
    expect(deleted).toBe(
      [
        "> [!pair] Round 1",
        "> > [!round] The moving target",
        "> > First line.",
        "> >",
        "> >",
        "> > Second line.",
        ">",
        "> > [!ruling] Ruling",
        "> > DC 14 Perception.",
        "",
      ].join("\n"),
    );

    // Inline, side, and link cues inside a round also insert, move, and delete cleanly with CRLF.
    const crlf = pair.replace(/\n/g, "\r\n");
    const withInline = value(placeAction(crlf, { at: "text", offset: crlf.indexOf("First") + "First".length }, bell));
    expect(withInline).toContain(`> > First${marker} line.\r\n`);
    const withLink = value(placeAction(crlf, at(crlf, "Perception"), bell));
    expect(withLink).toContain("> > DC 14 %%ttrpg[%%Perception%%ttrpg] Bell :: sfx:41%%.\r\n");
    expect(value(deleteAction(withLink, found(withLink)))).toBe(crlf);
    const withSide = value(placeAction(crlf, { at: "side", offset: crlf.indexOf("Second line.") + "Second line.".length }, bell));
    expect(withSide).toContain("> > Second line.%%ttrpg-side Bell :: sfx:41%%\r\n");
    expect(value(deleteAction(withSide, found(withSide)))).toBe(crlf);
  });
});
