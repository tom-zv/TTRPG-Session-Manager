/**
 * What the rest of Notes knows of the text editor. CodeMirror itself is loaded when a note is first
 * edited, so this file may import only its types.
 */
import type { EditorState, StateEffect } from "@codemirror/state";
import type { FoundReference } from "shared/domain/notes/noteReferences.js";
import type { CompendiumReferenceKind, NoteEffect } from "shared/domain/notes/types.js";
import type { AddedLine } from "shared/domain/notes/sessionLog.js";
import type { PopoverAnchor } from "src/components/Popover/Popover.js";
import { textareaValue, type LineEnding } from "../hooks/useNoteDraft.js";

/**
 * A passage handed between the rendered note and the source editor: a one-based source line, and
 * the screen position (client y) of its top, so the other view can show it at the same height.
 */
export interface Passage {
  line: number;
  top: number;
}

/** An edit made in the editor. Offsets are the document's, which are `textareaValue`'s. */
export interface SurfaceEdit {
  /** The note's text after it, with its own BOM and line breaks. */
  source: string;
  caret: number;
  /** Typed or deleted by the GM, or put in for them where they type; not a paste, a drop or an undo. */
  typing: boolean;
  /** The text a plain key press added, with nothing replaced; null for every other edit. */
  typed: string | null;
  /** Part of an unfinished IME composition. */
  composing: boolean;
}

/** A link in the text. Offsets are the document's. */
export interface EditorLink {
  /** The whole link. */
  from: number;
  to: number;
  /** The words it shows while its syntax is hidden. */
  textFrom: number;
  textTo: number;
  /** A link into the vault, as written; a link out of it has `url` instead. */
  reference?: Pick<FoundReference, "syntax" | "target" | "fragment">;
  url?: string;
}

/** How a link into the vault is shown: as one, as one to a missing file, or as no link at all. */
export type LinkKind = (reference: NonNullable<EditorLink["reference"]>) => "link" | "missing" | null;

/** A place in the text that shows something React renders. */
export type SurfaceSlot =
  | { kind: "icons"; effects: NoteEffect["type"][] }
  | { kind: "reference"; to: CompendiumReferenceKind }
  /** `describe` asks for the picture's description. */
  | { kind: "picture"; path: string; describe: () => void };

export interface SurfaceEvents {
  edited: (edit: SurfaceEdit) => void;
  /** The caret or the selection moved without an edit, or an edit left it elsewhere. */
  selected: () => void;
  /** Runs before the editor's own keys; true when it took the key. */
  keyPressed: (event: KeyboardEvent) => boolean;
  /** Runs before a paste goes into the text; true when it took the paste. */
  pasted: (event: ClipboardEvent) => boolean;
  /** Text about to replace a range; true when it was written some other way. */
  typing: (from: number, to: number, text: string) => boolean;
  composing: (active: boolean) => void;
  scrolled: () => void;
  /** Opens the action picker on the action at these offsets. */
  editCue: (range: { from: number; to: number }, button: HTMLElement | null) => void;
  /** Asks for a record of the Compendium for the selected words, or to put its name at the caret. */
  insertReference: () => void;
  /** Another record, other words or no reference for the pair at these offsets. */
  editReference: (range: { from: number; to: number }, edit: ReferenceEdit) => void;
  /** Asks for the description of the picture whose link starts at this offset. */
  describePicture: (from: number) => void;
  slot: (element: HTMLElement, slot: SurfaceSlot | null) => void;
  /** A link was clicked, or Alt+Enter pressed in it. */
  followLink?: (link: EditorLink) => void;
  /** The pointer is on a link now, or on none. */
  hoverLink?: (link: EditorLink | null) => void;
  /** A mouse button went down in the text. */
  pressed?: () => void;
}

/** What can be changed about a reference; `remove` keeps its words. */
export type ReferenceEdit = "record" | "words" | "remove";

