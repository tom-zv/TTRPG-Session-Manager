import { itemAliasKey } from "shared/domain/dnd5e/item.js";
import { formatReferenceTag, parseInlineTags, type ReferenceToken } from "shared/domain/dnd5e/richText.js";
import { asArray, asString, isRecord } from "./primitives.js";
import type { SourceFilter } from "./source-filter.js";

// A reference to a record the import leaves out moves to the record upstream says replaces it. Only a
// `reprintedAs` chain counts: a namesake in another book is no proof. The printed words stay as the
// reference's display text.

export interface Replacement {
  name: string;
  source: string;
}

/** The record that replaces name|source, or undefined when that one is kept or nothing replaces it. */
export type ReplacementLookup = (name: string, source: string) => Replacement | undefined;

const sourceOf = (record: Record<string, unknown>): string =>
  asString(record.source) ?? (isRecord(record.inherits) ? asString(record.inherits.source) : undefined) ?? "";

const recordKey = (name: string, source: string) => `${itemAliasKey(name)}|${source.trim().toLowerCase()}`;

/**
 * One kind's records as upstream writes them (spells, or items with groups, base items and magic
 * variants), and the run's source filter.
 */
export function buildReplacementLookup(kind: keyof Replacements, records: readonly unknown[], filter: SourceFilter): ReplacementLookup {
  const byKey = new Map<string, Record<string, unknown>>();
  for (const record of records) {
    if (!isRecord(record)) continue;
    const name = asString(record.name);
    if (name) byKey.set(recordKey(name, sourceOf(record)), { ...record, source: sourceOf(record) });
  }
  return (name, source) => {
    const start = byKey.get(recordKey(name, source));
    if (!start || !filter.reject(start)) return undefined;
    const ends = new Map<string, Replacement>();
    const seen = new Set<Record<string, unknown>>();
    const follow = (record: Record<string, unknown>) => {
      if (seen.has(record)) return;
      seen.add(record);
      for (const reprint of asArray(record.reprintedAs)) {
        // A tag says which kind the reprint is; without one it is the record's own.
        const uid = typeof reprint === "string" ? reprint
          : isRecord(reprint) && (reprint.tag ?? kind) === kind ? asString(reprint.uid) : undefined;
        const [targetName = "", targetSource = ""] = uid?.split("|") ?? [];
        const key = recordKey(targetName, targetSource);
        const target = byKey.get(key);
        if (!target) continue;
        if (filter.reject(target)) follow(target);
        else ends.set(key, { name: asString(target.name) ?? "", source: sourceOf(target) });
      }
    };
    follow(start);
    return ends.size === 1 ? [...ends.values()][0] : undefined;
  };
}

/** The records an item reference can name, from items.json, items-base.json and magicvariants.json. */
export const itemReplacementRecords = (items: unknown, base: unknown, variants: unknown): unknown[] => [
  ...asArray(isRecord(items) ? items.item : undefined),
  ...asArray(isRecord(items) ? items.itemGroup : undefined),
  ...asArray(isRecord(base) ? base.baseitem : undefined),
  ...asArray(isRecord(variants) ? variants.magicvariant : undefined),
];

export interface Replacements {
  spell?: ReplacementLookup;
  item?: ReplacementLookup;
}

const TAG = /\{@(?:spell|item) [^{}]*\}/g;

/** Converted text with its {@spell} and {@item} tags moved. Every other character stays. */
export function replaceReferenceTags(text: string, replacements: Replacements): string {
  return text.replace(TAG, tag => {
    const [token] = parseInlineTags(tag);
    if (!token || (token.type !== "spell" && token.type !== "item")) return tag;
    // Item tags are written with their book. A bare spell name opens the revised book, so it stays.
    if (!token.source) return tag;
    const target = replacements[token.type]?.(token.name, token.source);
    if (!target) return tag;
    const moved: ReferenceToken = { type: token.type, name: target.name, source: target.source, display: token.display ?? token.name };
    if (moved.display === moved.name) delete moved.display;
    return formatReferenceTag(moved);
  });
}
