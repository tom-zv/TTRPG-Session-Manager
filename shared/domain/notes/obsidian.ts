import { scanActions, scanObsidianSpans } from "./actionScanner.js";
import type { FoundAction } from "./actionScanner.js";
import { ASSET_EXTENSIONS } from "./vaultPath.js";

export interface PrepareContext {
  /** Vault-relative path of the note being shown, used to resolve relative links. */
  notePath: string;
  notePaths: string[];
  assetPaths: string[];
  assetUrl: (path: string) => string;
  /** `fragment` is what the link names after `#`: a heading chain or a `^block` ID. */
  noteUrl: (path: string, fragment?: string) => string;
}

export type PreparedAction =
  | ({ kind: "action" } & FoundAction)
  | { kind: "invalid"; reason: string; range: { start: number; end: number } };

export interface PreparedNote {
  markdown: string;
  actions: PreparedAction[];
  /** Start of each generated Markdown link in the prepared text, indexed by action. */
  actionLinkOffsets: number[];
  /** For each character of `markdown`, its offset in the note, or -1 for generated text. */
  sourceOffsets: number[];
}

/** Text with each character's offset in the note, or -1 for generated text. */
interface Tracked { text: string; offsets: number[] }

const GENERATED = -1;
const generated = (text: string): Tracked => ({ text, offsets: Array<number>(text.length).fill(GENERATED) });
const fromSource = (text: string, start: number): Tracked =>
  ({ text, offsets: Array.from({ length: text.length }, (_unused, index) => start + index) });

function joinTracked(pieces: Tracked[]): Tracked {
  return { text: pieces.map(piece => piece.text).join(""), offsets: pieces.flatMap(piece => piece.offsets) };
}

/**
 * `String.replace` that keeps the offsets of untouched text and, unless `opaque`, of a match cut
 * down to a part of itself.
 */
function replaceTracked(
  tracked: Tracked,
  pattern: RegExp,
  replace: (match: RegExpExecArray) => string,
  opaque = false,
): Tracked {
  const pieces: Tracked[] = [];
  let end = 0;
  const keep = (from: number, to: number) =>
    pieces.push({ text: tracked.text.slice(from, to), offsets: tracked.offsets.slice(from, to) });
  for (const match of tracked.text.matchAll(pattern)) {
    keep(end, match.index);
    const replacement = replace(match);
    const kept = opaque ? -1 : match[0].indexOf(replacement);
    if (kept < 0) pieces.push(generated(replacement));
    else keep(match.index + kept, match.index + kept + replacement.length);
    end = match.index + match[0].length;
  }
  if (!pieces.length) return tracked;
  keep(end, tracked.text.length);
  return joinTracked(pieces);
}

function folderOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function resolveByName(target: string, paths: string[], fromPath: string): string | null {
  const name = target.toLowerCase();
  const fromFolder = folderOf(fromPath).toLowerCase();
  const hasFolder = name.includes("/");
  let best: { path: string; name: string; local: boolean } | undefined;
  for (const path of paths) {
    const lower = path.toLowerCase();
    if ((hasFolder ? lower : nameOf(lower)) !== name) continue;
    const local = folderOf(lower) === fromFolder;
    if (!best || (local && !best.local) || (local === best.local &&
      (lower < best.name || (lower === best.name && path < best.path)))) {
      best = { path, name: lower, local };
    }
  }
  return best?.path ?? null;
}

/** Obsidian's link resolution: by file name, case-insensitive, same folder first, then alphabetical. */
export function resolveWikilink(target: string, notePaths: string[], fromPath: string): string | null {
  const path = /\.md$/i.test(target) ? target : target + ".md";
  return resolveByName(path, notePaths, fromPath);
}

function relativeAssetPath(destination: string, notePath: string): string | null {
  let relative: string;
  try {
    relative = decodeURIComponent(destination);
  } catch {
    return null;
  }
  if (/^(?:\/|[a-z][a-z\d+.-]*:)|\\/i.test(relative)) return null;
  const folder = folderOf(notePath);
  const segments = folder ? folder.split("/") : [];
  for (const segment of relative.split("/")) {
    if (segment === "..") {
      if (segments.pop() === undefined) return null;
    } else if (segment && segment !== ".") {
      segments.push(segment);
    }
  }
  return segments.join("/");
}

/** Resolve a vault image by relative path, with optional Obsidian filename lookup. */
export function resolveVaultImage(
  destination: string,
  assetPaths: string[],
  notePath: string,
  byName = false,
): string | null {
  const relative = relativeAssetPath(destination, notePath);
  if (!relative) return null;
  if (assetPaths.includes(relative)) return relative;
  if (!byName) return null;
  const target = decodeURIComponent(destination);
  return target.includes("/") ? null : resolveByName(target, assetPaths, notePath);
}

function escapeLabel(label: string): string {
  return label.replace(/[\\[\]]/g, "\\$&");
}

