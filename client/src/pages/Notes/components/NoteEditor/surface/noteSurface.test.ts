import { foldedRanges, foldCode } from "@codemirror/language";
import { redo, undo } from "@codemirror/commands";
import { fireEvent } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { composeNoteText, editorOf, noteSelection, noteText, selectNoteText, typeNoteText } from "src/test/noteText.js";
import { createEditorPlace, type SurfaceEvents, type SurfaceSettings } from "../../../services/noteSurface.js";
import { createNoteSurface } from "./noteSurface.js";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

let close = () => undefined as void;
beforeEach(() => { document.body.replaceChildren(); });
afterEach(() => close());

function open(source: string, given: Partial<SurfaceSettings> = {}, handlers: Partial<SurfaceEvents> = {}) {
  const place = createEditorPlace();
  const events = {
    edited: vi.fn<SurfaceEvents["edited"]>(), selected: vi.fn(), keyPressed: () => false, pasted: () => false, typing: () => false,
    composing: vi.fn<SurfaceEvents["composing"]>(), scrolled: vi.fn(), editCue: vi.fn<SurfaceEvents["editCue"]>(), insertReference: vi.fn(), editReference: vi.fn<SurfaceEvents["editReference"]>(), describePicture: vi.fn<SurfaceEvents["describePicture"]>(), slot: vi.fn<SurfaceEvents["slot"]>(), ...handlers,
  };
  place.events.current = events;
  const settings: SurfaceSettings = { readOnly: false, lineEnding: "\n", sourceMode: false, imageFor: () => undefined, attributes: {}, ...given };
  const parent = document.body.appendChild(document.createElement("div"));
  const surface = createNoteSurface(parent, place, source, settings);
  close = () => surface.destroy();
  const field = surface.element;
  /** Lines as shown: chips and hidden parts instead of the text they stand for. */
  const shown = () => [...parent.querySelectorAll(".cm-line")].map(line => line.textContent);
  return { surface, place, events, settings, parent, field, shown, user: userEvent.setup() };
}

const at = (text: string) => {
  const caret = text.indexOf("|");
  return { text: text.replace("|", ""), caret };
};
const marked = (field: HTMLElement) => {
  const [start] = noteSelection(field);
  return noteText(field).slice(0, start) + "|" + noteText(field).slice(start);
};

test.each([
  ["a bullet", "- one|", "- one\n- |"],
  ["a nested bullet, in its middle", "- one\n    * tw|o", "- one\n    * tw\n    * |o"],
  ["a task, unticked", "- [x] done|", "- [x] done\n- [ ] |"],
  ["a numbered item", "9. nine|", "9. nine\n10. |"],
  ["a quote", "> said|", "> said\n> |"],
  ["a list in a quote", "> - a|", "> - a\n> - |"],
  ["an empty item, which it ends", "- one\n- |", "- one\n|"],
  ["an empty task, which it ends", "- [ ] a\n- [ ] |", "- [ ] a\n|"],
  ["an empty quote line, which it ends", "> a\n> |", "> a\n|"],
  ["ordinary text, whose spaces stay", "  text  |", "  text  \n|"],
  ["a line in a code block that looks like a list", "```\n- a|\n```", "```\n- a\n|\n```"],
])("Enter continues %s.", async (_name, before, after) => {
  const { text, caret } = at(before);
  const { field, user } = open(text);
  await typeNoteText(user, field, "{Enter}", caret);
  expect(marked(field)).toBe(after);
});

test("Tab and Shift+Tab move list lines a level; elsewhere, and after Escape, Tab leaves the editor.", async () => {
  const { field, user } = open("1. one\n2. two\n\nplain");
  const after = document.body.appendChild(document.createElement("button"));
  await typeNoteText(user, field, "{Tab}", 9);
  expect(noteText(field)).toBe("1. one\n   2. two\n\nplain");
  await user.keyboard("{Shift>}{Tab}{/Shift}");
  expect(noteText(field)).toBe("1. one\n2. two\n\nplain");

  await typeNoteText(user, field, "{Tab}");
  expect(noteText(field)).toBe("1. one\n2. two\n\nplain");
  expect(after).toHaveFocus();

  // CodeMirror tells this Tab by its key code, which user-event does not send.
  await typeNoteText(user, field, "{Escape}", 9);
  expect(fireEvent.keyDown(field, { key: "Tab", keyCode: 9 })).toBe(true);
  expect(noteText(field)).toBe("1. one\n2. two\n\nplain");
  field.blur();
  // Back in the text, Tab indents again.
  await typeNoteText(user, field, "{Tab}", 9);
  expect(noteText(field)).toContain("\n   2. two");
});

