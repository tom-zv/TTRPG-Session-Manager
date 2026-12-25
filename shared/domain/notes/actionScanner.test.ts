import { expect, test } from "vitest";
import { isFoundAction, listHeadings, scanActions } from "./actionScanner.js";

const marker = "%%ttrpg Bells :: sfx:41%%";
const open = "%%ttrpg[%%";
const close = "%%ttrpg] :: sfx:41%%";
const bell = { type: "sfx", id: 41 };

test("A marker alone on a line is a block action and its range slices back to the exact marker text.", () => {
  const source = `Before\n  ${marker}\t\nAfter`;
  const start = source.indexOf(marker);
  const result = scanActions(source);
  expect(result).toEqual({
    actions: [{ form: "block", action: { label: "Bells", effects: [bell] }, range: { start, end: start + marker.length } }],
    problems: [],
  });
  const { range } = result.actions[0];
  expect(source.slice(range.start, range.end)).toBe(marker);
});

test("A marker inside a sentence is an inline action.", () => {
  const source = `Ring ${marker} at midnight.`;
  expect(scanActions(source)).toEqual({
    actions: [{ form: "inline", action: { label: "Bells", effects: [bell] }, range: { start: 5, end: 5 + marker.length } }],
    problems: [],
  });
});

test("A link pair wraps a phrase; the action takes the close marker's label, or the phrase when the label is empty.", () => {
  const explicitClose = "%%ttrpg] Ring now :: sfx:41%%";
  const first = `${open}the bell${explicitClose}`;
  const second = `${open} the old\r\nbell ${close}`;
  const source = `${first}\r\n\r\n${second}`;
  const { actions, problems } = scanActions(source);

  expect(problems).toEqual([]);
  expect(actions.filter(isFoundAction).map(action => [action.form, action.action])).toEqual([
    ["link", { label: "Ring now", effects: [bell] }],
    ["link", { label: "the old\r\nbell", effects: [bell] }],
  ]);
  expect(actions[0]).toMatchObject({
    range: { start: 0, end: first.length },
    open: { start: 0, end: open.length },
    wrapped: { start: open.length, end: open.length + "the bell".length },
    close: { start: first.length - explicitClose.length, end: first.length },
  });
  const secondStart = first.length + 4;
  expect(actions[1]).toMatchObject({
    range: { start: secondStart, end: source.length },
    open: { start: secondStart, end: secondStart + open.length },
    wrapped: { start: secondStart + open.length, end: source.length - close.length },
    close: { start: source.length - close.length, end: source.length },
  });
});

test("Markers inside fenced code and inline code are ignored.", () => {
  const source = ["````md", marker, "```", marker, "~~~~", marker, "````", "~~~", marker, "~~~", `A \`\`literal \` ${marker}\`\``, marker].join("\n");
  expect(scanActions(source)).toEqual({
    actions: [{ form: "block", action: { label: "Bells", effects: [bell] }, range: { start: source.length - marker.length, end: source.length } }],
    problems: [],
  });
});

test("A comment that is not a ttrpg marker, and an unterminated ttrpg comment, are ignored without a problem.", () => {
  const source = "%% reminder: ttrpg Bells :: sfx:41%%\n%%ttrpgish Bells :: sfx:41%%\n%%ttrpg Begins here\nand ends here%%\n%%ttrpg No closer";
  expect(scanActions(source)).toEqual({ actions: [], problems: [] });
});

test("A marker with an unknown effect is reported as a problem with the reason.", () => {
  const invalid = "%%ttrpg Bells :: sound:41%%";
  const source = `Before ${invalid} after`;
  const { actions, problems } = scanActions(source);
  expect(actions).toEqual([]);
  expect(problems).toEqual([{ range: { start: 7, end: 7 + invalid.length }, reason: expect.stringMatching(/unknown.*sound/i) }]);
});

