import {
  formatActionMarker,
  formatLinkCloseMarker,
  formatLinkOpenMarker,
  formatMarkerAs,
  formatReferenceCloseMarker,
  validateAction,
} from "./actionMarker.js";
import { isFoundAction, namedForm, scanActions, scanObsidianSpans } from "./actionScanner.js";
import type { FoundAction, FoundMarker, MarkerProblem, SourceRange } from "./actionScanner.js";
import type { ActionPlacement, NoteAction, NoteActionForm, ParseResult } from "./types.js";

/** Characters after which a space before a removed marker is no longer needed. */
const NO_SPACE_BEFORE = /^[ \t\r\n.,;:!?)\]]?$/;
const SPACE = /^[ \t]$/;
export const BLANK_LINE = /(?:\r\n|\r(?!\n)|\n)[ \t]*[\r\n]/;
export const STALE = "The note no longer has that marker";

const fail = (error: string): ParseResult<string> => ({ ok: false, error });

/** The text's own line ending: that of its first line break. */
function lineEnding(text: string): string {
  return /\r\n|\r|\n/.exec(text)?.[0] === "\r\n" ? "\r\n" : "\n";
}

const bomLength = (text: string) => Number(text.startsWith("﻿"));

/** A line prefix containing only blockquote markers and horizontal whitespace. */
const QUOTE_ONLY_PREFIX = /^(?:[^\S\r\n]*>)*[^\S\r\n]*$/;
const LEADING_QUOTE_PREFIX = /^((?:[ \t]*>)+[ \t]*)/;

function quoteDepthOf(line: string): number {
  const prefix = LEADING_QUOTE_PREFIX.exec(line)?.[1] ?? "";
  let depth = 0;
  for (const ch of prefix) if (ch === ">") depth += 1;
  return depth;
}

/** Leading quote marks of `line`, normalized with a single trailing space when non-empty. */
function quoteLinePrefix(line: string): string {
  const raw = LEADING_QUOTE_PREFIX.exec(line)?.[1] ?? "";
  if (!raw) return "";
  return /[ \t]$/.test(raw) ? raw : raw + " ";
}

/** Leading `depth` quote marks from `line`, normalized for a content line or a blank separator line. */
function quotePrefixAtDepth(line: string, depth: number, blank: boolean): string {
  if (depth <= 0) return "";
  let pos = 0;
  let seen = 0;
  while (pos < line.length && seen < depth) {
    const match = /^[ \t]*>[ \t]?/.exec(line.slice(pos));
    if (!match) break;
    pos += match[0].length;
    seen += 1;
  }
  const raw = line.slice(0, pos);
  return blank ? raw.trimEnd() : /[ \t]$/.test(raw) ? raw : raw + " ";
}
/** A line of only `=` or `-` would underline the marker line above it into a setext heading. */
const SETEXT_UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*(?:\r\n|\r|\n|$)/;

const isLineStart = (text: string, offset: number) =>
  offset === bomLength(text) || /[\r\n]/.test(text.charAt(offset - 1));

/** Why nothing may be inserted at `offset`, or null. */
function offsetError(text: string, offset: number): string | null {
  if (!Number.isInteger(offset) || offset < bomLength(text) || offset > text.length) {
    return "That position is outside the note";
  }
  if (text.charAt(offset - 1) === "\r" && text.charAt(offset) === "\n") return "That position splits a line ending";
  for (const span of scanObsidianSpans(text)) {
    if (span.kind === "frontmatter") {
      if (offset < span.end) return "That position is inside the frontmatter";
    } else if (offset > span.start && offset < span.end) {
      return span.kind === "fence" || span.kind === "code"
        ? "That position is inside code"
        : "That position is inside a marker or comment";
    }
  }
  return null;
}

/** The action as it will be written, or the first reason the validator refuses it. */
function validated(action: NoteAction, labelOptional = false): ParseResult<NoteAction> {
  const error = validateAction(action, { labelOptional })[0];
  return error ? { ok: false, error } : { ok: true, value: action };
}

/** A link whose label is its wrapped text (or empty, which means the same) is written without one. */
function validatedLink(action: NoteAction, phrase: string): ParseResult<NoteAction> {
  const label = action.label.trim();
  const omit = label === "" || label === phrase;
  return validated(omit ? { ...action, label: "" } : action, omit);
}

