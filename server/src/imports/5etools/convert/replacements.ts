import { itemAliasKey } from "shared/domain/dnd5e/item.js";
import type { PcCatalogChoice, PcCatalogSuggestion } from "shared/DTO/pcCatalog/types.js";
import type { SpellEntry } from "shared/domain/encounters/dnd5e/entity.js";
import type { EntitySpellcastingDB } from "src/api/compendium/entities/dnd5e/types.js";
import { formatReferenceTag, parseInlineTags, type ReferenceToken } from "shared/domain/dnd5e/richText.js";
import { asArray, asString, isRecord } from "./primitives.js";
import { mentionedPcOptionKeys, type PcCatalogImportPlan, type PcOptionPrinting } from "./pc-catalog-converter.js";
import type { FiveEToolsEntityImportPayload } from "./types.js";
import type { SourceFilter } from "./source-filter.js";
import { RULE_TAGS, type RuleRecord } from "./rules-converter.js";
import type { CreatureLookup, OptionLookup, RuleLookup, TextLinks } from "./text-renderer.js";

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

/** The reprint a `reprintedAs` entry names. A tag says which kind it is; without one it is the record's own. */
const reprintUid = (reprint: unknown, tag: string): string | undefined => typeof reprint === "string" ? reprint
  : isRecord(reprint) && (reprint.tag ?? tag) === tag ? asString(reprint.uid) : undefined;

const uidKey = (uid: string): string => {
  const [name = "", source = ""] = uid.split("|");
  return recordKey(name, source);
};

/** The one kept record the reprint chain of a left-out one ends at, or undefined for none or several. */
function followReprints<T extends object>(start: T, reprintsOf: (record: T) => T[], keeps: (record: T) => boolean): T | undefined {
  const ends = new Set<T>();
  const seen = new Set<T>();
  const follow = (record: T) => {
    if (seen.has(record)) return;
    seen.add(record);
    for (const target of reprintsOf(record)) {
      if (keeps(target)) ends.add(target);
      else follow(target);
    }
  };
  follow(start);
  return ends.size === 1 ? [...ends][0] : undefined;
}

/**
 * One kind's records as upstream writes them (spells, or items with groups, base items and magic
 * variants), and the run's source filter.
 */
export function buildReplacementLookup(kind: "spell" | "item", records: readonly unknown[], filter: SourceFilter): ReplacementLookup {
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
    const target = followReprints(start, record => asArray(record.reprintedAs).flatMap(reprint => {
      const uid = reprintUid(reprint, kind);
      const next = uid && byKey.get(uidKey(uid));
      return next ? [next] : [];
    }), record => !filter.reject(record));
    return target && { name: asString(target.name) ?? "", source: sourceOf(target) };
  };
}

/** The records an item reference can name, from items.json, items-base.json and magicvariants.json. */
export const itemReplacementRecords = (items: unknown, base: unknown, variants: unknown): unknown[] => [
  ...asArray(isRecord(items) ? items.item : undefined),
  ...asArray(isRecord(items) ? items.itemGroup : undefined),
  ...asArray(isRecord(base) ? base.baseitem : undefined),
  ...asArray(isRecord(variants) ? variants.magicvariant : undefined),
];

/** Where references to left-out records move, and what the other mentions of descriptive text open. */
export interface Replacements extends TextLinks {
  spell?: ReplacementLookup;
  item?: ReplacementLookup;
}

const REVISED_BOOKS = new Set(["xphb", "xdmg", "xmm"]);

// Section labels of 5etools' own quick reference that name exactly one glossary entry. Checked one by one;
// any other label stays plain.
const QUICKREF_TERMS: ReadonlyMap<string, string> = new Map([
  ["difficult terrain", "difficult terrain"],
  ["cover", "cover"], ["half cover", "cover"], ["three-quarters cover", "cover"], ["total cover", "cover"],
  ["bright light", "bright light"], ["dim light", "dim light"],
  ["lightly obscured", "lightly obscured"], ["heavily obscured", "heavily obscured"],
]);

/**
 * The printing a rule mention opens. A named book is that printing, or the kept one its reprints lead to.
 * Without a book it is the revised printing, else the only one kept. A mention that reaches no rule the
 * glossary holds is undefined and stays words. The glossary is one catalog, so a run over single books
 * (`only`) still links the rules a whole import keeps.
 */
