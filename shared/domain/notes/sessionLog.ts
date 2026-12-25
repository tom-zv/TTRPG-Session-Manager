/**
 * Adding a line to the "Log" of a note that nobody may be looking at. Only the line, and a heading for it
 * where there is none, go in; everything else stays byte for byte, and the result is scanned to prove it.
 */
import { listHeadings, scanObsidianSpans, type SourceRange } from "./actionScanner.js";
import { brokenBy } from "./fileLink.js";
import { scanReferences } from "./noteReferences.js";
import { recapMarks } from "./recapBlock.js";
import type { ParseResult } from "./types.js";

const refuse = (error: string): { ok: false; error: string } => ({ ok: false, error });

const pad2 = (value: number) => String(value).padStart(2, "0");

/** One entry of the log, with the local time of `at`. */
export function logLine(text: string, at: Date): ParseResult<string> {
  const said = text.trim();
  if (!said) return refuse("Write something first");
  if (/[\r\n\0]/.test(said)) return refuse("The log takes one line at a time");
  if (said.includes("%%")) return refuse("The line cannot hold %%, which starts a comment");
  return { ok: true, value: `- ${pad2(at.getHours())}:${pad2(at.getMinutes())} ${said}` };
}

interface Line extends SourceRange { text: string }

/** The lines of `source` without their breaks, and without a BOM. */
function linesOf(source: string): Line[] {
  const lines: Line[] = [];
  let start = Number(source.startsWith("\uFEFF"));
  for (const { index, 0: lineBreak } of source.matchAll(/\r\n|\r|\n/g)) {
    lines.push({ start, end: index, text: source.slice(start, index) });
    start = index + lineBreak.length;
  }
  lines.push({ start, end: source.length, text: source.slice(start) });
  return lines;
}

/** Properties, code and comments, HTML ones included. */
function hiddenRanges(source: string): SourceRange[] {
  const spans: SourceRange[] = scanObsidianSpans(source);
  const isHidden = (at: number) => spans.some(({ start, end }) => start <= at && at < end);
  const comments: SourceRange[] = [];
  let from = 0;
  for (;;) {
    const start = source.indexOf("<!--", from);
    if (start < 0) break;
    from = start + 4;
    if (isHidden(start)) continue;
    const close = source.indexOf("-->", from);
    // Unclosed, it is a comment up to the end only where a block of HTML starts.
    if (close < 0 && !/(?:^|[\r\n\uFEFF]) {0,3}$/.test(source.slice(0, start))) continue;
    from = close < 0 ? source.length : close + 3;
    comments.push({ start, end: from });
  }
  return [...spans, ...comments];
}

const ATX = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
/** A line that is no text of a paragraph, so that no underline makes a heading of it. */
const NO_PARAGRAPH = /^[ \t]*(?:$|>|\||#{1,6}(?:[ \t]|$)|[-*+][ \t]|\d{1,9}[.)][ \t]|(?:[-*_][ \t]*){3,}$)|^(?: {4}|\t)/;

/** The index of the first line at or after `from` where a heading of any kind starts, or the end. */
function nextHeading(lines: readonly Line[], from: number, isHidden: (at: number) => boolean): number {
  for (let at = from; at < lines.length; at++) {
    const { start, text } = lines[at]!;
    if (isHidden(start)) continue;
    if (ATX.test(text)) return at;
    if (!UNDERLINE.test(text)) continue;
    let first = at;
    while (first > from && !NO_PARAGRAPH.test(lines[first - 1]!.text) && !isHidden(lines[first - 1]!.start)) first--;
    // The text of a list item or a quote goes on over several lines, and an underline ends it.
    const above = lines[first - 1]?.text ?? "";
    if (first < at && (first === from || !/^[ \t]*(?:>|[-*+][ \t]|\d{1,9}[.)][ \t])/.test(above))) return first;
  }
  return lines.length;
}

export interface AddedLine {
  source: string;
  /** Where in the text before it `added` went in, which holds the line with its breaks and perhaps a heading. */
  at: number;
  added: string;
}

/**
 * `source` with `line` at the end of what stands directly under the last heading "Log", or under a new
 * one at the end of the note. `line` comes from `logLine`.
 */
export function addToLog(source: string, line: string): ParseResult<AddedLine> {
  const eol = /\r\n|\r|\n/.exec(source)?.[0] ?? "\n";
  const lines = linesOf(source);
  const hidden = hiddenRanges(source);
  const isHidden = (at: number) => hidden.some(({ start, end }) => start <= at && at < end);
  const headings = listHeadings(source);
  const marks = recapMarks(source);
  /** Between the marks of a fight's recap, which would count as edited with a line in it. */
  const isInRecap = (at: number) => marks.filter(mark => mark.start <= at).at(-1)?.isEnd === false;
  const log = headings.filter(({ text, line: number }) => text.toLowerCase() === "log" && !isHidden(lines[number - 1]!.start) && !isInRecap(lines[number - 1]!.start)).at(-1);

  let at: number;
  let added: string;
  if (log) {
    const recap = marks.find(mark => mark.start >= lines[log.line - 1]!.end);
    const end = Math.min(nextHeading(lines, log.line, isHidden), recap ? lines.findIndex(({ end: lineEnd }) => recap.start <= lineEnd) : lines.length);
    let last = end - 1;
    while (last >= log.line && !lines[last]!.text.trim()) last--;
    at = lines[last]!.end;
    added = eol + line;
    // The text of an underlined heading would else belong to the line above it.
    if (end < lines.length && last === end - 1 && !ATX.test(lines[end]!.text)) added += eol;
  } else {
    at = source.length;
    const isEmpty = !source.replace(/^\uFEFF/, "").trim();
    const isEnded = /[\r\n]$/.test(source);
    const before = isEmpty ? "" : (isEnded ? "" : eol) + (isEnded && lines.at(-2)!.text.trim() === "" ? "" : eol);
    added = `${before}## Log${eol}${eol}${line}${isEnded || isEmpty ? eol : ""}`;
  }

  const result = source.slice(0, at) + added + source.slice(at);
  const start = at + added.indexOf(line);
  if (hiddenRanges(result).some(range => range.start < start && start < range.end)) {
    return refuse("The end of the log is inside a code block or a comment that is not closed");
  }
  const own = scanReferences(line);
  const problem = own.unsupported.length > 0 ? "The line cannot hold a link written in HTML" : brokenBy(source, result, own.references.length);
  if (problem) return refuse(problem);
  if (listHeadings(result).length !== headings.length + Number(!log)) return refuse("That would break a heading of the note");
  return { ok: true, value: { source: result, at, added } };
}

/** How often `source` holds exactly this line. */
export const countLogLine = (source: string, line: string): number => linesOf(source).filter(({ text }) => text === line).length;
