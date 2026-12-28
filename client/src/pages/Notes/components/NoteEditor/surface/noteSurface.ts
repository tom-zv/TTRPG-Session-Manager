/** The CodeMirror editor of one note. Loaded when a note is first edited, through `loadSurface.ts`. */
import { history, historyKeymap, isolateHistory, standardKeymap } from "@codemirror/commands";
import { foldCode, unfoldCode } from "@codemirror/language";
import { Compartment, EditorState, Prec, StateEffect, StateField, type Text, type Transaction } from "@codemirror/state";
import { EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import type { AddedLine } from "shared/domain/notes/sessionLog.js";
import type { ParseResult } from "shared/domain/notes/types.js";
import { textareaValue } from "../../../hooks/useNoteDraft.js";
import type { EditorPlace, NoteSurface, SurfaceEdit, SurfaceSettings } from "../../../services/noteSurface.js";
import { markdownKeys } from "./noteCommands.js";
import { noteLanguage } from "./noteLanguage.js";
import { linkBlockedReason } from "./noteInsert.js";
import { cueAt, linkAtCaret, notePreviews, setPreviewSettings, type PreviewHost } from "./notePreviews.js";
import { noteSearch, searchKeys } from "./noteSearch.js";
import { adoptSource, editSource, fromOutside, insertInSource, lineEndingOf, noteSource, sourceOf, withLineEnding } from "./noteSource.js";
import {
  editorRoundBlockedReason,
  editorTableState,
  insertEditorRound,
  insertEditorTable,
  runEditorTableCommand,
  type EditorTableState as TableState,
  type TableCommand,
} from "./noteTable.js";
import { missingCellAt, prepareGridEdit, tableGrid } from "./noteTableGrid.js";
import { tableGuard, templateBlockedReason } from "./noteTableGuard.js";
import "./NoteSurface.module.css";

export type { TableCommand };
export interface EditorTableState extends TableState {
  insertTemplateDisabledReason: string | null;
}

const views = new WeakMap<NoteSurface, EditorView>();

const readOnly = new Compartment();
const undoHistory = new Compartment();

const setAttributes = StateEffect.define<Record<string, string>>();
const attributesField = StateField.define<Record<string, string>>({
  create: () => ({}),
  update: (value, { effects }) => effects.reduce((kept, effect) => (effect.is(setAttributes) ? effect.value : kept), value),
  provide: self => EditorView.contentAttributes.from(self),
});

interface Host extends PreviewHost {
  /** Escape was pressed: the next Tab leaves the editor instead of indenting a list. */
  tabLeaves: boolean;
  /** Under way to `syncComposing`. */
  timer: number | undefined;
  /** Where the last view stood when it was taken away with the focus in its text. */
  focusedIn: HTMLElement | null;
  /** Suppresses `report` while seeding the initial undo step of a templated draft. */
  initializing: boolean;
}

const hosts = new WeakMap<EditorPlace, Host>();

/** One host per place: the state kept through a pane move goes on calling the same one. */
function hostOf(place: EditorPlace): Host {
  let host = hosts.get(place);
  if (!host) hosts.set(place, host = { events: place.events, composing: false, tabLeaves: false, timer: undefined, focusedIn: null, initializing: false });
  return host;
}

/** Text can be composed only where the focus is, also when no `compositionend` told of its end. */
const isComposingIn = (view: EditorView) => view.compositionStarted && view.root.activeElement === view.contentDOM;

/** Follows CodeMirror's own idea of a composition, once the text of the running event is in the document. */
function syncComposing(view: EditorView, host: Host) {
  window.clearTimeout(host.timer);
  host.timer = window.setTimeout(() => {
    // Without the focus nothing is composed. CodeMirror has to hear it too, or it goes on ignoring
    // keys, and takes the text for composed again, once the focus is back.
    if (view.compositionStarted && !view.hasFocus) {
      view.contentDOM.dispatchEvent(new Event("compositionend"));
      window.clearTimeout(host.timer);
    }
    const composing = isComposingIn(view);
    if (composing === host.composing) return;
    host.composing = composing;
    host.events.current?.composing(composing);
    // The previews held back meanwhile are drawn after the next update.
    if (!composing) view.dispatch({});
  }, 0);
}

function typedText(transaction: Transaction): string | null {
  if (!transaction.isUserEvent("input.type")) return null;
  let typed: string | null = null;
  let count = 0;
  transaction.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    typed = fromA === toA ? inserted.toString() : null;
    count++;
  });
  return count === 1 ? typed : null;
}

