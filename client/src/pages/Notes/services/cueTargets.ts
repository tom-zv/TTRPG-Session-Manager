import { highlightAt } from "shared/domain/notes/actionEdit.js";
import type { ActionPlacement } from "shared/domain/notes/types.js";

/** A rendered note with what is needed to find a point of it in the source. */
export interface RenderedNote {
  /** The element whose children are the note's top-level blocks. */
  container: HTMLElement;
  /** The note's source text. */
  content: string;
  /** The Markdown that was rendered, and each of its characters' offset in `content` (-1: generated). */
  markdown: string;
  sourceOffsets: number[];
}

/** Relative to the rendered note, so it stays right while the note scrolls. */
export interface TargetRect { left: number; top: number; width: number; height: number }

/** A place in the rendered note that can take a cue, and what to draw there. */
export interface CueTarget {
  placement: ActionPlacement;
  rects: TargetRect[];
  /** For a phrase, its text. */
  phrase?: string;
}

/** How close to a block's edge the pointer means "between blocks", in pixels. */
const BLOCK_EDGE = 5;
/** How close to a word's edge the pointer means "between words", in pixels and as a share of the word. */
const WORD_EDGE = 7;
const WORD_EDGE_SHARE = 0.28;
const MAX_EMPHASIS_LENGTH = 60;
/** The reader's width in rem from which cues show in the margin; the container query in `NoteMarkdown.module.css` agrees. */
const SIDE_MIN_WIDTH = 48;
/** What the drop mark leaves between the text and the margin's cues; the style's `--side-gap`. */
const SIDE_GAP = 16;
/** Blocks whose text a margin cue can stand beside. */
const SIDE_BLOCKS = "p, ul, ol, blockquote, [data-callout]:not([data-pair])";

const EMPHASIS = "strong, em, b, i";
/** Rendered text that is not note text a cue can wrap or split. */
const OPAQUE = "a, button, code, pre, [data-cue-range], [data-embed]";
/** Words that open a sentence with a capital more often than they open a name. */
const SENTENCE_OPENERS = new Set([
  "a", "an", "the", "this", "that", "these", "those", "his", "her", "its", "their", "our", "your", "my",
  "he", "she", "it", "they", "we", "you", "i", "who", "what", "when", "where", "while", "why", "how", "if",
  "as", "at", "by", "for", "from", "in", "into", "of", "on", "to", "with", "without", "after", "before",
  "above", "below", "behind", "beneath", "beside", "beyond", "between", "inside", "outside", "near", "past",
  "through", "under", "over", "and", "but", "or", "so", "then", "there", "here", "once", "only", "now",
  "each", "every", "some", "all", "both", "no", "not",
]);
const NAME_JOINERS = new Set(["of", "the", "and", "von", "van", "de", "del", "della", "la", "le", "du", "der", "den"]);

const viewportToNote = ({ container }: RenderedNote, rect: Pick<DOMRect, "left" | "top" | "width" | "height">): TargetRect => {
  const origin = container.getBoundingClientRect();
  return { left: rect.left - origin.left, top: rect.top - origin.top, width: rect.width, height: rect.height };
};

const isBlank = (node: Node) => !node.textContent?.trim();
const parseSpan = (span: string) => span.split("-").map(Number) as [number, number];

/**
 * The source offset of each character of a rendered text node (-1 where it has none). The renderer
 * leaves each text's span of the prepared Markdown on its element. Lines lose their indentation and
 * quote marks, and escapes their backslash, so the text is matched back from the span's end.
 */
function textSourceOffsets({ markdown, sourceOffsets }: RenderedNote, node: Text): number[] {
  const offsets = Array<number>(node.data.length).fill(-1);
  const parent = node.parentElement;
  const spans = parent?.dataset.textAt?.split(" ");
  if (!parent || !spans) return offsets;
  // From the end: a callout moves the first line of its paragraph into its title.
  const texts = [...parent.childNodes].filter(child => child instanceof Text && !isBlank(child));
  const span = spans.at(texts.indexOf(node) - texts.length);
  if (!texts.includes(node) || !span) return offsets;

  const [start, end] = parseSpan(span);
  let at = end - 1;
  for (let index = node.data.length - 1; index >= 0; index -= 1) {
    const char = node.data[index];
    const matches = () => markdown[at] === char || (/\s/.test(char) && /\s/.test(markdown[at]));
    while (at >= start && !matches() && /[\s>\\]/.test(markdown[at])) at -= 1;
    if (at >= start && markdown[at] === ";" && !matches()) {
      // An entity such as `&amp;` is one character here; no cue starts or ends inside it.
      const entity = /&#?[a-z\d]+;$/i.exec(markdown.slice(Math.max(start, at - 40), at + 1));
      if (!entity) break;
      at -= entity[0].length;
      continue;
    }
    if (at < start || !matches()) break;
    offsets[index] = sourceOffsets[at];
    at -= 1;
  }
  return offsets;
}

