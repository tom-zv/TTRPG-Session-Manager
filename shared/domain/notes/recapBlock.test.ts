import { describe, expect, test } from "vitest";
import { formatActionMarker } from "./actionMarker.js";
import { scanActions } from "./actionScanner.js";
import { prepareObsidianMarkdown } from "./obsidian.js";
import { findRecap, insertRecap, recapBlock, replaceRecap } from "./recapBlock.js";
import { addToLog } from "./sessionLog.js";

const fight = { encounterId: 12, runId: "7f1c2a90-0000-4000-8000-1234567890ab" };
const text = "### Ambush\n\n2026-12-25, 3 rounds\n\n**Killed:** no one";
const cue = formatActionMarker({ label: "Thunder", effects: [{ type: "sfx", id: 3 }] });
const newer = text.replace("no one", "Goblin");
const block = recapBlock(fight, text);
const crlf = (value: string) => value.replaceAll("\n", "\r\n");
const inserted = (source: string, offset: number) => {
  const placed = insertRecap(source, offset, fight, text);
  if (!placed.ok) throw new Error(placed.error);
  return placed.value.source;
};

describe("The block of a recap", () => {
  test("Its marks are no cue and no problem", () => {
    expect(scanActions(`${block}\n\n${cue}\n`)).toMatchObject({ actions: [{ form: "block" }], problems: [] });
    expect(scanActions(block)).toEqual({ actions: [], problems: [] });
  });

  test("The reader shows the text without its marks", () => {
    const { markdown, actions } = prepareObsidianMarkdown(`One\n\n${block}\n\nTwo`, {
      notePath: "A.md", notePaths: [], assetPaths: [], assetUrl: path => path, noteUrl: path => path, chooseUrl: () => "",
    });
    expect(actions).toEqual([]);
    expect(markdown.replace(/\s+/g, " ").trim()).toBe(`One ${text} Two`.replace(/\s+/g, " "));
  });

  test.each([
    ["an empty note", "", 0, block],
    ["the end of a line", "One\nTwo\n", 3, `One\n\n${block}\n\nTwo\n`],
    ["the middle of a line, which stays whole", "One\nTwo\n", 1, `One\n\n${block}\n\nTwo\n`],
    ["an empty line", "One\n\nTwo\n", 4, `One\n\n${block}\n\nTwo\n`],
    ["the last line without a break", "One", 3, `One\n\n${block}`],
    ["the text of an underlined heading, below its line", "One\n---\nTwo", 2, `One\n---\n\n${block}\n\nTwo`],
  ])("It goes on lines of its own at %s", (_name, source, offset, expected) => {
    expect(inserted(source, offset)).toBe(expected);
  });

  test("It takes the line breaks of the note and leaves its byte order mark", () => {
    expect(inserted("\uFEFFOne\r\nTwo\r\n", 1)).toBe(`\uFEFFOne\r\n\r\n${crlf(block)}\r\n\r\nTwo\r\n`);
    expect(inserted("One\r\n", 5)).toBe(`One\r\n\r\n${crlf(block)}`);
  });

  test("It is not put into another recap", () => {
    expect(insertRecap(`A\n\n${block}\n`, 3 + block.indexOf("Killed"), { ...fight, encounterId: 13 }, text).ok).toBe(false);
  });

  test.each([["LF", (value: string) => value], ["CRLF", crlf]])("Untouched it is replaced where it was moved to, with %s", (_name, as) => {
    const note = as(`# Session\n\nBefore\n\n${block}\n\nAfter\n`);
    expect(findRecap(note, fight)).toMatchObject({ kind: "found", isEdited: false, text });
    expect(replaceRecap(note, fight, newer)).toMatchObject({ ok: true, value: { source: as(`# Session\n\nBefore\n\n${recapBlock(fight, newer)}\n\nAfter\n`) } });
  });

  test("Other line breaks or empty lines around the text are no edit, and one changed word is", () => {
    expect(findRecap(crlf(block).replace("%%\r\n\r\n", "%%\r\n"), fight)).toMatchObject({ kind: "found", isEdited: false });
    expect(findRecap(block.replace("no one", "nobody"), fight)).toMatchObject({ kind: "found", isEdited: true, text: text.replace("no one", "nobody") });
  });

  test("An edited one with a link and a cue in it can be replaced whole", () => {
    const edited = block.replace("no one", `[[Goblin]]\n\n${cue}\n\n#### More`);
    expect(replaceRecap(`A\n\n${edited}\n\nB`, fight, newer)).toMatchObject({ ok: true, value: { source: `A\n\n${recapBlock(fight, newer)}\n\nB` } });
  });

  test("Another run of the same encounter, and one shown in a code block, are not it", () => {
    expect(findRecap(block, { ...fight, runId: "another" })).toEqual({ kind: "none" });
    expect(findRecap("```\n" + block + "\n```", fight)).toEqual({ kind: "none" });
  });

  const other = recapBlock({ encounterId: 13, runId: "b" }, text);
  test.each([
    ["without its end", block.replace("%%/ttrpg-recap%%", "")],
    ["with two ends", `${block}\n\n%%/ttrpg-recap%%`],
    ["around another", block.replace("**Killed", `${other}\n\n**Killed`)],
    ["inside another", other.replace("**Killed", `${block}\n\n**Killed`)],
    ["twice", `${block}\n\n${block}`],
    ["with its end behind other words", block.replace("\n%%/", "\nWords %%/")],
    ["in a quote", block.replaceAll(/^/gm, "> ")],
  ])("A recap %s is left alone", (_name, note) => {
    expect(findRecap(note, fight).kind).toBe("broken");
    expect(replaceRecap(note, fight, newer).ok).toBe(false);
  });

  test("A line of the log goes above a recap that stands in the log, and never into one", () => {
    const log = `## Log\n\n- 20:00 Start\n\n${block}\n`;
    const added = addToLog(log, "- 21:00 Next");
    expect(added).toMatchObject({ ok: true, value: { source: `## Log\n\n- 20:00 Start\n- 21:00 Next\n\n${block}\n` } });
    const named = recapBlock(fight, text.replace("Ambush", "Log"));
    expect(addToLog(`${named}\n`, "- 21:00 Next")).toMatchObject({ ok: true, value: { source: `${named}\n\n## Log\n\n- 21:00 Next\n` } });
  });
});
