import { itemAliasKey } from "shared/domain/dnd5e/item.js";
import type { PcCatalogSuggestion } from "shared/DTO/pcCatalog/types.js";
import type { SpellEntry } from "shared/domain/encounters/dnd5e/entity.js";
import type { EntitySpellcastingDB } from "src/api/compendium/entities/dnd5e/types.js";
import { formatReferenceTag, parseInlineTags, type ReferenceToken } from "shared/domain/dnd5e/richText.js";
import { asArray, asString, isRecord } from "./primitives.js";
import type { PcCatalogImportPlan } from "./pc-catalog-converter.js";
import type { FiveEToolsEntityImportPayload } from "./types.js";
import type { SourceFilter } from "./source-filter.js";

// A reference to a record the import leaves out moves to the record upstream says replaces it. Only a
// `reprintedAs` chain counts: a namesake in another book is no proof. The printed words stay as the
// reference's display text.

export interface Replacement {
  name: string;
  source: string;
}

/**
 * The record that replaces name|source, or undefined when that one is kept or nothing replaces it. A
 * spell named without a source, that no kept spell is called, is the 2014 Player's Handbook's.
 */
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
  const keptNames = new Set([...byKey.values()].filter(record => !filter.reject(record))
    .flatMap(record => [record.name, ...asArray(record.alias)])
    .map(name => itemAliasKey(asString(name) ?? "")));
  return (name, source) => {
    // Item tags are written with their book, so only a spell comes without one.
    if (!source && (kind !== "spell" || keptNames.has(itemAliasKey(name)))) return undefined;
    const start = byKey.get(recordKey(name, source || "PHB"));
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

// Upstream tags the common word "wave" as an item in the lair text of Sea Fury, Belashyrra, Imix
// (twice) and Fraz-Urb'luu. It is not the trident Wave, whose own tags are capitalized.
const COMMON_WORD_TAGS = new Set(["{@item wave|DMG}"]);

/** Converted text with its {@spell} and {@item} tags moved. Every other character stays. */
export function replaceReferenceTags(text: string, replacements: Replacements): string {
  return text.replace(TAG, tag => {
    if (COMMON_WORD_TAGS.has(tag)) return tag;
    const [token] = parseInlineTags(tag);
    if (!token || (token.type !== "spell" && token.type !== "item")) return tag;
    // A bare spell name that a kept spell has opens that one, so the lookup leaves it.
    const target = replacements[token.type]?.(token.name, token.source ?? "");
    if (!target) return tag;
    const moved: ReferenceToken = { type: token.type, name: target.name, source: target.source, display: token.display ?? token.name };
    if (moved.display === moved.name) delete moved.display;
    return formatReferenceTag(moved);
  });
}

// A spell list entry has no words of its own: its name is what the reader sees. So it follows a
// replacement of the same name, by changing its book, and keeps a printed name that differs.
function replaceListBooks(block: EntitySpellcastingDB, { spell }: Replacements): EntitySpellcastingDB {
  const moved = <T extends { spells: SpellEntry[] }>(group: T): T => ({
    ...group,
    spells: group.spells.map(entry => {
      const target = spell?.(entry.name, entry.source ?? "");
      return target && itemAliasKey(target.name) === itemAliasKey(entry.name) ? { ...entry, source: target.source } : entry;
    }),
  });
  return { ...block, levels: block.levels?.map(moved), frequency_groups: block.frequency_groups?.map(moved) };
}

/** A converted creature with the references of its texts and spell lists moved. */
export function replaceCreatureReferences(
  entity: FiveEToolsEntityImportPayload["entity"],
  replacements: Replacements,
): FiveEToolsEntityImportPayload["entity"] {
  const text = (value: string) => replaceReferenceTags(value, replacements);
  const described = <T extends { description: string }>(entry: T): T => ({ ...entry, description: text(entry.description) });
  return {
    ...entity,
    traits: entity.traits?.map(described),
    actions: entity.actions?.map(described),
    legendary_header: entity.legendary_header?.map(text),
    spellcasting: entity.spellcasting?.map(block => replaceListBooks({ ...block, descriptions: block.descriptions.map(text) }, replacements)),
  };
}

// A granted spell follows the replacement too, under its new name. The app already opens a left-out 2014
// Player's Handbook spell by its 2024 namesake, so that one keeps the printed book.
function replaceGrantedSpell(suggestion: PcCatalogSuggestion, { spell }: Replacements): PcCatalogSuggestion {
  const source = suggestion.source ?? "";
  const target = spell?.(suggestion.name, source);
  if (!target || source.toLowerCase() === "phb" && target.source.toLowerCase() === "xphb"
    && itemAliasKey(target.name) === itemAliasKey(suggestion.name)) return suggestion;
  // Suggestion names are written in lower case, as upstream prints them in a spell grant.
  return { ...suggestion, name: target.name.toLowerCase(), source: target.source };
}

/**
 * A finished option plan with the references of its rules texts, prerequisite texts and granted spells
 * moved. It runs after the plan is built, so the converter's matching by text (training, choices, uses)
 * has read the printed tags. Keys, names, references, choices, the other metadata and `upstream` stay.
 */
export function replaceOptionReferences(plan: PcCatalogImportPlan, replacements: Replacements): PcCatalogImportPlan {
  const moved = <T extends { text: string }>(section: T): T => ({ ...section, text: replaceReferenceTags(section.text, replacements) });
  return {
    ...plan,
    rows: plan.rows.map(row => ({
      ...row,
      content: {
        ...row.content,
        ...(row.content.metadata.spellSuggestions ? { metadata: {
          ...row.content.metadata,
          spellSuggestions: row.content.metadata.spellSuggestions.map(entry => replaceGrantedSpell(entry, replacements)),
        } } : {}),
        sections: row.content.sections.map(moved),
        ...(row.content.prerequisites ? { prerequisites: row.content.prerequisites.map(moved) } : {}),
      },
    })),
  };
}
