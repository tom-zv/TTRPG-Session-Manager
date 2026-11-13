export interface ParsedCallout {
  type: string;
  title: string;
  rest: string;
}

const CALLOUT_LINE = /^\[!([A-Za-z][\w-]*)\][+-]?[ \t]*(.*)$/;

/**
 * Reads an Obsidian callout header from the text of a quote's first paragraph:
 * `[!type]`, an optional `+`/`-` fold marker and an optional title (default: the type, capitalised).
 * Returns null for anything that is not a callout. `rest` is the text after the first line.
 */
export function parseCallout(text: string): ParsedCallout | null {
  const lineEnd = text.search(/\r?\n/);
  const firstLine = lineEnd === -1 ? text : text.slice(0, lineEnd);
  const match = CALLOUT_LINE.exec(firstLine);
  if (!match) return null;
  const type = match[1].toLowerCase();
  const title = match[2].trim() || type.charAt(0).toUpperCase() + type.slice(1);
  const rest = lineEnd === -1 ? "" : text.slice(lineEnd).replace(/^\r?\n/, "");
  return { type, title, rest };
}