function caretFromPoint(x: number, y: number): { node: Node; offset: number } | null {
  if (typeof document.caretPositionFromPoint === "function") {
    const caret = document.caretPositionFromPoint(x, y);
    return caret && { node: caret.offsetNode, offset: caret.offset };
  }
  // Safari before 26.2.
  const range = document.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : null;
}

interface Span { start: number; end: number }

const rangeRects = (node: Text, { start, end }: Span) => {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  return [...range.getClientRects()].filter(rect => rect.width > 0);
};

const distanceTo = (rect: Pick<DOMRect, "left" | "right" | "top" | "bottom">, x: number, y: number) =>
  Math.hypot(Math.max(rect.left - x, 0, x - rect.right), Math.max(rect.top - y, 0, y - rect.bottom));

const wordsOf = (text: string): Span[] =>
  [...text.matchAll(/\S+/g)].map(match => ({ start: match.index, end: match.index + match[0].length }));

/** A word without the punctuation around it. */
function bareWord(text: string, { start, end }: Span): Span {
  const word = text.slice(start, end);
  const lead = /^[^\p{L}\p{N}]*/u.exec(word)![0].length;
  const tail = /[^\p{L}\p{N}]*$/u.exec(word)![0].length;
  return lead === word.length ? { start, end: start } : { start: start + lead, end: end - tail };
}

/**
 * The phrase a GM most likely means by pointing at one word: all of a bold or italic run, else a
 * name such as "Keeper of the Black Gate", else the word. Null for a small word like "the".
 */
function phraseAround(node: Text, words: Span[], index: number): Span | null {
  const text = node.data;
  const emphasis = node.parentElement?.closest(EMPHASIS);
  if (emphasis && emphasis.childNodes.length === 1 && text.length <= MAX_EMPHASIS_LENGTH) {
    const whole = bareWord(text, { start: 0, end: text.length });
    if (whole.end > whole.start) return whole;
  }

  const read = (at: number) => {
    const span = words[at] && bareWord(text, words[at]);
    return span ? text.slice(span.start, span.end) : "";
  };
  const isName = (at: number) => /^\p{Lu}/u.test(read(at)) && !SENTENCE_OPENERS.has(read(at).toLowerCase());
  const isJoiner = (at: number) => NAME_JOINERS.has(read(at));
  /** Whether nothing but a space separates word `at` from the next. */
  const joined = (at: number) => at >= 0 && at + 1 < words.length && bareWord(text, words[at]).end === words[at].end
    && bareWord(text, words[at + 1]).start === words[at + 1].start;
  /** The nearest name in one direction, across joiners. */
  const nextName = (from: number, step: 1 | -1): number | null => {
    for (let at = from + step; joined(step > 0 ? at - 1 : at); at += step) {
      if (isName(at)) return at;
      if (!isJoiner(at)) return null;
    }
    return null;
  };

  let first = index;
  let last = index;
  const inside = isJoiner(index) && nextName(index, -1) !== null && nextName(index, 1) !== null;
  if (isName(index) || inside) {
    for (let at = nextName(first, -1); at !== null; at = nextName(first, -1)) first = at;
    for (let at = nextName(last, 1); at !== null; at = nextName(last, 1)) last = at;
  } else if (read(index).length <= 3) {
    return null;
  }
  const span = { start: bareWord(text, words[first]).start, end: bareWord(text, words[last]).end };
  return span.end > span.start ? span : null;
}

/** The start of the character at `offset`: a backslash that escapes it belongs to it. */
const characterStart = (content: string, offset: number) =>
  /[^\p{L}\p{N}\s]/u.test(content.charAt(offset)) && /(?:^|[^\\])(?:\\\\)*\\$/.test(content.slice(0, offset)) ? offset - 1 : offset;