test("Ctrl+B and Ctrl+I mark the selection or the word at the caret, and take the marks off again.", async () => {
  const { field, user } = open("An old door creaks");
  await typeNoteText(user, field, "{Control>}b{/Control}", 5);
  expect(noteText(field)).toBe("An **old** door creaks");
  await user.keyboard("{Control>}i{/Control}");
  expect(noteText(field)).toBe("An ***old*** door creaks");
  await user.keyboard("{Control>}b{/Control}");
  expect(noteText(field)).toBe("An *old* door creaks");
  await user.keyboard("{Control>}i{/Control}");
  expect(noteText(field)).toBe("An old door creaks");

  await typeNoteText(user, field, "{Control>}b{/Control}", 3, 12);
  expect(noteText(field)).toBe("An **old door** creaks");
  const [start, end] = noteSelection(field);
  expect(noteText(field).slice(start, end)).toBe("old door");
  await user.keyboard("{Control>}b{/Control}");
  expect(noteText(field)).toBe("An old door creaks");
});

const cues = "\uFEFFHear %%ttrpg Bell :: sfx:41%% and the %%ttrpg[%%old door%%ttrpg] :: sfx:7%% open.\r\n%%ttrpg Broken%%\r\nend";

test("A cue shows as a chip with its label, an invalid one as its text; at the caret the text shows with Edit and nothing is started.", () => {
  const { field, shown, parent, events } = open(cues);
  expect(shown()).toEqual(["Hear Bell and the old door open.", "%%ttrpg Broken%%", "end"]);
  expect(events.slot).toHaveBeenCalledWith(expect.any(HTMLElement), { kind: "icons", effects: ["sfx"] });

  selectNoteText(field, noteText(field).indexOf("Bell"));
  expect(shown()[0]).toBe("Hear %%ttrpg Bell :: sfx:41%%Edit and the old door open.");
  parent.querySelector<HTMLElement>("button[aria-label='Edit action Bell']")!.click();
  const from = noteText(field).indexOf("%%ttrpg Bell");
  expect(events.editCue).toHaveBeenCalledWith({ from, to: from + "%%ttrpg Bell :: sfx:41%%".length }, expect.any(HTMLElement));

  selectNoteText(field, noteText(field).indexOf("Broken"));
  expect(shown()[0]).toBe("Hear Bell and the old door open.");
  expect(shown()[1]).toMatch(/^%%ttrpg Broken%%Invalid action: ./);
  expect(events.edited).not.toHaveBeenCalled();
});

test("Copying across a chip copies its source, and copying nothing leaves the clipboard alone.", async () => {
  const { field, user } = open(cues);
  await navigator.clipboard.writeText("kept");
  selectNoteText(field, 2);
  await user.copy();
  expect(await navigator.clipboard.readText()).toBe("kept");
  const line = noteText(field).split("\n")[0]!;
  selectNoteText(field, 0, line.length);
  expect((await user.copy())!.getData("text/plain")).toBe(line);
});

test("A picture stands under a line that holds only its link; a missing one is named and other embeds stay text.", () => {
  const { parent, events, surface, settings } = open("![[Map.png]]\nsee ![[Map.png]]\n![[Gone.png]]\n![[Some note]]\n![](Map.png)", {
    imageFor: (_embed, target) => (target === "Map.png" ? "Prep/Map.png" : target === "Gone.png" ? null : undefined),
  });
  const pictures = () => vi.mocked(events.slot).mock.calls.flatMap(([, slot]) => (slot?.kind === "picture" ? [slot.path] : []));
  expect(pictures()).toEqual(["Prep/Map.png", "Prep/Map.png"]);
  expect(parent).toHaveTextContent("No picture “Gone.png” in the vault");

  surface.configure({ ...settings, sourceMode: true });
  expect(parent).not.toHaveTextContent("No picture");
});

test("Source mode shows every cue as its text and changes no byte.", () => {
  const { surface, settings, shown, field } = open(cues);
  surface.configure({ ...settings, sourceMode: true });
  expect(shown()).toEqual(noteText(field).split("\n"));
  expect(surface.source()).toBe(cues);
  surface.configure(settings);
  expect(shown()[0]).toBe("Hear Bell and the old door open.");
});

