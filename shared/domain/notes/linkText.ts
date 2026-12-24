/**
 * Writing a wikilink: the text that names a note from where the link stands, and a splice that is
 * only accepted when the changed note reads back as that link, resolving where it was meant to.
 */
import { scanActions } from "./actionScanner.js";
import type { SourceRange } from "./actionScanner.js";
import { findPassageLine } from "./linkTarget.js";
import { folderOf, nameOf, resolveWikiTarget, scanReferences, type VaultPaths } from "./noteReferences.js";
import type { ParseResult } from "./types.js";

const withoutExtension = (path: string) => path.replace(/\.md$/, "");

/** Whether `[[target]]` reads back as exactly this target. */
function holds(target: string): boolean {
  if (/[#|[\]\r\n\0]/.test(target)) return false;
  const [found] = scanReferences(`[[${target}]]`).references;
  return found?.target === target && found.range.end === target.length + 4;
}

/**
 * The shortest way to write a link to `path` from the note at `fromPath` that resolves to exactly
 * that note: its name, or its vault path. Null when no wikilink can name it.
 */
export function linkTextFor(path: string, fromPath: string, vault: VaultPaths): string | null {
  const name = nameOf(path);
  const written = [withoutExtension(name), name, withoutExtension(path), path];
  return written
    .sort((a, b) => a.length - b.length)
    .find(target => {
      if (!holds(target)) return false;
      const { resolution } = resolveWikiTarget(false, { target, hasHash: false }, vault, fromPath);
      return resolution?.status === "resolved" && resolution.path === path;
    }) ?? null;
}

/** The folder a note is in, as shown to the GM. */
export const folderLabelOf = (path: string) => folderOf(path) || "Vault root";

export interface WikiLinkParts {
  /** Empty for a link within its own note. */
  target: string;
  /** A heading chain or `^block` ID, without the `#`. */
  fragment?: string;
  label?: string;
  embed?: boolean;
  /** In a table row the pipe before the label is written `\|`. */
  inTable?: boolean;
}

/** The text of one wikilink. A label it cannot hold is refused, never rewritten. */
export function wikiLink({ target, fragment, label, embed, inTable }: WikiLinkParts): ParseResult<string> {
  const shown = label && label !== target ? label : "";
  if (/[[\]|\r\n\0]/.test(shown)) return { ok: false, error: "A link label cannot hold [, ], | or a line break" };
  return {
    ok: true,
    value: `${embed ? "!" : ""}[[${target}${fragment ? `#${fragment}` : ""}${shown ? `${inTable ? "\\|" : "|"}${shown}` : ""}]]`,
  };
}

const DELIMITER_ROW = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const ENDS_TABLE = /^[ \t]*(?:#{1,6}[ \t]|[-*+][ \t]|\d{1,9}[.)][ \t]|```|~~~)/;

/** Whether the line holding `offset` is a row of a table, so that a bare pipe would split its cell. */
export function isTableRow(source: string, offset: number): boolean {
  const lines = source.replace(/^\uFEFF/, " ").split(/\r\n|\r|\n/);
  const index = source.slice(0, offset).split(/\r\n|\r|\n/).length - 1;
  const inner = (line: string) => line.replace(/^(?:[ \t]*>)+/, "");
  const isDelimiter = (line: string | undefined) =>
    line !== undefined && inner(line).includes("|") && DELIMITER_ROW.test(inner(line));
  // The header row.
  if (isDelimiter(lines[index + 1]) && inner(lines[index]!).trim()) return true;
  for (let at = index; at >= 0; at--) {
    const line = inner(lines[at]!);
    if (isDelimiter(lines[at])) return at > 0;
    if (!line.trim() || ENDS_TABLE.test(line)) return false;
  }
  return false;
}

export interface LinkSplice {
  /** What the link replaces, as offsets in the source; empty to insert. */
  range: SourceRange;
  /** The note the link must lead to. */
  path: string;
  fromPath: string;
  vault: VaultPaths;
  parts: Omit<WikiLinkParts, "inTable">;
  /** The line a fragment must land on. Without `source` the target is the changed note itself. */
  passage?: { line: number; source?: string };
}

export interface SplicedLink {
  source: string;
  /** Where the link now is. */
  range: SourceRange;
}

const refuse = (error: string): ParseResult<SplicedLink> => ({ ok: false, error });

/**
 * Puts a link into `source`, keeping every other byte. The result is scanned again: unless it holds
 * that link at that place, leading to `path` (and the fragment to its line) with every action as
 * before, nothing is changed and the reason is returned.
 */
export function spliceLink(source: string, splice: LinkSplice): ParseResult<SplicedLink> {
  const { range, path, fromPath, vault, parts, passage } = splice;
  if (range.start < Number(source.startsWith("\uFEFF")) || range.end < range.start || range.end > source.length) {
    return refuse("That position is outside the note");
  }
  const link = wikiLink({ ...parts, inTable: isTableRow(source, range.start) });
  if (!link.ok) return link;
  const result = source.slice(0, range.start) + link.value + source.slice(range.end);
  const written: SourceRange = { start: range.start, end: range.start + link.value.length };

  const found = scanReferences(result).references.find(
    reference => reference.range.start === written.start && reference.range.end === written.end,
  );
  if (!found || found.syntax !== (parts.embed ? "embed" : "wikilink") || found.target !== parts.target
    || (found.fragment ?? "") !== (parts.fragment ?? "")) {
    return refuse("A link written here would not be read as a link");
  }
  const { kind, resolution } = resolveWikiTarget(
    parts.embed === true, { target: found.target, hasHash: found.fragment !== undefined }, vault, fromPath,
  );
  if (kind !== "note" || resolution?.status !== "resolved" || resolution.path !== path) {
    return refuse("A link written here would not lead to that note");
  }
  if (parts.fragment && (!passage || findPassageLine(passage.source ?? result, parts.fragment) !== passage.line)) {
    return refuse("A link written here would not lead to that passage");
  }
  const before = scanActions(source);
  const after = scanActions(result);
  if (after.actions.length !== before.actions.length || after.problems.length !== before.problems.length) {
    return refuse("A link written here would break an action");
  }
  return { ok: true, value: { source: result, range: written } };
}