const isTyping = (transaction: Transaction) =>
  transaction.isUserEvent("delete")
  || (transaction.isUserEvent("input") && !["input.paste", "input.drop", "input.replace", "input.tool"].some(kind => transaction.isUserEvent(kind)));

function extensions(place: EditorPlace, host: Host, source: string, settings: SurfaceSettings) {
  const { events } = place;
  const setTabLeaves = (view: EditorView, leaves: boolean) => {
    if (host.tabLeaves === leaves) return;
    host.tabLeaves = leaves;
    view.setTabFocusMode(leaves);
  };
  const composed = () => {
    if (host.composing) return;
    host.composing = true;
    events.current?.composing(true);
  };
  const report = ({ view, transactions, state, selectionSet, docChanged }: ViewUpdate) => {
    if (host.initializing) return;
    if (host.composing !== isComposingIn(view)) syncComposing(view, host);
    const edits = transactions.filter(transaction => transaction.docChanged);
    if (place.scroll && docChanged) for (const { changes } of edits) place.scroll = place.scroll?.map(changes) ?? null;
    const last = edits.at(-1);
    if (last && !edits.every(transaction => transaction.annotation(fromOutside))) {
      const edit: SurfaceEdit = {
        source: sourceOf(state),
        caret: state.selection.main.head,
        typing: isTyping(last),
        typed: edits.length === 1 ? typedText(last) : null,
        composing: host.composing || isComposingIn(view),
      };
      events.current?.edited(edit);
    }
    if (docChanged || selectionSet) events.current?.selected();
  };
  return [
    noteSource(source, settings.lineEnding),
    readOnly.of(EditorState.readOnly.of(settings.readOnly)),
    // Not every command of CodeMirror asks, and a change during a save would be left out of it.
    EditorState.changeFilter.of(transaction => !transaction.startState.readOnly || transaction.annotation(fromOutside) === true),
    undoHistory.of(history()),
    attributesField,
    noteLanguage,
    notePreviews(host, settings),
    [tableGrid(host, settings), tableGuard(host)],
    noteSearch,
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": "Note text" }),
    EditorView.updateListener.of(report),
    EditorView.inputHandler.of((view, from, to, text) =>
      !view.state.readOnly && !host.composing && events.current?.typing(from, to, text) === true),
    Prec.highest(EditorView.domEventHandlers({
      keydown: (event, view) => {
        if (!["Escape", "Tab", "Shift", "Control", "Alt", "Meta"].includes(event.key)) setTabLeaves(view, false);
        return events.current?.keyPressed(event) === true;
      },
      paste: event => events.current?.pasted(event) === true,
      // With nothing selected there is nothing to copy; CodeMirror would take the whole line.
      copy: (_event, view) => view.state.selection.main.empty,
      cut: (_event, view) => view.state.selection.main.empty,
      // A file is not text to insert. A dragged note or tab is left to the pane around the editor.
      drop: event => event.dataTransfer !== null && event.dataTransfer.files.length > 0,
    })),
    EditorView.domEventObservers({
      compositionstart: composed,
      // A composition can outlive a moment without the focus, which counted as its end.
      compositionupdate: composed,
      compositionend: (_event, view) => syncComposing(view, host),
      // A composition can also end without that event; CodeMirror notices with one of these.
      keydown: (_event, view) => { if (host.composing) syncComposing(view, host); },
      beforeinput: (_event, view) => { if (host.composing) syncComposing(view, host); },
      scroll: () => events.current?.scrolled(),
      blur: (_event, view) => {
        setTabLeaves(view, false);
        if (host.composing) syncComposing(view, host);
      },
    }),
    keymap.of([
      ...searchKeys,
      {
        key: "Escape",
        run: view => {
          setTabLeaves(view, true);
          return false;
        },
      },
      {
        key: "Alt-Enter",
        run: ({ state }) => {
          // A cue or reference at the caret keeps the key, also inside a link's words.
          const cue = cueAt(state);
          if (cue) {
            if (state.readOnly) return false;
            events.current?.editCue(cue, null);
            return true;
          }
          const link = linkAtCaret(state);
          if (link) events.current?.followLink?.(link);
          return link !== null;
        },
      },
      {
        key: "Alt-k",
        run: ({ state }) => {
          if (!state.readOnly) events.current?.insertReference();
          return true;
        },
      },
      ...markdownKeys,
      { key: "Ctrl-Shift-[", mac: "Cmd-Alt-[", run: foldCode },
      { key: "Ctrl-Shift-]", mac: "Cmd-Alt-]", run: unfoldCode },
      ...historyKeymap.filter(({ key }) => key !== "Mod-u" && key !== "Alt-u"),
      ...standardKeymap,
    ]),
  ];
}