function escapePlainText(text: string): string {
  return text.replace(/[\\[\]*_~<>#]/g, "\\$&");
}

function rewriteWikiLink(embed: boolean, contents: string, alias: string | undefined, context: PrepareContext, inLabel: boolean): string {
  const [rawTarget, rawFragment] = contents.split(/#(.*)/, 2);
  const target = rawTarget.trim();
  // A table cell escapes the alias pipe, which leaves its backslash on the fragment.
  const fragment = rawFragment?.replace(/\\$/, "").trim() || undefined;
  // A block ID is not a name to show.
  const heading = rawFragment && !rawFragment.startsWith("^") ? rawFragment : undefined;
  // A same-note link (`[[#Heading]]`) has an empty target; never let a wikilink vanish.
  const label = alias?.trim() || target || heading?.trim() || contents.trim() || "[[" + contents + "]]";
  const extension = target.slice(target.lastIndexOf(".") + 1).toLowerCase();
  if (embed && target.includes(".") && ASSET_EXTENSIONS.some(assetExtension => assetExtension === extension)) {
    const path = resolveByName(target, context.assetPaths, context.notePath);
    const name = nameOf(target);
    if (inLabel) return name;
    return path ? "![" + escapeLabel(name) + "](" + context.assetUrl(path) + ")" : escapePlainText(name);
  }

  if (inLabel) return label;
  const path = target ? resolveWikilink(target, context.notePaths, context.notePath)
    : rawFragment !== undefined ? context.notePath : null;
  if (!path) return escapePlainText(label);
  const link = "[" + escapeLabel(label) + "](" + context.noteUrl(path, fragment) + ")";
  return embed ? "> Embedded note: " + link : link;
}

function rewriteText(source: Tracked, context: PrepareContext, inLabel: boolean, startsLine: boolean, endsLine: boolean): Tracked {
  const { length } = source.text;
  let result = replaceTracked(source, /(^|[ \t]+)\^[a-z\d-]+[ \t]*$/gim, ({ 0: blockId, 1: space, index }) => {
    const startOfLine = Boolean(space) || index > 0 || startsLine;
    const endOfLine = index + blockId.length < length || endsLine;
    return startOfLine && endOfLine ? "" : blockId;
  });
  result = replaceTracked(result, /==([^=\r\n]+)==/g, match => match[1]);

  // Keep the alt text and optional title of a standard Markdown image.
  if (!inLabel) {
    result = replaceTracked(result, /(!\[[^\]\r\n]*\]\()(?:<([^>\r\n]+)>|((?:[^\s()]|\([^()\r\n]*\))+))([ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^)\r\n]*\))|[ \t]*)(\))/g,
      ([image, open, angled, bare, title, close]: (string | undefined)[]) => {
        const path = resolveVaultImage(angled ?? bare ?? "", context.assetPaths, context.notePath);
        return path ? `${open}${context.assetUrl(path)}${title}${close}` : image ?? "";
      });
  }
  result = replaceTracked(result, /(!?)\[\[([^\]|\r\n]+)(?:\|([^\]\r\n]*))?\]\]/g,
    ([, embed, target, alias]: (string | undefined)[]) => rewriteWikiLink(Boolean(embed), target ?? "", alias, context, inLabel),
    // A marker inside `[[…]]` would break the link, also where only its label is shown.
    true);
  return inLabel ? replaceTracked(result, /[\\[\]]/g, match => "\\" + match[0]) : result;
}

function lineBreaks(text: string): string {
  return text.match(/\r\n|[\r\n]/g)?.join("") ?? "";
}

export function prepareObsidianMarkdown(text: string, context: PrepareContext): PreparedNote {
  const scanned = scanActions(text);
  const actions: PreparedAction[] = [
    // A shelved action is no part of the text: its marker is left out like any other comment.
    ...scanned.actions.filter(action => action.form !== "shelf").map(action => ({ kind: "action" as const, ...action })),
    ...scanned.problems.map(problem => ({ kind: "invalid" as const, ...problem })),
  ];
  actions.sort((a, b) => a.range.start - b.range.start);

  const spans = scanObsidianSpans(text);
  const bomLength = Number(text.startsWith("\uFEFF"));
  let offset = bomLength;
  let spanIndex = 0;
  const chunks: Tracked[] = [];
  const actionLinkOffsets: number[] = [];
  let markdownLength = 0;

  function append(chunk: Tracked): void {
    chunks.push(chunk);
    markdownLength += chunk.text.length;
  }

  // Walk the source once, substituting syntax without sending generated Markdown through another rewrite.
  function appendThrough(end: number, inLabel = false): void {
    const plain: Tracked[] = [];
    let plainStart = offset;
    function flushPlain(limit: number): void {
      if (!plain.length) return;
      const startsLine = plainStart === bomLength || /[\r\n]/.test(text.charAt(plainStart - 1));
      const endsLine = limit === text.length || /[\r\n]/.test(text.charAt(limit));
      append(rewriteText(joinTracked(plain), context, inLabel, startsLine, endsLine));
      plain.length = 0;
    }
    while (spans[spanIndex] && spans[spanIndex].start < end) {
      const span = spans[spanIndex++];
      if (span.end <= offset) continue;
      if (span.start > offset) plain.push(fromSource(text.slice(offset, span.start), offset));
      const start = Math.max(offset, span.start);
      const original = text.slice(start, span.end);
      if (span.kind === "comment" || span.kind === "frontmatter") {
        plain.push(generated(lineBreaks(original)));
      } else {
        flushPlain(span.start);
        append(fromSource(original, start));
        plainStart = span.end;
      }
      offset = span.end;
    }
    if (offset < end) plain.push(fromSource(text.slice(offset, end), offset));
    flushPlain(end);
    offset = end;
  }

  for (const [index, item] of actions.entries()) {
    appendThrough(item.range.start);
    actionLinkOffsets.push(markdownLength);
    append(generated("["));
    if (item.kind === "action" && item.wrapped) {
      offset = item.wrapped.start;
      appendThrough(item.wrapped.end, true);
    } else {
      append(generated(item.kind === "action" ? escapeLabel(item.action.label) : "invalid action"));
    }
    append(generated("](ttrpg-action:" + index + ")"));
    offset = item.range.end;
  }
  appendThrough(text.length);
  const { text: markdown, offsets: sourceOffsets } = joinTracked(chunks);
  return { markdown, actions, actionLinkOffsets, sourceOffsets };
}
