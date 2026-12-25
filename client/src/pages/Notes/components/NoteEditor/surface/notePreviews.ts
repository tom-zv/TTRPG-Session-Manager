/**
 * What the editor shows over the unchanged text: cues as chips, pictures under their line, folds,
 * and colours for Obsidian's own syntax. All of it is read by the shared scanners, never here.
 */
import { codeFolding, foldGutter, foldService } from "@codemirror/language";
import { Facet, RangeSet, RangeValue, StateEffect, StateField, type EditorState, type Extension, type Range, type Transaction } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from "@codemirror/view";
import { isFoundAction, listHeadings, scanActions, scanObsidianSpans, type FoundAction, type FoundCompendiumReference, type FoundMarker } from "shared/domain/notes/actionScanner.js";
import { isImageTarget, scanReferences, scanWebLinks, type FoundReference } from "shared/domain/notes/noteReferences.js";
import type { CompendiumReference, NoteAction } from "shared/domain/notes/types.js";
import { describeEffect } from "../../../services/actionRunner.js";
import type { EditorLink, ImageLookup, LinkKind, ReferenceEdit, SurfaceEvents, SurfaceSlot } from "../../../services/noteSurface.js";
import styles from "./NoteSurface.module.css";

/** A longer note is scanned again when typing pauses, not on every key. */
const SCAN_AT_ONCE = 60_000;
const SCAN_PAUSE_MS = 200;
/** A press that moves further is a drag, not a click. */
const CLICK_SLOP = 4;
/** A code block of more lines than this folds. */
const LONG_FENCE = 5;

/** What the previews need of the view that shows them. */
export interface PreviewHost {
  events: { current: SurfaceEvents | null };
  /** An IME composition is under way: nothing around it may be drawn anew. */
  composing: boolean;
}

interface PreviewSettings { sourceMode: boolean; imageFor: ImageLookup; linkKind?: LinkKind }

export const setPreviewSettings = StateEffect.define<PreviewSettings>();
const rescan = StateEffect.define<null>();
/** The pointer that placed the caret is up again. */
const pointerDone = StateEffect.define<null>();

const effectTypes = (action: NoteAction) => [...new Set(action.effects.map(effect => effect.type))];
const summary = (action: NoteAction) => action.effects.map(describeEffect).join(" + ");

/** Stands for a marker. A click puts the caret into the marker's text, which then shows. */
abstract class Chip extends WidgetType {
  /** `start` is where in the marker the click goes. */
  constructor(readonly host: PreviewHost, readonly label: string, readonly start: number) {
    super();
  }

