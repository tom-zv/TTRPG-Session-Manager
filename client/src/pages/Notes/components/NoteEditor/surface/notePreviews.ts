/**
 * What the editor shows over the unchanged text: cues as chips, pictures under their line, folds,
 * and colours for Obsidian's own syntax. All of it is read by the shared scanners, never here.
 */
import { codeFolding, foldGutter, foldService } from "@codemirror/language";
import { Facet, RangeSet, RangeValue, StateEffect, StateField, type EditorState, type Extension, type Range, type Transaction } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from "@codemirror/view";
import { listHeadings, scanActions, scanObsidianSpans, type FoundAction } from "shared/domain/notes/actionScanner.js";
import { isImageTarget, scanReferences } from "shared/domain/notes/noteReferences.js";
import type { NoteAction } from "shared/domain/notes/types.js";
import { describeEffect } from "../../../services/actionRunner.js";
import type { ImageLookup, SurfaceEvents } from "../../../services/noteSurface.js";
import styles from "./NoteSurface.module.css";

/** A longer note is scanned again when typing pauses, not on every key. */
const SCAN_AT_ONCE = 60_000;
const SCAN_PAUSE_MS = 200;
/** A code block of more lines than this folds. */
const LONG_FENCE = 5;

/** What the previews need of the view that shows them. */
export interface PreviewHost {
  events: { current: SurfaceEvents | null };
  /** An IME composition is under way: nothing around it may be drawn anew. */
  composing: boolean;
}

interface PreviewSettings { sourceMode: boolean; imageFor: ImageLookup }

export const setPreviewSettings = StateEffect.define<PreviewSettings>();
const rescan = StateEffect.define<null>();
/** The pointer that placed the caret is up again. */
const pointerDone = StateEffect.define<null>();

const effectTypes = (action: NoteAction) => [...new Set(action.effects.map(effect => effect.type))];
const summary = (action: NoteAction) => action.effects.map(describeEffect).join(" + ");

class CueChip extends WidgetType {
  constructor(readonly host: PreviewHost, readonly label: string, readonly action: NoteAction, readonly form: FoundAction["form"], readonly start: number) {
    super();
  }

  override eq(other: CueChip) {
    // `start` only tells where the click goes, relative to the chip.
    return other.label === this.label && other.form === this.form && other.start === this.start
      && JSON.stringify(other.action.effects) === JSON.stringify(this.action.effects);
  }

  toDOM(view: EditorView) {
    const chip = document.createElement("span");
    chip.className = styles.chip!;
    chip.dataset.form = this.form;
    chip.dataset.effect = this.action.effects[0]?.type ?? "sfx";
    chip.title = `${summary(this.action)}. Click to show its text.`;
    const icons = chip.appendChild(document.createElement("span"));
    const types = effectTypes(this.action);
    icons.className = styles.chipIcons!;
    icons.style.width = `${types.length * 1.2 - 0.2}em`;
    this.host.events.current?.slot(icons, { kind: "icons", effects: types });
    if (this.label) chip.append(this.label);
    chip.addEventListener("mousedown", event => {
      if (event.button !== 0) return;
      event.preventDefault();
      const at = view.posAtDOM(chip) + this.start;
      view.focus();
      view.dispatch({ selection: { anchor: at }, userEvent: "select" });
    });
    return chip;
  }

  override destroy(chip: HTMLElement) {
    this.host.events.current?.slot(chip.firstElementChild as HTMLElement, null);
  }
}

class CueEditButton extends WidgetType {
  constructor(readonly host: PreviewHost, readonly label: string, readonly length: number) {
    super();
  }

  override eq(other: CueEditButton) {
    return other.label === this.label && other.length === this.length;
  }

  toDOM(view: EditorView) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `btn btn-secondary btn-sm ${styles.editCue}`;
    button.textContent = "Edit";
    button.title = "Edit this action (Alt+Enter)";
    button.setAttribute("aria-label", `Edit action ${this.label}`);
    button.setAttribute("aria-haspopup", "dialog");
    // The caret stays in the text.
    button.addEventListener("mousedown", event => event.preventDefault());
    button.addEventListener("click", () => {
      const to = view.posAtDOM(button);
      this.host.events.current?.editCue({ from: to - this.length, to }, button);
    });
    return button;
  }

  override ignoreEvent() { return true; }
}

class ProblemReason extends WidgetType {
  constructor(readonly reason: string) {
    super();
  }

  override eq(other: ProblemReason) { return other.reason === this.reason; }

  toDOM() {
    const note = document.createElement("span");
    note.className = styles.reason!;
    note.textContent = `Invalid action: ${this.reason}`;
    return note;
  }
}