const sameAction = (a: NoteAction, b: NoteAction) => formatActionMarker(a) === formatActionMarker(b);

/** Whether two markers say the same, wherever they are. */
export const sameMarker = (a: FoundMarker, b: FoundMarker) =>
  isFoundAction(a) && isFoundAction(b)
    ? a.form === b.form && sameAction(a.action, b.action)
    : !isFoundAction(a) && !isFoundAction(b)
      && formatReferenceCloseMarker(a.reference, false) === formatReferenceCloseMarker(b.reference, false);

interface Expected {
  start: number;
  forms: readonly NoteActionForm[];
  action: NoteAction;
  actionCount: number;
  maxProblems: number;
}

/** Accepts a result only if it scans back to the written action and breaks no other marker. */
function checked(result: string, expected: Expected): ParseResult<string> {
  const { actions, problems } = scanActions(result);
  const written = actions.some(
    found =>
      found.range.start === expected.start &&
      isFoundAction(found) &&
      expected.forms.includes(found.form) &&
      sameAction(found.action, expected.action),
  );
  if (written && actions.length === expected.actionCount && problems.length <= expected.maxProblems) {
    return { ok: true, value: result };
  }
  const problem = problems.find(item => item.range.start === expected.start);
  return fail(problem?.reason ?? "An action cannot go at that position");
}

export const splice = (text: string, range: SourceRange, insert: string) =>
  text.slice(0, range.start) + insert + text.slice(range.end);

/** Inserts a block marker as its own line at `offset` (a line start, e.g. Heading.insertOffset). */
export function insertBlockAction(text: string, offset: number, action: NoteAction): ParseResult<string> {
  const valid = validated(action);
  if (!valid.ok) return valid;
  const refused = offsetError(text, offset);
  if (refused) return fail(refused);
  const atLineStart = isLineStart(text, offset);
  if (!atLineStart && offset !== text.length) return fail("A block action goes at the start of a line");

  const eol = lineEnding(text);
  const marker = formatActionMarker(valid.value);
  // A blank line keeps a following `---` or `===` line from turning the marker into a heading (11-R4).
  const separator = SETEXT_UNDERLINE.test(text.slice(offset)) ? eol + eol : eol;
  const inserted = atLineStart ? marker + separator : eol + marker;
  const before = scanActions(text);
  return checked(splice(text, { start: offset, end: offset }, inserted), {
    start: atLineStart ? offset : offset + eol.length,
    forms: ["block"],
    action: valid.value,
    actionCount: before.actions.length + 1,
    maxProblems: before.problems.length,
  });
}

/**
 * Inserts an inline marker at `offset` (inside a line, not inside code or another marker), or one
 * shown beside that line.
 */
export function insertInlineAction(
  text: string,
  offset: number,
  action: NoteAction,
  form: "inline" | "side" = "inline",
): ParseResult<string> {
  const valid = validated(action);
  if (!valid.ok) return valid;
  const refused = offsetError(text, offset);
  if (refused) return fail(refused);

  const before = scanActions(text);
  return checked(splice(text, { start: offset, end: offset }, formatMarkerAs(form, valid.value)), {
    start: offset,
    // On an otherwise empty line the inline marker reads as a block.
    forms: form === "side" ? ["side"] : ["inline", "block"],
    action: valid.value,
    actionCount: before.actions.length + 1,
    maxProblems: before.problems.length,
  });
}

/** Wraps text[start, end) in a link marker pair. Refuses an empty range, a range across a blank
 *  line, or one that contains or cuts through another marker or a code fence. */
export function wrapAsLink(text: string, start: number, end: number, action: NoteAction): ParseResult<string> {
  const phrase = text.slice(start, end).trim();
  if (start >= end || !phrase) return fail("Select some text to make a link");
  const valid = validatedLink(action, phrase);
  if (!valid.ok) return valid;
  const refused = offsetError(text, start) ?? offsetError(text, end);
  if (refused) return fail(refused);
  if (BLANK_LINE.test(text.slice(start, end))) return fail("A link cannot span a blank line");

  const before = scanActions(text);
  const markers = [...before.actions.map(found => found.range), ...before.problems.map(problem => problem.range)];
  if (markers.some(range => range.start < end && range.end > start)) {
    return fail("The selection touches another action");
  }
  if (scanObsidianSpans(text).some(span => span.kind === "fence" && span.start < end && span.end > start)) {
    return fail("The selection touches a code block");
  }

  const result =
    text.slice(0, start) +
    formatLinkOpenMarker() +
    text.slice(start, end) +
    formatLinkCloseMarker(valid.value) +
    text.slice(end);
  return checked(result, {
    start,
    forms: ["link"],
    action: { ...valid.value, label: valid.value.label || phrase },
    actionCount: before.actions.length + 1,
    maxProblems: before.problems.length,
  });
}