/** What the page decides about the editor, given again whenever it changes. */
export interface SurfaceSettings {
  readOnly: boolean;
  lineEnding: LineEnding;
  /** Pictures and cue chips are off; the text shows as it is. */
  sourceMode: boolean;
  /** The vault image a link shows, `null` when the vault does not have it, `undefined` when unknown. */
  imageFor: ImageLookup;
  /** What a link into the vault leads to; without it every link but a picture's is one. */
  linkKind?: LinkKind;
  /** ARIA attributes of the text box while a suggestion list is open. */
  attributes: Record<string, string>;
}

export type ImageLookup = (embed: boolean, target: string) => string | null | undefined;

export interface NoteSurface {
  /** The text box. */
  element: HTMLElement;
  /** The note's original text as edited so far. */
  source: () => string;
  /** Offsets in what the editor shows. */
  selection: () => { start: number; end: number };
  isComposing: () => boolean;
  /** Replaces a range of the shown text as one undo step and puts the caret after it. */
  replace: (from: number, to: number, text: string, caret?: number) => void;
  /** Takes a change that was worked out on `source`, byte for byte, as one undo step. */
  editSource: (next: string, caret?: number) => void;
  /** Puts a line into the text as one undo step, wherever the caret is, and leaves caret, selection, focus and scroll alone. */
  addLine: (line: AddedLine) => void;
  /** Shows a text from outside. What was undone or could be undone before does not apply to it. */
  adopt: (source: string) => void;
  configure: (settings: SurfaceSettings) => void;
  /** Focuses the text with the caret at the start of a line, its top at `top` on screen (as near as fits). */
  placeCaretAtLine: (line: number, top: number | null, focus: boolean) => void;
  /** The passage shown: the caret's line while it is in view, otherwise the first line in view. */
  passage: () => Passage;
  /** A popup anchor at an offset. It follows the text as the editor scrolls. */
  anchorAt: (offset: number) => PopoverAnchor;
  focus: () => void;
  /** Puts the caret at an offset, in view, and takes the focus. */
  placeCaret: (offset: number) => void;
  /** Where the words of a link stand on screen, their first line only; null once scrolled out of view. */
  textBox: (from: number, to: number) => Pick<DOMRect, "left" | "right" | "top" | "bottom"> | null;
  rememberScroll: () => void;
  restoreScroll: () => void;
  destroy: () => void;
}

/**
 * Puts a whole text into the open editor, byte for byte and as one undo step. False, and nothing done,
 * while there is no editor or text is composed in it. Do not call it while the note saves or reloads.
 * On acceptance, `beforeEdit` runs before the editor reports the new text to the session.
 */
export function replaceSource(place: EditorPlace, next: string, beforeEdit?: () => void): boolean {
  const { surface } = place;
  if (!surface || surface.isComposing()) return false;
  const before = textareaValue(surface.source());
  beforeEdit?.();
  surface.editSource(next);
  // The editor tells of a change to the text it shows. Other line breaks alone are none.
  if (textareaValue(next) === before) {
    place.events.current?.edited({ source: next, caret: surface.selection().end, typing: false, typed: null, composing: false });
  }
  return true;
}

/** The editor of one edit session: what it keeps while no view shows it, such as during a move to another pane. */
export interface EditorPlace {
  surface: NoteSurface | null;
  /** Text, selection, folds and undo history of the last view. */
  state: EditorState | null;
  events: { current: SurfaceEvents | null };
  scrollTop: number;
  scroll: StateEffect<unknown> | null;
  /** Where the caret goes once the editor has loaded, and what had the focus when that was asked. */
  pending: { passage: Partial<Passage>; focused: Element | null } | null;
}

export const createEditorPlace = (): EditorPlace =>
  ({ surface: null, state: null, events: { current: null }, scrollTop: 0, scroll: null, pending: null });

/** Puts the caret at a passage and takes the focus, at once or as soon as the editor is there. */
export function showPassage(place: EditorPlace, passage: Partial<Passage>) {
  if (place.surface) place.surface.placeCaretAtLine(passage.line ?? 1, passage.top ?? null, true);
  else place.pending = { passage, focused: document.activeElement };
}
