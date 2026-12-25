/**
 * What a link in a note points at, and where every link in a note is. The reader and the reference
 * inventory both resolve through here, so a link the reader follows is never reported broken.
 */
import { scanObsidianSpans, type SourceRange } from "./actionScanner.js";
import { ASSET_EXTENSIONS, isPdfPath } from "./vaultPath.js";

export type LinkResolution =
  /** `exact`: the link names the file by its path (or is a link within the same note). */
  | { status: "resolved"; path: string; how: "exact" | "same-folder" | "unique" }
  /** Never empty. The reader's image embeds, which cannot ask, show the first. */
  | { status: "ambiguous"; candidates: string[] }
  | { status: "missing" };

export interface VaultPaths {
  notePaths: readonly string[];
  assetPaths: readonly string[];
  /** The PDFs, for a caller that opens or checks links to them. Without it such a link is a `file`. */
  pdfPaths?: readonly string[];
  /** The other files of the vault, for a caller that has to know where links to them lead. */
  otherPaths?: readonly string[];
}

/** What a link points at. A `file` is something the app does not open (canvas, audio…). */
export type ReferenceKind = "note" | "image" | "pdf" | "file";

export interface ReferenceTarget {
  kind: ReferenceKind;
  /** Null for a target the app cannot check. */
  resolution: LinkResolution | null;
}

export type ReferenceSyntax = "wikilink" | "embed" | "markdown" | "markdown-image";

export interface FoundReference {
  syntax: ReferenceSyntax;
  /** One-based source line. */
  line: number;
  /** The whole link, as offsets in the source text. */
  range: SourceRange;
  /** What names the file in it, without `#…`, a label, a title or angle brackets. */
  destination: SourceRange;
  /** As written: a wikilink's name or path, a Markdown link's destination without `#…`. */
  target: string;
  /** What follows `#`: a heading chain or a `^block` ID. */
  fragment?: string;
}

/** Link syntax that is recognised but not followed. */
export interface UnsupportedReference {
  syntax: "frontmatter" | "html" | "reference-definition";
  line: number;
  range: SourceRange;
}

/** `[[target]]`, `[[target|alias]]` and the `!` embeds of both. The reader rewrites the same matches. */
export const WIKILINK = /(!?)\[\[([^\]|\r\n\0]+)(?:\|([^\]\r\n\0]*))?\]\]/g;

export interface WikiLink {
  target: string;
  /** The part after `#`, trimmed; undefined when there is none or it is empty. */
  fragment?: string;
  /** True when the link has a `#`, even with nothing after it. */
  hasHash: boolean;
  /** The part after `#` as written. */
  rawFragment?: string;
}

