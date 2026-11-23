import { scanActions, scanObsidianSpans } from "./actionScanner.js";
import type { FoundAction } from "./actionScanner.js";
import { ASSET_EXTENSIONS } from "./vaultPath.js";

export interface PrepareContext {
  /** Vault-relative path of the note being shown, used to resolve relative links. */
  notePath: string;
  notePaths: string[];
  assetPaths: string[];
  assetUrl: (path: string) => string;
  noteUrl: (path: string, heading?: string) => string;
}

export type PreparedAction =
  | ({ kind: "action" } & FoundAction)
  | { kind: "invalid"; reason: string; range: { start: number; end: number } };

export interface PreparedNote {
  markdown: string;
  actions: PreparedAction[];
  /** Start of each generated Markdown link in the prepared text, indexed by action. */
  actionLinkOffsets: number[];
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
  const [rawTarget, rawHeading] = contents.split(/#(.*)/, 2);
  const target = rawTarget.trim();
  const heading = rawHeading && !rawHeading.startsWith("^") ? rawHeading : undefined;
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
    : rawHeading !== undefined ? context.notePath : null;
  if (!path) return escapePlainText(label);
  const link = "[" + escapeLabel(label) + "](" + context.noteUrl(path, heading) + ")";
  return embed ? "> Embedded note: " + link : link;
}

function rewriteText(text: string, context: PrepareContext, inLabel: boolean, startsLine: boolean, endsLine: boolean): string {
  text = text.replace(/(^|[ \t]+)\^[a-z\d-]+[ \t]*$/gim, (blockId: string, space: string, offset: number) => {
    const startOfLine = Boolean(space) || offset > 0 || startsLine;
    const endOfLine = offset + blockId.length < text.length || endsLine;
    return startOfLine && endOfLine ? "" : blockId;
  });
  text = text.replace(/==([^=\r\n]+)==/g, "$1");

  // Keep the alt text and optional title of a standard Markdown image.
  if (!inLabel) {
    text = text.replace(/(!\[[^\]\r\n]*\]\()(?:<([^>\r\n]+)>|((?:[^\s()]|\([^()\r\n]*\))+))([ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^)\r\n]*\))|[ \t]*)(\))/g,
      (image: string, open: string, angled: string | undefined, bare: string | undefined, title: string, close: string) => {
        const path = resolveVaultImage(angled ?? bare ?? "", context.assetPaths, context.notePath);
        return path ? open + context.assetUrl(path) + title + close : image;
      });
  }
  text = text.replace(/(!?)\[\[([^\]|\r\n]+)(?:\|([^\]\r\n]*))?\]\]/g,
    (_match, embed: string, target: string, alias: string | undefined) => rewriteWikiLink(Boolean(embed), target, alias, context, inLabel));
  return inLabel ? escapeLabel(text) : text;
}

function lineBreaks(text: string): string {
  return text.match(/\r\n|[\r\n]/g)?.join("") ?? "";
}

export function prepareObsidianMarkdown(text: string, context: PrepareContext): PreparedNote {
  const scanned = scanActions(text);
  const actions: PreparedAction[] = [
    ...scanned.actions.map(action => ({ kind: "action" as const, ...action })),
    ...scanned.problems.map(problem => ({ kind: "invalid" as const, ...problem })),
  ];
  actions.sort((a, b) => a.range.start - b.range.start);

  const spans = scanObsidianSpans(text);
  const bomLength = Number(text.startsWith("\uFEFF"));
  let offset = bomLength;
  let spanIndex = 0;
  const chunks: string[] = [];
  const actionLinkOffsets: number[] = [];
  let markdownLength = 0;

  function append(chunk: string): void {
    chunks.push(chunk);
    markdownLength += chunk.length;
  }

  // Walk the source once, substituting syntax without sending generated Markdown through another rewrite.
  function appendThrough(end: number, inLabel = false): void {
    const plain: string[] = [];
    let plainStart = offset;
    function flushPlain(limit: number): void {
      if (!plain.length) return;
      const startsLine = plainStart === bomLength || /[\r\n]/.test(text.charAt(plainStart - 1));
      const endsLine = limit === text.length || /[\r\n]/.test(text.charAt(limit));
      append(rewriteText(plain.join(""), context, inLabel, startsLine, endsLine));
      plain.length = 0;
    }
    while (spans[spanIndex] && spans[spanIndex].start < end) {
      const span = spans[spanIndex++];
      if (span.end <= offset) continue;
      if (span.start > offset) plain.push(text.slice(offset, span.start));
      const original = text.slice(Math.max(offset, span.start), span.end);
      if (span.kind === "comment" || span.kind === "frontmatter") {
        plain.push(lineBreaks(original));
      } else {
        flushPlain(span.start);
        append(original);
        plainStart = span.end;
      }
      offset = span.end;
    }
    if (offset < end) plain.push(text.slice(offset, end));
    flushPlain(end);
    offset = end;
  }

  for (const [index, item] of actions.entries()) {
    appendThrough(item.range.start);
    actionLinkOffsets.push(markdownLength);
    append("[");
    if (item.kind === "action" && item.wrapped) {
      offset = item.wrapped.start;
      appendThrough(item.wrapped.end, true);
    } else {
      append(item.kind === "action" ? escapeLabel(item.action.label) : "invalid action");
    }
    append("](ttrpg-action:" + index + ")");
    offset = item.range.end;
  }
  appendThrough(text.length);
  return { markdown: chunks.join(""), actions, actionLinkOffsets };
}