/** The marker in `text` that `found` describes; null when the text has changed under it. */
export function locate<Found extends FoundMarker>(text: string, found: Found): Found | null {
  const current = scanActions(text).actions.find(
    ({ range }) => range.start === found.range.start && range.end === found.range.end,
  );
  // The same marker is of the same variant.
  return current && sameMarker(current, found) ? current as Found : null;
}

/** Rewrites one found action with new label and effects, keeping its form and position. */
export function replaceAction(text: string, found: FoundAction, action: NoteAction): ParseResult<string> {
  const current = locate(text, found);
  if (!current) return fail(STALE);
  const phrase = current.wrapped ? text.slice(current.wrapped.start, current.wrapped.end).trim() : "";
  const valid = current.close ? validatedLink(action, phrase) : validated(action);
  if (!valid.ok) return valid;

  const result = current.close
    ? splice(text, current.close, formatLinkCloseMarker(valid.value))
    : splice(text, current.range, formatMarkerAs(current.form, valid.value));
  const before = scanActions(text);
  return checked(result, {
    start: current.range.start,
    forms: [current.form],
    action: { ...valid.value, label: valid.value.label || phrase },
    actionCount: before.actions.length,
    maxProblems: before.problems.length,
  });
}

/**
 * Repairs a marker the scanner reported. A link whose two markers are both reported keeps its
 * opener and phrase and gets a new close marker; any other stray or invalid marker is replaced by
 * a plain action marker.
 */
export function replaceProblem(text: string, problem: MarkerProblem, action: NoteAction): ParseResult<string> {
  const { actions, problems } = scanActions(text);
  const index = problems.findIndex(
    item => item.range.start === problem.range.start && item.range.end === problem.range.end,
  );
  if (index < 0) return fail(STALE);

  const markerAt = (item: MarkerProblem) => text.slice(item.range.start, item.range.end);
  const isOpen = (item?: MarkerProblem) => item !== undefined && markerAt(item) === formatLinkOpenMarker();
  const isClose = (item?: MarkerProblem) => item !== undefined && markerAt(item).startsWith("%%ttrpg]");
  const target = problems[index];
  // The scanner reports a refused pair as its opener, then its closer, with one reason.
  const first = isClose(target) ? index - 1 : index;
  const [open, close] = [problems[first], problems[first + 1]];

  if (isOpen(open) && isClose(close) && open.reason === close.reason) {
    const phrase = text.slice(open.range.end, close.range.start).trim();
    const valid = validatedLink(action, phrase);
    if (!valid.ok) return valid;
    return checked(splice(text, close.range, formatLinkCloseMarker(valid.value)), {
      start: open.range.start,
      forms: ["link"],
      action: { ...valid.value, label: valid.value.label || phrase },
      actionCount: actions.length + 1,
      maxProblems: problems.length - 2,
    });
  }

  const valid = validated(action);
  if (!valid.ok) return valid;
  const named = namedForm(markerAt(target));
  return checked(splice(text, target.range, formatMarkerAs(named ?? "block", valid.value)), {
    start: target.range.start,
    forms: named ? [named] : ["inline", "block"],
    action: valid.value,
    actionCount: actions.length + 1,
    maxProblems: problems.length - 1,
  });
}

/**
 * Removes one marker. Alone on its line, the line goes with it. Otherwise, with `trimSpace`, one
 * adjacent space goes too when that does not join two words.
 */
