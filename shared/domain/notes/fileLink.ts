/**
 * Writing a link to a picture or a PDF of the vault, and the description of a picture that is there.
 * Every change is scanned again and only accepted when it reads back as leading to exactly that file.
 */
import { scanActions, type SourceRange } from "./actionScanner.js";
import { listBlockIds } from "./linkTarget.js";
import { isTableRow, wikiLink, type SplicedLink } from "./linkText.js";
import {
  folderOf, nameOf, resolveReference, resolveVaultImage, scanReferences,
  type FoundReference, type VaultPaths,
} from "./noteReferences.js";
import type { ParseResult } from "./types.js";
import { isPdfPath } from "./vaultPath.js";

const refuse = (error: string): { ok: false; error: string } => ({ ok: false, error });

const encodeSegment = (segment: string) => encodeURIComponent(segment).replace(/[()]/g, paren => (paren === "(" ? "%28" : "%29"));
/** A vault or relative path as a Markdown destination. */
export const encodePath = (path: string) => path.split("/").map(encodeSegment).join("/");

/** `path` as seen from the folder of the note at `fromPath`. */
export function relativePathTo(path: string, fromPath: string): string {
  const from = folderOf(fromPath) ? folderOf(fromPath).split("/") : [];
  const to = path.split("/");
  let shared = 0;
  while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared += 1;
  return [...Array<string>(from.length - shared).fill(".."), ...to.slice(shared)].join("/");
}

/** A picture's width as Obsidian writes it: `300`, or `300x200`, of which the reader takes the width. */
const SIZE = /^(?:([\s\S]*?)\\?\|)?[ \t]*(\d{1,5}(?:x\d{1,5})?)[ \t]*$/;

/** The text before a picture's `|300`, and that size. `|300` alone is a size; so is an embed's `300`. */
function splitSize(text: string, bareIsSize: boolean): { description: string; size: string | null } {
  const match = SIZE.exec(text);
  if (!match || (match[1] === undefined && !bareIsSize)) return { description: text, size: null };
  return { description: match[1] ?? "", size: match[2]! };
}

/** What a rendered picture's text says: its description and the width it is shown at. */
export function readPictureText(alt: string): { description: string; width: number | undefined } {
  const { description, size } = splitSize(alt, false);
  return { description, width: size === null ? undefined : parseInt(size, 10) || undefined };
}

/** The same for what follows the `|` of an embed, where a number alone is the width. */
export function readEmbedText(alias: string | undefined) {
  return splitSize((alias ?? "").trim(), true);
}