/** By element: CodeMirror hands a drawn picture on to a later, equal widget. */
const pictureSizes = new WeakMap<HTMLElement, ResizeObserver>();

class Picture extends WidgetType {
  constructor(readonly host: PreviewHost, readonly name: string, readonly path: string | null | undefined) {
    super();
  }

  override eq(other: Picture): boolean { return other.path === this.path && other.name === this.name; }
  override get estimatedHeight() { return this.path ? 200 : 28; }

  toDOM(view: EditorView) {
    const frame = document.createElement("div");
    frame.className = styles.picture!;
    if (this.path) {
      const slot = frame.appendChild(document.createElement("div"));
      this.host.events.current?.slot(slot, { kind: "picture", path: this.path });
      // The picture gets its height once it has loaded.
      const observer = new ResizeObserver(() => view.requestMeasure());
      observer.observe(frame);
      pictureSizes.set(frame, observer);
    } else {
      frame.dataset.missing = "";
      frame.textContent = this.path === null ? `No picture “${this.name}” in the vault` : `Looking for “${this.name}”…`;
    }
    return frame;
  }

  override destroy(frame: HTMLElement) {
    pictureSizes.get(frame)?.disconnect();
    if (frame.firstElementChild) this.host.events.current?.slot(frame.firstElementChild as HTMLElement, null);
  }
}

/** A cue or an invalid marker, over its whole range. */
class Marker extends RangeValue {
  constructor(readonly found: { action: FoundAction } | { reason: string }) {
    super();
  }

  override eq(other: RangeValue): boolean { return other === this; }
}

/** The end of a section or code block, from the end of its first line. */
class Foldable extends RangeValue {
  override eq() { return true; }
}
const foldable = new Foldable();

/** A frontmatter or Obsidian comment range where Markdown table syntax is inert. */
class BlockedSpan extends RangeValue {
  override eq() { return true; }
}
const blockedSpan = new BlockedSpan();

interface Previews extends PreviewSettings {
  markers: RangeSet<Marker>;
  folds: RangeSet<Foldable>;
  blocked: RangeSet<BlockedSpan>;
  /** Everything that does not depend on the caret. */
  fixed: DecorationSet;
  /** `fixed` without the chips at the caret, plus what the caret adds. */
  shown: DecorationSet;
  /** The text changed since it was scanned. */
  stale: boolean;
}

const mark = (name: string | undefined) => Decoration.mark({ class: name });
const comment = mark(styles.mark);
const link = mark(styles.link);
const cuePhrase = mark(styles.cuePhrase);
const activeCue = mark(styles.activeCue);
const frontmatter = Decoration.line({ class: styles.frontmatter });
const codeLine = Decoration.line({ class: styles.codeLine });
const hidden = Decoration.replace({});