test("A heading folds to the next heading of its level, and moving the caret into the fold opens it.", () => {
  const text = "# A\nin a\n## B\nin b\n# C\nin c";
  const { field, surface } = open(text);
  const view = editorOf(field);
  const folded = () => {
    const ranges: string[] = [];
    foldedRanges(view.state).between(0, text.length, (from, to) => { ranges.push(text.slice(from, to)); });
    return ranges;
  };
  selectNoteText(field, 0);
  expect(foldCode(view)).toBe(true);
  expect(folded()).toEqual(["\nin a\n## B\nin b"]);
  surface.placeCaretAtLine(4, null, true);
  expect(folded()).toEqual([]);
  expect(noteSelection(field)[0]).toBe(text.indexOf("in b"));
});

test("Find steps through the matches, Replace all is one undo step, and Escape gives the caret back.", async () => {
  const { field, parent, user, surface } = open("a cat\r\nA cat\r\nno dog");
  await typeNoteText(user, field, "{Control>}h{/Control}", 0);
  const find = parent.querySelector<HTMLInputElement>("[aria-label='Find']")!;
  await user.click(find);
  await user.keyboard("cat{Enter}");
  expect(noteSelection(field)).toEqual([2, 5]);
  expect(parent.querySelector("[role=status]")).toHaveTextContent("1 of 2");
  await user.click(parent.querySelector("[aria-label='Replace with']")!);
  await user.keyboard("crow");
  await user.click(parent.querySelector("[aria-label='Replace all matches']")!);
  expect(surface.source()).toBe("a crow\r\nA crow\r\nno dog");
  await user.click(find);
  await user.keyboard("{Escape}");
  expect(parent.querySelector("[role=search]")).toBeNull();
  expect(field).toHaveFocus();
  undo(editorOf(field));
  expect(surface.source()).toBe("a cat\r\nA cat\r\nno dog");
});

test("An inserted action is one undo step; a text from outside is none and ends what could be undone.", async () => {
  const { field, surface, user } = open("one\r\ntwo\n");
  await typeNoteText(user, field, "x");
  surface.editSource("one\r\n%%ttrpg Bell :: sfx:41%%\ntwo\nx");
  await user.keyboard("y");
  undo(editorOf(field));
  undo(editorOf(field));
  expect(surface.source()).toBe("one\r\ntwo\nx");
  redo(editorOf(field));
  expect(surface.source()).toBe("one\r\n%%ttrpg Bell :: sfx:41%%\ntwo\nx");

  surface.adopt("from disk\r\n");
  expect(undo(editorOf(field))).toBe(false);
  expect(surface.source()).toBe("from disk\r\n");
});

test("The undo history, caret, text and open Find outlive a move to another view.", async () => {
  const { field, place, surface, settings, user } = open("one");
  await typeNoteText(user, field, " two");
  await user.keyboard("{Control>}f{/Control}");
  expect(document.activeElement).toHaveAccessibleName("Find");
  surface.destroy();
  const parent = document.body.appendChild(document.createElement("div"));
  const again = createNoteSurface(parent, place, "one two", settings);
  close = () => again.destroy();
  expect(noteSelection(again.element)).toEqual([7, 7]);
  // The open Find comes along, but does not take the focus.
  expect(parent.querySelector("[aria-label='Find']")).not.toBeNull();
  expect(parent).not.toContainElement(document.activeElement as HTMLElement);
  undo(editorOf(again.element));
  expect(again.source()).toBe("one");
});

test("A read-only editor takes no key, command or replacement, and still copies.", async () => {
  const { field, surface, settings, user } = open("- cat");
  surface.configure({ ...settings, readOnly: true });
  await typeNoteText(user, field, "{Enter}{Tab}{Control>}b{/Control}{Backspace}");
  expect(noteText(field)).toBe("- cat");
  selectNoteText(field, 0, 5);
  expect((await user.copy())!.getData("text/plain")).toBe("- cat");
});

test("While text is composed beside a chip, no chip is drawn anew; the edit is reported once it ends.", async () => {
  const { field, parent, events, surface } = open("%%ttrpg Bell :: sfx:41%% \nend");
  selectNoteText(field, noteText(field).indexOf("\n"));
  const chip = parent.querySelector("[data-form]");
  const end = await composeNoteText(field, "に");
  expect(events.composing).toHaveBeenLastCalledWith(true);
  expect(surface.isComposing()).toBe(true);
  expect(vi.mocked(events.edited).mock.calls.every(([edit]) => edit.composing)).toBe(true);
  expect(parent.querySelector("[data-form]")).toBe(chip);
  await end();
  expect(events.composing).toHaveBeenLastCalledWith(false);
  expect(surface.source()).toBe("%%ttrpg Bell :: sfx:41%% に\nend");
});