export function buildRuleLookup(records: readonly RuleRecord[], filter: SourceFilter): RuleLookup {
  const { reject } = filter.wholeCatalog;
  const keyed = (kind: string, code: string, source: string) => `${kind}|${recordKey(code, source)}`;
  const byKey = new Map(records.map(record => [keyed(record.kind, record.code, record.source), record]));
  const keeps = (record: RuleRecord) => record.glossary && !reject(record.raw);
  const kept = new Map<string, RuleRecord[]>();
  for (const record of records.filter(keeps)) {
    const key = keyed(record.kind, record.code, "");
    kept.set(key, [...kept.get(key) ?? [], record]);
  }
  const reprints = (record: RuleRecord) => asArray(record.raw.reprintedAs).flatMap(reprint => {
    const uid = reprintUid(reprint, record.tag);
    const next = uid && byKey.get(`${record.kind}|${uidKey(uid)}`);
    return next ? [next] : [];
  });
  const find = (kind: string, code: string, source: string): RuleRecord | undefined => {
    if (source) {
      const named = byKey.get(keyed(kind, code, source));
      return !named || keeps(named) ? named : followReprints(named, reprints, keeps);
    }
    const printings = kept.get(keyed(kind, code, "")) ?? [];
    const revised = printings.filter(record => REVISED_BOOKS.has(record.source.toLowerCase()));
    const fits = revised.length > 0 ? revised : printings;
    return fits.length === 1 ? fits[0] : undefined;
  };
  return (tag, body) => {
    const [name = "", source = "", ...rest] = body.split("|").map(part => part.trim());
    if (tag === "quickref") {
      // {@quickref section|book|chapter|heading|display}
      const term = source ? undefined : QUICKREF_TERMS.get((rest[2] || name).toLowerCase());
      return term ? find("term", term, "") : undefined;
    }
    const kind = RULE_TAGS[tag];
    return kind && name ? find(kind, name, source) : undefined;
  };
}

/**
 * The creature a mention opens, from every bestiary record. A named book is that printing, or the kept one
 * its reprints lead to. Without a book it is the revised printing of that name, else the 2014 Monster
 * Manual's creature, which upstream means then: itself, or its reprint. A namesake in another book is no
 * proof, so the mention stays words. A run over single books links what a whole import keeps, as for rules.
 */
export function buildCreatureLookup(records: readonly unknown[], filter: SourceFilter): CreatureLookup {
  const { reject } = filter.wholeCatalog;
  const byKey = new Map<string, Record<string, unknown>>();
  for (const record of records) {
    const name = isRecord(record) ? asString(record.name) : undefined;
    if (name && isRecord(record)) byKey.set(recordKey(name, sourceOf(record)), record);
  }
  const keeps = (record: Record<string, unknown>) => !reject(record);
  const reprints = (record: Record<string, unknown>) => asArray(record.reprintedAs).flatMap(reprint => {
    const uid = reprintUid(reprint, "creature");
    const next = uid && byKey.get(uidKey(uid));
    return next ? [next] : [];
  });
  const printing = (name: string, source: string) => {
    const named = byKey.get(recordKey(name, source));
    return !named || keeps(named) ? named : followReprints(named, reprints, keeps);
  };
  return body => {
    const [name = "", source = ""] = body.split("|").map(part => part.trim());
    if (!name) return undefined;
    const revised = source ? [] : [...REVISED_BOOKS].map(book => byKey.get(recordKey(name, book))).filter(record => record !== undefined).filter(keeps);
    const target = revised.length === 1 ? revised[0] : printing(name, source || "MM");
    return target && { name: asString(target.name) ?? "", source: sourceOf(target) };
  };
}

const PARENTHESIZED = /^(.+) \(([^()]+)\)$/;

/**
 * The class, subclass, feature, feat, species or background a mention opens. A named book is that printing, or
 * the kept one its reprints lead to; mentionedPcOptionKeys says what a mention without one means. The link names the
 * option by kind, name and book, so one that shares all three with another (the Channel Divinity a Cleric gets at
 * level 2 and a Paladin at 3) stays words. A run over single books links what a whole import keeps, as for rules.
 */
