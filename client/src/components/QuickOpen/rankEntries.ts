import { matchScore } from "../Picker/soundTree.js";

/** The kinds in the order equal matches are listed. */
export const QUICK_KINDS = ["encounter", "pc", "npc", "creature", "spell", "item", "note"] as const;
export type QuickKind = (typeof QUICK_KINDS)[number];

/** One thing the box can open. */
export interface QuickEntry {
  /** `spell:12`, `entity:3` (creatures, NPCs and characters), `note:Campaign/Session 3.md`, … */
  key: string;
  kind: QuickKind;
  name: string;
  /** The second line: what it is. */
  detail: string;
  /** The book of a Compendium record. */
  source?: string;
  /** Tells apart rows that read the same; a note's path already does. */
  id?: number;
  aliases?: readonly string[];
  /** The server answered the typed text with this entry, whose other names are not sent here. */
  aliasMatch?: boolean;
  hidden?: boolean;
  /** Where it opens. */
  to: { pathname: string; search: string };
}

/** The parts of an entry's second line. */
export const line = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" · ");

/** Weaker than every name match. */
const ALIAS_SCORE = 4;

/**
 * Every entry the text matches, best first: exact name, start of the name, start of a word, every
 * typed word in the name, then another name. Equal matches go by kind, name, detail and id.
 */
export function rankEntries(entries: readonly QuickEntry[], query: string): QuickEntry[] {
  const term = query.trim().toLowerCase();
  if (!term) return [];
  const tokens = term.split(/\s+/);
  const scoreName = (name: string) => matchScore({ id: 0, name }, term, tokens);

  return entries
    .flatMap(entry => {
      const score = scoreName(entry.name)
        ?? (entry.aliasMatch || entry.aliases?.some(alias => scoreName(alias) !== null) ? ALIAS_SCORE : null);
      return score === null ? [] : [{ entry, score }];
    })
    .sort((a, b) =>
      a.score - b.score
      || QUICK_KINDS.indexOf(a.entry.kind) - QUICK_KINDS.indexOf(b.entry.kind)
      || a.entry.name.localeCompare(b.entry.name)
      || a.entry.detail.localeCompare(b.entry.detail)
      || (a.entry.id ?? 0) - (b.entry.id ?? 0)
      || a.entry.key.localeCompare(b.entry.key))
    .map(({ entry }) => entry);
}

/** The keys of the entries whose two lines another entry repeats, which then show their ID. */
export function repeatedRows(entries: readonly QuickEntry[]): ReadonlySet<string> {
  const rows = Map.groupBy(entries, entry => JSON.stringify([entry.name, entry.detail]));
  return new Set([...rows.values()].filter(same => same.length > 1).flatMap(same => same.map(entry => entry.key)));
}