function removeMarker(text: string, range: SourceRange, trimSpace: boolean): string {
  let lineStart = range.start;
  while (lineStart > bomLength(text) && !/[\r\n]/.test(text.charAt(lineStart - 1))) lineStart -= 1;
  const rest = /^[^\r\n]*/.exec(text.slice(range.end))![0];
  let lineEnd = range.end + rest.length;

  if (QUOTE_ONLY_PREFIX.test(text.slice(lineStart, range.start)) && !rest.trim()) {
    const lineBreak = /^(?:\r\n|\r|\n)/.exec(text.slice(lineEnd))?.[0];
    if (lineBreak) lineEnd += lineBreak.length;
    // The last line has no break of its own: take the one before it.
    else lineStart -= /(?:\r\n|\r|\n)$/.exec(text.slice(0, lineStart))?.[0].length ?? 0;
    return splice(text, { start: lineStart, end: lineEnd }, "");
  }

  let { start, end } = range;
  if (trimSpace) {
    const before = text.charAt(start - 1);
    const after = text.charAt(end);
    if (SPACE.test(before) && NO_SPACE_BEFORE.test(after)) start -= 1;
    else if (SPACE.test(after) && (start === lineStart || /[\r\n]/.test(before))) end += 1;
  }
  return splice(text, { start, end }, "");
}

/** Block: removes the whole line. Inline: removes the marker and one adjacent space. Link or reference: removes both markers and keeps the wrapped phrase. */
export function deleteAction(text: string, found: FoundMarker): ParseResult<string> {
  const current = locate(text, found);
  if (!current) return fail(STALE);
  if (current.open && current.close) {
    // The closer first, so the opener's offsets still hold.
    return { ok: true, value: removeMarker(removeMarker(text, current.close, false), current.open, false) };
  }
  return { ok: true, value: removeMarker(text, current.range, true) };
}

/** Removes a stray marker the scanner reported (a problem range). */
export function deleteRange(text: string, range: { start: number; end: number }): ParseResult<string> {
  const reported = scanActions(text).problems.some(
    problem => problem.range.start === range.start && problem.range.end === range.end,
  );
  if (!reported) return fail(STALE);
  const isLinkMarker = /^%%ttrpg[[\]]/.test(text.slice(range.start, range.end));
  return { ok: true, value: removeMarker(text, range, !isLinkMarker) };
}

const lineStartAt = (text: string, offset: number) => {
  let start = offset;
  while (start > bomLength(text) && !/[\r\n]/.test(text.charAt(start - 1))) start -= 1;
  return start;
};
/** The line break and everything before it on the line at `offset`. */
const restOfLine = (text: string, offset: number) => /^[^\r\n]*(?:\r\n|\r|\n)?/.exec(text.slice(offset))![0];

/** Whether the line that ends just before the line start `offset` holds any text. */
const followsText = (text: string, offset: number) =>
  offset > bomLength(text) && text.slice(lineStartAt(text, offset - (text.slice(0, offset).endsWith("\r\n") ? 2 : 1)), offset).trim() !== "";

/** The line ending just before `offset` (without its trailing line break), or "" at start of text. */
function previousLineOf(text: string, offset: number): string {
  if (offset <= bomLength(text)) return "";
  const breakLen = text.slice(0, offset).endsWith("\r\n") ? 2 : /[\r\n]$/.test(text.slice(0, offset)) ? 1 : 0;
  const end = offset - breakLen;
  return text.slice(lineStartAt(text, end), end);
}

/**
 * Inserts a block marker as a paragraph of its own at a line start or the end of the text. Blank
 * lines are added where a neighbouring line would otherwise take the marker into its own block.
 * Inside a blockquote (both neighbouring lines quoted), keeps the shared quote marks.
 */
function insertRow(text: string, offset: number, action: NoteAction): ParseResult<string> {
  const valid = validated(action);
  if (!valid.ok) return valid;
  const refused = offsetError(text, offset);
  if (refused) return fail(refused);
  const atLineStart = isLineStart(text, offset);
  if (!atLineStart && offset !== text.length) return fail("A block action goes at the start of a line");

  const eol = lineEnding(text);
  const next = restOfLine(text, offset);
  const nextContent = next.replace(/(?:\r\n|\r|\n)$/, "");
  const prevContent = atLineStart ? previousLineOf(text, offset) : text.slice(lineStartAt(text, offset), offset);
  const sharedDepth = atLineStart ? Math.min(quoteDepthOf(prevContent), quoteDepthOf(nextContent)) : 0;
  const prefix = sharedDepth > 0 ? quotePrefixAtDepth(nextContent, sharedDepth, false) : "";
  const blankLine = sharedDepth > 0 ? quotePrefixAtDepth(nextContent, sharedDepth, true) : "";
  const prevHasText = sharedDepth > 0 ? !QUOTE_ONLY_PREFIX.test(prevContent) : (!atLineStart || followsText(text, offset));
  const nextHasText = sharedDepth > 0 ? !QUOTE_ONLY_PREFIX.test(nextContent) : next.trim() !== "";

  const lead = (atLineStart ? "" : eol) + (prevHasText ? blankLine + eol : "");
  const tail = offset === text.length ? (atLineStart ? eol : "") : eol + (nextHasText ? blankLine + eol : "");
  const before = scanActions(text);
  return checked(splice(text, { start: offset, end: offset }, lead + prefix + formatActionMarker(valid.value) + tail), {
    start: offset + lead.length + prefix.length,
    forms: ["block"],
    action: valid.value,
    actionCount: before.actions.length + 1,
    maxProblems: before.problems.length,
  });
}