test("An unclosed link opener, a stray link closer, a nested opener and a link spanning a blank line are each reported.", () => {
  expect(scanActions(`${open}the bell`).problems).toEqual([
    { range: { start: 0, end: open.length }, reason: "Link is not closed" },
  ]);
  expect(scanActions(close).problems).toEqual([
    { range: { start: 0, end: close.length }, reason: "Link was never opened" },
  ]);
  const nested = scanActions(`${open}outer ${open}inner${close}${close}`);
  expect(nested.actions).toEqual([]);
  expect(nested.problems).toContainEqual(
    { range: { start: 0, end: open.length }, reason: "Links cannot be nested" },
  );
  const separated = `${open}first paragraph\r\n \t\r\nsecond paragraph${close}`;
  expect(scanActions(separated)).toEqual({
    actions: [],
    problems: [
      { range: { start: 0, end: open.length }, reason: "Link is not closed" },
      { range: { start: separated.length - close.length, end: separated.length }, reason: "Link was never opened" },
    ],
  });
  for (const blockStart of ["- next item", "1. next item", "2. next item", "2) next item", "## Heading", "> quote", "***", "---"]) {
    const interrupted = `${open}first line\n${blockStart}\nmore${close}`;
    expect(scanActions(interrupted)).toEqual({
      actions: [],
      problems: [
        { range: { start: 0, end: open.length }, reason: "Link is not closed" },
        { range: { start: interrupted.length - close.length, end: interrupted.length }, reason: "Link was never opened" },
      ],
    });
  }
  const listInterrupted = `1. ${open}Gate\n2. item${close}`;
  expect(scanActions(listInterrupted).problems).toEqual([
    { range: { start: 3, end: 3 + open.length }, reason: "Link is not closed" },
    { range: { start: listInterrupted.length - close.length, end: listInterrupted.length }, reason: "Link was never opened" },
  ]);
  expect(scanActions(`> ${open}Gate\n> opens${close}`)).toMatchObject({
    actions: [{ form: "link", action: { label: "Gate\n> opens", effects: [bell] } }],
    problems: [],
  });
  const deeperQuote = `> ${open}Gate\n>> deeper${close}`;
  expect(scanActions(deeperQuote).problems).toEqual([
    { range: { start: 2, end: 2 + open.length }, reason: "Link is not closed" },
    { range: { start: deeperQuote.length - close.length, end: deeperQuote.length }, reason: "Link was never opened" },
  ]);
  for (const fence of ["```", "~~~"]) {
    const quotedFence = `> ${open}Gate\n> ${fence}\n> code\n> ${fence}\n> opens${close}`;
    expect(scanActions(quotedFence).problems).toEqual([
      { range: { start: 2, end: 2 + open.length }, reason: "Link is not closed" },
      { range: { start: quotedFence.length - close.length, end: quotedFence.length }, reason: "Link was never opened" },
    ]);
  }
  expect(scanActions(`${open}  ${close}`).actions).toEqual([]);
  expect(scanActions(`${open}  ${close}`).problems[0]?.reason).toMatch(/link.*empty/i);
});

test("Windows line endings and a leading BOM give the same actions with offsets that still slice the original text.", () => {
  const other = "%%ttrpg Wind :: ambience:5%%";
  const lines = [marker, `Then ${other}.`];
  const unix = scanActions(lines.join("\n"));
  const windowsText = "\uFEFF" + lines.join("\r\n");
  const windows = scanActions(windowsText);
  expect(windows.problems).toEqual([]);
  expect(windows.actions.filter(isFoundAction).map(({ form, action }) => ({ form, action }))).toEqual(
    unix.actions.filter(isFoundAction).map(({ form, action }) => ({ form, action })),
  );
  expect(windows.actions.map(({ range }) => windowsText.slice(range.start, range.end))).toEqual([marker, other]);
  expect(windows.actions[0].range.start).toBe(1);
});

test("Headings are listed outside code fences with the offset where a new line can be inserted after them.", () => {
  const lines = ["\uFEFF# Bells", "~~~", "## Example code", "~~~", "#### The keep ####", "####### Too deep", "###No space", "## Return"];
  const source = lines.join("\r\n");
  expect(listHeadings(source)).toEqual([
    { level: 1, text: "Bells", line: 1, insertOffset: lines[0].length + 2 },
    { level: 4, text: "The keep", line: 5, insertOffset: source.indexOf("####### Too deep") },
    { level: 2, text: "Return", line: 8, insertOffset: source.length },
  ]);
});

test("Block, inline, side, link and shelf cues inside nested pair callouts scan with exact forms and offsets.", () => {
  const source = [
    "> [!pair] Round 1",
    "> > [!round] The moving target",
    `> > ${marker}`,
    `> > Crowd cheers ${marker} loudly.`,
    "> > Watch %%ttrpg[%%the target%%ttrpg] Aim :: sfx:41%% closely.",
    "> > Listen.%%ttrpg-side Wind :: sfx:41%%",
    ">",
    "> > [!ruling] Ruling",
    "> > DC 14 Perception.",
    "",
    "%%ttrpg-shelf Curtain :: sfx:41%%",
  ].join("\n");

  const { actions, problems } = scanActions(source);
  expect(problems).toEqual([]);
  expect(actions.map(item => item.form)).toEqual(["block", "inline", "link", "side", "shelf"]);
  expect(source.slice(actions[0].range.start, actions[0].range.end)).toBe(marker);
  expect(actions.filter(isFoundAction)[2].action.label).toBe("Aim");
  expect(source.slice(actions[2].wrapped!.start, actions[2].wrapped!.end)).toBe("the target");
});

test("A cue alone on its line behind a non-breaking space is a block cue.", () => {
  expect(scanActions(`Text\n\u00A0${marker}\n`).actions[0].form).toBe("block");
});