const caretTarget = (note: RenderedNote, offset: number, rect: DOMRect, side: "left" | "right"): CueTarget => ({
  placement: { at: "text", offset },
  rects: [viewportToNote(note, { left: rect[side] - 1, top: rect.top, width: 2, height: rect.height })],
});

/** Whether the text runs on without a space beyond this end of `node`, as in "**Vex**'s". */
function runsOn(node: Text, side: "previousSibling" | "nextSibling"): boolean {
  const text = node[side]?.textContent;
  if (!text) return false;
  return !/\s/.test(side === "nextSibling" ? text[0] : text[text.length - 1]);
}

interface WordHit { node: Text; words: Span[]; index: number; rect: DOMRect }

/** The word nearest to a point, of the text the point falls in or beside. */
function wordAt(note: RenderedNote, x: number, y: number): WordHit | null {
  const caret = caretFromPoint(x, y);
  if (!(caret?.node instanceof Text) || !note.container.contains(caret.node)) return null;
  const node = caret.node;
  if (node.parentElement?.closest(OPAQUE)) return null;

  const words = wordsOf(node.data);
  let hit: { index: number; rect: DOMRect; distance: number } | null = null;
  for (const [index, word] of words.entries()) {
    // The caret is in the word, or in the space beside it.
    if (word.end < caret.offset - 1 || word.start > caret.offset + 1) continue;
    for (const rect of rangeRects(node, word)) {
      const distance = distanceTo(rect, x, y);
      if (!hit || distance < hit.distance) hit = { index, rect, distance };
    }
  }
  return hit && { node, words, index: hit.index, rect: hit.rect };
}

function textTarget(note: RenderedNote, x: number, y: number): CueTarget | null {
  const hit = wordAt(note, x, y);
  if (!hit) return null;
  const { node, words, rect } = hit;
  const source = textSourceOffsets(note, node);
  const word = words[hit.index];
  const gluedBefore = word.start === 0 && runsOn(node, "previousSibling");
  const gluedAfter = word.end === node.length && runsOn(node, "nextSibling");
  const edge = Math.min(WORD_EDGE, rect.width * WORD_EDGE_SHARE);
  const inside = x > rect.left + edge && x < rect.right - edge;
  const phrase = inside || (gluedBefore && gluedAfter) ? phraseAround(node, words, hit.index) : null;
  if (phrase) return phraseTarget(note, node, phrase, source);

  const before = gluedAfter || (!gluedBefore && x < (rect.left + rect.right) / 2);
  if (before) {
    const offset = source[word.start];
    return offset < 0 ? null : caretTarget(note, characterStart(note.content, offset), rect, "left");
  }
  const next = words[hit.index + 1];
  const staysOnLine = next && !/[\r\n]/.test(node.data.slice(word.end, next.start));
  const offset = staysOnLine ? source[next.start] : source[word.end - 1] + 1;
  if (source[word.end - 1] < 0 || offset < 0) return null;
  return caretTarget(note, staysOnLine ? characterStart(note.content, offset) : offset, rect, "right");
}

function phraseTarget(note: RenderedNote, node: Text, phrase: Span, source: number[]): CueTarget | null {
  const start = source[phrase.start];
  const last = source[phrase.end - 1];
  if (start < 0 || last < 0) return null;
  // `==highlighted==` text is one phrase; its delimiters are not in the rendered text.
  const highlight = highlightAt(note.content, start);
  const from = highlight ? source.findIndex(offset => offset > highlight.start) : phrase.start;
  const to = highlight ? source.findLastIndex(offset => offset >= 0 && offset < highlight.end) + 1 : phrase.end;
  return {
    placement: { at: "phrase", start: highlight?.start ?? start, end: highlight?.end ?? last + 1 },
    rects: rangeRects(node, { start: from, end: to }).map(rect => viewportToNote(note, rect)),
    phrase: node.data.slice(from, to),
  };
}