/**
 * Inserts a block marker beside an existing block action at `offset`, preserving that block
 * action's leading quote marks when it sits inside a blockquote or callout.
 */
function insertBeside(text: string, offset: number, action: NoteAction): ParseResult<string> {
  const valid = validated(action);
  if (!valid.ok) return valid;
  const refused = offsetError(text, offset);
  if (refused) return fail(refused);
  const atLineStart = isLineStart(text, offset);
  if (!atLineStart && offset !== text.length) return fail("A block action goes at the start of a line");

  const before = scanActions(text);
  const blockLinePrefix = (line: string, lineOffset: number) => {
    const lineEnd = lineOffset + line.length;
    const hasBlock = before.actions.some(
      found => found.form === "block" && found.range.start >= lineOffset && found.range.end <= lineEnd,
    );
    return hasBlock ? quoteLinePrefix(line) : "";
  };

  let prefix = "";
  if (atLineStart && offset < text.length) {
    const currentLine = restOfLine(text, offset).replace(/(?:\r\n|\r|\n)$/, "");
    prefix = blockLinePrefix(currentLine, offset);
  }
  if (!prefix && offset > bomLength(text)) {
    const prevLine = atLineStart ? previousLineOf(text, offset) : text.slice(lineStartAt(text, offset), offset);
    const prevBreak = atLineStart ? (text.slice(0, offset).endsWith("\r\n") ? 2 : 1) : 0;
    prefix = blockLinePrefix(prevLine, offset - prevBreak - prevLine.length);
  }

  const eol = lineEnding(text);
  const marker = prefix + formatActionMarker(valid.value);
  const separator = SETEXT_UNDERLINE.test(text.slice(offset)) ? eol + eol : eol;
  const inserted = atLineStart ? marker + separator : eol + marker;
  return checked(splice(text, { start: offset, end: offset }, inserted), {
    start: (atLineStart ? offset : offset + eol.length) + prefix.length,
    forms: ["block"],
    action: valid.value,
    actionCount: before.actions.length + 1,
    maxProblems: before.problems.length,
  });
}

/** Where the next shelved action goes: after the last one, or at the end of the text. */
function shelfOffset(text: string): number {
  const last = scanActions(text).actions.filter(found => found.form === "shelf").at(-1);
  return last ? last.range.end + restOfLine(text, last.range.end).length : text.length;
}

/** Adds an action to the note's shelf: a marker line at the end of the file, after earlier ones. */
function insertShelfAction(text: string, action: NoteAction): ParseResult<string> {
  const valid = validated(action);
  if (!valid.ok) return valid;
  const before = scanActions(text);
  const offset = shelfOffset(text);
  const refused = offsetError(text, offset);
  if (refused) return fail(refused);

  const eol = lineEnding(text);
  const atLineStart = isLineStart(text, offset);
  const hasShelf = before.actions.some(found => found.form === "shelf");
  // A blank line keeps the first one out of a table or list that ends the note.
  const lead = (atLineStart ? "" : eol) + (offset === text.length && !hasShelf && (!atLineStart || followsText(text, offset)) ? eol : "");
  const inserted = lead + formatMarkerAs("shelf", valid.value) + (atLineStart && offset > bomLength(text) ? eol : "");
  return checked(splice(text, { start: offset, end: offset }, inserted), {
    start: offset + lead.length,
    forms: ["shelf"],
    action: valid.value,
    actionCount: before.actions.length + 1,
    maxProblems: before.problems.length,
  });
}

