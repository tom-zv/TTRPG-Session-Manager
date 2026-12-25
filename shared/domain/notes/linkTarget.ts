/** The part of a note link after `#`: a heading chain (`North#Secrets`) or a block ID (`^dock`). */
import { listHeadings, scanObsidianSpans, type Heading } from "./actionScanner.js";

/** The URL hash for a passage, encoded once. Parentheses would end a Markdown link destination. */
export function passageHash(fragment: string): string {
  return "#" + encodeURIComponent(fragment).replace(/\(/g, "%28").replace(/\)/g, "%29");
}

/** The passage a URL hash names, or undefined. A hash that does not decode is taken as written. */
export function readPassageHash(hash: string): string | undefined {
  const encoded = hash.replace(/^#/, "");
  try {
    return decodeURIComponent(encoded) || undefined;
  } catch {
    return encoded || undefined;
  }
}

/** A page number as typed: digits only, from 1. Null for anything else. */
export function parsePageNumber(text: string): number | null {
  return /^[1-9]\d{0,5}$/.test(text) ? Number(text) : null;
}

/**
 * The page `#page=12` names, as Obsidian writes it, also with more after an `&`. The number is all that
 * is ever taken from a PDF link's `#…`.
 */
export function readPdfPage(fragment: string | undefined): number | null {
  const page = fragment?.split("&").find(part => part.startsWith("page="));
  return page === undefined ? null : parsePageNumber(page.slice("page=".length));
}

/**
 * A heading's words with markup, comments and action markers stripped. A link in it reads as what
 * it shows, or with `targets` as where it points.
 */
function readableHeading(text: string, targets: boolean): string {
  return text
    .replace(/%%.*?%%/g, "")
    .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_match, target: string, alias: string | undefined) =>
      (!targets && alias?.trim()) || target)
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, targets ? "$2" : "$1")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "")
    .replace(/[ \t]\^[a-z\d-]+[ \t]*$/i, "");
}

