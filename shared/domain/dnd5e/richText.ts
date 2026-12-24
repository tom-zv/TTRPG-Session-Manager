import { RULE_KINDS, type RuleKind } from "../../DTO/dnd5eLibrary/types.js";
import { PC_CATALOG_KINDS, type PcCatalogKind } from "../../DTO/pcCatalog/types.js";

// Text format for spell, item, option and monster descriptions.
//
// Inline: plain text plus references:
//   {@spell Name}, {@spell Name|SRC} or {@spell Name|SRC|display text}
//   {@item ...}, {@creature ...} and {@condition code} in the same form; the 5etools import writes the
//   creatures and conditions it links with their book
//   {@option Name|SRC|kind|display text}, where the kind is a PcCatalogKind (or left out)
//   {@rule Name|SRC|kind|display text}, where the kind is a RuleKind; the 5etools import writes it
// Other {@tag}s, and an {@option} or {@rule} with an unknown kind, read as their display text.
// Blocks (spell descriptions): blocks are separated by a blank line.
//   **Lead-in.** Rest of the paragraph.
//   - list item            (every line of the block starts with "- ")
//   | header | header |    (every line starts with "|"; the first row is the header,
//   | cell   | cell   |     an optional caption line may come before it)

/** A reference to a catalog record by name, optionally qualified by its source; display replaces the name. */
interface Reference {
  name: string;
  source?: string;
  display?: string;
}

export type InlineToken =
  | { type: "text"; text: string }
  | ({ type: "spell" } & Reference)
  | ({ type: "item" } & Reference)
  | ({ type: "creature" } & Reference)
  /** The name is a code of the `condition` vocabulary. */
  | ({ type: "condition" } & Reference)
  | ({ type: "option"; kind?: PcCatalogKind } & Reference)
  /** A printed rule (dnd5e.rules_glossary). Conditions have their own tag. */
  | ({ type: "rule"; kind: RuleKind } & Reference);

export type ReferenceToken = Exclude<InlineToken, { type: "text" }>;

export interface RichTextLine {
  lead?: string;              // bold lead-in without the "**" markers, e.g. "Cantrip Upgrade."
  text: string;               // inline text
}

export type RichTextBlock =
  | ({ type: "paragraph" } & RichTextLine)
  | { type: "list"; items: RichTextLine[] }
  | { type: "table"; caption?: string; header: string[]; rows: string[][] };

// Tags the renderer turns into components. Others render as their display text.
const KEPT_TAGS = new Set<ReferenceToken["type"]>(["spell", "item", "creature", "condition", "option", "rule"]);
const isKeptTag = (tag: string): tag is ReferenceToken["type"] => KEPT_TAGS.has(tag as ReferenceToken["type"]);
const TAG_PATTERN = /\{@(\w+)(?: ([^{}]*))?\}/g;

export function parseInlineTags(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let last = 0;
  const pushText = (value: string) => {
    if (!value) return;
    const previous = tokens.at(-1);
    if (previous?.type === "text") previous.text += value;
    else tokens.push({ type: "text", text: value });
  };

  for (const match of text.matchAll(TAG_PATTERN)) {
    pushText(text.slice(last, match.index));
    last = match.index + match[0].length;

    const tag = match[1].toLowerCase();
    const [first = "", second = "", third = "", fourth = ""] = (match[2] ?? "").split("|").map(part => part.trim());
    const kind = PC_CATALOG_KINDS.find(known => known === third);
    const ruleKind = RULE_KINDS.find(known => known === third);
    const display = tag === "option" || tag === "rule" ? fourth : third;
    const reference = {
      name: first,
      ...(second ? { source: second } : {}),
      ...(display && display !== first ? { display } : {}),
    };
    if (tag === "option" && first && (kind || !third)) {
      tokens.push({ type: "option", ...reference, ...(kind ? { kind } : {}) });
    } else if (tag === "rule" && first && ruleKind) {
      tokens.push({ type: "rule", ...reference, kind: ruleKind });
    } else if (isKeptTag(tag) && tag !== "option" && tag !== "rule" && first) {
      tokens.push({ type: tag, ...reference });
    } else {
      pushText(tag === "rule" ? fourth || first : third || first);
    }
  }
  pushText(text.slice(last));
  return tokens;
}