/** One-based line of the document, kept inside it. */
const lineAt = (doc: Text, line: number) => doc.line(Math.min(Math.max(line, 1), doc.lines));

export function createNoteSurface(
  parent: HTMLElement,
  place: EditorPlace,
  source: string,
  given: SurfaceSettings,
  initialBase?: string,
): NoteSurface {
  const host = hostOf(place);
  host.composing = false;
  const kept = place.state && sourceOf(place.state) === source ? place.state : null;
  const seedFromBase = !kept && initialBase !== undefined && initialBase !== source;
  // A state kept from an earlier view has the previews of then.
  let settings = kept ? null : given;
  const initialSource = seedFromBase ? initialBase : source;
  const view = new EditorView({
    parent,
    state: kept ?? EditorState.create({ doc: textareaValue(initialSource), extensions: extensions(place, host, initialSource, given) }),
    ...(kept && place.scroll && { scrollTo: place.scroll as StateEffect<never> }),
  });
  if (seedFromBase) {
    host.initializing = true;
    try {
      view.dispatch({ ...editSource(view.state, source), selection: { anchor: 0 }, userEvent: "input.tool" });
    } finally {
      host.initializing = false;
    }
  }
  const { contentDOM: element, scrollDOM } = view;

  // Page shortcuts are single keys. A chip or its button is not a text field to them.
  view.dom.addEventListener("keydown", event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.target === element) return;
    event.stopPropagation();
  });

  const isInView = (top: number, bottom: number) => top >= scrollDOM.scrollTop && bottom <= scrollDOM.scrollTop + scrollDOM.clientHeight;
  /** Where the text starts in the scroller's own coordinates. */
  const contentTop = () => view.documentTop - scrollDOM.getBoundingClientRect().top + scrollDOM.scrollTop;

  const surface: NoteSurface = {
    element,
    source: () => sourceOf(view.state),
    selection: () => ({ start: view.state.selection.main.from, end: view.state.selection.main.to }),
    isComposing: () => host.composing || isComposingIn(view),
    replace(from, to, text, caret) {
      const insert = view.state.toText(text);
      element.focus({ preventScroll: true });
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: caret ?? from + insert.length },
        userEvent: "input.complete",
        annotations: isolateHistory.of("full"),
        scrollIntoView: true,
      });
    },
    editSource(next, caret) {
      const edit = editSource(view.state, next);
      const { changes } = view.state.update(edit);
      const anchor = caret ?? changes.mapPos(view.state.selection.main.to, 1);
      view.dispatch({ ...edit, selection: { anchor }, userEvent: "input.tool", scrollIntoView: true });
    },
    addLine: line => view.dispatch(insertInSource(view.state, line)),
    adopt(next) {
      const top = view.lineBlockAtHeight(scrollDOM.scrollTop - contentTop()).from;
      view.dispatch(adoptSource(view.state, next, [view.state.selection.main.head, top]));
      // Undoing an older edit over a newer text could bring back what the other writer replaced.
      view.dispatch({ effects: undoHistory.reconfigure([]) });
      view.dispatch({ effects: undoHistory.reconfigure(history()) });
    },
    configure(next) {
      const effects: StateEffect<unknown>[] = [];
      if (next.readOnly !== view.state.readOnly) effects.push(readOnly.reconfigure(EditorState.readOnly.of(next.readOnly)));
      if (next.sourceMode !== settings?.sourceMode || next.imageFor !== settings.imageFor || next.linkKind !== settings.linkKind) effects.push(setPreviewSettings.of(next));
      if (JSON.stringify(next.attributes) !== JSON.stringify(view.state.field(attributesField))) effects.push(setAttributes.of(next.attributes));
      settings = next;
      if (effects.length) view.dispatch({ effects });
      if (next.lineEnding !== lineEndingOf(view.state)) view.dispatch(withLineEnding(next.lineEnding));
    },
    placeCaretAtLine(line, top, focus) {
      if (focus) element.focus({ preventScroll: true });
      const { from } = lineAt(view.state.doc, line);
      const wanted = top === null ? 0 : top - scrollDOM.getBoundingClientRect().top;
      const yMargin = Math.min(Math.max(wanted, 0), scrollDOM.clientHeight / 2);
      const scroll = EditorView.scrollIntoView(from, { y: "start", yMargin });
      view.dispatch({ selection: { anchor: from }, effects: scroll, userEvent: "select" });
      // A pane that becomes active right after this goes back to here, not to where it was before.
      place.scroll = scroll;
    },
    passage() {
      const start = contentTop();
      const { doc, selection } = view.state;
      const caret = doc.lineAt(selection.main.head);
      let block = view.lineBlockAt(caret.from);
      if (!isInView(start + block.top, start + block.bottom)) {
        // The first line mostly in view, so a heading scrolled a pixel past the top still counts.
        block = view.lineBlockAtHeight(scrollDOM.scrollTop - start + view.defaultLineHeight / 2);
      }
      return { line: doc.lineAt(block.from).number, top: view.documentTop + block.top };
    },
    anchorAt(offset) {
      let last = scrollDOM.getBoundingClientRect() as Pick<DOMRect, "left" | "right" | "top" | "bottom">;
      return {
        getBoundingClientRect: () => {
          const at = view.coordsAtPos(Math.min(offset, view.state.doc.length));
          if (!at) return last;
          const box = scrollDOM.getBoundingClientRect();
          const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
          const left = clamp(at.left, box.left, box.right);
          last = { left, right: left, top: clamp(at.top, box.top, box.bottom), bottom: clamp(at.bottom, box.top, box.bottom) };
          return last;
        },
        // A press in the text is outside the popup.
        contains: () => false,
        focus: options => element.focus(options),
      };
    },
    rememberScroll() {
      place.scrollTop = scrollDOM.scrollTop;
      place.scroll = view.scrollSnapshot();
    },
    focus: () => element.focus({ preventScroll: true }),
    placeCaret(offset) {
      element.focus({ preventScroll: true });
      view.dispatch({ selection: { anchor: offset }, userEvent: "select", scrollIntoView: true });
    },
    textBox(from, to) {
      const length = view.state.doc.length;
      const start = view.coordsAtPos(Math.min(from, length), 1);
      const end = view.coordsAtPos(Math.min(to, length), -1);
      const box = scrollDOM.getBoundingClientRect();
      if (!start || !end || start.bottom <= box.top || start.top >= box.bottom) return null;
      // Over two lines, the first one.
      return { left: start.left, right: end.top < start.bottom ? end.right : start.right, top: start.top, bottom: start.bottom };
    },
    restoreScroll() {
      scrollDOM.scrollTop = place.scrollTop;
      if (place.scroll) view.dispatch({ effects: place.scroll });
    },
    destroy() {
      views.delete(surface);
      place.state = view.state;
      place.surface = null;
      window.clearTimeout(host.timer);
      host.composing = false;
      host.focusedIn = view.root.activeElement === element ? parent : null;
      view.destroy();
      // Losing the focus above may have ended a composition of the view that is gone.
      window.clearTimeout(host.timer);
    },
  };
  views.set(surface, view);
  surface.configure(given);
  place.surface = surface;
  place.state = null;

  // StrictMode takes a new editor away and puts it back at the same place, which must not cost the focus.
  if (host.focusedIn === parent && document.activeElement === document.body) surface.focus();
  host.focusedIn = null;

  const { pending } = place;
  if (pending) {
    place.pending = null;
    // The GM may have gone elsewhere while the editor loaded.
    const { activeElement } = document;
    const focus = !activeElement || activeElement === document.body || activeElement === pending.focused;
    surface.placeCaretAtLine(pending.passage.line ?? 1, pending.passage.top ?? null, focus);
  }
  return surface;
}

