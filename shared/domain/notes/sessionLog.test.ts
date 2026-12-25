import { describe, expect, test } from "vitest";
import { addToLog, countLogLine, logLine } from "./sessionLog.js";

const line = "- 20:14 Aria spares the captain";
const add = (source: string) => {
  const result = addToLog(source, line);
  if (!result.ok) throw new Error(result.error);
  return result.value.source;
};

describe("the line", () => {
  const at = new Date(2026, 11, 25, 9, 5);
  test("It carries the local time and the text without the spaces around it.", () => {
    expect(logLine("  Aria spares the captain ", at)).toEqual({ ok: true, value: "- 09:05 Aria spares the captain" });
  });
  test.each(["", "   ", "a %%comment%%", "a\nb"])("%j is refused with a reason.", text => {
    expect(logLine(text, at)).toMatchObject({ ok: false, error: expect.any(String) as string });
  });
});

describe("where it goes", () => {
  test.each([
    ["last in the file", "# Tonight\n\n## Log\n\n- 19:00 Start\n", `# Tonight\n\n## Log\n\n- 19:00 Start\n${line}\n`],
    ["no newline at the end", "## Log\n- 19:00 Start", `## Log\n- 19:00 Start\n${line}`],
    ["an empty log", "## Log\n\n", `## Log\n${line}\n\n`],
    ["the heading alone", "## Log", `## Log\n${line}`],
    ["another level and case", "# lOG\nText\n\n# Next\n", `# lOG\nText\n${line}\n\n# Next\n`],
    ["before a subheading", "## Log\n- a\n\n### Later\n- b\n", `## Log\n- a\n${line}\n\n### Later\n- b\n`],
    ["the last of two", "## Log\n- a\n\n## Log\n- b\n", `## Log\n- a\n\n## Log\n- b\n${line}\n`],
    ["before an underlined heading", "## Log\n- a\n\nNext\n===\ntext", `## Log\n- a\n${line}\n\nNext\n===\ntext`],
    ["right above an underlined heading", "## Log\nNext\n---\ntext", `## Log\n${line}\n\nNext\n---\ntext`],
    ["a rule under a list is no heading", "## Log\n- a\n---\nmore\n", `## Log\n- a\n---\nmore\n${line}\n`],
    ["after a closed fence", "## Log\n```\nx\n```", `## Log\n\`\`\`\nx\n\`\`\`\n${line}`],
  ])("%s", (_name, before, after) => expect(add(before)).toBe(after));

  test("CRLF and the byte-order mark stay, and nothing else changes.", () => {
    expect(add("\uFEFF# A\r\n\r\n## Log\r\n- x\r\n\r\n## B\r\n[[C]]  \r\n")).toBe(`\uFEFF# A\r\n\r\n## Log\r\n- x\r\n${line}\r\n\r\n## B\r\n[[C]]  \r\n`);
  });
  test("Mixed line endings are left as they are.", () => {
    expect(add("## Log\r\n- a\n- b\n")).toBe(`## Log\r\n- a\n- b\r\n${line}\n`);
  });
});

describe("without a log", () => {
  test.each([
    ["an empty note", "", `## Log\n\n${line}\n`],
    ["only a byte-order mark", "\uFEFF", `\uFEFF## Log\n\n${line}\n`],
    ["no newline at the end", "Text", `Text\n\n## Log\n\n${line}`],
    ["one newline", "Text\r\n", `Text\r\n\r\n## Log\r\n\r\n${line}\r\n`],
    ["a blank line", "Text\n\n", `Text\n\n## Log\n\n${line}\n`],
    ["only properties", "---\na: 1\n---\n", `---\na: 1\n---\n\n## Log\n\n${line}\n`],
  ])("%s gets one at its end.", (_name, before, after) => expect(add(before)).toBe(after));

  test.each([
    ["a fence", "```\n## Log\n```\n"],
    ["a comment", "%%\n## Log\n%%\n"],
    ["an HTML comment", "<!--\n## Log\n-->\n"],
    ["a quote", "> ## Log\n> text\n"],
    ["the properties", "---\nx: 1\n## Log\n---\n"],
  ])("A heading in %s is not the log.", (_name, source) => expect(add(source)).toBe(`${source}\n## Log\n\n${line}\n`));
});

describe("refused", () => {
  test.each([
    ["an open fence under the log", "## Log\n```\nx\n"],
    ["an open comment under the log", "## Log\n%%\nx\n"],
    ["an open HTML comment", "## Log\n<!-- x\n"],
    ["an open fence and no log", "Text\n~~~\ncode\n"],
  ])("%s", (_name, source) => expect(addToLog(source, line)).toMatchObject({ ok: false, error: expect.stringContaining("not closed") as string }));
});

test("A line with a link of its own goes in beside cues and links.", () => {
  const source = "## Log\n%%ttrpg Bell :: sfx:4%%\n[[Captain]] ^one\n";
  const own = "- 20:14 met [[Aria]]";
  expect(addToLog(source, own)).toMatchObject({ ok: true, value: { source: `${source.slice(0, -1)}\n${own}\n` } });
});

test("Only the whole line counts as being there.", () => {
  expect(countLogLine(`## Log\r\n${line}\r\n${line} again\r\n`, line)).toBe(1);
});
