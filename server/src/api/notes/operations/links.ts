/**
 * Every link of a file that Obsidian may rewrite when a file moves. That is more than the reference
 * inventory has: links in `%% %%` comments and in the properties are repaired too. What Obsidian does
 * with each form was seen with 1.16.2 and is checked again by tests/support/obsidianRehearsal.ts.
 */
import { scanObsidianSpans, type SourceRange } from "shared/domain/notes/actionScanner.js";
import { scanReferences, type FoundReference } from "shared/domain/notes/noteReferences.js";

export interface VaultLink extends FoundReference {
  where: "text" | "comment" | "properties";
  /** Rewriting this link destroys text around it. */
  fragile: boolean;
}

export type UnrepairedLink = FoundReference & Pick<VaultLink, "where">;

export interface FileLinks {
  /** In source order. */
  links: VaultLink[];
  /** Links that are left as they are: HTML, reference definitions, and links that are part of a property's text. */
  unrepaired: UnrepairedLink[];
  /** Whether the properties keep every byte when Obsidian writes them again, as it does to repair a link in them. */
  propertiesKeepLayout: boolean;
}

const shift = ({ start, end }: SourceRange, by: number): SourceRange => ({ start: start + by, end: end + by });

/** The links of `source.slice(start, end)`, read as text on its own, at their places in `source`. */
function scanPart(source: string, start: number, end: number): FoundReference[] {
  const line = source.slice(0, start).split(/\r\n|\r|\n/).length - 1;
  // The space keeps a `---` at the start of the part from being read as properties.
  return scanReferences(" " + source.slice(start, end)).references.map(found => ({
    ...found,
    line: found.line + line,
    range: shift(found.range, start - 1),
    destination: shift(found.destination, start - 1),
  }));
}

/**
 * Obsidian loses the end of a link whose label holds an image, and the label of one that wraps onto
 * the next line.
 */
function isFragile(source: string, { syntax, range, destination }: FoundReference): boolean {
  if (syntax !== "markdown" && syntax !== "markdown-image") return false;
  const opening = source.slice(range.start, destination.start);
  const label = opening.slice(0, opening.lastIndexOf("]("));
  return label.includes("](") || /[\r\n]/.test(label);
}

