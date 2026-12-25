/** Changing strings of a canvas in its own text, so that everything around them keeps its bytes. */
import type { SourceRange } from "shared/domain/notes/actionScanner.js";
import type { CanvasFile } from "./vaultState.js";

type NodeKey = CanvasFile["key"] | "text";

/** Text put in place of a part of a string; the range counts in the string's value, not in the source. */
export interface StringPatch {
  node: number;
  key: NodeKey;
  range: SourceRange;
  text: string;
}

const nameOfString = (node: number, key: string) => `${node}.${key}`;

/**
 * Where the strings of every node stand in `source`, without their quotes. `source` is valid JSON. Of a key
 * that is there twice the last one counts, as for `JSON.parse`.
 */
function nodeStrings(source: string): Map<string, SourceRange> {
  const found = new Map<string, SourceRange>();
  const open: { isArray: boolean; index: number; key: string | null }[] = [];
  for (let at = 0; at < source.length; at++) {
    const inner = open.at(-1);
    switch (source[at]) {
      case "{": case "[":
        open.push({ isArray: source[at] === "[", index: 0, key: null });
        break;
      case "}": case "]":
        open.pop();
        break;
      case ",":
        if (inner) {
          inner.index++;
          inner.key = null;
        }
        break;
      case '"': {
        const start = at + 1;
        at = start;
        while (source[at] !== '"') at += source[at] === "\\" ? 2 : 1;
        if (!inner) break;
        if (!inner.isArray && inner.key === null) {
          inner.key = JSON.parse(source.slice(start - 1, at + 1)) as string;
          if (open.length === 1 && inner.key === "nodes") found.clear();
        } else if (open.length === 3 && open[0]!.key === "nodes" && open[1]!.isArray && !inner.isArray) {
          found.set(nameOfString(open[1]!.index, inner.key!), { start, end: at });
        }
      }
    }
  }
  return found;
}

/** The place in `raw`, the source of a string, of each character of its value, and of its end. */
function sourceOffsets(raw: string): number[] {
  const offsets: number[] = [];
  for (let at = 0; at < raw.length;) {
    offsets.push(at);
    at += raw[at] !== "\\" ? 1 : raw[at + 1] === "u" ? 6 : 2;
  }
  return [...offsets, raw.length];
}

/** `text` as part of a JSON string, with letters outside ASCII escaped where `raw` does that. */
function escaped(text: string, raw: string): string {
  const json = JSON.stringify(text).slice(1, -1);
  if (!/\\u(?!00[0-7])/i.test(raw)) return json;
  return json.replace(/[^\0-\x7f]/g, letter => "\\u" + letter.charCodeAt(0).toString(16).padStart(4, "0"));
}

export function patchCanvas(source: string, patches: readonly StringPatch[]): string {
  const strings = nodeStrings(source);
  const edits = patches.map(({ node, key, range, text }) => {
    const place = strings.get(nameOfString(node, key))!;
    const raw = source.slice(place.start, place.end);
    const offsets = sourceOffsets(raw);
    return { start: place.start + offsets[range.start]!, end: place.start + offsets[range.end]!, text: escaped(text, raw) };
  });
  return splice(source, edits);
}

/** Replaces ranges that do not overlap. */
export function splice(source: string, edits: readonly (SourceRange & { text: string })[]): string {
  let result = "";
  let end = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    result += source.slice(end, edit.start) + edit.text;
    end = edit.end;
  }
  return result + source.slice(end);
}
