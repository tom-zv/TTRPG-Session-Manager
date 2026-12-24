/** The part of a note link after `#`: a heading chain (`North#Secrets`) or a block ID (`^dock`). */
import { listHeadings, scanObsidianSpans } from "./actionScanner.js";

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

function findHeadingLine(source: string, fragment: string): number | null {
  const wanted = fragment.split("#").map(headingKey).filter(Boolean);
  if (wanted.length === 0) return null;
  const headings = listHeadings(source).map(heading => ({ ...heading, keys: headingKeys(heading.text) }));

  // Each further name is looked for inside the section of the one before it.
  function search(from: number, to: number, depth: number): number | null {
    for (let index = from; index < to; index++) {
      const heading = headings[index]!;
      if (!heading.keys.has(wanted[depth]!)) continue;
      if (depth === wanted.length - 1) return heading.line;
      let end = index + 1;
      while (end < to && headings[end]!.level > heading.level) end++;
      const line = search(index + 1, end, depth + 1);
      if (line !== null) return line;
    }
    return null;
  }
  return search(0, headings.length, 0);
}

const QUOTE_MARKERS = /^(?:[ \t]*>)+/;
const LIST_ITEM = /^(?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/;
const LIST_LINE = new RegExp(LIST_ITEM.source + "|^(?:[ \\t]*>)*[ \\t]{2,}\\S");

function findBlockLine(source: string, id: string): number | null {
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

  const wanted = id.toLowerCase();
  for (const [index, line] of lines.entries()) {
    const match = /(?:^|[ \t])\^([a-z\d-]+)[ \t]*$/i.exec(line);
    if (match?.[1]!.toLowerCase() !== wanted) continue;
    if (codeAt(starts[index]! + line.lastIndexOf("^"))) continue;
    const alone = line.replace(QUOTE_MARKERS, "").trim().startsWith("^");
    return alone ? itemAbove(index) ?? blockAbove(index) : index + 1;
  }
  return null;
}

/** The one-based source line a link's passage starts on, or null when the note has no such passage. */
export function findPassageLine(source: string, fragment: string): number | null {
  return fragment.startsWith("^") ? findBlockLine(source, fragment.slice(1).trim()) : findHeadingLine(source, fragment);
}