/** One line of the properties: indent and dash or key, then the value with its quotes. */
const PROPERTY = /^([ \t]*(?:- +)*(?:[^\s:"'[\]{}#-][^:"'[\]{}#]*:[ \t]+)?)(.*?)[ \t]*$/;

function scanProperties(source: string, end: number): { links: FoundReference[]; partial: FoundReference[] } {
  const links: FoundReference[] = [];
  const partial: FoundReference[] = [];
  for (const match of source.slice(0, end).matchAll(/[^\r\n]+/g)) {
    const [, lead = "", written = ""] = PROPERTY.exec(match[0]) ?? [];
    // Obsidian repairs the value and drops the comment after it, which `keepsScalar` refuses.
    const value = written.replace(/^("[^"]*"|'[^']*')[ \t]+#.*$/, "$1");
    const quoted = /^(["']).*\1$/.test(value) ? 1 : 0;
    const start = match.index + lead.length + quoted;
    const stop = match.index + lead.length + value.length - quoted;
    for (const found of scanPart(source, match.index, match.index + match[0].length)) {
      // Without quotes YAML reads `[[…]]` as a list.
      const isWhole = quoted === 1 && found.range.start === start && found.range.end === stop;
      const isLink = isWhole && (found.syntax === "wikilink" || found.syntax === "markdown");
      (isLink ? links : partial).push(found);
    }
  }
  return { links, partial };
}

/** A value Obsidian writes back as it stands; anything doubtful is refused. */
function keepsScalar(value: string): boolean {
  if (value === "" || value === "[]" || value === "{}" || value === "true" || value === "false") return true;
  if (value.startsWith('"')) {
    const inner = value.slice(1, -1);
    if (!value.endsWith('"') || value.length < 2 || /["\\]/.test(inner)) return false;
    // Quotes stay only where the text needs them.
    return inner === "" || /^[\s[\]{}*&!%@`#>|?:-]/.test(inner) || /: |:$| #|\s$/.test(inner)
      || /^(?:true|false|null|\d+)$/.test(inner);
  }
  if (/^[\s'[\]{}*&!%@`#>|?:.,~+-]/.test(value) && !/^-\d/.test(value)) return false;
  if (/: |:$| #|\s$/.test(value) || /^(?:null|true|false)$/i.test(value)) return false;
  return Number.isNaN(Number(value)) || String(Number(value)) === value && value !== "-0";
}

/** Whether properties are flat, with a list indented by two, as Obsidian itself writes them. */
function propertiesKeepLayout(text: string): boolean {
  if (text.includes("\r")) return false;
  const keys = new Set<string>();
  let inList = false;
  for (const line of text.replace(/\n$/, "").split("\n").slice(1, -1)) {
    const item = /^ {2}- (.*)$/.exec(line);
    if (item) {
      if (!inList || item[1] === "" || !keepsScalar(item[1]!)) return false;
      continue;
    }
    // A key that is a number is moved to the front.
    const [, key, value] = /^([\p{L}_][^:#"'[\]{}]*):(?: (.+))?$/u.exec(line) ?? [];
    if (key === undefined || /\s$/.test(key) || keys.has(key) || !keepsScalar(value ?? "")) return false;
    keys.add(key);
    inList = value === undefined;
  }
  return true;
}

const HTML_ADDRESS = /\s(?:href|src)[ \t]*=[ \t]*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/gi;

export function linksOf(source: string): FileLinks {
  const { references, unsupported } = scanReferences(source);
  const links = references.map(found => ({ ...found, where: "text" as VaultLink["where"], fragile: isFragile(source, found) }));
  const unrepaired: UnrepairedLink[] = [];
  let keepLayout = true;
  for (const span of scanObsidianSpans(source)) {
    if (span.kind === "comment" || span.kind === "unclosedComment") {
      const end = span.kind === "comment" ? span.end - 2 : span.end;
      for (const found of scanPart(source, span.start + 2, end)) {
        links.push({ ...found, where: "comment", fragile: isFragile(source, found) });
      }
    } else if (span.kind === "frontmatter") {
      const properties = scanProperties(source, span.end);
      links.push(...properties.links.map(found => ({ ...found, where: "properties" as const, fragile: false })));
      unrepaired.push(...properties.partial.map(found => ({ ...found, where: "properties" as const })));
      keepLayout = propertiesKeepLayout(source.slice(span.start, span.end));
    }
  }
  for (const { syntax, line, range } of unsupported) {
    if (syntax === "frontmatter") continue;
    const text = source.slice(range.start, range.end);
    const addresses = syntax === "html"
      ? Array.from(text.matchAll(HTML_ADDRESS), match => match[1] ?? match[2] ?? match[3] ?? "")
      : [/\]:[ \t]*<?([^\s<>]+)/.exec(text)?.[1] ?? ""];
    for (const address of addresses) {
      if (!address || /^(?:[#/]|[a-z][a-z\d+.-]*:)/i.test(address)) continue;
      unrepaired.push({ syntax: "markdown", where: "text", line, range, destination: range, target: address.replace(/#.*$/s, "") });
    }
  }
  links.sort((a, b) => a.destination.start - b.destination.start);
  return { links, unrepaired, propertiesKeepLayout: keepLayout };
}

/** `source` with every link's destination taken out: what no repair may change. */
export function textAroundLinks(source: string, links: readonly VaultLink[]): string {
  let around = "";
  let end = 0;
  for (const { destination } of links) {
    // An image in a link's label lies inside no other destination, so these never overlap.
    around += source.slice(end, destination.start) + "\0";
    end = destination.end;
  }
  return around + source.slice(end);
}