export function buildOptionLookup(printings: readonly PcOptionPrinting[]): OptionLookup {
  const byKey = new Map(printings.map(printing => [printing.key, printing]));
  const grouped = (keyOf: (printing: PcOptionPrinting) => string | undefined) => {
    const groups = new Map<string, PcOptionPrinting[]>();
    for (const printing of printings) {
      const key = printing.kept ? keyOf(printing) : undefined;
      if (key !== undefined) groups.set(key, [...groups.get(key) ?? [], printing]);
    }
    return (key: string) => {
      const fits = groups.get(key) ?? [];
      return fits.length === 1 ? fits[0] : undefined;
    };
  };
  const stored = ({ kind, name, source }: PcOptionPrinting) => `${kind}|${recordKey(name, source)}`;
  const named = grouped(stored);
  // One book's subclass is listed for the 2014 class and for the 2024 one. Only the first says what replaces it, and an
  // import that leaves out the 2014 class stores the second.
  const withoutClassBook = (key: string) => key.split("|").filter((_part, at) => at !== 2).join("|");
  const sameSubclass = ({ kind, key }: PcOptionPrinting) => kind !== "subclass" ? []
    : printings.filter(other => other.kind === "subclass" && withoutClassBook(other.key) === withoutClassBook(key));
  const subclass = grouped(printing => printing.kind === "subclass" ? withoutClassBook(printing.key) : undefined);
  const lineage = grouped(({ kind, species, name, source }) => kind === "lineage" && species ? recordKey(`${species} (${name})`, source) : undefined);
  const keeps = (printing: PcOptionPrinting) => printing.kept;
  const reprints = (printing: PcOptionPrinting) => [printing, ...sameSubclass(printing)]
    .flatMap(({ reprints: keys }) => keys).flatMap(key => byKey.get(key) ?? []);
  const find = (tag: string, body: string): Array<PcOptionPrinting | undefined> => {
    const keys = mentionedPcOptionKeys(tag, body, REVISED_BOOKS);
    const printing = keys.flatMap((key, at) => {
      const found = byKey.get(key);
      return found && (found.kept || at === keys.length - 1) ? [found] : [];
    })[0];
    if (printing) {
      if (printing.kept) return [printing];
      return [followReprints(printing, reprints, keeps), printing.kind === "subclass" ? subclass(withoutClassBook(printing.key)) : undefined];
    }
    // {@race dwarf (hill)}: a species and one of its lineages.
    const [name = "", source = ""] = body.split("|").map(part => part.trim());
    return tag === "race" && PARENTHESIZED.test(name) ? [lineage(recordKey(name, source || "PHB"))] : [];
  };
  return (tag, body) => {
    const fit = find(tag, body).flatMap(target => target && named(stored(target)) || [])[0];
    return fit && { key: fit.key, kind: fit.kind, name: fit.name, source: fit.source };
  };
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
  const { gear, summonedBy } = entity.printed_details ?? {};
  return {
    ...entity,
    ...(entity.printed_details ? { printed_details: {
      ...entity.printed_details, ...(gear ? { gear: text(gear) } : {}), ...(summonedBy ? { summonedBy: text(summonedBy) } : {}),
    } } : {}),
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

function replaceStartingSpell(
  startsAs: NonNullable<Extract<PcCatalogChoice, { kind: "spell" }>["startsAs"]>,
  { spell }: Replacements,
): NonNullable<Extract<PcCatalogChoice, { kind: "spell" }>["startsAs"]> {
  const target = spell?.(startsAs.name, startsAs.source);
  if (!target || startsAs.source.toLowerCase() === "phb" && target.source.toLowerCase() === "xphb"
    && itemAliasKey(target.name) === itemAliasKey(startsAs.name)) return startsAs;
  return { name: target.name, source: target.source };
}

/**
 * A finished option plan with the references of its rules texts, prerequisite texts, granted spells
 * and starting spells moved. It runs after the plan is built, so the converter's matching by text
 * (training, choices, uses) has read the printed tags. Keys, names, references, the other metadata and `upstream` stay.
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
        ...(row.content.choices.some(choice => choice.kind === "spell" && choice.startsAs) ? {
          choices: row.content.choices.map(choice => choice.kind === "spell" && choice.startsAs
            ? { ...choice, startsAs: replaceStartingSpell(choice.startsAs, replacements) } : choice),
        } : {}),
        sections: row.content.sections.map(moved),
        ...(row.content.prerequisites ? { prerequisites: row.content.prerequisites.map(moved) } : {}),
      },
    })),
  };
}
