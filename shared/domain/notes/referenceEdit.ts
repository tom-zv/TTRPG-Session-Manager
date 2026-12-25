/**
 * Writing, changing, moving and removing words that refer to a record of the Compendium. Every result
 * is scanned again and only accepted when it holds exactly that reference and all else as before.
 */
import { BLANK_LINE, deleteAction, locate, settle, splice, STALE } from "./actionEdit.js";
import { formatLinkOpenMarker, formatReferenceCloseMarker, referenceProblem } from "./actionMarker.js";
import { scanActions, scanObsidianSpans, type FoundCompendiumReference, type SourceRange } from "./actionScanner.js";
import { brokenBy, wordsPlace } from "./fileLink.js";
import { isTableRow, type SplicedLink } from "./linkText.js";
import { scanReferences } from "./noteReferences.js";
import type { ActionPlacement, CompendiumReference, ParseResult } from "./types.js";

const refuse = (error: string): { ok: false; error: string } => ({ ok: false, error });

const NEEDS_WORDS = "A reference has to go on words of the text";

/** Why these words cannot stand between the markers, or null. */
function wordsProblem(words: string, inTable: boolean): string | null {
  if (!words.trim()) return "The words are empty";
  if (words.includes("%%")) return "The words cannot hold %%";
  if (words.includes("<!--")) return "The words cannot hold <!--";
  if (/[\\%]$/.test(words)) return `The words cannot end with ${words.slice(-1)}`;
  if (inTable && /(?:^|[^\\])\||[\r\n]/.test(words)) return "The words have to stay in one cell of the table";
  return null;
}

/** Accepts `result` when the pair at `start` holds these words and this reference, and all else in the note is as before. */
function checked(before: string, result: string, start: number, words: string, reference: CompendiumReference, added: number): ParseResult<SplicedLink> {
  const found = scanActions(result).actions.find(({ range }) => range.start === start);
  const isWritten = found?.form === "reference" && result.slice(found.wrapped.start, found.wrapped.end) === words
    && formatReferenceCloseMarker(found.reference, false) === formatReferenceCloseMarker(reference, false);
  if (!isWritten) return refuse("A reference written here would not be read as one");
  const broken = brokenBy(before, result, 0, added);
  return broken ? refuse(broken) : { ok: true, value: { source: result, range: found.range } };
}

/**
 * Lets the words in `range` refer to a record. With an empty range `words` go in there first. Refused
 * inside code, properties, comments, links and other pairs, and over several paragraphs.
 */
export function insertReference(text: string, range: SourceRange, words: string, reference: CompendiumReference): ParseResult<SplicedLink> {
  const problem = referenceProblem(reference);
  if (problem) return refuse(problem);
  if (range.start < Number(text.startsWith("\uFEFF")) || range.end < range.start || range.end > text.length) {
    return refuse("That position is outside the note");
  }
  // Markers inside a highlight would leave its `==` showing.
  const settled = settle(text, range.start < range.end ? { at: "phrase", ...range } : { at: "text", offset: range.start });
  const wanted = settled.at === "phrase" ? settled : settled.at === "text" ? { start: settled.offset, end: settled.offset } : range;
  const place = wordsPlace(text, wanted.start, wanted.end);
  if (!place.ok) return place;
  const { start, end, inTable } = place.value;

  const phrase = start < end ? text.slice(start, end) : words;
  const unfit = BLANK_LINE.test(phrase) ? "The words have to be in one paragraph" : wordsProblem(phrase, inTable);
  if (unfit) return refuse(unfit);
  /** The caret is within it, or the selection takes only a part of it. */
  const cuts = (at: SourceRange) => [start, end].some(offset => at.start < offset && offset < at.end);
  const { actions, problems } = scanActions(text);
  if ([...actions, ...problems].some(({ range: at }) => cuts(at) || at.start < end && start < at.end)) {
    return refuse("The place is inside another action or reference, or holds one");
  }
  for (const span of scanObsidianSpans(text)) {
    const isBefore = span.kind === "frontmatter" && start < span.end;
    if (!isBefore && !cuts(span) && !(span.kind !== "code" && span.start < end && start < span.end)) continue;
    return refuse(span.kind === "frontmatter" ? "The place is inside properties"
      : span.kind === "fence" || span.kind === "code" ? "The place is inside code" : "The place is inside a comment");
  }
  if (text.lastIndexOf("<!--", start - 1) > text.lastIndexOf("-->", start - 3) && start > 0) return refuse("The place is inside a comment");
  if (scanReferences(text).references.some(({ range: at }) => cuts(at))) return refuse("The place is inside another link");
  // The backslash would take the marker's first character.
  if (/(?:^|[^\\])(?:\\\\)*\\$/.test(text.slice(0, start))) return refuse("The place is behind a backslash");

  const result = splice(text, { start, end }, formatLinkOpenMarker() + phrase + formatReferenceCloseMarker(reference, inTable));
  return checked(text, result, start, phrase, reference, 1);
}

