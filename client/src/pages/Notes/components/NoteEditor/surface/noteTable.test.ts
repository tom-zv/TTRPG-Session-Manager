import { redo, undo } from "@codemirror/commands";
import { forceParsing } from "@codemirror/language";
import { fireEvent, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { composeNoteText, editorOf, noteSelection, noteText, selectNoteText, typeNoteText } from "src/test/noteText.js";
import { createEditorPlace, type SurfaceEvents, type SurfaceSettings } from "../../../services/noteSurface.js";
import { createNoteSurface, insertRoundIn, insertTableIn, roundBlockedReasonOf, runTableCommand, tableStateOf, templateTarget } from "./noteSurface.js";
import { findEditorTableAt } from "./noteTable.js";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

let close = () => undefined as void;
beforeEach(() => { document.body.replaceChildren(); });
afterEach(() => close());

function open(source: string, given: Partial<SurfaceSettings> = {}, handlers: Partial<SurfaceEvents> = {}) {
  const place = createEditorPlace();
  const events: SurfaceEvents = {
    edited: vi.fn<SurfaceEvents["edited"]>(),
    selected: vi.fn(),
    keyPressed: () => false,
    pasted: () => false,
    typing: () => false,
    composing: vi.fn<SurfaceEvents["composing"]>(),
    scrolled: vi.fn(),
    editCue: vi.fn<SurfaceEvents["editCue"]>(),
    insertReference: vi.fn(), editReference: vi.fn<SurfaceEvents["editReference"]>(), describePicture: vi.fn<SurfaceEvents["describePicture"]>(), slot: vi.fn<SurfaceEvents["slot"]>(),
    ...handlers,
  };
  place.events.current = events;
  const settings: SurfaceSettings = {
    readOnly: false,
    lineEnding: source.includes("\r\n") ? "\r\n" : "\n",
    sourceMode: false,
    imageFor: () => undefined,
    attributes: {},
    ...given,
  };
  const parent = document.body.appendChild(document.createElement("div"));
  const surface = createNoteSurface(parent, place, source, settings);
  close = () => surface.destroy();
  const field = surface.element;
  return { surface, place, events, parent, field, user: userEvent.setup() };
}

describe("Syntax-tree table discovery (09-R1)", () => {
  test("finds plain, quoted, callout, list and pipeless tables from CodeMirror's syntax tree", () => {
    const samples: Array<[string, string, string, string]> = [
      ["plain", "| Name | HP |\n| --- | ---: |\n| Goblin | 7 |\n", "Goblin", ""],
      ["callout", "> [!note] Tavern\n> | Item | Cost |\n> | --- | ---: |\n> | Ale | 2 cp |\n", "Ale", "> "],
      ["bullet list", "- | Item | Qty |\n  | --- | --- |\n  | Rope | 1 |\n", "Rope", "  "],
      ["ordered list", "1. Supplies:\n\n   | Item | Qty |\n   | --- | --- |\n   | Torch | 4 |\n", "Torch", "   "],
      ["quote + list", "> - | A | B |\n>   | --- | --- |\n>   | 1 | 2 |\n", "1", ">   "],
      ["pipeless", "A | B\n--- | ---\n1 | 2\n", "1", ""],
    ];

    for (const [label, source, needle, expectedPrefix] of samples) {
      const { field } = open(source);
      const view = editorOf(field);
      const table = findEditorTableAt(view.state, source.indexOf(needle));
      expect([label, table?.continuationPrefix]).toEqual([label, expectedPrefix]);
      close();
    }
  });

  test("ignores table-like syntax in code fences, indented code, HTML blocks, frontmatter and Obsidian comments", () => {
    const cases: Array<[string, string, string]> = [
      ["backtick fence", "```\n| a | b |\n| --- | --- |\n| 1 | 2 |\n```\n", "1"],
      ["tilde fence", "~~~\n| a | b |\n| --- | --- |\n| 1 | 2 |\n~~~\n", "1"],
      ["quoted fence", "> ```\n> | a | b |\n> | --- | --- |\n> | 1 | 2 |\n> ```\n", "1"],
      ["list fence", "- ```\n  | a | b |\n  | --- | --- |\n  | 1 | 2 |\n  ```\n", "1"],
      ["indented code", "    | a | b |\n    | --- | --- |\n    | 1 | 2 |\n", "1"],
      ["frontmatter", "---\nnote: |\n  | a | b |\n  | --- | --- |\n---\n", "a"],
      ["multiline Obsidian comment", "%%\n| a | b |\n| --- | --- |\n| 1 | 2 |\n%%\n", "1"],
      ["unclosed Obsidian comment", "%%\n| a | b |\n| --- | --- |\n| 1 | 2 |\n", "1"],
      ["HTML comment", "<!--\n| a | b |\n| --- | --- |\n| 1 | 2 |\n-->\n", "1"],
      ["HTML block div", "<div>\n| a | b |\n| --- | --- |\n| 1 | 2 |\n</div>\n", "1"],
      ["HTML block pre", "<pre>\n\n| a | b |\n| --- | --- |\n</pre>\n", "a"],
      ["HTML type 7 span", "<span>\n| a | b |\n| --- | --- |\n</span>\n", "a"],
    ];

    for (const [label, source, needle] of cases) {
      const { field } = open(source);
      const view = editorOf(field);
      expect([label, findEditorTableAt(view.state, source.indexOf(needle))]).toEqual([label, null]);
      close();
    }

    // Blank line ends Type 6 HTML block, so a table after it is found.
    const afterDiv = "<div>\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n</div>\n";
    const { field } = open(afterDiv);
    expect(findEditorTableAt(editorOf(field).state, afterDiv.indexOf("1"))).not.toBeNull();
  });

  test("stops a quoted table before a standalone Obsidian comment line", () => {
    const source = "> | A | B |\n> | --- | --- |\n> %% note %%\n";
    const { field } = open(source);
    const view = editorOf(field);
    expect(findEditorTableAt(view.state, source.indexOf("A"))?.body).toHaveLength(0);
    expect(findEditorTableAt(view.state, source.indexOf("note"))).toBeNull();
  });
});

describe("Keyboard navigation and edits in tables", () => {
  test("Tab and Shift+Tab select adjacent cells, Tab in last cell adds a row, Enter moves down or leaves below", async () => {
    const source = "| Name | Role |\n| --- | --- |\n| Mira | Scout |\n";
    const { field, surface, user } = open(source);

    // Tab from Name selects Role.
    selectNoteText(field, source.indexOf("Name"));
    await user.keyboard("{Tab}");
    let [start, end] = noteSelection(field);
    expect(noteText(field).slice(start, end)).toBe("Role");

    // Tab from Role jumps over delimiter to Mira.
    await user.keyboard("{Tab}");
    [start, end] = noteSelection(field);
    expect(noteText(field).slice(start, end)).toBe("Mira");

    // Shift+Tab returns to Role.
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    [start, end] = noteSelection(field);
    expect(noteText(field).slice(start, end)).toBe("Role");

    // Enter from Role goes down to Scout.
    await user.keyboard("{Enter}");
    [start, end] = noteSelection(field);
    expect(noteText(field).slice(start, end)).toBe("Scout");

    // Tab in the last cell (Scout) appends a new row as one undo step.
    await user.keyboard("{Tab}");
    expect(noteText(field)).toBe("| Name | Role |\n| --- | --- |\n| Mira | Scout |\n|  |  |\n");

    // Enter in the last row leaves the table below it.
    await user.keyboard("{Enter}");
    const [afterLeave] = noteSelection(field);
    expect(tableStateOf(surface)?.inTable).toBe(false);
    expect(afterLeave).toBe(noteText(field).length);

    // Undo takes back the line below, then the added row in one step; redo brings it back.
    undo(editorOf(field));
    undo(editorOf(field));
    expect(noteText(field)).toBe(source);
    redo(editorOf(field));
    expect(noteText(field)).toBe("| Name | Role |\n| --- | --- |\n| Mira | Scout |\n|  |  |\n");
  });

  test("Enter in a quoted table moves down and leaves the table below it without splitting cells", async () => {
    const source = "> | Item | Cost |\n> | --- | --- |\n> | Ale | 2 cp |";
    const { field, surface, user } = open(source);

    selectNoteText(field, source.indexOf("Item"));
    await user.keyboard("{Enter}");
    const [start, end] = noteSelection(field);
    expect(noteText(field).slice(start, end)).toBe("Ale");

    await user.keyboard("{Enter}");
    expect(noteText(field)).toBe("> | Item | Cost |\n> | --- | --- |\n> | Ale | 2 cp |\n> \n> ");
    expect(tableStateOf(surface)?.inTable).toBe(false);
  });

  test.each([
    ["at the end of the note", "| A |\n| --- |\n| x |", "| A |\n| --- |\n| x |\n\nProse"],
    ["before a last line break", "| A |\n| --- |\n| x |\n", "| A |\n| --- |\n| x |\n\nProse"],
    ["above other text", "| A |\n| --- |\n| x |\n\nAfter", "| A |\n| --- |\n| x |\n\nProseAfter"],
    ["right above a heading", "| A |\n| --- |\n| x |\n## Next", "| A |\n| --- |\n| x |\n\nProse\n## Next"],
    ["in a quote", "> | A |\n> | --- |\n> | x |\n>\n> After", "> | A |\n> | --- |\n> | x |\n>\n> ProseAfter"],
  ])("text typed after leaving a table %s is not a row of it", async (_where, source, expected) => {
    const { field, user } = open(source);
    await typeNoteText(user, field, "{Enter}Prose", source.indexOf("x"));
    expect(noteText(field)).toBe(expected);
    expect(findEditorTableAt(editorOf(field).state, expected.indexOf("Prose"))).toBeNull();
  });

  test("Enter and Tab move between cells when the header stands on a list item's line", async () => {
    const source = "- | A | B |\n  | --- | --- |\n  | x | y |\n";
    const { field, user } = open(source);
    await typeNoteText(user, field, "{Tab}{Enter}", source.indexOf("A"));
    expect(noteText(field)).toBe(source);
    expect(noteText(field).slice(...noteSelection(field))).toBe("y");
  });

  test("Escape then Tab leaves the editor even from inside a table", async () => {
    const source = "| A | B |\n| --- | --- |\n| 1 | 2 |\n";
    const { field, user } = open(source);
    await typeNoteText(user, field, "{Escape}", source.indexOf("1"));
    expect(fireEvent.keyDown(field, { key: "Tab", keyCode: 9 })).toBe(true);
    expect(noteText(field)).toBe(source);
  });

  test("preserves BOM, CRLF and mixed line breaks outside edited cells across edits and undo", () => {
    const source = "\uFEFFIntro\r\n\n| A | B |\r\n| --- | --- |\n| 1 | 2 |\r\nOutro";
    const { field, surface } = open(source);

    selectNoteText(field, noteText(field).indexOf("B"));
    expect(runTableCommand(surface, { kind: "deleteColumn" })).toEqual({ ok: true, value: undefined });
    expect(surface.source()).toBe("\uFEFFIntro\r\n\n| A |\r\n| --- |\n| 1 |\r\nOutro");

    // One undo step restores the exact original bytes including mixed line breaks and BOM.
    undo(editorOf(field));
    expect(surface.source()).toBe(source);
  });

  test("does nothing while readOnly or composing", async () => {
    const source = "| A | B |\n| --- | --- |\n| 1 | 2 |\n";
    const { field, surface, user } = open(source, { readOnly: true });
    selectNoteText(field, source.indexOf("2"));
    await user.keyboard("{Tab}");
    expect(noteText(field)).toBe(source);
    expect(runTableCommand(surface, { kind: "insertRow", position: "below" }).ok).toBe(false);
    close();

    const active = open(source);
    selectNoteText(active.field, source.indexOf("1"));
    composeNoteText(active.field, "x");
    expect(runTableCommand(active.surface, { kind: "insertRow", position: "below" }).ok).toBe(false);
    expect(insertTableIn(active.surface).ok).toBe(false);
  });
});

describe("Insert table command", () => {
  test("inserts a 2-column, 2-row table at an empty line or below the caret's line with a blank line before it", () => {
    // At line 1 (empty)
    let ctx = open("");
    expect(insertTableIn(ctx.surface)).toEqual({ ok: true, value: undefined });
    expect(noteText(ctx.field)).toBe("| Column 1 | Column 2 |\n| --- | --- |\n|  |  |");
    let [s, e] = noteSelection(ctx.field);
    expect(noteText(ctx.field).slice(s, e)).toBe("Column 1");
    undo(editorOf(ctx.field));
    expect(noteText(ctx.field)).toBe("");
    close();

    // Below a non-empty line
    ctx = open("Session notes");
    selectNoteText(ctx.field, 4);
    expect(insertTableIn(ctx.surface)).toEqual({ ok: true, value: undefined });
    expect(noteText(ctx.field)).toBe("Session notes\n\n| Column 1 | Column 2 |\n| --- | --- |\n|  |  |");
    close();

    // Text right below stays text, not a row of the new table
    for (const [source, caret] of [["first\nsecond", 2], ["top\n\nsecond", 4]] as const) {
      ctx = open(source);
      selectNoteText(ctx.field, caret);
      expect(insertTableIn(ctx.surface).ok).toBe(true);
      expect(noteText(ctx.field)).toMatch(/\|  \|  \|\n\nsecond$/);
      close();
    }

    // Refused inside code or inside an existing table
    ctx = open("```\ncode\n```");
    selectNoteText(ctx.field, 5);
    expect(tableStateOf(ctx.surface)?.insertTableDisabledReason).toMatch(/code/i);
    expect(insertTableIn(ctx.surface).ok).toBe(false);
    close();

    ctx = open("| A | B |\n| --- | --- |\n| 1 | 2 |");
    selectNoteText(ctx.field, 2);
    expect(tableStateOf(ctx.surface)?.insertTableDisabledReason).toMatch(/table/i);
    expect(insertTableIn(ctx.surface).ok).toBe(false);
  });
});

describe("Insert round command", () => {
  test("inserts a paired round block at the caret or around a selection as one undo step and keeps CRLF", () => {
    // At caret in a CRLF note
    let ctx = open("Intro.\r\nOutro.\r\n");
    selectNoteText(ctx.field, "Intro.\n".length);
    expect(insertRoundIn(ctx.surface)).toEqual({ ok: true, value: undefined });
    const [s, e] = noteSelection(ctx.field);
    expect(noteText(ctx.field).slice(s, e)).toBe("Round");
    expect(ctx.surface.source()).toContain("Intro.\r\n\r\n> [!pair] Round\r\n> > [!round] Round\r\n");
    undo(editorOf(ctx.field));
    expect(ctx.surface.source()).toBe("Intro.\r\nOutro.\r\n");
    close();

    // Wrapping a selection keeps untouched bytes outside the selection and undoes in one step
    ctx = open("Before.\nThe crowd falls silent.\nAfter.");
    const selStart = "Before.\n".length;
    const selEnd = selStart + "The crowd falls silent.".length;
    selectNoteText(ctx.field, selStart, selEnd);
    expect(insertRoundIn(ctx.surface)).toEqual({ ok: true, value: undefined });
    expect(noteText(ctx.field)).toBe(
      [
        "Before.",
        "",
        "> [!pair] Round",
        "> > [!round] Round",
        "> > The crowd falls silent.",
        ">",
        "> > [!ruling] Ruling",
        "> > ",
        "",
        "After.",
      ].join("\n"),
    );
    undo(editorOf(ctx.field));
    expect(noteText(ctx.field)).toBe("Before.\nThe crowd falls silent.\nAfter.");
    close();
  });

  test("refuses a caret or a cut in a table and code in a list, and takes a whole table", () => {
    const table = "| A | B |\n| --- | --- |\n| 1 | 2 |";
    const note = `Intro\n\n${table}\n\n- item\n\n      code here\n`;
    const { field, surface } = open(note);
    const at = note.indexOf(table);
    for (const [from, to, reason] of [
      [at + 2, at + 2, /table/], [note.indexOf("| 1 |") + 2, note.indexOf("| 1 |") + 2, /table/], [0, at + 5, /table/],
      [note.indexOf("code"), note.indexOf("code") + 2, /code/],
    ] as const) {
      selectNoteText(field, from, to);
      expect(roundBlockedReasonOf(surface)).toMatch(reason);
      expect(insertRoundIn(surface).ok).toBe(false);
      expect(noteText(field)).toBe(note);
    }
    selectNoteText(field, at, at + table.length);
    expect(roundBlockedReasonOf(surface)).toBeNull();
    expect(insertRoundIn(surface).ok).toBe(true);
    expect(noteText(field)).toContain("> > | A | B |\n> > | --- | --- |\n> > | 1 | 2 |\n>\n");
    close();
  });
});

describe("Caret-move locality in a 1 MiB note (09-R2 / 09-R7)", () => {
  test("caret moves do not read the whole note as a string", async () => {
    const chunk = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Session notes line.\n";
    const repeats = Math.ceil((1024 * 1024) / chunk.length);
    const bigNote =
      chunk.repeat(Math.floor(repeats / 2)) +
      "\n| Name | Role | HP |\n| --- | --- | ---: |\n| Mira | Scout | 24 |\n\n" +
      chunk.repeat(Math.floor(repeats / 2));

    expect(bigNote.length).toBeGreaterThan(1024 * 1024);
    const { field, surface } = open(bigNote);
    const tablePos = bigNote.indexOf("Mira");

    // CodeMirror parses in time slices. Warm the whole range before measuring caret moves.
    const view = editorOf(field);
    await waitFor(() => expect(forceParsing(view, tablePos + 200)).toBe(true));
    selectNoteText(field, tablePos);
    expect(tableStateOf(surface)?.inTable).toBe(true);

    const docToString = vi.spyOn(view.state.doc, "toString");
    const offsets = [
      tablePos,
      tablePos + 7,
      tablePos + 15,
      tablePos - 100,
      tablePos + 200,
    ];
    for (const target of offsets) {
      selectNoteText(field, target);
      const state = tableStateOf(surface);
      expect(state?.inTable).toBe(target >= tablePos && target <= tablePos + 15);
    }
    expect(docToString).not.toHaveBeenCalled();
  });
});

test("A template targets the chosen missing cell even when several share one offset", async () => {
  const source = "| A | B | C |\r\n| --- | --- | --- |\r\n| x |";
  const { surface, field, user } = open(source);
  await typeNoteText(user, field, "{Tab}", noteText(field).indexOf("x"));
  const previous = templateTarget(surface);
  await user.keyboard("{Tab}");
  expect(previous.insert("wrong")).toMatch(/selection/i);
  expect(surface.source()).toBe(source);
  expect(templateTarget(surface).insert("a|b\nc")).toBeNull();
  expect(surface.source()).toBe(source + "  | a\\|b<br>c |");
  const end = noteText(field).length - 2;
  expect(noteSelection(field)).toEqual([end, end]);
  undo(editorOf(field));
  expect(surface.source()).toBe(source);
});

describe("Find and Replace in a grid", () => {
  const source = "\uFEFFMira | Tor\r\n\r\n| Name | Ally |\n| --- | --- |\r\n| Mira | Tor |\r\n| Mira |\r\n";
  async function searchFor(term: string, options: { sourceMode?: boolean; note?: string; replacement?: string } = {}) {
    const { sourceMode = false, note = source, replacement = "Ash|Oak" } = options;
    const { field, parent, user, surface } = open(note, { sourceMode });
    await typeNoteText(user, field, "{Control>}h{/Control}", 0);
    await user.click(parent.querySelector("[aria-label='Find']")!);
    await user.keyboard(term + "{Enter}");
    await user.click(parent.querySelector("[aria-label='Replace with']")!);
    if (replacement) await user.keyboard(replacement);
    return { field, parent, user, surface, all: parent.querySelector("[aria-label='Replace all matches']")! };
  }

  test("Replace all escapes only the matches in cells and keeps a short row short on reload", async () => {
    const { field, user, surface, all } = await searchFor("Mira");
    await user.click(all);
    const saved = surface.source();
    expect(saved).toBe(source.replace("Mira", "Ash|Oak").replaceAll("Mira", "Ash\\|Oak"));
    undo(editorOf(field));
    expect(surface.source()).toBe(source);
    close();
    const reloaded = open(saved).field;
    const table = findEditorTableAt(editorOf(reloaded).state, noteText(reloaded).lastIndexOf("Ash"));
    expect(table?.rows.map(row => row.cells.length)).toEqual([2, 2, 1]);
  });

  test("Replace via Enter selects the next match after the escaped pipe", async () => {
    const { field, user, surface } = await searchFor("Mira");
    await user.keyboard("{F3}{Enter}");
    expect(surface.source()).toBe(source.replace("| Mira", "| Ash\\|Oak"));
    const start = noteText(field).lastIndexOf("Mira");
    expect(noteSelection(field)).toEqual([start, start + 4]);
    undo(editorOf(field));
    expect(surface.source()).toBe(source);
  });

  test("Replacing the only match selects the entire serialized replacement", async () => {
    const { field, user, surface, parent } = await searchFor("Ally");
    await user.click(parent.querySelector("[aria-label='Replace this match']")!);
    expect(surface.source()).toBe(source.replace("Ally", "Ash\\|Oak"));
    const start = noteText(field).indexOf("Ash");
    expect(noteSelection(field)).toEqual([start, start + "Ash\\|Oak".length]);
  });

  test("Replace all also protects a grid far below the visible lines", async () => {
    const paragraph = "Sail past the port at midnight. ".repeat(10) + "\n\n";
    const note = "Mira\n\n" + paragraph.repeat(800) + "| A | B |\n| --- | --- |\n| Mira | Tor |";
    const { user, surface, all } = await searchFor("Mira", { note });
    await user.click(all);
    expect(surface.source()).toBe(note.replace("Mira", "Ash|Oak").replace("Mira", "Ash\\|Oak"));
  });

  test("Wrapping to a replacement that still starts with the match selects all of it", async () => {
    const { field, user, surface } = await searchFor("Ally", { replacement: "Ally|Oak" });
    await user.keyboard("{Enter}");
    const from = noteText(field).indexOf("Ally");
    expect(noteSelection(field)).toEqual([from, from + "Ally\\|Oak".length]);
    await user.keyboard("{Enter}");
    expect(surface.source()).toBe(source.replace("Ally", "Ally\\|Oak"));
    expect(noteSelection(field)).toEqual([from, from + 4]);
  });

  test("Emptying the first header keeps the caret inside the new leading pipe", async () => {
    const { field, user, surface } = await searchFor("Name", { note: "Name | Ally\n--- | ---\nRen | Tor", replacement: "" });
    await user.keyboard("{Enter}");
    expect(surface.source()).toBe("|  | Ally\n--- | ---\nRen | Tor");
    expect(noteSelection(field)).toEqual([2, 2]);
  });

  test("A match across columns stops the entire replacement, including earlier prose", async () => {
    const { parent, user, surface, all } = await searchFor("Mira | Tor");
    await user.click(all);
    expect(surface.source()).toBe(source);
    expect(parent.querySelector("[role=alert]")).toHaveTextContent(/table/i);
  });

  test("Source mode can still replace a separator", async () => {
    const { user, surface, all } = await searchFor("Mira | Tor", { sourceMode: true });
    await user.click(all);
    expect(surface.source()).toBe(source.replaceAll("Mira | Tor", "Ash|Oak"));
  });
});
