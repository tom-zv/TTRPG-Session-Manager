import { isFoundAction, scanActions, scanObsidianSpans } from "./actionScanner.js";
import type { ParseResult } from "./types.js";

/** A single atomic splice that inserts a paired round/ruling callout block. */
export interface PairedRoundEdit {
  /** Half-open range in the input text to replace; every byte outside stays unchanged. */
  from: number;
  to: number;
  /** Replacement text using the note's line ending. */
  insert: string;
  /** Selection range in the resulting text, placing the caret over the outer title. */
  selection: { start: number; end: number };
}

const DEFAULT_PAIR_TITLE = "Round";
const PAIR_TITLE_PREFIX = "> [!pair] ";

const bomLength = (text: string) => Number(text.startsWith("\uFEFF"));

/** The text's own line ending: that of its first line break, defaulting to LF. */
function detectLineEnding(text: string): "\r\n" | "\n" {
  return /\r\n|\r|\n/.exec(text)?.[0] === "\r\n" ? "\r\n" : "\n";
}

function lineStartAt(text: string, offset: number): number {
  let at = offset;
  const min = bomLength(text);
  while (at > min && text[at - 1] !== "\n" && text[at - 1] !== "\r") at -= 1;
  return at;
}

function lineEndAt(text: string, offset: number): number {
  let at = offset;
  while (at < text.length && text[at] !== "\n" && text[at] !== "\r") at += 1;
  return at;
}

function breakLengthAt(text: string, offset: number): number {
  if (text[offset] === "\r" && text[offset + 1] === "\n") return 2;
  if (text[offset] === "\n" || text[offset] === "\r") return 1;
  return 0;
}

function previousBreakLengthBefore(text: string, offset: number): number {
  if (offset >= 2 && text[offset - 2] === "\r" && text[offset - 1] === "\n") return 2;
  if (offset >= 1 && (text[offset - 1] === "\n" || text[offset - 1] === "\r")) return 1;
  return 0;
}