/** The same words refer to another record. */
export function replaceReference(text: string, found: FoundCompendiumReference, reference: CompendiumReference): ParseResult<string> {
  const current = locate(text, found);
  if (!current) return refuse(STALE);
  const problem = referenceProblem(reference);
  if (problem) return refuse(problem);
  const result = splice(text, current.close, formatReferenceCloseMarker(reference, isTableRow(text, current.range.start)));
  const written = checked(text, result, current.range.start, text.slice(current.wrapped.start, current.wrapped.end), reference, 0);
  return written.ok ? { ok: true, value: written.value.source } : written;
}

/** The words of a reference on one line, without the quote marks of the lines it runs over. */
export const referenceWords = (text: string, { wrapped }: FoundCompendiumReference) =>
  text.slice(wrapped.start, wrapped.end).trim().replace(/[ \t]*(?:\r\n|\r|\n)(?:[ \t]*>)*[ \t]*/g, " ");

/** Other words for the same record. The spaces around them stay. */
export function rewordReference(text: string, found: FoundCompendiumReference, given: string): ParseResult<string> {
  const current = locate(text, found);
  if (!current) return refuse(STALE);
  const words = given.trim();
  if (words === referenceWords(text, current)) return { ok: true, value: text };
  if (/[\r\n]/.test(words)) return refuse("The words cannot hold a line break");
  const unfit = wordsProblem(words, isTableRow(text, current.range.start));
  if (unfit) return refuse(unfit);
  const { start, end } = current.wrapped;
  const [, lead, trail] = /^(\s*)[\s\S]*?(\s*)$/.exec(text.slice(start, end))!;
  const result = splice(text, { start: start + lead!.length, end: end - trail!.length }, words);
  const written = checked(text, result, current.range.start, lead + words + trail, current.reference, 0);
  return written.ok ? { ok: true, value: result } : written;
}

/** Puts a reference on a phrase; it cannot go anywhere else. */
export function placeReference(text: string, wanted: ActionPlacement, reference: CompendiumReference): ParseResult<string> {
  if (wanted.at !== "phrase") return refuse(NEEDS_WORDS);
  const written = insertReference(text, { start: wanted.start, end: wanted.end }, "", reference);
  return written.ok ? { ok: true, value: written.value.source } : written;
}

/** Moves a reference to another phrase. The words it was on stay. */
export function moveReference(text: string, found: FoundCompendiumReference, wanted: ActionPlacement): ParseResult<string> {
  const current = locate(text, found);
  if (!current) return refuse(STALE);
  const placed = placeReference(text, wanted, current.reference);
  if (!placed.ok || wanted.at !== "phrase") return placed;
  const shift = wanted.start < current.range.start ? placed.value.length - text.length : 0;
  const shifted = ({ start, end }: SourceRange) => ({ start: start + shift, end: end + shift });
  const removed = deleteAction(placed.value, {
    ...current,
    range: shifted(current.range),
    open: shifted(current.open),
    wrapped: shifted(current.wrapped),
    close: shifted(current.close),
  });
  if (!removed.ok) return removed;
  const before = scanActions(text);
  const after = scanActions(removed.value);
  return after.actions.length === before.actions.length && after.problems.length === before.problems.length
    ? removed
    : refuse(NEEDS_WORDS);
}