/** Headings match ignoring case, repeated spaces and punctuation other than `'`, `-` and `_`. */
const headingKey = (text: string) =>
  text.toLowerCase().replace(/(?:(?![-'_])[\p{P}\p{Sm}\p{Sk}]|\s)+/gu, " ").trim();

/** The names a link can give a heading: as written, as shown, or with its links' targets. */
const headingKeys = (text: string) =>
  new Set([text, readableHeading(text, false), readableHeading(text, true)].map(headingKey));

/** The line a heading chain leads to among a note's headings, scanned once. */
function headingFinder(headings: readonly Heading[]): (fragment: string) => number | null {
  const keyed = headings.map(heading => ({ ...heading, keys: headingKeys(heading.text) }));
  return fragment => {
    const wanted = fragment.split("#").map(headingKey).filter(Boolean);
    if (wanted.length === 0) return null;

    // Each further name is looked for inside the section of the one before it.
    function search(from: number, to: number, depth: number): number | null {
      for (let index = from; index < to; index++) {
        const heading = keyed[index]!;
        if (!heading.keys.has(wanted[depth]!)) continue;
        if (depth === wanted.length - 1) return heading.line;
        let end = index + 1;
        while (end < to && keyed[end]!.level > heading.level) end++;
        const line = search(index + 1, end, depth + 1);
        if (line !== null) return line;
      }
      return null;
    }
    return search(0, keyed.length, 0);
  };
}

/** A heading's shown words as a link can hold them: no brackets, pipes, `#` or code ticks. */
const fragmentName = (text: string) =>
  readableHeading(text, false).replace(/[[\]|#`]+/g, " ").replace(/\s+/g, " ").replace(/^\^+/, "").trim();

export interface HeadingLink {
  level: number;
  /** The words the heading shows. */
  label: string;
  line: number;
  /** What a link writes after `#` to land on this line, or null when no chain of names does. */
  fragment: string | null;
}

/**
 * Every heading of `source` with the shortest chain of heading names that `findPassageLine` sends
 * to its own line. An identical heading earlier in the same place always wins, so it has none.
 */
export function headingLinks(source: string): HeadingLink[] {
  const headings = listHeadings(source);
  const find = headingFinder(headings);
  const above: { level: number; name: string }[] = [];
  return headings.map(({ level, text, line }) => {
    while (above.length && above[above.length - 1]!.level >= level) above.pop();
    const name = fragmentName(text);
    const ancestors = above.map(ancestor => ancestor.name).filter(Boolean);
    above.push({ level, name });
    // Fewest names first; among equally many, the shortest text. Six levels give at most 32 chains.
    const chains: string[][] = [];
    for (let mask = 0; mask < 1 << ancestors.length; mask++) {
      chains.push([...ancestors.filter((_name, index) => mask & (1 << index)), name]);
    }
    chains.sort((a, b) => a.length - b.length || a.join("#").length - b.join("#").length);
    const chain = name ? chains.find(names => find(names.join("#")) === line) : undefined;
    return { level, label: readableHeading(text, false).trim() || text, line, fragment: chain?.join("#") ?? null };
  });
}

const QUOTE_MARKERS = /^(?:[ \t]*>)+/;
const LIST_ITEM = /^(?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/;
const LIST_LINE = new RegExp(LIST_ITEM.source + "|^(?:[ \\t]*>)*[ \\t]{2,}\\S");

interface Block {
  id: string;
  /** Where a link to it lands; null when the ID has no block to belong to. */
  line: number | null;
  /** The text of that line without its ID. */
  excerpt: string;
  /** The source lines of the whole block, worked out only for the wanted ID. */
  range: PassageRange | null;
}

const EXCERPT_LENGTH = 80;

/** One-based source lines, both included. */
export interface PassageRange { start: number; end: number }

/**
 * Every block ID of a note in source order; of repeated IDs only the first, which is the one a link
 * finds. With `wanted` only that ID: working out the block of every other one is slow in a long list.
 */
function scanBlocks(source: string, wanted?: string): Block[] {
  const spans = scanObsidianSpans(source);
  // Comments and frontmatter are not part of any line, so an ID inside them is not found.
  let visible = source.replace(/^\uFEFF/, " ");
  for (const span of spans) {
    if (span.kind !== "comment" && span.kind !== "frontmatter" && span.kind !== "unclosedComment") continue;
    visible = visible.slice(0, span.start) + visible.slice(span.start, span.end).replace(/[^\r\n]/g, " ") + visible.slice(span.end);
  }
  const lines = visible.split(/\r\n|\r|\n/);
  const starts = [0, ...Array.from(source.matchAll(/\r\n|\r|\n/g), match => match.index + match[0].length)];
  const code = spans.filter(span => span.kind === "fence" || span.kind === "code");
  const codeAt = (offset: number) => code.find(span => span.start <= offset && offset < span.end);
  // A `>` line on its own holds a quote or callout together.
  const isBlank = (index: number) => !lines[index]!.trim();
  const isHeading = (index: number) => /^ {0,3}#{1,6} /.test(lines[index]!);

  /** The first line of the run of text that ends on line `end`. */
  function chunkStart(end: number): number {
    const fence = codeAt(starts[end]!);
    if (fence?.kind === "fence") {
      let index = end;
      while (index > 0 && starts[index]! > fence.start) index--;
      return index;
    }
    let index = end;
    while (!isHeading(index) && index > 0 && !isBlank(index - 1) && !isHeading(index - 1)
      && codeAt(starts[index - 1]!)?.kind !== "fence") index--;
    return index;
  }

  /** The first line of the block above line `below`: a list with blank lines between items is one block. */
  function blockAbove(below: number): number | null {
    let end = below - 1;
    while (end >= 0 && isBlank(end)) end--;
    if (end < 0) return null;
    let start = chunkStart(end);
    while (LIST_LINE.test(lines[start]!)) {
      let previous = start - 1;
      while (previous >= 0 && isBlank(previous)) previous--;
      if (previous < 0) break;
      const earlier = chunkStart(previous);
      if (!LIST_LINE.test(lines[earlier]!)) break;
      start = earlier;
    }
    return start + 1;
  }

  /** The list item an ID indented under it belongs to, or null when it is not inside one. */
  function itemAbove(below: number): number | null {
    if (!/^[ \t]{2,}/.test(lines[below]!)) return null;
    for (let index = below - 1; index >= 0 && !isBlank(index); index--) {
      if (LIST_ITEM.test(lines[index]!)) return index + 1;
    }
    return null;
  }

  const indentOf = (index: number) => lines[index]!.replace(QUOTE_MARKERS, "").match(/^[ \t]*/)![0].length;
  /** Blank, or only quote markers: what ends a paragraph inside a quote or callout. */
  const isBreak = (index: number) => !lines[index]!.replace(QUOTE_MARKERS, "").trim();

  /** The list item that line `below` is part of: its marker line. */
  function itemOf(below: number): number | null {
    for (let index = below; index >= 0 && !isBreak(index) && !isHeading(index); index--) {
      if (LIST_ITEM.test(lines[index]!)) return index;
    }
    // A later paragraph of a loose item is indented under it.
    if (indentOf(below) < 2) return null;
    for (let index = below - 1; index >= 0 && !isHeading(index); index--) {
      if (!isBreak(index) && indentOf(index) < indentOf(below)) return LIST_ITEM.test(lines[index]!) ? index : null;
    }
    return null;
  }

  /** The last line of the list item starting on `marker`, with the items nested in it. */
  function itemEnd(marker: number): number {
    let end = marker;
    for (let index = marker + 1; index < lines.length; index++) {
      if (isBreak(index)) continue;
      // A line that is not indented further is the item's only as a lazy continuation of its text.
      const lazy = index === end + 1 && !LIST_ITEM.test(lines[index]!) && !isHeading(index)
        && codeAt(starts[index]!)?.kind !== "fence";
      if (indentOf(index) <= indentOf(marker) && !lazy) break;
      end = index;
    }
    return end;
  }

  /** The first line of the paragraph that ends on line `end`. */
  function paragraphStart(end: number): number {
    let start = chunkStart(end);
    for (let index = end - 1; index >= start; index--) {
      if (isBreak(index)) return index + 1;
    }
    return start;
  }

  /** The source lines of the block whose ID is on line `index` and which starts on `found`. */
  function blockRange(index: number, found: number, alone: boolean): PassageRange {
    if (alone) {
      const item = itemAbove(index) !== null ? found - 1 : null;
      return { start: found, end: Math.max(index, item === null ? index : itemEnd(item)) + 1 };
    }
    const item = codeAt(starts[index]!) ? null : itemOf(index);
    if (item !== null) return { start: item + 1, end: itemEnd(item) + 1 };
    return { start: paragraphStart(index) + 1, end: index + 1 };
  }

  const blocks: Block[] = [];
  const seen = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const match = /(?:^|[ \t])\^([a-z\d-]+)[ \t]*$/i.exec(line);
    const id = match?.[1];
    if (!id || seen.has(id.toLowerCase()) || (wanted !== undefined && id.toLowerCase() !== wanted)) continue;
    if (codeAt(starts[index]! + line.lastIndexOf("^"))) continue;
    seen.add(id.toLowerCase());
    const alone = line.replace(QUOTE_MARKERS, "").trim().startsWith("^");
    const found = alone ? itemAbove(index) ?? blockAbove(index) : index + 1;
    const text = found === null ? "" : lines[found - 1]!.replace(/(?:^|[ \t])\^[a-z\d-]+[ \t]*$/i, "");
    const excerpt = text.replace(QUOTE_MARKERS, "").replace(/\s+/g, " ").trim();
    blocks.push({
      id,
      line: found,
      excerpt: excerpt.length > EXCERPT_LENGTH ? excerpt.slice(0, EXCERPT_LENGTH - 1) + "…" : excerpt,
      range: wanted === undefined || found === null ? null : blockRange(index, found, alone),
    });
    if (wanted !== undefined) break;
  }
  return blocks;
}

/** The block IDs a link can name, with the line it lands on. */
export function listBlockIds(source: string): { id: string; line: number; excerpt: string }[] {
  return scanBlocks(source).flatMap(({ id, line, excerpt }) => (line === null ? [] : [{ id, line, excerpt }]));
}

function findBlockLine(source: string, id: string): number | null {
  return scanBlocks(source, id.toLowerCase())[0]?.line ?? null;
}

/** The one-based source line a link's passage starts on, or null when the note has no such passage. */
export function findPassageLine(source: string, fragment: string): number | null {
  return fragment.startsWith("^")
    ? findBlockLine(source, fragment.slice(1).trim())
    : headingFinder(listHeadings(source))(fragment);
}

/**
 * The source lines a passage covers: a heading through the line before the next heading of the same
 * or a higher level, or the block an ID belongs to. Null when the note has no such passage.
 */
export function findPassageRange(source: string, fragment: string): PassageRange | null {
  const line = findPassageLine(source, fragment);
  if (line === null) return null;
  if (fragment.startsWith("^")) return scanBlocks(source, fragment.slice(1).trim().toLowerCase())[0]?.range ?? null;
  const headings = listHeadings(source);
  const level = headings.find(heading => heading.line === line)!.level;
  const next = headings.find(heading => heading.line > line && heading.level <= level);
  return { start: line, end: next ? next.line - 1 : Number.MAX_SAFE_INTEGER };
}