/** The inside of `[[…]]` before any `|`. A table cell escapes that pipe, which leaves a backslash. */
export function parseWikiTarget(contents: string, hasAlias: boolean): WikiLink {
  const [name = "", rawFragment] = (hasAlias ? contents.replace(/\\$/, "") : contents).split(/#(.*)/, 2);
  return { target: name.trim(), fragment: rawFragment?.trim() || undefined, hasHash: rawFragment !== undefined, rawFragment };
}

export function folderOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

export function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function extensionOf(target: string): string {
  const name = nameOf(target);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export const isImageTarget = (target: string): boolean =>
  ASSET_EXTENSIONS.some(extension => extension === extensionOf(target));

/** Attachments Obsidian links to that the app does not open. Other dots are part of a note's name. */
const FILE_EXTENSIONS = new Set([
  "3gp", "aac", "base", "bmp", "canvas", "csv", "doc", "docx", "epub", "flac", "m4a", "mkv", "mov", "mp3",
  "mp4", "ogg", "ogv", "pdf", "svg", "txt", "wav", "webm", "xls", "xlsx", "zip",
]);

interface PathIndex {
  byName: Map<string, string[]>;
  byPath: Map<string, string[]>;
}

// A vault's path list is resolved against once per link, so it is indexed once.
const indexes = new WeakMap<readonly string[], PathIndex>();

function indexOf(paths: readonly string[]): PathIndex {
  let index = indexes.get(paths);
  if (index) return index;
  index = { byName: new Map(), byPath: new Map() };
  const add = (map: Map<string, string[]>, key: string, path: string) => {
    const list = map.get(key);
    if (list) list.push(path);
    else map.set(key, [path]);
  };
  for (const path of paths) {
    const lower = path.toLowerCase();
    add(index.byName, nameOf(lower), path);
    add(index.byPath, lower, path);
  }
  indexes.set(paths, index);
  return index;
}

const byLowerThenExact = (a: string, b: string) => {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la !== lb) return la < lb ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

/**
 * One of several paths that matched ignoring case. Paths that differ only by letter case are told
 * apart by an exact-case `written`; anything else stays a choice.
 */
function choose(matches: string[], how: "exact" | "same-folder" | "unique", exact: (path: string) => boolean): LinkResolution {
  if (matches.length === 0) return { status: "missing" };
  if (matches.length === 1) return { status: "resolved", path: matches[0]!, how };
  const sameButCase = new Set(matches.map(path => path.toLowerCase())).size === 1;
  const found = sameButCase ? matches.filter(exact) : [];
  if (found.length === 1) return { status: "resolved", path: found[0]!, how };
  return { status: "ambiguous", candidates: [...matches].sort(byLowerThenExact) };
}

function resolvePath(path: string, paths: readonly string[]): LinkResolution {
  return choose(indexOf(paths).byPath.get(path.toLowerCase()) ?? [], "exact", match => match === path);
}

/**
 * A link's file name or vault path, ignoring case. A path names one file. A bare name takes the file
 * in the linking note's own folder, else the only match; otherwise it is ambiguous.
 */
export function resolveVaultName(target: string, paths: readonly string[], fromPath: string): LinkResolution {
  if (target.includes("/")) return resolvePath(target, paths);
  const matches = indexOf(paths).byName.get(target.toLowerCase()) ?? [];
  const folder = folderOf(fromPath);
  const local = matches.filter(path => folderOf(path) === folder);
  const exact = (path: string) => nameOf(path) === target;
  return local.length > 0 ? choose(local, "same-folder", exact) : choose(matches, "unique", exact);
}

const noteName = (target: string) => (/\.md$/i.test(target) ? target : target + ".md");

export function resolveNoteLink(target: string, notePaths: readonly string[], fromPath: string): LinkResolution {
  return resolveVaultName(noteName(target), notePaths, fromPath);
}

/** What a link to neither a note nor an image points at, or null when it names no such file. */
function resolveOther(
  target: string,
  { pdfPaths, otherPaths }: VaultPaths,
  resolve: (paths: readonly string[]) => LinkResolution,
): ReferenceTarget | null {
  if (pdfPaths && isPdfPath(target)) return { kind: "pdf", resolution: resolve(pdfPaths) };
  const resolution = otherPaths ? resolve(otherPaths) : null;
  if (resolution && resolution.status !== "missing") return { kind: "file", resolution };
  return FILE_EXTENSIONS.has(extensionOf(target)) ? { kind: "file", resolution } : null;
}

/** What `[[…]]` or `![[…]]` points at. */
export function resolveWikiTarget(
  embed: boolean,
  link: Pick<WikiLink, "target" | "hasHash">,
  vault: VaultPaths,
  fromPath: string,
): ReferenceTarget {
  const { target } = link;
  const image = () => ({ kind: "image" as const, resolution: resolveVaultName(target, vault.assetPaths, fromPath) });
  if (embed && isImageTarget(target)) return image();
  if (!target) {
    return {
      kind: "note",
      resolution: link.hasHash ? { status: "resolved", path: fromPath, how: "exact" } : { status: "missing" },
    };
  }
  const resolution = resolveNoteLink(target, vault.notePaths, fromPath);
  if (resolution.status === "missing") {
    if (isImageTarget(target)) return image();
    const file = resolveOther(target, vault, paths => resolveVaultName(target, paths, fromPath));
    if (file) return file;
  }
  return { kind: "note", resolution };
}

/** `destination` from the note's folder, decoded, as a vault path; null when it leaves the vault. */
function relativeVaultPath(decoded: string, notePath: string): string | null {
  const folder = folderOf(notePath);
  const segments = folder ? folder.split("/") : [];
  for (const segment of decoded.split("/")) {
    if (segment === "..") {
      if (segments.pop() === undefined) return null;
    } else if (segment && segment !== ".") {
      segments.push(segment);
    }
  }
  return segments.join("/");
}

/** A Markdown destination as the path it names, or null when it is not validly encoded. */
export function decodeDestination(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/** External URLs, `mailto:` and app URLs: not references to vault files. */
const OUTSIDE_LINK = /^(?:\/|[a-z][a-z\d+.-]*:)/i;

/** `file`, decoded, from the note's folder and else from the vault root; a bare name as a wikilink's would be. */
function resolveFile(file: string, paths: readonly string[], fromPath: string): LinkResolution {
  if (!file.includes("/")) return resolveVaultName(file, paths, fromPath);
  const relative = relativeVaultPath(file, fromPath);
  const resolution = relative === null ? { status: "missing" as const } : resolvePath(relative, paths);
  return resolution.status === "missing" && !file.startsWith(".") ? resolvePath(file, paths) : resolution;
}

/**
 * The image a Markdown or HTML destination shows. With `byName` it is looked up as the inventory does
 * and as Obsidian writes it: a bare name anywhere in the vault, or a path from the vault root.
 */
export function resolveVaultImage(
  destination: string,
  assetPaths: readonly string[],
  notePath: string,
  byName = false,
): string | null {
  const decoded = decodeDestination(destination);
  if (decoded === null || OUTSIDE_LINK.test(decoded) || decoded.includes("\\")) return null;
  const relative = relativeVaultPath(decoded, notePath);
  if (!relative) return null;
  if (assetPaths.includes(relative)) return relative;
  if (!byName) return null;
  const resolution = resolveFile(decoded, assetPaths, notePath);
  if (resolution.status === "missing") return null;
  return resolution.status === "resolved" ? resolution.path : resolution.candidates[0]!;
}

/** What a Markdown link or image destination (without its `#…`) points at. */
function resolveDestination(destination: string, vault: VaultPaths, fromPath: string): ReferenceTarget {
  const decoded = decodeDestination(destination);
  const kind: ReferenceKind = decoded !== null && isImageTarget(decoded) ? "image" : "note";
  if (decoded === null || decoded.includes("\\") || relativeVaultPath(decoded, fromPath) === null) {
    return { kind, resolution: null };
  }
  if (!decoded) return { kind: "note", resolution: { status: "resolved", path: fromPath, how: "exact" } };
  const resolution = kind === "image"
    ? resolveFile(decoded, vault.assetPaths, fromPath)
    : resolveFile(noteName(decoded), vault.notePaths, fromPath);
  if (resolution.status === "missing" && kind === "note") {
    const file = resolveOther(decoded, vault, target => resolveFile(decoded, target, fromPath));
    if (file) return file;
  }
  return { kind, resolution };
}

/** The PDF a Markdown or HTML link destination names, with what follows its `#`; null when it names none. */
export function resolvePdfDestination(destination: string, vault: VaultPaths, fromPath: string) {
  if (OUTSIDE_LINK.test(destination)) return null;
  const [file = "", fragment] = destination.split(/#(.*)/s, 2);
  const { kind, resolution } = resolveDestination(file, vault, fromPath);
  return kind === "pdf" && resolution ? { resolution, fragment } : null;
}

export function resolveReference(reference: FoundReference, vault: VaultPaths, fromPath: string): ReferenceTarget {
  switch (reference.syntax) {
    case "wikilink":
    case "embed":
      return resolveWikiTarget(
        reference.syntax === "embed",
        { target: reference.target, hasHash: reference.fragment !== undefined },
        vault,
        fromPath,
      );
    default:
      return resolveDestination(reference.target, vault, fromPath);
  }
}

/**
 * A link's label may wrap onto the next line, and may hold a pair of brackets or an image. Its
 * alternatives must not overlap: a second way to read the same text doubles the time per link.
 */
const MARKDOWN_LINK = /(!?)\[((?:[^[\]\r\n\0]|\r?\n(?![ \t]*[\r\n])|\[[^[\]\r\n\0]*\])*)\]\([ \t]*(?:<([^<>\r\n\0]*)>|((?:[^\s()\0]|\([^()\s\0]*\))*))(?:[ \t]+(?:"[^"\r\n\0]*"|'[^'\r\n\0]*'|\([^)\r\n\0]*\)))?[ \t]*\)/g;
const HTML_LINK = /<[a-z][^<>\0]*?\s(?:href|src)[ \t]*=[ \t]*(?:"([^"\0]*)"|'([^'\0]*)'|([^\s"'<>\0]+))[^<>\0]*>/gi;
const REFERENCE_DEFINITION = /^(?:[ \t]*>)* {0,3}\[(?!\^)[^\]\r\n\0]+\]:[ \t]*<?([^\s<>\0]+)[^\r\n\0]*/gm;

const isEscaped = (text: string, offset: number) => {
  let slashes = 0;
  while (text[offset - slashes - 1] === "\\") slashes++;
  return slashes % 2 === 1;
};

/** `text` with each range's characters replaced, line breaks kept, so offsets and lines still hold. */
function blank(text: string, ranges: SourceRange[], filler: string): string {
  let result = "";
  let end = 0;
  for (const range of ranges) {
    result += text.slice(end, range.start) + text.slice(range.start, range.end).replace(/[^\r\n]/g, filler);
    end = range.end;
  }
  return result + text.slice(end);
}

/** Excluded from links: code, comments and frontmatter; action payloads are comments. */
function visibleText(source: string): { visible: string; frontmatter: SourceRange | undefined } {
  const spans = scanObsidianSpans(source);
  let visible = blank(source, spans, "\0");
  const htmlComments = Array.from(visible.matchAll(/<!--[\s\S]*?-->/g), match => ({ start: match.index, end: match.index + match[0].length }));
  visible = blank(visible, htmlComments, "\0");
  return { visible, frontmatter: spans.find(span => span.kind === "frontmatter") };
}

/** Every link in a note's text, in source order. */
export function scanReferences(source: string): { references: FoundReference[]; unsupported: UnsupportedReference[] } {
  const lineStarts = [0, ...Array.from(source.matchAll(/\r\n|\r|\n/g), match => match.index + match[0].length)];
  const lineAt = (offset: number) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (lineStarts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };

  const references: FoundReference[] = [];
  const unsupported: UnsupportedReference[] = [];
  const add = (syntax: ReferenceSyntax, start: number, length: number, destination: SourceRange, target: string, fragment?: string) =>
    references.push({ syntax, line: lineAt(start), range: { start, end: start + length }, destination, target, ...(fragment !== undefined && { fragment }) });
  const addUnsupported = (syntax: UnsupportedReference["syntax"], start: number, length: number) =>
    unsupported.push({ syntax, line: lineAt(start), range: { start, end: start + length } });

  const { visible, frontmatter } = visibleText(source);

  const wikilinks: SourceRange[] = [];
  for (const match of visible.matchAll(WIKILINK)) {
    if (isEscaped(visible, match.index)) continue;
    const [whole, embed, contents = "", alias] = match;
    const link = parseWikiTarget(contents, alias !== undefined);
    wikilinks.push({ start: match.index, end: match.index + whole.length });
    // `[[]]` and `[[ ]]` link nowhere.
    if (!link.target && !link.hasHash) continue;
    const start = match.index + embed!.length + 2;
    const name = /^[^#]*/.exec(alias === undefined ? contents : contents.replace(/\\$/, ""))![0];
    add(embed ? "embed" : "wikilink", match.index, whole.length, { start, end: start + name.length }, link.target, link.hasHash ? link.fragment ?? "" : undefined);
  }

  // Wikilinks are filled in so one inside a Markdown label leaves that link whole.
  const rest = blank(visible, wikilinks, "\u0001");

  function scanMarkdown(text: string, base: number): void {
    for (const match of text.matchAll(MARKDOWN_LINK)) {
      if (isEscaped(rest, base + match.index)) continue;
      const [whole, bang, label = "", angled, bare] = match;
      // An image inside a link's label.
      if (label.includes("](")) scanMarkdown(label, base + match.index + bang!.length + 1);
      const destination = (angled ?? bare ?? "").trim();
      if (!destination || OUTSIDE_LINK.test(destination)) continue;
      const hash = destination.indexOf("#");
      const open = base + match.index + bang!.length + label.length + "[](".length;
      const start = open + /^[ \t]*<?[ \t]*/.exec(source.slice(open))![0].length;
      const fragment = hash < 0 ? undefined : destination.slice(hash + 1);
      add(
        bang ? "markdown-image" : "markdown",
        base + match.index,
        whole.length,
        { start, end: start + (hash < 0 ? destination.length : hash) },
        hash < 0 ? destination : destination.slice(0, hash),
        fragment === undefined ? undefined : decodeDestination(fragment) ?? fragment,
      );
    }
  }
  scanMarkdown(rest, 0);

  const isLocal = (destination: string) => destination !== "" && !destination.startsWith("#") && !OUTSIDE_LINK.test(destination);
  for (const match of visible.matchAll(HTML_LINK)) {
    if (isLocal(match[1] ?? match[2] ?? match[3] ?? "")) addUnsupported("html", match.index, match[0].length);
  }
  for (const match of visible.matchAll(REFERENCE_DEFINITION)) {
    if (isLocal(match[1] ?? "")) addUnsupported("reference-definition", match.index, match[0].length);
  }
  if (frontmatter) {
    const text = source.slice(frontmatter.start, frontmatter.end);
    for (const pattern of [WIKILINK, MARKDOWN_LINK]) {
      for (const match of text.matchAll(pattern)) {
        const destination = pattern === MARKDOWN_LINK ? match[3] ?? match[4] ?? "" : undefined;
        if (destination !== undefined && !isLocal(destination)) continue;
        addUnsupported("frontmatter", frontmatter.start + match.index, match[0].length);
      }
    }
  }

  const byStart = (a: { range: SourceRange }, b: { range: SourceRange }) => a.range.start - b.range.start;
  return { references: references.sort(byStart), unsupported: unsupported.sort(byStart) };
}

/** A link out of the vault. `label` is what a Markdown link shows; an address alone is its own words. */
export interface WebLink {
  range: SourceRange;
  label?: SourceRange;
  url: string;
}

const WEB_SCHEME = /^(?:https?:|mailto:)/i;
const HTML_TAG = /<\/?[a-z][a-z\d-]*(?=[\s/>])[^<>]*>/gi;
/** An address in angle brackets, or a bare one as GFM reads it. */
const WEB_ADDRESS = /<((?:https?|mailto):[^\s<>\0]*)>|(?<![\p{L}\p{N}_/.])(?:https?:\/\/|www\.)[^\s<\0]+/giu;

/** A bare address without the punctuation that ends the sentence around it. */
function trimAddress(address: string): string {
  let end = address.length;
  for (; end > 0; end--) {
    const last = address[end - 1]!;
    if ("?!.,:;*_~'\"".includes(last)) continue;
    const head = address.slice(0, end);
    if (last !== ")" || head.split("(").length >= head.split(")").length) break;
  }
  return address.slice(0, end);
}

/** The ranges in order, those that overlap as one. */
function joined(ranges: SourceRange[]): SourceRange[] {
  const result: SourceRange[] = [];
  for (const { start, end } of ranges.sort((a, b) => a.start - b.start)) {
    const last = result.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else result.push({ start, end });
  }
  return result;
}

/** The web and mail links of a note's text, in source order: what `scanReferences` leaves out. */
export function scanWebLinks(source: string): WebLink[] {
  const { visible } = visibleText(source);
  const found: WebLink[] = [];
  const wikilinks = Array.from(visible.matchAll(WIKILINK), match => ({ start: match.index, end: match.index + match[0].length }));
  let rest = blank(visible, wikilinks, "\u0001");

  const markdown: SourceRange[] = [];
  for (const match of rest.matchAll(MARKDOWN_LINK)) {
    if (isEscaped(rest, match.index)) continue;
    const [whole, bang, label = "", angled, bare] = match;
    const range = { start: match.index, end: match.index + whole.length };
    markdown.push(range);
    const url = (angled ?? bare ?? "").trim();
    const start = range.start + bang!.length + 1;
    if (!bang && WEB_SCHEME.test(url)) found.push({ range, label: { start, end: start + label.length }, url });
  }
  const others = [HTML_TAG, REFERENCE_DEFINITION].flatMap(pattern =>
    Array.from(rest.matchAll(pattern), match => ({ start: match.index, end: match.index + match[0].length })));
  rest = blank(rest, joined([...markdown, ...wikilinks, ...others]), "\0");

  for (const match of rest.matchAll(WEB_ADDRESS)) {
    const [whole, angled] = match;
    const address = angled ?? trimAddress(whole);
    const length = angled === undefined ? address.length : whole.length;
    if (!/^(?:https?:\/\/|mailto:|www\.)./i.test(address)) continue;
    found.push({
      range: { start: match.index, end: match.index + length },
      url: /^www\./i.test(address) ? "http://" + address : address,
    });
  }
  return found.sort((a, b) => a.range.start - b.range.start);
}