/** The `==highlight==` that holds `offset`, delimiters included. */
export function highlightAt(text: string, offset: number): SourceRange | null {
  const start = lineStartAt(text, offset);
  for (const match of restOfLine(text, start).matchAll(/==[^=\r\n]+==/g)) {
    const range = { start: start + match.index, end: start + match.index + match[0].length };
    if (range.start < offset && offset < range.end) return range;
  }
  return null;
}

/**
 * The exact place a placement means. Markers inside a highlight would leave its `==` showing, so it
 * takes in or clears all of it. A cue beside a line goes below the ones already there.
 */
export function settle(text: string, placement: ActionPlacement): ActionPlacement {
  if (placement.at === "text" || placement.at === "side") {
    let offset = highlightAt(text, placement.offset)?.end ?? placement.offset;
    if (placement.at === "side") {
      for (const { form, range } of scanActions(text).actions) {
        if (form === "side" && range.start === offset) offset = range.end;
      }
    }
    return { ...placement, offset };
  }
  if (placement.at !== "phrase") return placement;
  return {
    ...placement,
    start: highlightAt(text, placement.start)?.start ?? placement.start,
    end: highlightAt(text, placement.end)?.end ?? placement.end,
  };
}

/** Writes a new action at `placement`. */
export function placeAction(text: string, wanted: ActionPlacement, action: NoteAction): ParseResult<string> {
  const placement = settle(text, wanted);
  switch (placement.at) {
    case "phrase":
      return wrapAsLink(text, placement.start, placement.end, action);
    case "text":
      return insertInlineAction(text, placement.offset, action);
    case "side":
      return insertInlineAction(text, placement.offset, action, "side");
    case "row":
      return insertRow(text, placement.offset, action);
    case "beside":
      return insertBeside(text, placement.offset, action);
    case "shelf":
      return insertShelfAction(text, action);
  }
}

/**
 * Moves a found action to `placement`, in whatever form that place gives it. Returns the text
 * unchanged when the action is already there.
 */
export function moveAction(text: string, found: FoundAction, wanted: ActionPlacement): ParseResult<string> {
  const placement = settle(text, wanted);
  const current = locate(text, found);
  if (!current) return fail(STALE);
  if (placement.at === "shelf" && current.form === "shelf") return { ok: true, value: text };

  // A link named by its phrase takes the name of the next phrase.
  const phrase = current.wrapped && text.slice(current.wrapped.start, current.wrapped.end).trim();
  const action = placement.at === "phrase" && current.action.label === phrase
    ? { ...current.action, label: "" }
    : current.action;
  const placed = placeAction(text, placement, action);
  if (!placed.ok) return placed;

  const at = placement.at === "phrase" ? placement.start : placement.at === "shelf" ? shelfOffset(text) : placement.offset;
  const shift = at <= current.range.start ? placed.value.length - text.length : 0;
  const shifted = (range: SourceRange) => ({ start: range.start + shift, end: range.end + shift });
  const moved: FoundAction = {
    ...current,
    range: shifted(current.range),
    ...(current.open && { open: shifted(current.open) }),
    ...(current.wrapped && { wrapped: shifted(current.wrapped) }),
    ...(current.close && { close: shifted(current.close) }),
  };
  const removed = deleteAction(placed.value, moved);
  if (!removed.ok) return removed;

  let result = removed.value;
  if (current.form === "block") {
    // The row's own blank line goes too, so moving a cue about does not leave gaps behind.
    const gap = lineStartAt(placed.value, moved.range.start);
    const next = restOfLine(result, gap);
    const nextContent = next.replace(/(?:\r\n|\r|\n)$/, "");
    const prevContent = previousLineOf(result, gap);
    const sameQuoteBlank =
      QUOTE_ONLY_PREFIX.test(nextContent)
      && QUOTE_ONLY_PREFIX.test(prevContent)
      && quoteDepthOf(nextContent) === quoteDepthOf(prevContent);
    if (gap > bomLength(result) && next !== "" && sameQuoteBlank) {
      result = splice(result, { start: gap, end: gap + next.length }, "");
    }
  }
  const before = scanActions(text);
  const after = scanActions(result);
  if (after.actions.length !== before.actions.length || after.problems.length > before.problems.length) {
    return fail("An action cannot go at that position");
  }
  return { ok: true, value: result };
}
