import { parseActionBody, parseReferenceBody } from "./actionMarker.js";
import type { CompendiumReference, NoteAction, NoteActionForm } from "./types.js";

/** Half-open offsets in the source text, including any BOM and original line endings. */
export interface SourceRange { start: number; end: number }

export interface FoundAction {
  form: NoteActionForm;
  action: NoteAction;
  /** Whole marker, or the whole link from open marker to close marker. */
  range: SourceRange;
  open?: SourceRange;
  wrapped?: SourceRange;
  close?: SourceRange;
}

/** Words that refer to a record of the Compendium: a link pair that holds a reference and runs nothing. */
export interface FoundCompendiumReference {
  form: "reference";
  reference: CompendiumReference;
  /** The whole pair, from open marker to close marker. */
  range: SourceRange;
  open: SourceRange;
  wrapped: SourceRange;
  close: SourceRange;
}

/** Everything a valid marker or pair can be. Only a `FoundAction` can run. */
export type FoundMarker = FoundAction | FoundCompendiumReference;

export const isFoundAction = (found: FoundMarker): found is FoundAction => found.form !== "reference";

export interface MarkerProblem {
  range: SourceRange;
  reason: string;
}

export interface Heading {
  level: number;
  text: string;
  /** One-based source line number. */
  line: number;
  /** Offset just after the heading line's line break, or text.length. */
  insertOffset: number;
}

type ObsidianSpan = SourceRange & (
  | { kind: "frontmatter" | "fence" | "code" | "unclosedComment" }
  | { kind: "comment"; standalone: boolean; singleLine: boolean }
);

function* sourceLines(text: string) {
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|[\r\n]|$)/g)) {
    const raw = match[0];
    if (!raw) break;
    const bom = Number(match.index === 0 && raw.startsWith("\uFEFF"));
    yield {
      start: match.index + bom,
      end: match.index + raw.length,
      content: raw.slice(bom).replace(/(?:\r\n|[\r\n])$/, ""),
    };
  }
}

function frontmatterEnd(text: string): number {
  const lines = sourceLines(text);
  if (lines.next().value?.content !== "---") return 0;
  for (const line of lines) {
    if (line.content === "---") return line.end;
  }
  return 0;
}

