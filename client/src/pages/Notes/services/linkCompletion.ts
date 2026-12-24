/** What `[[…]]` completion offers: where the caret stands in a link and which rows fit it. */
import { matchScore } from "src/components/Picker/soundTree.js";
import { scanActions, scanObsidianSpans } from "shared/domain/notes/actionScanner.js";
import { headingLinks, listBlockIds } from "shared/domain/notes/linkTarget.js";
import { folderLabelOf, linkTextFor, type WikiLinkParts } from "shared/domain/notes/linkText.js";
import { folderOf, nameOf, parseWikiTarget, resolveNoteLink, resolveWikiTarget, scanReferences, type VaultPaths } from "shared/domain/notes/noteReferences.js";
import { sourceOffset, textareaValue } from "../hooks/useNoteDraft.js";

export const MAX_LINK_ROWS = 50;

/** Whether a link typed at `offset` of the source would be prose: not code, a comment or an action. */
export function linkAllowed(source: string, offset: number): boolean {
  if (scanObsidianSpans(source).some(span => span.start <= offset && offset < span.end)) return false;
  const { actions, problems } = scanActions(source);
  if ([...actions, ...problems].some(({ range }) => range.start <= offset && offset < range.end)) return false;
  let slashes = 0;
  while (source[offset - slashes - 1] === "\\") slashes++;
  if (slashes % 2 === 1) return false;
  return source.lastIndexOf("<!--", offset) <= source.lastIndexOf("-->", offset);
}

/** The link the caret is writing. Offsets are the text area's. */
export interface LinkContext {
  /** Where the link starts, at its `!` or `[[`. */
  start: number;
  /** Where what a chosen row replaces ends: after `]]`, after a selection kept as label, or the caret. */
  end: number;
  embed: boolean;
  /** The name typed before `#`, up to the caret. */
  target: string;
  /** What is typed after `#`, or null while the note is being named. */
  fragment: string | null;
  label?: string;
}

/**
 * The wikilink around the caret on its line, or null when there is none, the caret is in its label
 * or the link would not be prose. `selected` is text that stands after the caret to be the label.
 */
