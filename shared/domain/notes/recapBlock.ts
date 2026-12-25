/**
 * The recap of a fight in a note: its text between two comments, which Obsidian and the reader hide. The
 * first names the fight and its run, and holds a hash that tells whether the text was edited since.
 */
import { listHeadings, scanObsidianSpans, type SourceRange } from "./actionScanner.js";
import { brokenBy } from "./fileLink.js";
import type { ParseResult } from "./types.js";

const MARKER = /^%%(\/?)ttrpg-recap(?=\s|%%$)(.*)%%$/;

/** FNV-1a over UTF-16 units. It only has to notice an edit. */
function hashOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at++) hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** The text as it is compared: LF, without the empty lines around it. */
const textOf = (written: string) => written.replace(/\r\n?/g, "\n").replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, "");

export interface Fight {
  encounterId: number;
  runId: string;
}

/** The block for a fight, with LF. */
export const recapBlock = ({ encounterId, runId }: Fight, text: string): string =>
  `%%ttrpg-recap ${encounterId} ${runId} ${hashOf(textOf(text))}%%\n\n${textOf(text)}\n\n%%/ttrpg-recap%%`;

interface Marker extends SourceRange { isEnd: boolean; words: string[]; isAlone: boolean }

function markersOf(source: string): Marker[] {
  return scanObsidianSpans(source).flatMap(span => {
    if (span.kind !== "comment" || !span.singleLine) return [];
    const match = MARKER.exec(source.slice(span.start, span.end));
    if (!match) return [];
    const isAlone = span.standalone && /(?:^|[\r\n\uFEFF])$/.test(source.slice(0, span.start));
    return [{ start: span.start, end: span.end, isEnd: match[1] === "/", words: match[2]!.trim().split(/\s+/), isAlone }];
  });
}

interface Block extends SourceRange {
  words: string[];
  text: string;
  /** Why it is not known what belongs to it. */
  problem: string | null;
}

function blocksOf(source: string): Block[] {
  const blocks: Block[] = [];
  let open: { marker: Marker; problem: string | null } | null = null;
  const close = (end: Marker | null, problem: string | null) => {
    const { marker, problem: own } = open!;
    blocks.push({
      start: marker.start, end: end?.end ?? marker.end, words: marker.words,
      text: end ? textOf(source.slice(marker.end, end.start)) : "",
      problem: own ?? problem ?? (marker.isAlone && end?.isAlone ? null : "its marks no longer stand on lines of their own"),
    });
    open = null;
  };
  for (const marker of markersOf(source)) {
    if (!marker.isEnd) {
      const isInside: boolean = open !== null;
      if (isInside) close(null, "its end is missing");
      open = { marker, problem: isInside ? "it stands inside another recap" : null };
    } else if (open) close(marker, null);
    else if (blocks.length > 0) blocks.at(-1)!.problem ??= "it has more than one end";
  }
  if (open) close(null, "its end is missing");
  return blocks;
}

/** Where the marks of recaps are, for text that must not go between them. */
export const recapMarks = (source: string): readonly (SourceRange & { isEnd: boolean })[] => markersOf(source);

export const hasRecap = (source: string): boolean => markersOf(source).length > 0;

export type FoundRecap =
  | { kind: "none" }
  /** Nothing may be replaced. */
  | { kind: "broken"; reason: string }
  | { kind: "found"; range: SourceRange; text: string; isEdited: boolean };

/** The recap of this run of the fight in the note. */
export function findRecap(source: string, { encounterId, runId }: Fight): FoundRecap {
  const own = blocksOf(source).filter(({ words }) => words[0] === String(encounterId) && words[1] === runId);
  const [found, another] = own;
  if (!found) return { kind: "none" };
  const problem = own.find(block => block.problem)?.problem ?? (another ? "it stands in the note more than once" : null);
  if (problem) return { kind: "broken", reason: `The recap of this fight in the note is left alone, because ${problem}` };
  return { kind: "found", range: { start: found.start, end: found.end }, text: found.text, isEdited: found.words[2] !== hashOf(found.text) };
}

export interface PlacedRecap {
  source: string;
  range: SourceRange;
}

const refuse = (error: string): { ok: false; error: string } => ({ ok: false, error });
const withBreaks = (block: string, eol: string) => block.replaceAll("\n", eol);
const breakAfter = (source: string, at: number) => /^(?:\r\n|\r|\n)/.exec(source.slice(at))?.[0];

/** Accepts `source` only when it reads as `before` did, and the recap of `fight` in it as just written. */
function proven(before: string, source: string, range: SourceRange, fight: Fight, text: string): ParseResult<PlacedRecap> {
  const problem = brokenBy(before, source, 0);
  if (problem) return refuse(problem);
  if (listHeadings(source).length !== listHeadings(before).length + 1) return refuse("That would break a heading of the note");
  const found = findRecap(source, fight);
  if (found.kind !== "found" || found.isEdited || found.text !== textOf(text) || found.range.start !== range.start || found.range.end !== range.end) {
    return refuse("A recap written here would not be read as one");
  }
  return { ok: true, value: { source, range } };
}

/** Puts the recap on lines of its own: at `offset` when that line is empty, else after it. */
export function insertRecap(source: string, offset: number, fight: Fight, text: string): ParseResult<PlacedRecap> {
  const eol = /\r\n|\r|\n/.exec(source)?.[0] ?? "\n";
  const bom = Number(source.startsWith("\uFEFF"));
  let start = Math.max(offset, bom);
  while (start > bom && !/[\r\n]/.test(source[start - 1]!)) start -= 1;
  let end = start + /^[^\r\n]*/.exec(source.slice(start))![0].length;
  const isEmptyLine = !source.slice(start, end).trim();
  // An underline makes a heading of the line, so it stays below it.
  const underline = isEmptyLine ? null : /^(?:\r\n|\r|\n) {0,3}(?:=+|-+)[ \t]*(?=[\r\n]|$)/.exec(source.slice(end));
  if (underline) end += underline[0].length;

  const at = isEmptyLine ? start : end;
  if (blocksOf(source).some(block => block.start < at && at < block.end)) return refuse("Cannot insert inside another recap");
  const above = source.slice(bom, at);
  const below = source.slice(isEmptyLine ? end : at);
  const isTop = !above.trim();
  const before = isTop ? "" : isEmptyLine ? (/\n[ \t]*\n$/.test(above.replace(/\r\n?/g, "\n")) ? "" : eol) : eol + eol;
  const next = breakAfter(below, 0);
  const after = !below.trim() ? "" : next && /^[ \t]*(?:[\r\n]|$)/.test(below.slice(next.length)) ? "" : next ? eol : eol + eol;
  const block = withBreaks(recapBlock(fight, text), eol);
  const range = { start: at + before.length, end: at + before.length + block.length };
  return proven(source, source.slice(0, at) + before + block + after + below, range, fight, text);
}

/** Writes the recap over the one the note has of the same run, where it stands. */
export function replaceRecap(source: string, fight: Fight, text: string): ParseResult<PlacedRecap> {
  const found = findRecap(source, fight);
  if (found.kind !== "found") return refuse(found.kind === "broken" ? found.reason : "The recap is no longer in the note");
  const { start, end } = found.range;
  const eol = /\r\n|\r|\n/.exec(source.slice(start, end))?.[0] ?? "\n";
  const block = withBreaks(recapBlock(fight, text), eol);
  const without = source.slice(0, start) + source.slice(end);
  return proven(without, source.slice(0, start) + block + source.slice(end), { start, end: start + block.length }, fight, text);
}