/** The tag that parses back to `token`. */
export function formatReferenceTag(token: ReferenceToken): string {
  const parts = [token.name, token.source, ...(token.type === "option" || token.type === "rule" ? [token.kind] : []), token.display];
  while (!parts.at(-1)) parts.pop();
  return `{@${token.type} ${parts.map(part => part ?? "").join("|")}}`;
}

/** Whether a tag can hold the text; `{`, `}` and `|` are the format's own. */
export const fitsReferenceTag = (text: string): boolean => !/[{}|]/.test(text);

export const inlineTokenText = (token: InlineToken): string =>
  token.type === "text" ? token.text : token.display ?? token.name;

// Plain text for search or any display that cannot render links.
export const stripInlineTags = (text: string): string => parseInlineTags(text).map(inlineTokenText).join("");

const IMPORTED_MENTION = /\{@(?:rule|condition|creature|option) [^{}]*\}/gi;

/** Whether a mention is one the import wrote: a rule, or a condition that names its book. */
const isImportedRule = (token: InlineToken): boolean =>
  token.type === "rule" || (token.type === "condition" && token.source !== undefined);

interface AsWords {
  /** Whether creature and option mentions are read as words too. A hand-written one looks like an imported one. */
  records?: boolean;
  /** Learns of each mention written out, by its place in the given text. */
  onWords?: (at: number, tagLength: number, wordsLength: number) => void;
}

/**
 * The text with the rule, condition, creature and option mentions an import wrote as the words they show; every
 * other tag stays. For readers of a sentence, which would otherwise stop at the mention, and for places
 * that do not link them.
 */
export function importedAsWords(text: string, { records = true, onWords }: AsWords = {}): string {
  return text.replace(IMPORTED_MENTION, (tag, at: number) => {
    const [token] = parseInlineTags(tag);
    if (!token || !(isImportedRule(token) || (records && (token.type === "creature" || token.type === "option")))) return tag;
    const words = inlineTokenText(token);
    onWords?.(at, tag.length, words.length);
    return words;
  });
}

export function parseRichTextBlocks(text: string): RichTextBlock[] {
  return text
    .split(/\r?\n\s*\r?\n/)
    .map(block => block.split(/\r?\n/).map(line => line.trim()).filter(Boolean))
    .filter(lines => lines.length > 0)
    .map(parseBlock);
}

function parseBlock(lines: string[]): RichTextBlock {
  if (lines.every(line => line.startsWith("- "))) {
    return { type: "list", items: lines.map(line => parseLine(line.slice(2))) };
  }

  const tableStart = lines[0].startsWith("|") ? 0 : 1;
  const tableLines = lines.slice(tableStart);
  if (tableLines.length > 0 && tableLines.every(line => line.startsWith("|"))) {
    const [header, ...rows] = tableLines.map(splitTableRow);
    return {
      type: "table",
      ...(tableStart === 1 ? { caption: lines[0] } : {}),
      header,
      rows,
    };
  }

  return { type: "paragraph", ...parseLine(lines.join(" ")) };
}

function parseLine(line: string): RichTextLine {
  const match = line.match(/^\*\*(.+?)\*\*\s*(.*)$/);
  return match ? { lead: match[1], text: match[2] } : { text: line };
}

// "| a | {@spell X|XPHB} |" -> ["a", "{@spell X|XPHB}"]; pipes inside {@...} belong to the tag.
export function splitTableRow(line: string): string[] {
  const body = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const tags = [...body.matchAll(TAG_PATTERN)];
  const cells: string[] = [];
  let tagIndex = 0;
  let current = "";

  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    while (tags[tagIndex] && tags[tagIndex].index + tags[tagIndex][0].length <= i) tagIndex += 1;
    const tag = tags[tagIndex];
    const insideTag = tag && i > tag.index && i < tag.index + tag[0].length;
    if (char === "|" && !insideTag) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

export const formatTableRow = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;
