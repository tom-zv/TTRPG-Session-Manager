import { formatActionMarker, formatLinkCloseMarker, formatLinkOpenMarker, validateAction } from "./actionMarker.js";
import { scanActions, scanObsidianSpans } from "./actionScanner.js";
import type { FoundAction, MarkerProblem, SourceRange } from "./actionScanner.js";
import type { NoteAction, NoteActionForm, ParseResult } from "./types.js";

/** Characters after which a space before a removed marker is no longer needed. */
const NO_SPACE_BEFORE = /^[ \t\r\n.,;:!?)\]]?$/;
const SPACE = /^[ \t]$/;
const BLANK_LINE = /(?:\r\n|\r(?!\n)|\n)[ \t]*[\r\n]/;
const STALE = "The note no longer has that marker";

const fail = (error: string): ParseResult<string> => ({ ok: false, error });

/** The text's own line ending: that of its first line break. */
function lineEnding(text: string): string {
  return /\r\n|\r|\n/.exec(text)?.[0] === "\r\n" ? "\r\n" : "\n";
}

const bomLength = (text: string) => Number(text.startsWith("﻿"));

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
      expected.forms.includes(found.form) &&
      sameAction(found.action, expected.action),
  );
  if (written && actions.length === expected.actionCount && problems.length <= expected.maxProblems) {
    return { ok: true, value: result };
  }
  const problem = problems.find(item => item.range.start === expected.start);
  return fail(problem?.reason ?? "An action cannot go at that position");
}

const splice = (text: string, range: SourceRange, insert: string) =>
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

/** Inserts an inline marker at `offset` (inside a line, not inside code or another marker). */
export function insertInlineAction(text: string, offset: number, action: NoteAction): ParseResult<string> {
  const valid = validated(action);
  if (!valid.ok) return valid;
  const refused = offsetError(text, offset);
  if (refused) return fail(refused);

  const before = scanActions(text);
  return checked(splice(text, { start: offset, end: offset }, formatActionMarker(valid.value)), {
    start: offset,
    // On an otherwise empty line the same marker reads as a block.
    forms: ["inline", "block"],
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
function locate(text: string, found: FoundAction): FoundAction | null {
  return (
    scanActions(text).actions.find(
      current =>
        current.form === found.form &&
        current.range.start === found.range.start &&
        current.range.end === found.range.end &&
        sameAction(current.action, found.action),
    ) ?? null
  );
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
    : splice(text, current.range, formatActionMarker(valid.value));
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
  return checked(splice(text, target.range, formatActionMarker(valid.value)), {
    start: target.range.start,
    forms: ["inline", "block"],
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

  if (!text.slice(lineStart, range.start).trim() && !rest.trim()) {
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

/** Block: removes the whole line. Inline: removes the marker and one adjacent space. Link: removes both markers and keeps the wrapped phrase. */
export function deleteAction(text: string, found: FoundAction): ParseResult<string> {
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