/** Index the next backtick run of the same length for each potential code-span opener. */
function codeEnds(line: string): Map<number, number> {
  const ends = new Map<number, number>();
  const previous = new Map<number, number>();
  for (const run of line.matchAll(/`+/g)) {
    const length = run[0].length;
    const start = previous.get(length);
    if (start !== undefined) ends.set(start, run.index + length);
    previous.set(length, run.index);
  }
  return ends;
}

/** Source spans whose contents Markdown preprocessing must skip or handle as a unit. */
export function scanObsidianSpans(text: string): ObsidianSpan[] {
  const spans: ObsidianSpan[] = [];
  const frontmatter = frontmatterEnd(text);
  if (frontmatter) spans.push({ kind: "frontmatter", start: 0, end: frontmatter });

  let fence: { start: number; delimiter: string } | undefined;
  let commentStart: number | undefined;
  for (const { start, end, content } of sourceLines(text)) {
    if (start < frontmatter) continue;
    const fenceLine = commentStart === undefined ? /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content) : null;
    if (fence) {
      if (fenceLine && fenceLine[1].startsWith(fence.delimiter) && !fenceLine[2].trim()) {
        spans.push({ kind: "fence", start: fence.start, end });
        fence = undefined;
      }
      continue;
    }
    if (fenceLine && (fenceLine[1][0] === "~" || !fenceLine[2].includes("`"))) {
      fence = { start, delimiter: fenceLine[1] };
      continue;
    }

    const delimiters = /%%|`+/g;
    if (commentStart !== undefined) {
      const close = content.indexOf("%%");
      if (close < 0) continue;
      delimiters.lastIndex = close + 2;
      spans.push({ kind: "comment", start: commentStart, end: start + delimiters.lastIndex, standalone: false, singleLine: false });
      commentStart = undefined;
    }

    const inlineEnds = codeEnds(content);
    const lastTextEnd = content.trimEnd().length;
    for (let match = delimiters.exec(content); match; match = delimiters.exec(content)) {
      if (match[0] !== "%%") {
        const codeEnd = inlineEnds.get(match.index);
        if (codeEnd !== undefined) {
          spans.push({ kind: "code", start: start + match.index, end: start + codeEnd });
          delimiters.lastIndex = codeEnd;
        }
        continue;
      }

      const close = content.indexOf("%%", delimiters.lastIndex);
      if (close < 0) {
        commentStart = start + match.index;
        break;
      }
      delimiters.lastIndex = close + 2;
      spans.push({
        kind: "comment",
        start: start + match.index,
        end: start + delimiters.lastIndex,
        standalone: /^(?:[^\S\r\n]*>)*[^\S\r\n]*$/.test(content.slice(0, match.index)) && delimiters.lastIndex === lastTextEnd,
        singleLine: true,
      });
    }
  }

  if (fence) spans.push({ kind: "fence", start: fence.start, end: text.length });
  if (commentStart !== undefined) spans.push({ kind: "unclosedComment", start: commentStart, end: text.length });
  return spans;
}

function countLeadingQuotes(linePrefix: string): number {
  let count = 0;
  let rest = linePrefix;
  while (true) {
    const match = /^[^\S\r\n]*>[ \t]?/.exec(rest);
    if (!match) break;
    count += 1;
    rest = rest.slice(match[0].length);
  }
  return count;
}

function lineStartOf(text: string, offset: number): number {
  let index = offset;
  while (index > 0 && text[index - 1] !== "\n" && text[index - 1] !== "\r") {
    index -= 1;
  }
  return index;
}

/**
 * True when any line break between `openerRange.end` and `closerStart` starts a new block: a blank
 * line, or a line starting a code fence, ATX heading, non-empty bullet item, ordered item
 * (`\d{1,9}[.)]`), deeper blockquote, thematic break or setext underline. Up to the opener line's
 * leading `>` depth is stripped first so a link continuing across lines of the same blockquote or
 * callout stays valid. Indentation is not limited (except 0–3 spaces for fences): a false "not
 * closed" shows a chip, whereas a missed break would lose the link silently.
 */
function hasParagraphBreak(text: string, openerRange: SourceRange, closerStart: number): boolean {
  const quoteDepth = countLeadingQuotes(text.slice(lineStartOf(text, openerRange.start), openerRange.start));
  const lines = text.slice(openerRange.end, closerStart).split(/\r\n|\n|\r/);
  for (let i = 1; i < lines.length; i += 1) {
    const isFullLine = i < lines.length - 1;
    let rest = lines[i];
    for (let q = 0; q < quoteDepth; q += 1) {
      const match = /^[^\S\r\n]*>[ \t]?/.exec(rest);
      if (!match) break;
      rest = rest.slice(match[0].length);
    }
    if (/^ {0,3}(?:`{3,}[^`]*|~{3,}.*)$/.test(rest)) return true;
    const trimmed = rest.replace(/^[^\S\r\n]*/, "");
    if (isFullLine && trimmed.length === 0) return true;
    if (/^#{1,6}[ \t]/.test(trimmed) || (isFullLine && /^#{1,6}$/.test(trimmed))) return true;
    if (isFullLine ? /^[-*+][ \t]+\S/.test(trimmed) : /^[-*+][ \t]+(?:\S|$)/.test(trimmed)) return true;
    if (isFullLine ? /^\d{1,9}[.)][ \t]+\S/.test(trimmed) : /^\d{1,9}[.)][ \t]+(?:\S|$)/.test(trimmed)) return true;
    if (trimmed.startsWith(">")) return true;
    if (isFullLine && /^(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|=+[ \t]*|-+[ \t]*)$/.test(trimmed)) return true;
  }
  return false;
}

const ACTION_MARKER = /^%%ttrpg(?=\[%%$|\]|\s|%%$|-(?:side|shelf)(?:\s|%%$))/;
/** The form a plain marker names itself, if any. */
export const namedForm = (marker: string) =>
  /^%%ttrpg-(side|shelf)/.exec(marker)?.[1] as "side" | "shelf" | undefined;

/** The cues and Compendium references of a note, in order, and the markers that are neither. */
export function scanActions(text: string): { actions: FoundMarker[]; problems: MarkerProblem[] } {
  const actions: FoundMarker[] = [];
  const problems: MarkerProblem[] = [];
  let open: { range: SourceRange; nested: boolean } | undefined;

  for (const span of scanObsidianSpans(text)) {
    if (span.kind === "fence" && open) {
      problems.push({ range: open.range, reason: "Link is not closed" });
      open = undefined;
    }
    if (span.kind !== "comment" || !span.singleLine) continue;

    const range = { start: span.start, end: span.end };
    const marker = text.slice(range.start, range.end);
    if (!ACTION_MARKER.test(marker)) continue;
    if (open && hasParagraphBreak(text, open.range, range.start)) {
      problems.push({ range: open.range, reason: "Link is not closed" });
      open = undefined;
    }
    if (marker === "%%ttrpg[%%") {
      if (open) problems.push({ range: open.range, reason: "Links cannot be nested" });
      open = { range, nested: open !== undefined };
    } else if (marker.startsWith("%%ttrpg]")) {
      if (!open) {
        problems.push({ range, reason: "Link was never opened" });
        continue;
      }
      const wrapped = { start: open.range.end, end: range.start };
      const phrase = text.slice(wrapped.start, wrapped.end).trim();
      const body = marker.slice("%%ttrpg]".length, -2);
      const parsed = parseReferenceBody(body) ?? parseActionBody(body, { labelOptional: true });
      if (open.nested || !phrase || !parsed.ok) {
        const reason = open.nested ? "Links cannot be nested" : parsed.ok ? "Link text is empty" : parsed.error;
        problems.push({ range: open.range, reason }, { range, reason });
      } else {
        const pair = { range: { start: open.range.start, end: range.end }, open: open.range, wrapped, close: range };
        actions.push("kind" in parsed.value
          ? { form: "reference", reference: parsed.value, ...pair }
          : { form: "link", action: { ...parsed.value, label: parsed.value.label || phrase }, ...pair });
      }
      open = undefined;
    } else {
      if (open) {
        problems.push({ range: open.range, reason: "Links cannot contain another action" });
        open = undefined;
      }
      const named = namedForm(marker);
      const parsed = parseActionBody(marker.slice("%%ttrpg".length + (named ? named.length + 1 : 0), -2), { labelOptional: false });
      if (parsed.ok) {
        actions.push({ form: named ?? (span.standalone ? "block" : "inline"), action: parsed.value, range });
      } else {
        problems.push({ range, reason: parsed.error });
      }
    }
  }
  if (open) problems.push({ range: open.range, reason: "Link is not closed" });

  return { actions, problems };
}

export function listHeadings(text: string): Heading[] {
  const spans = scanObsidianSpans(text);
  const headings: Heading[] = [];
  let spanIndex = 0;
  let line = 0;
  for (const { start, end, content } of sourceLines(text)) {
    line++;
    while (spans[spanIndex] && spans[spanIndex].end <= start) spanIndex++;
    if (spans[spanIndex] && spans[spanIndex].start <= start) continue;
    const heading = /^ {0,3}(#{1,6}) (.*)$/.exec(content);
    if (!heading) continue;
    const title = heading[2].replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim();
    headings.push({ level: heading[1].length, text: title, line, insertOffset: end });
  }
  return headings;
}