function scan(state: EditorState, host: PreviewHost, { sourceMode, imageFor }: PreviewSettings): Pick<Previews, "markers" | "folds" | "blocked" | "fixed"> {
  const { doc } = state;
  const text = doc.toString();
  const markers: Range<Marker>[] = [];
  const folds: Range<Foldable>[] = [];
  const blocked: Range<BlockedSpan>[] = [];
  const fixed: Range<Decoration>[] = [];
  const lineStyle = (from: number, to: number, style: Decoration) => {
    for (let line = doc.lineAt(from); ; line = doc.line(line.number + 1)) {
      fixed.push(style.range(line.from));
      if (line.to + 1 >= to || line.number === doc.lines) return;
    }
  };

  const { actions, problems } = scanActions(text);
  const cueStarts = new Set<number>();
  for (const found of actions) {
    const { range, open, wrapped, close, action, form } = found;
    markers.push(new Marker({ action: found }).range(range.start, range.end));
    for (const part of open && close ? [open, close] : [range]) cueStarts.add(part.start);
    if (sourceMode) {
      for (const part of open && close ? [open, close] : [range]) fixed.push(comment.range(part.start, part.end));
      continue;
    }
    if (open && wrapped && close) {
      const phrase = text.slice(wrapped.start, wrapped.end).trim();
      fixed.push(hidden.range(open.start, open.end), cuePhrase.range(wrapped.start, wrapped.end));
      const label = action.label === phrase ? "" : action.label;
      fixed.push(Decoration.replace({ widget: new CueChip(host, label, action, form, "%%ttrpg]".length) }).range(close.start, close.end));
    } else {
      const start = text.slice(range.start, range.end).indexOf(" ") + 1;
      fixed.push(Decoration.replace({ widget: new CueChip(host, action.label, action, form, start) }).range(range.start, range.end));
    }
  }
  for (const { range, reason } of problems) {
    cueStarts.add(range.start);
    markers.push(new Marker({ reason }).range(range.start, range.end));
    fixed.push(Decoration.mark({ class: styles.problem, attributes: { title: `Invalid action: ${reason}` } }).range(range.start, range.end));
  }

  for (const span of scanObsidianSpans(text)) {
    if (span.kind === "frontmatter") {
      lineStyle(span.start, span.end, frontmatter);
      if (span.end > span.start) blocked.push(blockedSpan.range(span.start, span.end));
    } else if (span.kind === "fence") {
      lineStyle(span.start, span.end, codeLine);
      const first = doc.lineAt(span.start);
      const last = doc.lineAt(text[span.end - 1] === "\n" ? span.end - 1 : span.end);
      if (last.number - first.number > LONG_FENCE + 1) folds.push(foldable.range(first.to, last.to));
    } else if (span.kind !== "code") {
      if (!cueStarts.has(span.start)) fixed.push(comment.range(span.start, span.end));
      if (
        span.end > span.start
        && (span.kind === "unclosedComment" || (span.kind === "comment" && (!span.singleLine || span.standalone)))
      ) {
        blocked.push(blockedSpan.range(span.start, span.end));
      }
    }
  }

  const headings = listHeadings(text);
  const open: { level: number; from: number }[] = [];
  const closeDownTo = (level: number, before: number) => {
    while (open.length && open.at(-1)!.level >= level) {
      const { from } = open.pop()!;
      const end = from + text.slice(from, before).trimEnd().length;
      if (end > from) folds.push(foldable.range(from, end));
    }
  };
  for (const { level, line } of headings) {
    const heading = doc.line(line);
    closeDownTo(level, heading.from);
    open.push({ level, from: heading.to });
  }
  closeDownTo(1, text.length);

  for (const { syntax, range, target } of scanReferences(text).references) {
    const image = syntax === "embed" || syntax === "markdown-image";
    if (syntax === "wikilink" || syntax === "embed") fixed.push(link.range(range.start, range.end));
    if (!image || sourceMode) continue;
    const line = doc.lineAt(range.start);
    if (line.text.trim() !== text.slice(range.start, range.end)) continue;
    const path = imageFor(syntax === "embed", target);
    // Not an image, such as an embedded note.
    if (path === undefined && !isImageTarget(target)) continue;
    fixed.push(Decoration.widget({ widget: new Picture(host, target, path), block: true, side: 1 }).range(line.to));
  }
  return {
    markers: RangeSet.of(markers, true),
    folds: RangeSet.of(folds, true),
    blocked: RangeSet.of(blocked, true),
    fixed: Decoration.set(fixed, true),
  };
}

/** Shows the cue the caret is at as its text, with a way to edit it. */
function atCaret(state: EditorState, host: PreviewHost, { markers, fixed }: Pick<Previews, "markers" | "fixed">): DecorationSet {
  const { head } = state.selection.main;
  let shown = fixed;
  markers.between(head, head, (from, to, { found }) => {
    if ("reason" in found) {
      shown = shown.update({ add: [Decoration.widget({ widget: new ProblemReason(found.reason), side: 1 }).range(to)] });
      return;
    }
    shown = shown.update({
      filterFrom: from,
      filterTo: to,
      filter: (start, end, value) => start < from || end > to || value.spec.widget?.constructor !== CueChip && value !== hidden,
      add: [activeCue.range(from, to), Decoration.widget({ widget: new CueEditButton(host, found.action.action.label, to - from), side: 1 }).range(to)],
      sort: true,
    });
  });
  return shown;
}

/** What is known stays with its text; what the change touched goes until the next scan. */
function mapped(value: Previews, transaction: Transaction): Previews {
  let markers = value.markers.map(transaction.changes);
  let fixed = value.fixed.map(transaction.changes);
  transaction.changes.iterChangedRanges((_fromA, _toA, from, to) => {
    const untouched = (start: number, end: number) => end < from || start > to;
    let touched = false;
    markers.between(from, to, (start, end) => { if (start < to && end > from || start < from && end > from) touched = true; });
    if (!touched) return;
    markers = markers.update({ filterFrom: from, filterTo: to, filter: untouched });
    fixed = fixed.update({ filterFrom: from, filterTo: to, filter: (start, end, { spec }) => untouched(start, end) || !(spec.widget instanceof CueChip) });
  });
  return {
    ...value,
    markers,
    fixed,
    folds: value.folds.map(transaction.changes),
    blocked: value.blocked.map(transaction.changes),
    shown: value.shown.map(transaction.changes),
    stale: true,
  };
}