/** Before or after something a cue cannot go into: another cue or a link. */
function besideTarget(note: RenderedNote, x: number, element: HTMLElement): CueTarget | null {
  const { content, sourceOffsets } = note;
  const box = element.getBoundingClientRect();
  const before = x < box.left + box.width / 2;
  const marker = element.dataset.cueRange;
  if (marker) {
    const [start, end] = parseSpan(marker);
    if (element.dataset.form !== "block") return caretTarget(note, before ? start : end, box, before ? "left" : "right");
    const lineEnd = end + /^[^\r\n]*(?:\r\n|\r|\n)?/.exec(content.slice(end))![0].length;
    const lineStart = Math.max(content.lastIndexOf("\n", start - 1), content.lastIndexOf("\r", start - 1)) + 1;
    return {
      placement: { at: "beside", offset: before ? Math.max(lineStart, Number(content.startsWith("\uFEFF"))) : lineEnd },
      rects: [viewportToNote(note, { left: before ? box.left - 5 : box.right + 3, top: box.top, width: 2, height: box.height })],
    };
  }
  const [start, end] = parseSpan(element.dataset.span ?? "");
  const offset = before
    ? (sourceOffsets.slice(0, start).findLast(source => source >= 0) ?? -1) + 1
    : sourceOffsets.slice(end).find(source => source >= 0) ?? content.length;
  return Number.isNaN(start) ? null : caretTarget(note, offset, box, before ? "left" : "right");
}

const hasMargin = ({ container }: RenderedNote) =>
  container.closest('[data-columns="2"]') === null
  && container.getBoundingClientRect().width >= SIDE_MIN_WIDTH * parseFloat(getComputedStyle(document.documentElement).fontSize);

/** The margin beside the line of `block` at height `y`, held by the last word of that line. */
function sideTarget(note: RenderedNote, { element }: Block, y: number): CueTarget | null {
  if (!element.matches(SIDE_BLOCKS)) return null;
  const box = element.getBoundingClientRect();
  // From the block's end towards its text: a callout or quote has padding there.
  for (const inset of [4, 24]) {
    const hit = wordAt(note, box.right - inset, y);
    if (!hit || !element.contains(hit.node)) continue;
    const last = textSourceOffsets(note, hit.node)[hit.words[hit.index].end - 1];
    if (last < 0) continue;
    const left = box.right + SIDE_GAP;
    const width = note.container.getBoundingClientRect().right - left;
    return {
      placement: { at: "side", offset: last + 1 },
      rects: [viewportToNote(note, { left, top: hit.rect.top - 4, width, height: 28 })],
    };
  }
  return null;
}

interface Block { element: HTMLElement; line: number; endLine: number }

function blocksOf({ container }: RenderedNote): Block[] {
  return [...container.children].flatMap(element => {
    const marked = element.matches("[data-block-line]") ? element : element.querySelector("[data-block-line]");
    if (!(element instanceof HTMLElement) || !(marked instanceof HTMLElement)) return [];
    return [{ element, line: Number(marked.dataset.blockLine), endLine: Number(marked.dataset.blockEnd) }];
  });
}

/** The offset of a one-based source line, or the end of the text. */
function lineOffset(content: string, line: number): number {
  let offset = Number(content.startsWith("\uFEFF"));
  for (let left = line - 1; left > 0; left -= 1) {
    const lineBreak = /\r\n|\r|\n/g;
    lineBreak.lastIndex = offset;
    if (!lineBreak.exec(content)) return content.length;
    offset = lineBreak.lastIndex;
  }
  return offset;
}

/** The gap before `blocks[index]`; the last one, at `blocks.length`, is after every block. */
function rowTarget(note: RenderedNote, blocks: Block[], index: number): CueTarget {
  const next = blocks[index];
  const previous = blocks[index - 1];
  const offset = next ? lineOffset(note.content, next.line)
    : previous ? lineOffset(note.content, previous.endLine + 1)
      : note.content.length;
  const above = previous && [...previous.element.getClientRects()].at(-1);
  const below = next && next.element.getClientRects()[0];
  const box = below ?? above ?? note.container.getBoundingClientRect();
  // Two blocks one above the other share the middle of their gap; a column break does not.
  const stacked = above && below && above.bottom <= below.top + 1;
  const top = stacked ? (above.bottom + below.top) / 2 : below ? below.top - 4 : above ? above.bottom + 6 : box.top;
  return {
    placement: { at: "row", offset },
    rects: [viewportToNote(note, { left: box.left, top: top - 1, width: box.width, height: 2 })],
  };
}