/** The same as `addLine` for an edit that no view shows, whose text is `source`: the next view shows it and can undo it. */
export function addLineUnseen(place: EditorPlace, source: string, line: AddedLine): void {
  const settings: SurfaceSettings = { readOnly: false, lineEnding: "\n", sourceMode: false, imageFor: () => undefined, attributes: {} };
  const state = place.state && sourceOf(place.state) === source
    ? place.state
    : EditorState.create({ doc: textareaValue(source), extensions: extensions(place, hostOf(place), source, settings) });
  const edit = insertInSource(state, line);
  // The state may be from the moment a save had locked it.
  const next = state.update({ ...edit, annotations: [isolateHistory.of("full"), fromOutside.of(true)] });
  if (place.scroll) place.scroll = place.scroll.map(next.changes) ?? null;
  place.state = next.state;
}

/** A missing cell shares its document offset with the previous cell. Remember both while the picker is open. */
export function templateTarget(surface: NoteSurface) {
  const view = views.get(surface)!;
  const { from, to } = view.state.selection.main;
  const missing = missingCellAt(view.state);
  return {
    reason: templateBlockedReason(view.state),
    insert(text: string): string | null {
      const { state } = view;
      const selection = state.selection.main;
      if (views.get(surface) !== view || selection.from !== from || selection.to !== to || missingCellAt(state) !== missing) {
        return "The selection changed. Choose where to insert the template again.";
      }
      if (state.readOnly || surface.isComposing()) return "The note cannot be edited right now";
      const reason = prepareGridEdit(view) ?? templateBlockedReason(view.state);
      if (reason) return reason;
      const insert = state.toText(text);
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        userEvent: "input.tool.template",
        annotations: isolateHistory.of("full"),
        scrollIntoView: true,
      });
      view.focus();
      return null;
    },
  };
}

