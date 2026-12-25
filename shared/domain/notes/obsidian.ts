import { isFoundAction, scanActions, scanObsidianSpans } from "./actionScanner.js";
import type { FoundAction, FoundCompendiumReference } from "./actionScanner.js";
import { readEmbedText } from "./fileLink.js";
import { readPdfPage } from "./linkTarget.js";
import { nameOf, parseWikiTarget, resolveVaultImage, resolveWikiTarget, WIKILINK, type LinkResolution } from "./noteReferences.js";

export interface PrepareContext {
  /** Vault-relative path of the note being shown, used to resolve relative links. */
  notePath: string;
  notePaths: string[];
  assetPaths: string[];
  /** Given with `pdfUrl`; without them a link to a PDF is text. */
  pdfPaths?: readonly string[];
  /** For a link to a PDF: the files it can mean, none when it is missing, and the page it names. */
  pdfUrl?: (candidates: string[], page: number | null) => string;
  assetUrl: (path: string) => string;
  /** `fragment` is what the link names after `#`: a heading chain or a `^block` ID. */
  noteUrl: (path: string, fragment?: string) => string;
  /** For a link that could mean any of several notes: the reader asks which. */
  chooseUrl: (candidates: string[], fragment?: string) => string;
  /**
   * For a link or embed whose note does not exist: the reader offers to create it. Left out while a
   * note that is not found may still exist, or for a reader that may not create; it is then text.
   */
  createUrl?: (target: string, embed: boolean) => string;
  /**
   * For an embed of one existing note, which the reader shows in place. Left out, it is a linked stub.
   */
  embedUrl?: (path: string, fragment?: string) => string;
}

export type PreparedAction =
  | ({ kind: "action" } & FoundAction)
  | ({ kind: "reference" } & FoundCompendiumReference)
  | { kind: "invalid"; reason: string; range: { start: number; end: number } };

export interface PreparedNote {
  markdown: string;
  actions: PreparedAction[];
  /** Start of each generated Markdown link in the prepared text, indexed by action. */
  actionLinkOffsets: number[];
  /** For each character of `markdown`, its offset in the note, or -1 for generated text. */
  sourceOffsets: number[];
  /** Where a picture of the vault starts in `markdown`, with where its link starts in the note. */
  pictures: ReadonlyMap<number, number>;
}

/** Text with each character's offset in the note, or -1 for generated text; see `pictureFrom`. */
interface Tracked { text: string; offsets: number[] }

const GENERATED = -1;
/** The `!` of a rewritten picture is generated, and still tells where the picture came from. */
const pictureFrom = (offset: number) => -2 - offset;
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
    if (kept < 0) {
      const piece = generated(replacement);
      const from = tracked.offsets[match.index]!;
      if (from >= 0 && replacement.startsWith("![")) piece.offsets[0] = pictureFrom(from);
      pieces.push(piece);
    }
    else keep(match.index + kept, match.index + kept + replacement.length);
    end = match.index + match[0].length;
  }
  if (!pieces.length) return tracked;
  keep(end, tracked.text.length);
  return joinTracked(pieces);
}

function escapeLabel(label: string): string {
  return label.replace(/[\\[\]]/g, "\\$&");
}

function escapePlainText(text: string): string {
  return text.replace(/[\\[\]*_~<>#]/g, "\\$&");
}

/** The files a link can mean: one, several to choose from, or none. */
export const resolvedPaths = (resolution: LinkResolution): string[] =>
  resolution.status === "resolved" ? [resolution.path] : resolution.status === "ambiguous" ? resolution.candidates : [];

function rewriteWikiLink(embed: boolean, contents: string, alias: string | undefined, context: PrepareContext, inLabel: boolean): string {
  const link = parseWikiTarget(contents, alias !== undefined);
  const { target, fragment, rawFragment } = link;
  // A block ID is not a name to show.
  const heading = rawFragment && !rawFragment.startsWith("^") ? rawFragment : undefined;
  // A same-note link (`[[#Heading]]`) has an empty target; never let a wikilink vanish.
  const label = alias?.trim() || target || heading?.trim() || contents.trim() || "[[" + contents + "]]";
  const { kind, resolution } = resolveWikiTarget(embed, link, context, context.notePath);
  if (embed && kind === "image") {
    const name = nameOf(target);
    if (inLabel) return name;
    const { description, size } = readEmbedText(alias);
    // Escaped, the pipe before the width does not end a table's cell.
    const shown = escapeLabel(description.trim() || name) + (size === null ? "" : "\\|" + size);
    // An image cannot ask which one is meant, so it shows the first.
    const path = resolution?.status === "resolved" ? resolution.path
      : resolution?.status === "ambiguous" ? resolution.candidates[0] : undefined;
    return path ? "![" + shown + "](" + context.assetUrl(path) + ")" : escapePlainText(name);
  }

  if (inLabel) return label;
  if (kind === "pdf" && resolution && context.pdfUrl) {
    const page = readPdfPage(fragment);
    // An embedded PDF is a link too: the reader never shows the document inside a note.
    const shown = alias?.trim() || (page === null ? target : `${target}, page ${page}`);
    return "[" + escapeLabel(shown) + "](" + context.pdfUrl(resolvedPaths(resolution), page) + ")";
  }
  if (kind !== "note" || !resolution) return escapePlainText(label);
  if (embed && resolution.status === "resolved" && context.embedUrl) {
    return "[" + escapeLabel(label) + "](" + context.embedUrl(resolution.path, fragment) + ")";
  }
  let url: string;
  if (resolution.status === "resolved") url = context.noteUrl(resolution.path, fragment);
  else if (resolution.status === "ambiguous") url = context.chooseUrl(resolution.candidates, fragment);
  else if (target && context.createUrl) url = context.createUrl(target, embed);
  else return escapePlainText(label);
  const markdownLink = "[" + escapeLabel(label) + "](" + url + ")";
  return embed ? "> Embedded note: " + markdownLink : markdownLink;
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
        const path = resolveVaultImage(angled ?? bare ?? "", context.assetPaths, context.notePath, true);
        return path ? `${open}${context.assetUrl(path)}${title}${close}` : image ?? "";
      });
  }
  result = replaceTracked(result, WIKILINK,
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
    ...scanned.actions.filter(action => action.form !== "shelf").map((found): PreparedAction =>
      isFoundAction(found) ? { kind: "action", ...found } : { kind: "reference", ...found }),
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
    if (item.kind !== "invalid" && item.wrapped) {
      offset = item.wrapped.start;
      appendThrough(item.wrapped.end, true);
    } else {
      append(generated(item.kind === "action" ? escapeLabel(item.action.label) : "invalid action"));
    }
    append(generated((item.kind === "reference" ? "](ttrpg-reference:" : "](ttrpg-action:") + index + ")"));
    offset = item.range.end;
  }
  appendThrough(text.length);
  const { text: markdown, offsets } = joinTracked(chunks);
  const pictures = new Map<number, number>();
  const sourceOffsets = offsets.map((from, at) => {
    if (from >= GENERATED) return from;
    pictures.set(at, pictureFrom(from));
    return GENERATED;
  });
  return { markdown, actions, actionLinkOffsets, sourceOffsets, pictures };
}