test("An editor that comes back after Source was switched elsewhere shows its text in the new way.", () => {
  const { place, surface, settings, shown } = open(cues);
  expect(shown()[0]).toBe("Hear Bell and the old door open.");
  surface.destroy();
  const parent = document.body.appendChild(document.createElement("div"));
  const again = createNoteSurface(parent, place, cues, { ...settings, sourceMode: true });
  close = () => again.destroy();
  expect(parent.querySelector("[data-form]")).toBeNull();
});

test("A replacement with Windows breaks puts the caret behind it.", () => {
  const { field, surface } = open("one");
  surface.replace(3, 3, "\r\ntwo");
  expect(surface.source()).toBe("one\ntwo");
  expect(noteSelection(field)).toEqual([7, 7]);
});

test("An embed the app never shows as a picture says nothing under its line.", () => {
  const { parent } = open("![[Plan.svg]]\nend");
  expect(parent).not.toHaveTextContent("Looking for");
});

test("A link shows its words and keeps its syntax back until the caret or a selection end touches it.", () => {
  const source = [
    "ask [[Crew/Captain#Secrets|the captain]] now", "[[Harbor#Market]] [[#Docks]] ![[Log#^id]]", "[words](note.md) [site](https://a.example) <https://b.example>",
    "| [[Captain\\|the captain]] |", "![[Map.png]] `[[code]]` %%[[comment]]%% [picture](Map.png)", "end",
  ].join("\n");
  const { field, shown, settings, surface } = open(source, { imageFor: () => undefined });
  const closed = [
    "ask the captain now", "Harbor Docks Log", "words site <https://b.example>",
    "| the captain |", "![[Map.png]] `[[code]]` %%[[comment]]%% [picture](Map.png)", "end",
  ];
  selectNoteText(field, source.indexOf("end"));
  expect(shown()).toEqual(closed);

  for (const touch of [source.indexOf("[["), source.indexOf("]]") + 2]) {
    selectNoteText(field, touch);
    expect(shown()[0]).toBe("ask [[Crew/Captain#Secrets|the captain]] now");
    expect(shown()[1]).toBe(closed[1]);
  }
  // Either end of a selection opens its link.
  for (const [anchor, head] of [[source.indexOf("words") + 1, source.indexOf("end")], [source.indexOf("end"), source.indexOf("words") + 1]]) {
    selectNoteText(field, anchor!, head);
    expect(shown()[2]).toBe("[words](note.md) site <https://b.example>");
    selectNoteText(field, source.indexOf("end"));
  }

  surface.configure({ ...settings, sourceMode: true });
  expect(shown()).toEqual(source.split("\n"));
  expect(surface.source()).toBe(source);
});

test("A missing link looks different, a link to no file the app opens stays text, and new lists keep caret and undo.", async () => {
  const { field, parent, surface, settings, user } = open("[[Gone]] and [[Sound.mp3]] x", { linkKind: ({ target }) => (target === "Gone" ? "missing" : null) });
  const links = () => [...parent.querySelectorAll("[data-link]")].map(link => [link.textContent, link.className]);
  await typeNoteText(user, field, "y");
  expect(links()).toEqual([["Gone", expect.stringContaining("missingLink")]]);
  surface.configure({ ...settings, linkKind: () => "link" });
  expect(links()).toEqual([["Gone", expect.stringContaining("noteLink")], ["Sound.mp3", expect.stringContaining("noteLink")]]);
  expect(noteSelection(field)[0]).toBe("[[Gone]] and [[Sound.mp3]] xy".length);
  undo(editorOf(field));
  expect(surface.source()).toBe("[[Gone]] and [[Sound.mp3]] x");
});

test("Typing in the words of a link in a long note keeps its text in sight before the note is read again.", async () => {
  const link = "[[Crew/Captain|the captain]]";
  const { field, parent, user } = open(`${link}\n${"Fog over the harbor.\n".repeat(3100)}`);
  await typeNoteText(user, field, "y", link.indexOf("captain]]"));
  expect(parent.querySelector(".cm-line")).toHaveTextContent("[[Crew/Captain|the ycaptain]]");
});
