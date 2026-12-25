/**
 * Reads, selects and types in the Notes text editor. Its text box is not a form field, so
 * `toHaveValue`, `setSelectionRange` and `user.type` do not work on it. Importing this file also
 * loads the editor, which the app does when a note is first edited.
 */
import { act, fireEvent } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { EditorView } from "@codemirror/view";
import { loadSurface } from "src/pages/Notes/components/NoteEditor/surface/loadSurface.js";

// jsdom has no layout: text measures nothing, and every point of it is at the origin.
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

await loadSurface();

/** The editor whose text box is `field`. */
export function editorOf(field: HTMLElement): EditorView {
  const view = EditorView.findFromDOM(field);
  if (!view) throw new Error("This element is not a note's text box");
  return view;
}

/** The text as the editor holds it, folded and previewed parts included. */
export const noteText = (field: HTMLElement) => editorOf(field).state.doc.toString();

export function noteSelection(field: HTMLElement): [start: number, end: number] {
  const { from, to } = editorOf(field).state.selection.main;
  return [from, to];
}

export function selectNoteText(field: HTMLElement, start: number, end = start) {
  act(() => {
    field.focus();
    editorOf(field).dispatch({ selection: { anchor: start, head: end }, userEvent: "select" });
  });
}

/** Types over a range, or at the end of the text, with `userEvent.keyboard`'s syntax for keys. */
export async function typeNoteText(user: UserEvent, field: HTMLElement, typed: string, start = noteText(field).length, end = start) {
  selectNoteText(field, start, end);
  // Typing over several lines leaves empty ones behind in user-event's DOM, which no browser does.
  if (noteText(field).slice(start, end).includes("\n")) await user.keyboard("{Backspace}");
  await user.keyboard(typed);
}

/** Replaces the whole text in one edit. */
export function setNoteText(field: HTMLElement, text: string) {
  const view = editorOf(field);
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: view.state.toText(text) }, userEvent: "input" }));
}

/** Composes `text` at the caret as an input method does; the returned function ends the composition. */
export async function composeNoteText(field: HTMLElement, text: string): Promise<() => Promise<void>> {
  const view = editorOf(field);
  fireEvent.compositionStart(field);
  const { node, offset } = view.domAtPos(view.state.selection.main.head);
  await act(async () => {
    const typed = document.createTextNode(text);
    if (node instanceof Text) node.parentNode!.insertBefore(typed, node.splitText(offset));
    else node.insertBefore(typed, node.childNodes[offset] ?? null);
    document.getSelection()!.collapse(typed, text.length);
    await Promise.resolve();
  });
  return async () => {
    fireEvent.compositionEnd(field);
    await act(() => new Promise(resolve => { setTimeout(resolve, 30); }));
  };
}