/** A code block with its closing line. Without one it runs to the end of the note. */
const CLOSED_FENCE = /[\r\n] {0,3}(?:`{3,}|~{3,})[ \t]*$/;

/** Why nothing can go in place of `[from, to)`: it cuts through properties, code or a comment. */
function blockedReason(text: string, from: number, to: number): string | null {
  if (from < bomLength(text) || to < from || to > text.length) return "That position is outside the note";
  for (const { kind, start, end } of scanObsidianSpans(text)) {
    if (kind === "frontmatter") {
      if (from < end) return "Cannot insert a round inside properties";
      continue;
    }
    const isCode = kind === "fence" || kind === "code";
    // The range of a code block takes in the line break after it.
    const block = text.slice(start, end).replace(/(?:\r\n|\r|\n)$/, "");
    const isOpen = kind === "unclosedComment" || (kind === "fence" && !CLOSED_FENCE.test(block));
    const last = kind === "fence" && !isOpen ? start + block.length : end;
    const cuts = (at: number) => at > start && (at < last || (isOpen && at === last));
    if (cuts(from) || cuts(to)) return `Cannot insert a round inside ${isCode ? "code" : "a comment"}`;
    // The scanner does not see quoted code blocks: a cue written in one would start to work.
    if (kind === "fence" && from < to && from <= start && to >= last) return "A round cannot take in a code block";
  }
  return null;
}

const QUOTED_LINE = /^ {0,3}>/;
const EMPTY_QUOTED_LINE = /^(?:[ \t]*>)+[ \t]*$/;
/** A line that starts a block of its own, so that it does not carry on the quote above it. */
const STARTS_BLOCK = /^ {0,3}(?:`{3}|~{3}|#{1,6}(?:[ \t]|$)|[-*+][ \t]|\d{1,9}[.)][ \t]|(?:[-*_][ \t]*){3,}$)/;

/** The outermost quotes and callouts, from the start of their first line to the end of their last. */
function quotesIn(text: string): Array<{ start: number; end: number }> {
  const hidden = scanObsidianSpans(text).filter(span => span.kind === "frontmatter" || span.kind === "fence" || (span.kind === "comment" && !span.singleLine));
  const quotes: Array<{ start: number; end: number }> = [];
  let open: { start: number; end: number } | undefined;
  let canCarryOn = false;
  for (let at = bomLength(text); at < text.length;) {
    const end = lineEndAt(text, at);
    const line = text.slice(at, end);
    const isQuoted = QUOTED_LINE.test(line) && !hidden.some(span => at >= span.start && at < span.end);
    if (isQuoted) {
      if (open) open.end = end;
      else quotes.push((open = { start: at, end }));
      canCarryOn = !EMPTY_QUOTED_LINE.test(line);
    } else if (open && canCarryOn && line.trim() !== "" && !STARTS_BLOCK.test(line)) {
      open.end = end;
    } else {
      open = undefined;
    }
    at = end + breakLengthAt(text, end);
  }
  return quotes;
}

/** Whether every cue of `before` is still the same cue in `after`, and nothing else became one. */
function keepsCues(before: string, after: string): boolean {
  const cuesOf = (text: string) => {
    const { actions, problems } = scanActions(text);
    // A phrase over two lines, which is its cue's label, has the new quote marks in it.
    const labelOf = (label: string) => label.replace(/[\r\n]+(?:[ \t]*>)*[ \t]*/g, " ");
    return JSON.stringify([actions.map(found =>
      isFoundAction(found) ? [found.form, labelOf(found.action.label), found.action.effects] : [found.form, found.reference]), problems.length]);
  };
  return cuesOf(before) === cuesOf(after);
}

/** Builds the paired round/ruling callout block using `eol`, with optional selected lines as the round's body. */
export function formatPairedRoundBlock(selected: string, eol: "\r\n" | "\n" = "\n"): {
  text: string;
  titleStart: number;
  titleEnd: number;
} {
  const hasSelection = selected.trim().length > 0;
  let bodyLines: string[];
  if (hasSelection) {
    // Drop a single trailing line break (e.g. from triple-clicking a line) so we don't add a stray empty quote line.
    const trimmedBreak = selected.replace(/(?:\r\n|\r|\n)$/, "");
    bodyLines = trimmedBreak.split(/\r\n|\r|\n/).map(line => (line.length > 0 ? `> > ${line}` : "> >"));
  } else {
    bodyLines = ["> > "];
  }

  const lines = [
    `${PAIR_TITLE_PREFIX}${DEFAULT_PAIR_TITLE}`,
    "> > [!round] Round",
    ...bodyLines,
    ">",
    "> > [!ruling] Ruling",
    "> > ",
  ];
  return {
    text: lines.join(eol),
    titleStart: PAIR_TITLE_PREFIX.length,
    titleEnd: PAIR_TITLE_PREFIX.length + DEFAULT_PAIR_TITLE.length,
  };
}

/**
 * Computes an atomic splice that inserts a paired round/ruling block at `[start, end)`.
 * Every byte outside `[from, to)` stays untouched; blank lines are added where Markdown requires them.
 */
export function buildPairedRoundEdit(
  text: string,
  start: number,
  end: number = start,
  explicitEol?: "\r\n" | "\n",
): ParseResult<PairedRoundEdit> {
  const blocked = blockedReason(text, start, end);
  if (blocked) return { ok: false, error: blocked };

  const eol = explicitEol ?? detectLineEnding(text);
  const min = bomLength(text);
  const hasSelection = end > start && text.slice(start, end).trim().length > 0;
  const { text: block, titleStart, titleEnd } = formatPairedRoundBlock(hasSelection ? text.slice(start, end) : "", eol);

  let from = start;
  let to = end;

  const quotes = quotesIn(text);
  if (hasSelection && quotes.some(quote => start < quote.end && end > quote.start && (start > quote.start || end < quote.end))) {
    return { ok: false, error: "Select the whole quote or callout, or put the caret in it to insert a round below it" };
  }
  const around = hasSelection ? undefined : quotes.find(quote => start > quote.start && start <= quote.end);
  if (around) {
    // In a quote, callout or another round: below all of it, so that it stays whole.
    from = around.end;
    to = around.end;
  } else if (!hasSelection) {
    const lineFrom = lineStartAt(text, start);
    const lineTo = lineEndAt(text, start);
    const lineText = text.slice(lineFrom, lineTo);
    if (lineText.trim() === "") {
      // Blank line: keep untouched bytes on empty line, or replace whitespace-only line if caret is there.
      from = lineFrom;
      to = lineTo;
    } else if (start === lineFrom) {
      // Caret at start of a non-empty line: insert directly before this line.
      from = lineFrom;
      to = lineFrom;
    } else {
      // Caret mid-line or at end of a non-empty line: insert after this line so the sentence is not split.
      from = lineTo;
      to = lineTo;
    }
  }

  // Determine leading blank lines needed before `> [!pair]`.
  let lead = "";
  if (from > min) {
    const prevBreak = previousBreakLengthBefore(text, from);
    if (prevBreak > 0) {
      // `from` is at a line start.
      const prevLineEnd = from - prevBreak;
      const prevLineStart = lineStartAt(text, prevLineEnd);
      const prevLineBlank = text.slice(prevLineStart, prevLineEnd).trim() === "";
      lead = prevLineBlank ? "" : eol;
    } else {
      // `from` is after text on the same line.
      const lineFrom = lineStartAt(text, from);
      const beforeOnLine = text.slice(lineFrom, from);
      if (beforeOnLine.trim() === "") {
        const linePrevBreak = previousBreakLengthBefore(text, lineFrom);
        if (lineFrom === min) {
          lead = eol;
        } else {
          const prevLineEnd = lineFrom - linePrevBreak;
          const prevLineStart = lineStartAt(text, prevLineEnd);
          const prevLineBlank = text.slice(prevLineStart, prevLineEnd).trim() === "";
          lead = prevLineBlank ? eol : eol + eol;
        }
      } else {
        lead = eol + eol;
      }
    }
  }

  // Determine trailing blank lines needed after the block so Markdown does not lazily continue it.
  let tail = "";
  if (to < text.length) {
    const nextBreak = breakLengthAt(text, to);
    if (nextBreak > 0) {
      const afterBreak = to + nextBreak;
      if (afterBreak < text.length) {
        const nextLineEnd = lineEndAt(text, afterBreak);
        const nextLineBlank = text.slice(afterBreak, nextLineEnd).trim() === "";
        tail = nextLineBlank ? "" : eol;
      }
    } else {
      const restEnd = lineEndAt(text, to);
      const restBlank = text.slice(to, restEnd).trim() === "";
      if (restBlank) {
        const afterRestBreak = restEnd + breakLengthAt(text, restEnd);
        if (afterRestBreak >= text.length) {
          tail = "";
        } else {
          const nextLineEnd = lineEndAt(text, afterRestBreak);
          const nextLineBlank = text.slice(afterRestBreak, nextLineEnd).trim() === "";
          tail = nextLineBlank ? "" : eol;
        }
      } else {
        tail = eol + eol;
      }
    }
  }

  const insert = lead + block + tail;
  // The place below a line or quote can be inside something the caret was not in.
  const blockedThere = blockedReason(text, from, to);
  if (blockedThere) return { ok: false, error: blockedThere };
  if (!keepsCues(text, text.slice(0, from) + insert + text.slice(to))) {
    return { ok: false, error: "The selection ends inside a cue. Select all of it or none" };
  }
  const blockStart = from + lead.length;
  return {
    ok: true,
    value: {
      from,
      to,
      insert,
      selection: { start: blockStart + titleStart, end: blockStart + titleEnd },
    },
  };
}

/** Applies `buildPairedRoundEdit` directly to `text`, returning the new text and title selection. */
export function insertPairedRound(
  text: string,
  start: number,
  end: number = start,
): ParseResult<{ text: string; selection: { start: number; end: number } }> {
  const built = buildPairedRoundEdit(text, start, end);
  if (!built.ok) return built;
  const { from, to, insert, selection } = built.value;
  return {
    ok: true,
    value: {
      text: text.slice(0, from) + insert + text.slice(to),
      selection,
    },
  };
}