/** Every gap between the note's blocks, top to bottom, for placing with the keyboard. */
export function rowTargets(note: RenderedNote): CueTarget[] {
  const blocks = blocksOf(note);
  return Array.from({ length: blocks.length + 1 }, (_unused, index) => rowTarget(note, blocks, index));
}

/** For placing with the keyboard: the margin beside the first line of the block below the gap `row`. */
export function besideRow(note: RenderedNote, row: CueTarget): CueTarget | null {
  if (row.placement.at !== "row" || !hasMargin(note)) return null;
  const { offset } = row.placement;
  const block = blocksOf(note).find(({ line }) => lineOffset(note.content, line) === offset);
  // Half a line down, past a callout's padding and title.
  const first = block && (block.element.querySelector("[data-source-line]:not([data-source-anchor])") ?? block.element);
  return block && first ? sideTarget(note, block, first.getBoundingClientRect().top + 12) : null;
}

/**
 * Where a cue dropped at a point of the viewport goes. On a word it links the phrase, at a word's
 * edge it sits between the words, to the right of the text it stands beside that line, and between
 * two blocks it gets a row of its own.
 */
export function targetAt(note: RenderedNote, x: number, y: number): CueTarget | null {
  const blocks = blocksOf(note);
  if (hasMargin(note)) {
    // By height first: a heading above is as wide as the note, so it can be nearer than the text.
    const level = blocks.find(({ element }) => {
      const box = element.getBoundingClientRect();
      return x > box.right && y >= box.top && y <= box.bottom;
    });
    const beside = level && sideTarget(note, level, y);
    if (beside) return beside;
  }
  let nearest: { index: number; rect: DOMRect; distance: number } | null = null;
  for (const [index, { element }] of blocks.entries()) {
    // A block that breaks across columns has one rectangle in each.
    for (const rect of element.getClientRects()) {
      const distance = distanceTo(rect, x, y);
      if (!nearest || distance < nearest.distance) nearest = { index, rect, distance };
    }
  }
  if (!nearest) return rowTarget(note, blocks, 0);

  const { index, rect } = nearest;
  const inBlock = nearest.distance === 0 && y >= rect.top + BLOCK_EDGE && y <= rect.bottom - BLOCK_EDGE;
  if (inBlock) {
    const under = document.elementFromPoint(x, y);
    const solid = under?.closest<HTMLElement>("[data-cue-range], [data-span]");
    if (solid && note.container.contains(solid)) return besideTarget(note, x, solid);
    const inText = textTarget(note, x, y);
    if (inText) return inText;
  }
  return rowTarget(note, blocks, y < rect.top + rect.height / 2 ? index : index + 1);
}

/** Whether a selection reaches into an embedded passage, whose text is not this note's. */
export const touchesEmbed = ({ container }: RenderedNote, range: Range) =>
  [...container.querySelectorAll("[data-embed]")].some(embed => range.intersectsNode(embed));

/** The text selected in the note, when it is one phrase that can become a link. */
export function selectedPhrase(note: RenderedNote, selection: Selection | null): CueTarget | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!note.container.contains(range.commonAncestorContainer)) return null;

  const parts: { node: Text; start: number; end: number }[] = [];
  const texts = document.createTreeWalker(note.container, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    if (!(node instanceof Text) || !range.intersectsNode(node)) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    const text = node.data.slice(start, end);
    if (!text.trim()) continue;
    if (node.parentElement?.closest(OPAQUE)) return null;
    parts.push({
      node,
      start: start + text.length - text.trimStart().length,
      end: end - text.length + text.trimEnd().length,
    });
  }
  const first = parts[0];
  const last = parts.at(-1);
  // Cutting through emphasis would break its Markdown.
  if (!first || !last || first.node.parentElement !== last.node.parentElement) return null;
  const start = textSourceOffsets(note, first.node)[first.start];
  const end = textSourceOffsets(note, last.node)[last.end - 1];
  if (start < 0 || end < 0) return null;
  return {
    placement: { at: "phrase", start, end: end + 1 },
    rects: parts.flatMap(part => rangeRects(part.node, part)).map(rect => viewportToNote(note, rect)),
    phrase: parts.map(part => part.node.data.slice(part.start, part.end)).join(" "),
  };
}