/** Table toolbar state at the caret of `surface`, computed from CodeMirror's syntax tree. */
export function tableStateOf(surface: NoteSurface): EditorTableState | null {
  const view = views.get(surface);
  return view ? { ...editorTableState(view.state), insertTemplateDisabledReason: templateBlockedReason(view.state) } : null;
}

/** Runs a table toolbar command as one atomic transaction and undo step. */
export function runTableCommand(surface: NoteSurface, command: TableCommand): ParseResult<void> {
  const view = views.get(surface);
  if (!view) return { ok: false, error: "The editor is not open" };
  return runEditorTableCommand(view, command);
}

/** Inserts a new 2-column, 2-row GFM table at the caret of `surface`. */
export function insertTableIn(surface: NoteSurface): ParseResult<void> {
  const view = views.get(surface);
  if (!view) return { ok: false, error: "The editor is not open" };
  return insertEditorTable(view);
}

/** Why a round cannot be inserted at the selection of `surface`, or null. */
export function roundBlockedReasonOf(surface: NoteSurface): string | null {
  const view = views.get(surface);
  return view ? editorRoundBlockedReason(view.state) : "The editor is not open";
}

/** Why no link or picture can go where the caret is, or null when one can. */
export function linkBlockedReasonOf(surface: NoteSurface, options?: { asBlock?: boolean }): string | null {
  const view = views.get(surface);
  return view ? linkBlockedReason(view.state, options) : null;
}

/** Inserts a paired round/ruling callout block at the caret or around the selection of `surface`. */
export function insertRoundIn(surface: NoteSurface): ParseResult<void> {
  const view = views.get(surface);
  if (!view) return { ok: false, error: "The editor is not open" };
  return insertEditorRound(view);
}