const blockedSpans = Facet.define<RangeSet<BlockedSpan>, RangeSet<BlockedSpan>>({
  combine: values => values[0] ?? RangeSet.empty,
});

/** True when `pos` falls inside frontmatter or a blocking Obsidian `%% %%` comment, without rescanning the note. */
export function isObsidianBlocked(state: EditorState, pos: number): boolean {
  let found = false;
  state.facet(blockedSpans).between(pos, pos, (from, to) => {
    if (pos >= from && pos < to) found = true;
  });
  return found;
}

export function notePreviews(host: PreviewHost, settings: PreviewSettings): Extension {
  const create = (state: EditorState, given: PreviewSettings): Previews => {
    const scanned = scan(state, host, given);
    return { ...given, ...scanned, shown: atCaret(state, host, scanned), stale: false };
  };
  const field: StateField<Previews> = StateField.define<Previews>({
    create: state => create(state, settings),
    update(value, transaction) {
      const { state } = transaction;
      let next = transaction.docChanged ? mapped(value, transaction) : value;
      const given = transaction.effects.find(effect => effect.is(setPreviewSettings));
      // New settings show with the scan that follows the composition.
      if (host.composing) return given?.is(setPreviewSettings) ? { ...next, ...given.value, stale: true } : next;
      const settle = transaction.effects.some(effect => effect.is(pointerDone));
      if (given?.is(setPreviewSettings)) return create(state, given.value);
      if (transaction.effects.some(effect => effect.is(rescan)) || (transaction.docChanged && state.doc.length <= SCAN_AT_ONCE)) return create(state, next);
      if (transaction.docChanged) next = { ...next, shown: atCaret(state, host, next) };
      // A cue that opened under the pressed pointer would move the text away from it.
      else if (settle || (transaction.selection && !transaction.isUserEvent("select.pointer"))) next = { ...next, shown: atCaret(state, host, next) };
      return next;
    },
    provide: self => [
      EditorView.decorations.from(self, value => value.shown),
      blockedSpans.from(self, value => value.blocked),
    ],
  });

  const upkeep = ViewPlugin.define(view => {
    let timer: number | undefined;
    const pointerUp = () => view.dispatch({ effects: pointerDone.of(null) });
    const schedule = () => {
      window.clearTimeout(timer);
      if (!host.composing && view.state.field(field).stale) timer = window.setTimeout(() => {
        if (!host.composing) view.dispatch({ effects: rescan.of(null) });
      }, view.state.doc.length <= SCAN_AT_ONCE ? 0 : SCAN_PAUSE_MS);
    };
    return {
      update: schedule,
      pointerDown: () => view.dom.ownerDocument.addEventListener("mouseup", pointerUp, { once: true }),
      destroy() {
        window.clearTimeout(timer);
        view.dom.ownerDocument.removeEventListener("mouseup", pointerUp);
      },
    };
  }, {
    eventObservers: {
      mousedown() { this.pointerDown(); },
    },
  });

  return [
    field,
    upkeep,
    foldService.of((state, lineStart, lineEnd) => {
      let range: { from: number; to: number } | null = null;
      state.field(field).folds.between(lineEnd, lineEnd, (from, to) => {
        if (from === lineEnd && to > lineEnd && lineEnd >= lineStart) range = { from, to };
      });
      return range;
    }),
    codeFolding({
      placeholderDOM(_view, onclick) {
        const placeholder = document.createElement("button");
        placeholder.type = "button";
        placeholder.className = styles.folded!;
        placeholder.textContent = "…";
        placeholder.setAttribute("aria-label", "Show the folded text");
        placeholder.addEventListener("click", onclick);
        return placeholder;
      },
    }),
    foldGutter({
      markerDOM(open) {
        const marker = document.createElement("span");
        marker.className = styles.foldMark!;
        marker.dataset.open = String(open);
        marker.title = open ? "Fold (Ctrl+Shift+[)" : "Unfold (Ctrl+Shift+])";
        return marker;
      },
      foldingChanged: ({ startState, state }) => startState.field(field).folds !== state.field(field).folds,
    }),
  ];
}

/** The action or invalid marker the caret is at. */
export function cueAt(state: EditorState): { from: number; to: number } | null {
  const { head } = state.selection.main;
  const action = scanActions(state.doc.toString()).actions.find(({ range }) => range.start <= head && head <= range.end);
  return action ? { from: action.range.start, to: action.range.end } : null;
}