export function linkContext(source: string, caret: number, selected?: string): LinkContext | null {
  const value = textareaValue(source);
  const lineStart = value.lastIndexOf("\n", caret - 1) + 1;
  const lineBreak = value.indexOf("\n", caret);
  const lineEnd = lineBreak < 0 ? value.length : lineBreak;
  const before = value.slice(lineStart, caret);
  const opening = before.lastIndexOf("[[");
  if (opening < 0) return null;
  const inner = lineStart + opening + 2;
  const typed = value.slice(inner, caret);
  if (/[[\]|]/.test(typed)) return null;
  const embed = value[inner - 3] === "!";
  const start = inner - (embed ? 3 : 2);
  if (!linkAllowed(source, sourceOffset(source, inner - 2))) return null;

  const [target, fragment] = typed.split(/#(.*)/, 2);
  const context = { start, embed, target: target!.trim(), fragment: fragment ?? null };
  if (selected !== undefined && value.startsWith(selected, caret)) {
    return { ...context, end: caret + selected.length, label: selected };
  }
  const rest = value.slice(caret, lineEnd);
  const close = rest.indexOf("]]");
  const tail = close < 0 ? null : rest.slice(0, close);
  if (tail === null || /[[\]]/.test(tail)) return { ...context, end: caret };
  const pipe = tail.indexOf("|");
  return { ...context, end: caret + close + 2, ...(pipe >= 0 && { label: tail.slice(pipe + 1) }) };
}

/** An existing link around a text area offset, to point somewhere else. Ranges are source offsets. */
export function existingLink(source: string, offset: number) {
  const at = sourceOffset(source, offset);
  const found = scanReferences(source).references.find(reference =>
    (reference.syntax === "wikilink" || reference.syntax === "embed")
    && reference.range.start < at && at < reference.range.end);
  if (!found) return null;
  const inside = source.slice(found.range.start, found.range.end).replace(/^!?\[\[/, "").replace(/\]\]$/, "");
  const pipe = inside.indexOf("|");
  const link = parseWikiTarget(pipe < 0 ? inside : inside.slice(0, pipe), pipe >= 0);
  return {
    range: found.range,
    embed: found.syntax === "embed",
    query: link.target + (link.hasHash ? `#${link.fragment ?? ""}` : ""),
    label: pipe < 0 ? undefined : inside.slice(pipe + 1),
  };
}

export type LinkRow =
  | { kind: "note"; key: string; path: string; title: string; folder: string; text: string | null }
  | { kind: "heading"; key: string; level: number; label: string; line: number; fragment: string | null }
  | { kind: "block"; key: string; id: string; line: number; excerpt: string }
  | { kind: "create"; key: string; name: string };

/** Why a row cannot be chosen, or null. */
export const rowRefusal = (row: LinkRow): string | null =>
  row.kind === "note" && row.text === null ? "A wikilink cannot name this note from here"
    : row.kind === "heading" && row.fragment === null ? "An earlier heading of the same name wins"
      : null;

const titleOf = (path: string) => nameOf(path).replace(/\.md$/, "");

const byPath = (a: string, b: string) => {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  return la < lb ? -1 : la > lb ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

/** The notes a typed name could mean, best first, and whether more matched than are listed. */
export function noteRows(typed: string, vault: VaultPaths, fromPath: string): { rows: LinkRow[]; more: boolean } {
  const term = typed.trim().toLowerCase().replace(/\.md$/, "");
  const tokens = term.split(/\s+/);
  const folder = folderOf(fromPath);
  const matches = vault.notePaths.flatMap(path => {
    const score = term
      ? matchScore({ id: 0, name: titleOf(path), folderPath: path.replace(/\.md$/, "") }, term, tokens)
      : 0;
    return score === null ? [] : [{ path, score, away: Number(folderOf(path) !== folder) }];
  });
  matches.sort((a, b) => a.score - b.score || a.away - b.away || byPath(a.path, b.path));
  return {
    rows: matches.slice(0, MAX_LINK_ROWS).map(({ path }) => ({
      kind: "note" as const,
      key: path,
      path,
      title: titleOf(path),
      folder: folderLabelOf(path),
      text: linkTextFor(path, fromPath, vault),
    })),
    more: matches.length > MAX_LINK_ROWS,
  };
}

/** The row that offers to make the note a typed name does not find. */
export function createRow(context: Pick<LinkContext, "target" | "embed" | "fragment">, vault: VaultPaths, fromPath: string): LinkRow | null {
  const { target, embed, fragment } = context;
  if (!target || fragment !== null) return null;
  const { kind, resolution } = resolveWikiTarget(embed, { target, hasHash: false }, vault, fromPath);
  return kind === "note" && resolution?.status === "missing" ? { kind: "create", key: "create", name: target } : null;
}

/** The note whose headings or blocks a typed name before `#` means; its own for an empty name. */
export function namedNote(target: string, vault: VaultPaths, fromPath: string): string | null {
  if (!target) return fromPath;
  const resolution = resolveNoteLink(target, vault.notePaths, fromPath);
  return resolution.status === "resolved" ? resolution.path : null;
}

/** The headings, or after `^` the block IDs, of a note's text that match what follows `#`. */
export function passageRows(typed: string, content: string): LinkRow[] {
  if (typed.startsWith("^")) {
    const query = typed.slice(1).toLowerCase();
    return listBlockIds(content)
      .filter(({ id, excerpt }) => id.toLowerCase().includes(query) || excerpt.toLowerCase().includes(query))
      .map(block => ({ kind: "block", key: `^${block.id}`, ...block }));
  }
  const query = typed.trim().toLowerCase();
  return headingLinks(content)
    .filter(({ label, fragment }) => label.toLowerCase().includes(query) || fragment?.toLowerCase().includes(query))
    .map(heading => ({ kind: "heading", key: String(heading.line), ...heading }));
}

/** What a chosen row writes, and where it must lead, for `spliceLink`. */
export function rowLink(
  row: Exclude<LinkRow, { kind: "create" }>,
  context: { target: string; fromPath: string; path: string; content?: string },
): { parts: Pick<WikiLinkParts, "target" | "fragment">; path: string; passage?: { line: number; source?: string } } {
  if (row.kind === "note") return { parts: { target: row.text! }, path: row.path };
  const { target, fromPath, path, content } = context;
  return {
    parts: { target, fragment: row.kind === "block" ? `^${row.id}` : row.fragment! },
    path,
    // A passage of the note being written is looked for in the changed text itself.
    passage: { line: row.line, ...(path !== fromPath && { source: content }) },
  };
}