  protected draw(view: EditorView, icons: SurfaceSlot, iconCount: number, title: string): HTMLElement {
    const chip = document.createElement("span");
    chip.className = styles.chip!;
    chip.title = `${title}. Click to show its text.`;
    const slot = chip.appendChild(document.createElement("span"));
    slot.className = styles.chipIcons!;
    slot.style.width = `${iconCount * 1.2 - 0.2}em`;
    this.host.events.current?.slot(slot, icons);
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

class CueChip extends Chip {
  constructor(host: PreviewHost, label: string, readonly action: NoteAction, readonly form: FoundAction["form"], start: number) {
    super(host, label, start);
  }

  override eq(other: CueChip) {
    // `start` only tells where the click goes, relative to the chip.
    return other.label === this.label && other.form === this.form && other.start === this.start
      && JSON.stringify(other.action.effects) === JSON.stringify(this.action.effects);
  }

  toDOM(view: EditorView) {
    const types = effectTypes(this.action);
    const chip = this.draw(view, { kind: "icons", effects: types }, types.length, summary(this.action));
    chip.dataset.form = this.form;
    chip.dataset.effect = types[0] ?? "sfx";
    return chip;
  }
}

/** What the words before it refer to. The record is not looked up here: the reader does that. */
class ReferenceChip extends Chip {
  constructor(host: PreviewHost, label: string, readonly reference: CompendiumReference) {
    super(host, label, "%%ttrpg]".length);
  }

  override eq(other: ReferenceChip) {
    return other.label === this.label && JSON.stringify(other.reference) === JSON.stringify(this.reference);
  }

  toDOM(view: EditorView) {
    const { kind, name, source } = this.reference;
    const chip = this.draw(view, { kind: "reference", to: kind }, 1, `Refers to the ${kind} ${name}${source ? `, ${source}` : ""}`);
    chip.dataset.reference = kind;
    return chip;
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

const REFERENCE_EDITS: readonly { edit: ReferenceEdit; text: string; title: string }[] = [
  { edit: "record", text: "Choose again", title: "Choose another creature, item or spell (Alt+Enter)" },
  { edit: "words", text: "Edit words", title: "Edit the words" },
  { edit: "remove", text: "Remove", title: "Remove the reference and keep the words" },
];

class ReferenceButtons extends WidgetType {
  constructor(readonly host: PreviewHost, readonly name: string, readonly length: number) {
    super();
  }

  override eq(other: ReferenceButtons) {
    return other.name === this.name && other.length === this.length;
  }

  toDOM(view: EditorView) {
    const group = document.createElement("span");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", `Reference to ${this.name}`);
    for (const { edit, text, title } of REFERENCE_EDITS) {
      const button = group.appendChild(document.createElement("button"));
      button.type = "button";
      button.className = `btn btn-secondary btn-sm ${styles.editCue}`;
      button.textContent = text;
      button.title = title;
      if (edit !== "remove") button.setAttribute("aria-haspopup", "dialog");
      // The caret stays in the text.
      button.addEventListener("mousedown", event => event.preventDefault());
      button.addEventListener("click", () => {
        const to = view.posAtDOM(group);
        this.host.events.current?.editReference({ from: to - this.length, to }, edit);
      });
    }
    return group;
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
      this.host.events.current?.slot(slot, {
        kind: "picture",
        path: this.path,
        describe: () => {
          // The picture stands under its link, which has the line to itself.
          const line = view.state.doc.lineAt(view.posAtDOM(frame));
          this.host.events.current?.describePicture(line.from + line.text.search(/\S/));
        },
      });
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

/** A cue, a reference or an invalid marker, over its whole range. */
class Marker extends RangeValue {
  constructor(readonly found: { marker: FoundMarker } | { reason: string }) {
    super();
  }

  override eq(other: RangeValue): boolean { return other === this; }
}

/** The end of a section or code block, from the end of its first line. */
class Foldable extends RangeValue {
  override eq() { return true; }
}
const foldable = new Foldable();

/** A link, over its whole range. */
class LinkRange extends RangeValue {
  constructor(readonly link: EditorLink) {
    super();
  }

  override eq(other: RangeValue): boolean { return other === this; }
}

/** A frontmatter or Obsidian comment range where Markdown table syntax is inert. */
class BlockedSpan extends RangeValue {
  override eq() { return true; }
}
const blockedSpan = new BlockedSpan();

interface Previews extends PreviewSettings {
  markers: RangeSet<Marker>;
  folds: RangeSet<Foldable>;
  blocked: RangeSet<BlockedSpan>;
  links: RangeSet<LinkRange>;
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
/** The syntax of a link, apart from `hidden`: a cue at the caret leaves it, and the other way round. */
const hiddenLink = Decoration.replace({ isLink: true });
const openLink = Decoration.mark({ class: styles.openLink, isLink: true });
const linkMark = (name: string | undefined) => Decoration.mark({ class: name, attributes: { "data-link": "" }, isLink: true });
const sourceLink = linkMark(undefined);
const vaultLink = linkMark(styles.noteLink);
const missingLink = linkMark(styles.missingLink);
const webLink = linkMark(styles.webLink);

function scan(state: EditorState, host: PreviewHost, { sourceMode, imageFor, linkKind }: PreviewSettings): Pick<Previews, "markers" | "folds" | "blocked" | "links" | "fixed"> {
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
  const links: Range<LinkRange>[] = [];
  const showLink = (link: EditorLink, decoration: Decoration) => {
    // A marker inside a link's own syntax is drawn as a marker, and the link left as text.
    if (actions.some(({ range }) => range.start < link.to && range.end > link.from && !(range.start <= link.from && range.end >= link.to))) return;
    links.push(new LinkRange(link).range(link.from, link.to));
    if (sourceMode) {
      fixed.push(sourceLink.range(link.from, link.to));
      return;
    }
    if (link.textFrom > link.from) fixed.push(hiddenLink.range(link.from, link.textFrom));
    fixed.push(decoration.range(link.textFrom, link.textTo));
    if (link.textTo < link.to) fixed.push(hiddenLink.range(link.textTo, link.to));
  };
  const cueStarts = new Set<number>();
  const showReference = ({ reference, open, wrapped, close }: FoundCompendiumReference) => {
    const isNamed = text.slice(wrapped.start, wrapped.end).trim() === reference.name;
    fixed.push(
      hidden.range(open.start, open.end),
      cuePhrase.range(wrapped.start, wrapped.end),
      Decoration.replace({ widget: new ReferenceChip(host, isNamed ? "" : reference.name, reference) }).range(close.start, close.end),
    );
  };
  for (const found of actions) {
    const { range, open, wrapped, close } = found;
    markers.push(new Marker({ marker: found }).range(range.start, range.end));
    for (const part of open && close ? [open, close] : [range]) cueStarts.add(part.start);
    if (sourceMode) {
      for (const part of open && close ? [open, close] : [range]) fixed.push(comment.range(part.start, part.end));
      continue;
    }
    if (!isFoundAction(found)) {
      showReference(found);
      continue;
    }
    const { action, form } = found;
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

  for (const { range, label, url } of scanWebLinks(text)) {
    const words = label ? labelWords(text, label.start, label.end) : null;
    showLink({ from: range.start, to: range.end, ...(words ?? { textFrom: range.start, textTo: range.end }), url }, webLink);
  }

  for (const found of scanReferences(text).references) {
    const { syntax, range, target, fragment } = found;
    const image = syntax === "embed" || syntax === "markdown-image";
    if (syntax === "wikilink" || syntax === "embed") fixed.push(link.range(range.start, range.end));
    if (syntax !== "markdown-image") {
      const reference = { syntax, target, ...(fragment !== undefined && { fragment }) };
      const kind = linkKind ? linkKind(reference) : syntax !== "wikilink" && isImageTarget(target) ? null : "link";
      if (kind) showLink({ from: range.start, to: range.end, ...linkText(text, found), reference }, kind === "missing" ? missingLink : vaultLink);
    }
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
    links: RangeSet.of(links, true),
    fixed: Decoration.set(fixed, true),
  };
}

/** Shows the cue the caret is at as its text, with a way to edit it. */
function atCaret(state: EditorState, host: PreviewHost, { markers, links, fixed }: Pick<Previews, "markers" | "links" | "fixed">): DecorationSet {
  const { anchor, head } = state.selection.main;
  let shown = fixed;
  markers.between(head, head, (from, to, { found }) => {
    if ("reason" in found) {
      shown = shown.update({ add: [Decoration.widget({ widget: new ProblemReason(found.reason), side: 1 }).range(to)] });
      return;
    }
    const { marker } = found;
    const buttons = isFoundAction(marker)
      ? new CueEditButton(host, marker.action.label, to - from)
      : new ReferenceButtons(host, marker.reference.name, to - from);
    shown = shown.update({
      filterFrom: from,
      filterTo: to,
      filter: (start, end, value) => start < from || end > to || !(value.spec.widget instanceof Chip) && value !== hidden,
      add: [activeCue.range(from, to), Decoration.widget({ widget: buttons, side: 1 }).range(to)],
      sort: true,
    });
  });
  const opened = new Map([...linksAt(links, anchor), ...linksAt(links, head)].map(found => [found.from, found]));
  for (const { from, to } of opened.values()) {
    shown = shown.update({
      filterFrom: from,
      filterTo: to,
      filter: (start, end, value) => value !== hiddenLink || start < from || end > to,
      add: [openLink.range(from, to)],
      sort: true,
    });
  }
  return shown;
}

/** What is known stays with its text; what the change touched goes until the next scan. */
function mapped(value: Previews, transaction: Transaction): Previews {
  let markers = value.markers.map(transaction.changes);
  let fixed = value.fixed.map(transaction.changes);
  let links = value.links.map(transaction.changes);
  transaction.changes.iterChangedRanges((_fromA, _toA, from, to) => {
    const untouched = (start: number, end: number) => end < from || start > to;
    // A link the change touched shows all its text: part of its syntax can stand away from the change.
    links.between(from, to, (linkFrom, linkTo) => {
      fixed = fixed.update({
        filterFrom: linkFrom,
        filterTo: linkTo,
        filter: (start, end, { spec }) => start < linkFrom || end > linkTo || !spec.isLink,
      });
    });
    links = links.update({ filterFrom: from, filterTo: to, filter: untouched });
    let touched = false;
    markers.between(from, to, (start, end) => { if (start < to && end > from || start < from && end > from) touched = true; });
    if (!touched) return;
    markers = markers.update({ filterFrom: from, filterTo: to, filter: untouched });
    fixed = fixed.update({ filterFrom: from, filterTo: to, filter: (start, end, { spec }) => untouched(start, end) || !(spec.widget instanceof Chip) });
  });
  return {
    ...value,
    markers,
    links,
    fixed,
    folds: value.folds.map(transaction.changes),
    blocked: value.blocked.map(transaction.changes),
    shown: value.shown.map(transaction.changes),
    stale: true,
  };
}

export const blockedSpans = Facet.define<RangeSet<BlockedSpan>, RangeSet<BlockedSpan>>({
  combine: values => values[0] ?? RangeSet.empty,
});

const editorLinks = Facet.define<RangeSet<LinkRange>, RangeSet<LinkRange>>({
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
      editorLinks.from(self, value => value.links),
    ],
  });

  /** The link the pointer was last told to be on. */
  let hovered: number | null = null;
  const linkUnder = (view: EditorView, target: EventTarget | null): EditorLink | null => {
    const element = target instanceof Element ? target.closest("[data-link]") : null;
    if (!element || !view.contentDOM.contains(element)) return null;
    const pos = view.posAtDOM(element);
    return linksAt(view.state.field(field).links, pos).find(({ from, to }) => pos >= from && pos < to) ?? null;
  };
  const hover = (link: EditorLink | null) => {
    if ((link?.from ?? null) === hovered) return;
    hovered = link?.from ?? null;
    host.events.current?.hoverLink?.(link);
  };

  /**
   * A press on a collapsed link leaves caret and focus alone: released there it follows the link,
   * moved it selects as a drag over text does.
   */
  const press = (event: MouseEvent, view: EditorView): boolean => {
    host.events.current?.pressed?.();
    const { button, clientX, clientY } = event;
    const follows = event.ctrlKey || event.metaKey;
    const link = button <= 1 && !event.shiftKey && !event.altKey ? linkUnder(view, event.target) : null;
    if (!link || (button === 0 && !follows && (view.state.field(field).sourceMode || isTouched(view.state, link)))) return false;
    event.preventDefault();
    const page = view.dom.ownerDocument;
    let dragFrom: number | null = null;
    const moved = ({ clientX: x, clientY: y }: MouseEvent) => Math.hypot(x - clientX, y - clientY) > CLICK_SLOP;
    const drag = (move: MouseEvent) => {
      if (button !== 0 || (dragFrom === null && !moved(move))) return;
      dragFrom ??= view.posAtCoords({ x: clientX, y: clientY }, false);
      view.focus();
      view.dispatch({ selection: { anchor: dragFrom, head: view.posAtCoords({ x: move.clientX, y: move.clientY }, false) }, userEvent: "select.pointer" });
    };
    const release = (up: MouseEvent) => {
      if (up.button !== button) return;
      // A middle click must not paste where the link is.
      up.preventDefault();
      page.removeEventListener("mousemove", drag);
      page.removeEventListener("mouseup", release);
      if (dragFrom === null && !moved(up) && linkUnder(view, up.target)?.from === link.from) host.events.current?.followLink?.(link);
    };
    page.addEventListener("mousemove", drag);
    page.addEventListener("mouseup", release);
    return true;
  };

  const pointer = EditorView.domEventHandlers({
    mousedown: press,
    auxclick: (event, view) => linkUnder(view, event.target) !== null,
    pointerover: (event, view) => {
      // With a button down a selection is being made.
      if (event.pointerType !== "touch" && !event.buttons) hover(linkUnder(view, event.target));
    },
    pointerleave: () => hover(null),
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
    pointer,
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

/** The words a link shows, or the whole of it where its syntax cannot be hidden. */
function linkText(text: string, { syntax, range, destination }: FoundReference): { textFrom: number; textTo: number } {
  const whole = { textFrom: range.start, textTo: range.end };
  const words = (from: number, to: number) => {
    const slice = text.slice(from, to);
    const textFrom = from + slice.length - slice.trimStart().length;
    const textTo = from + slice.trimEnd().length;
    return textTo > textFrom ? { textFrom, textTo } : null;
  };
  if (syntax === "markdown") return labelWords(text, range.start + 1, text.lastIndexOf("](", destination.start)) ?? whole;
  const from = range.start + (syntax === "embed" ? 3 : 2);
  const inner = text.slice(from, range.end - 2);
  const pipe = inner.indexOf("|");
  if (pipe >= 0 && inner.slice(pipe + 1).trim()) return words(from + pipe + 1, range.end - 2) ?? whole;
  // A table cell escapes the pipe, which leaves a backslash before it.
  const named = pipe < 0 ? inner : inner.slice(0, pipe).replace(/\\$/, "");
  const hash = named.indexOf("#");
  const name = hash < 0 ? named : named.slice(0, hash);
  const heading = hash < 0 ? "" : named.slice(hash + 1);
  // As the reader: the name, else the heading; a block ID is not a name to show.
  return words(from, from + name.length)
    ?? (heading.startsWith("^") ? null : words(from + hash + 1, from + named.length))
    ?? words(from, from + named.length)
    ?? whole;
}

/** A Markdown link's label; null when there is nothing to show in its place, or a picture in it. */
function labelWords(text: string, from: number, to: number) {
  const label = text.slice(from, to);
  return label.trim() && !label.includes("](") ? { textFrom: from, textTo: to } : null;
}

/** The link over `value`, with its offsets where the range is now. */
function movedLink({ link }: LinkRange, from: number): EditorLink {
  const by = from - link.from;
  return by === 0 ? link : { ...link, from, to: link.to + by, textFrom: link.textFrom + by, textTo: link.textTo + by };
}

function linksAt(links: RangeSet<LinkRange>, pos: number): EditorLink[] {
  const found: EditorLink[] = [];
  links.between(pos, pos, (from, _to, value) => { found.push(movedLink(value, from)); });
  return found;
}

/** A caret or an end of the selection is in or at the link: its text shows. */
const isTouched = (state: EditorState, { from, to }: EditorLink) => {
  const { anchor, head } = state.selection.main;
  return (anchor >= from && anchor <= to) || (head >= from && head <= to);
};

/** The action or reference the caret is at. */
export function cueAt(state: EditorState): { from: number; to: number } | null {
  const { head } = state.selection.main;
  const action = scanActions(state.doc.toString()).actions.find(({ range }) => range.start <= head && head <= range.end);
  return action ? { from: action.range.start, to: action.range.end } : null;
}

/** The link the caret is at, among those of the last scan. */
export function linkAtCaret(state: EditorState): EditorLink | null {
  const { head } = state.selection.main;
  return linksAt(state.facet(editorLinks), head)[0] ?? null;
}