/** A description as Markdown that shows exactly it, or why it cannot be written. */
function writeDescription(description: string): ParseResult<string> {
  if (/[[\]|`<\r\n\0]/.test(description)) return refuse("A description cannot hold [, ], |, `, < or a line break");
  if (/%%|==/.test(description)) return refuse("A description cannot hold %% or ==");
  return {
    ok: true,
    value: description
      .replace(/[\\*~]/g, "\\$&")
      // Within a word an underscore is only an underscore.
      .replace(/_/g, (mark, at: number) => (/[\p{L}\p{N}]/u.test(description[at - 1] ?? "") && /[\p{L}\p{N}]/u.test(description[at + 1] ?? "") ? mark : "\\_"))
      .replace(/&(?=#|[a-z][a-z\d]*;)/gi, "\\&"),
  };
}

const readDescription = (written: string) => written.replace(/\r\n|[\r\n]/g, " ").replace(/\\([!-/:-@[-`{-~])/g, "$1").trim();

/** Whether a reference shows (or for a PDF opens) exactly `path`, by the inventory's rules and by the reader's. */
function leadsTo(reference: FoundReference, path: string, vault: VaultPaths, fromPath: string): boolean {
  const { kind, resolution } = resolveReference(reference, vault, fromPath);
  if (resolution?.status !== "resolved" || resolution.path !== path || kind !== (isPdfPath(path) ? "pdf" : "image")) return false;
  return reference.syntax !== "markdown-image" || resolveVaultImage(reference.target, vault.assetPaths, fromPath, true) === path;
}

/** Why `after` does not hold everything `before` did, apart from `added` new links and `addedCues` new cues or references; null when it does. */
export function brokenBy(before: string, after: string, added: number, addedCues = 0): string | null {
  const old = scanReferences(before);
  const now = scanReferences(after);
  if (now.references.length !== old.references.length + added || now.unsupported.length !== old.unsupported.length) {
    return "That would break another link of the note";
  }
  const oldCues = scanActions(before);
  const cues = scanActions(after);
  if (cues.actions.length !== oldCues.actions.length + addedCues || cues.problems.length !== oldCues.problems.length) {
    return "That would break an action of the note";
  }
  if (listBlockIds(after).length !== listBlockIds(before).length) return "That would break a block ID of the note";
  return null;
}

/** What starts a line and has to stay in front: quote marks, then a round's or callout's marker, a list's or a heading's. */
const LINE_OPENING = /^(?:(?:[ \t]*>)+[ \t]?(?:[ \t]*\[![^\]\r\n]*\][+-]?[ \t]*)?)?(?:[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+(?:\[[^\]\r\n]\][ \t]+)?|[ \t]*#{1,6}[ \t]+)?/;

function lineAround(source: string, offset: number) {
  let start = offset;
  while (start > Number(source.startsWith("\uFEFF")) && !/[\r\n]/.test(source[start - 1]!)) start -= 1;
  return { start, text: /^[^\r\n]*/.exec(source.slice(start))![0] };
}

/**
 * Where on its line a link can stand: behind quote, list and heading marks, and in a cell of a table.
 * A caret before the marks is put behind them; selected words may not hold any.
 */
export function wordsPlace(source: string, from: number, to: number): ParseResult<SourceRange & { inTable: boolean }> {
  let [start, end] = [from, to];
  const line = lineAround(source, start);
  const opening = line.start + LINE_OPENING.exec(line.text)![0].length;
  if (start < opening) {
    if (end > start) return refuse("Select only the words the link should have");
    start = end = opening;
  }
  const inTable = isTableRow(source, start);
  if (inTable) {
    const row = line.text.slice(LINE_OPENING.exec(line.text)![0].length).trimEnd();
    const before = source.slice(opening, start).trim();
    const after = source.slice(start, line.start + line.text.length).trim();
    if (/^[|:\- \t]+$/.test(row) && row.includes("-") || !before && row.trimStart().startsWith("|") || !after && before.endsWith("|")) {
      return refuse("Put the caret in a cell of the table");
    }
  }
  return { ok: true, value: { start, end, inTable } };
}

export interface FileSplice {
  /** What the link replaces, as offsets in the source; empty to insert. */
  range: SourceRange;
  /** The picture or PDF the link must lead to. */
  path: string;
  fromPath: string;
  /** With `pdfPaths` for a PDF. */
  vault: VaultPaths;
  /** For a picture. */
  description?: string;
  /** For a PDF: the page to open it at, and the words of the link. */
  page?: number | null;
  label?: string;
}

/**
 * Puts a picture or a link to a PDF into `source`, keeping every other byte: by its name when that is
 * enough from this note, else by its whole path. Refused when no text leads to exactly that file here.
 */
export function spliceFile(source: string, splice: FileSplice): ParseResult<SplicedLink> {
  const { path, fromPath, vault, page, label } = splice;
  let { start, end } = splice.range;
  if (start < Number(source.startsWith("\uFEFF")) || end < start || end > source.length) return refuse("That position is outside the note");

  const place = wordsPlace(source, start, end);
  if (!place.ok) return place;
  ({ start, end } = place.value);
  const { inTable } = place.value;
  if (scanReferences(source).references.some(({ range }) => range.start < end && start < range.end || range.start < start && start < range.end)) {
    return refuse("The caret is inside another link");
  }

  const names = [nameOf(path), path];
  const written: string[] = [];
  if (isPdfPath(path)) {
    const problem = wikiLink({ target: names[0]!, label });
    if (label && !problem.ok) return problem;
    for (const target of names) {
      const text = wikiLink({ target, fragment: page ? `page=${page}` : undefined, label, inTable });
      if (text.ok) written.push(text.value);
    }
  } else {
    const description = writeDescription(splice.description?.trim() ?? "");
    if (!description.ok) return description;
    if (!description.value) written.push(...names.map(target => `![[${target}]]`));
    written.push(...[...names, relativePathTo(path, fromPath)].map(target => `![${description.value}](${encodePath(target)})`));
  }

  let problem: string | null = null;
  for (const text of written) {
    const result = source.slice(0, start) + text + source.slice(end);
    const range = { start, end: start + text.length };
    const found = scanReferences(result).references.find(({ range: at }) => at.start === range.start && at.end === range.end);
    if (!found || !leadsTo(found, path, vault, fromPath)) continue;
    if (isPdfPath(path) && (found.fragment ?? "") !== (page ? `page=${page}` : "")) continue;
    problem = brokenBy(source, result, 1);
    if (!problem) return { ok: true, value: { source: result, range } };
  }
  return refuse(problem ?? `No link written here would lead to exactly ${path}`);
}

export interface FoundPicture {
  /** The vault file it shows. */
  path: string;
  description: string;
}

interface Picture extends FoundPicture {
  reference: FoundReference;
  size: string | null;
  /** The part of a Markdown image that holds its description. */
  label?: SourceRange;
}

function findPicture(source: string, start: number, vault: VaultPaths, fromPath: string): ParseResult<Picture> {
  const reference = scanReferences(source).references.find(({ range, syntax }) => range.start === start && (syntax === "embed" || syntax === "markdown-image"));
  if (!reference) return refuse("The picture is no longer there");
  const { kind, resolution } = resolveReference(reference, vault, fromPath);
  if (kind !== "image" || resolution === null || resolution.status === "missing") return refuse("This picture is not in the vault");
  if (resolution.status === "ambiguous") return refuse("Several pictures of the vault have this name, so it is not clear which one this is");
  const { path } = resolution;
  if (reference.syntax === "embed") {
    if (reference.fragment !== undefined) return refuse("A picture named with # takes no description");
    const alias = /\|([\s\S]*)$/.exec(source.slice(reference.destination.end, reference.range.end - 2))?.[1];
    const { description, size } = readEmbedText(alias);
    return { ok: true, value: { reference, path, description: readDescription(description), size } };
  }
  const label = { start: start + 2, end: source.lastIndexOf("](", reference.destination.start) };
  const { description, size } = splitSize(source.slice(label.start, label.end), false);
  return { ok: true, value: { reference, path, description: readDescription(description), size, label } };
}

/** The picture whose link starts at `start` of the note, or why it cannot be described. */
export function pictureAt(source: string, start: number, vault: VaultPaths, fromPath: string): ParseResult<FoundPicture> {
  const found = findPicture(source, start, vault, fromPath);
  return found.ok ? { ok: true, value: { path: found.value.path, description: found.value.description } } : found;
}

/**
 * Gives the picture whose link starts at `start` a description, or with an empty one takes it away.
 * An embed becomes a Markdown image only for a description, and keeps its width.
 */
export function describePicture(source: string, start: number, given: string, vault: VaultPaths, fromPath: string): ParseResult<string> {
  const found = findPicture(source, start, vault, fromPath);
  if (!found.ok) return found;
  const { reference, path, size, label } = found.value;
  const description = given.trim();
  if (description === found.value.description) return { ok: true, value: source };
  const text = writeDescription(description);
  if (!text.ok) return text;

  const { range, destination, target } = reference;
  const pipe = isTableRow(source, start) ? "\\|" : "|";
  const sized = text.value + (size === null ? "" : pipe + size);
  const written = label
    ? [source.slice(range.start, label.start) + sized + source.slice(label.end, range.end)]
    : text.value
      ? [target, path, relativePathTo(path, fromPath)].map(name => `![${sized}](${encodePath(name)})`)
      : [`![[${source.slice(destination.start, destination.end).trimEnd()}${size === null ? "" : pipe + size}]]`];

  let problem: string | null = null;
  for (const link of written) {
    const result = source.slice(0, range.start) + link + source.slice(range.end);
    const now = findPicture(result, start, vault, fromPath);
    if (!now.ok || now.value.reference.range.end !== start + link.length || now.value.path !== path
      || now.value.description !== description || now.value.size !== size || !leadsTo(now.value.reference, path, vault, fromPath)) continue;
    problem = brokenBy(source, result, 0);
    if (!problem) return { ok: true, value: result };
  }
  return refuse(problem ?? "A description written here would not lead to this picture any more");
}
