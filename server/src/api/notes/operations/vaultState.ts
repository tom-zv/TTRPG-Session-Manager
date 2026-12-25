/** What a vault holds, as the plan and the check of a move see it. No file access here. */
import { isUtf8 } from "node:buffer";
import { isImageTarget, nameOf, type FoundReference, type VaultPaths } from "shared/domain/notes/noteReferences.js";
import { MAX_NOTE_BYTES } from "shared/domain/notes/vaultPath.js";
import { linksOf, type FileLinks } from "./links.js";

const MAX_CANVAS_BYTES = 8 * MAX_NOTE_BYTES;

/** Why a note must not be rewritten by Obsidian, or null. */
export type TextTrouble = "bom" | "encoding" | "size" | "link";

export interface VaultText {
  text: string;
  trouble: TextTrouble | null;
}

export interface VaultState {
  /** Every visible file, by vault path. */
  files: ReadonlySet<string>;
  folders: ReadonlySet<string>;
  /** Links in the file system, which are listed but never followed into another folder. */
  symlinks: readonly string[];
  /** The notes, those behind a symlink included. */
  notes: ReadonlyMap<string, VaultText>;
  canvases: ReadonlyMap<string, VaultText>;
}

export const isNote = (path: string): boolean => path.endsWith(".md");
export const isCanvas = (path: string): boolean => /\.canvas$/i.test(path);

export function textOf(rel: string, bytes: Buffer): VaultText {
  const trouble = bytes.length > (isCanvas(rel) ? MAX_CANVAS_BYTES : MAX_NOTE_BYTES) ? "size"
    : !isUtf8(bytes) ? "encoding"
      : bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? "bom" : null;
  return { text: bytes.toString("utf8"), trouble };
}

export function pathsOf(files: Iterable<string>, symlinks: readonly string[]): VaultPaths {
  const notePaths: string[] = [];
  const assetPaths: string[] = [];
  const otherPaths: string[] = [];
  for (const path of [...files, ...symlinks]) {
    (isNote(path) ? notePaths : isImageTarget(path) ? assetPaths : otherPaths).push(path);
  }
  return { notePaths, assetPaths, otherPaths };
}

/** A place in a canvas that names a file by its vault path. */
export interface CanvasFile {
  path: string;
  /** Which entry of which node, to put another path there. */
  node: number;
  key: "file" | "background";
}

export interface CanvasContent {
  value: Record<string, unknown>;
  files: CanvasFile[];
  /** Cards with their own text, which can hold links. */
  texts: { node: number; text: string; links: FileLinks }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Null when the text is not a canvas; Obsidian then leaves it alone. */
export function readCanvas(text: string): CanvasContent | null {
  let value: unknown;
  try {
    value = JSON.parse(text.trim() === "" ? "{}" : text);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const files: CanvasFile[] = [];
  const texts: CanvasContent["texts"] = [];
  const nodes: unknown[] = Array.isArray(value.nodes) ? value.nodes : [];
  for (const [node, content] of nodes.entries()) {
    if (!isRecord(content)) continue;
    for (const key of ["file", "background"] as const) {
      const path = content[key];
      if (typeof path === "string" && path !== "") files.push({ path, node, key });
    }
    if (content.type === "text" && typeof content.text === "string") {
      texts.push({ node, text: content.text, links: linksOf(content.text) });
    }
  }
  return { value, files, texts };
}

/**
 * The vault with canvases that start with a byte order mark made readable. Obsidian's rules leave such a
 * canvas alone; the app keeps the mark and can change what follows it.
 */
export function withReadableCanvases<S extends VaultState>(state: S): S {
  if (![...state.canvases.values()].some(({ trouble }) => trouble === "bom")) return state;
  const canvases = new Map([...state.canvases].map(([path, content]) =>
    [path, content.trouble === "bom" ? { text: content.text.slice(1), trouble: null } : content] as const));
  return { ...state, canvases };
}

/** One text that can hold links: a note, or a card of a canvas. */
export interface LinkedText {
  path: string;
  text: string;
  links: FileLinks;
  /** The card of a canvas; null for a note. */
  node: number | null;
}

const scanned = new WeakMap<VaultText, LinkedText[]>();

/** The texts of a note or canvas, scanned once for as long as its content is kept. */
export function textsOf(path: string, content: VaultText): LinkedText[] {
  const known = scanned.get(content);
  if (known?.[0]?.path === path) return known;
  const texts: LinkedText[] = isCanvas(path)
    ? (readCanvas(content.text)?.texts ?? []).map(card => ({ path, ...card }))
    : [{ path, text: content.text, links: linksOf(content.text), node: null }];
  scanned.set(content, texts);
  return texts;
}

/** Finds files the way Obsidian also does and the app does not: by the end of their path. */
export function endingIn(files: Iterable<string>): (link: FoundReference, target: string) => string[] {
  const byName = new Map<string, string[]>();
  for (const path of files) {
    const name = nameOf(path).toLowerCase();
    const same = byName.get(name);
    if (same) same.push(path);
    else byName.set(name, [path]);
  }
  return (_link, target) => {
    const wanted = target.trim().toLowerCase().replace(/^(?:\.{0,2}\/)+/, "");
    if (!wanted) return [];
    return [wanted, `${wanted}.md`].flatMap(end =>
      (byName.get(nameOf(end)) ?? []).filter(path => {
        const lower = path.toLowerCase();
        return lower === end || lower.endsWith(`/${end}`);
      }));
  };
}
