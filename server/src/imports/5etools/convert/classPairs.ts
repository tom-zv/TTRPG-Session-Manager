import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import type { UpstreamRecord } from "./copy.js";
import { asArray, isRecord } from "./primitives.js";
import type { PcCatalogImportRow } from "./pc-catalog-converter.js";

// The class features a book prints as replacing others: a 2014 optional class feature is one saved choice against the
// printed one (its own package of two alternatives), and a WoW feature takes its place as a fact of the class. Both are
// read from the printed sentence, so only records that say "replaces" are touched.

export type PairSource = { name: string; source: string; raw: UpstreamRecord };
export type PairLookup = (key: string) => PairSource | undefined;

/** "{@i … optional feature}, which replaces the Divine Strike feature": the name it replaces. */
const OPTIONAL_REPLACES = /\bwhich replaces the (.+?) feature\b/;
/** "This feature replaces the {@classFeature Roving|Ranger|XPHB|6} feature for a …": the replaced name, and what it is said of. */
const WORLD_REPLACES = /^This feature replaces (?:the (?:\w+'s )?)?\{@classFeature ([^|}]+)\|[^|}]*\|([^|}]*)\|(\d+)[^}]*\} feature(.*)\.$/;
const FOR_SUBCLASS = /\{@subclass ([^|}]+)\|([^|}]+)\|([^|}]+)\|/;

const firstLine = (raw: UpstreamRecord) => {
  const [first] = Array.isArray(raw.entries) ? raw.entries : [];
  return typeof first === "string" ? first : "";
};
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isVariant = (raw: UpstreamRecord) => raw.isClassFeatureVariant === true;

export interface WorldReplacement {
  /** The key of the feature that takes the place. */
  key: string;
  replaced: string;
  /** The replaced feature's book and class level, as printed. */
  replacedSource: string;
  replacedLevel: number;
  /** The class it is printed in, and the class and subclass it is limited to. */
  className: string;
  subclass?: { name: string; className: string; classSource: string };
}

/** What a WoW optional feature says it replaces. */
export function worldReplacement(key: string, lookup: PairLookup): WorldReplacement | undefined {
  const record = lookup(key);
  if (!record || record.source !== "WoW" || !isVariant(record.raw)) return undefined;
  const match = WORLD_REPLACES.exec(firstLine(record.raw));
  if (!match) return undefined;
  const limit = FOR_SUBCLASS.exec(match[4]);
  return {
    key, replaced: match[1], replacedSource: match[2], replacedLevel: Number(match[3]), className: typeof record.raw.className === "string" ? record.raw.className : "",
    ...(limit ? { subclass: { name: limit[1], className: limit[2], classSource: limit[3] } } : {}),
  };
}

const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const PRINTED = "printed", REPLACEMENT = "replacement";

interface Entry { position: number; key: string; name: string; level?: number; raw: UpstreamRecord }

/** The class features an option grants, by their position among its links. */
function granted(row: PcCatalogImportRow, lookup: PairLookup): Entry[] {
  return row.references.flatMap((reference, position) => {
    const { relation, target } = reference;
    if ((relation !== "progression" && relation !== "feature") || (target.kind !== "classFeature" && target.kind !== "subclassFeature")) return [];
    const record = lookup(target.key);
    return record ? [{ position, key: target.key, name: record.name, level: reference.level, raw: record.raw }] : [];
  });
}

/** The entries that improve `name` later: "Deft Explorer Improvement", "Favored Enemy and Natural Explorer improvements". */
const improvementsOf = (entries: Entry[], name: string) => entries.filter(entry => {
  const match = /^(.+?) improvements?$/i.exec(entry.name);
  return match?.[1].split(/\s+and\s+/i).some(part => same(part, name)) ?? false;
});

/**
 * One package of two alternatives for every optional feature that says it replaces one the same option grants at the same
 * level. Each side holds its feature and the later ones that improve it, so they follow the one answer.
 */
export function optionalReplacements(rows: PcCatalogImportRow[], lookup: PairLookup): void {
  for (const row of rows) {
    const entries = granted(row, lookup);
    for (const variant of entries) {
      if (!isVariant(variant.raw)) continue;
      const replaced = OPTIONAL_REPLACES.exec(firstLine(variant.raw))?.[1];
      const base = replaced && entries.find(entry => entry !== variant && entry.level === variant.level && same(entry.name, replaced));
      if (!base) continue;
      const groupId = `replaces-${slug(base.name)}`;
      const metadata: PcCatalogMetadata = row.content.metadata;
      (metadata.groups ??= []).push({
        id: groupId, label: base.name, printed: PRINTED, ...(base.level !== undefined ? { level: base.level } : {}),
        alternatives: [{ id: PRINTED, label: base.name }, { id: REPLACEMENT, label: variant.name }],
      });
      for (const [alternativeId, first] of [[PRINTED, base], [REPLACEMENT, variant]] as const) {
        const side = [first, ...improvementsOf(entries, first.name)];
        const levels = [...new Set(side.map(entry => entry.level))];
        for (const level of levels) {
          const positions = side.filter(entry => entry.level === level).map(entry => entry.position);
          row.content.choices.push({
            kind: "catalog", key: `${groupId}-${alternativeId}${level !== undefined ? `-${level}` : ""}`, label: first.name,
            count: positions.length, positions, ...(level !== undefined ? { level } : {}), branch: { groupId, alternativeId },
          });
        }
      }
    }
  }
}

// ─── Armor models ─────────────────────────────────────────────────────────────

/** The records whose text prints an Artificer armor model choice. */
const TCE_MODELS = "subclassFeature:armor model|artificer|tce|armorer|tce|3|tce";
const TCE_PERFECTED = "subclassFeature:perfected armor|artificer|tce|armorer|tce|15|tce";
const EFA_MODELS = "subclassFeature:armor model|artificer|efa|armorer|efa|3|efa";
const EFA_PERFECTED = "subclassFeature:perfected armor|artificer|efa|armorer|efa|15|efa";
const GROUP = "armor-model";
const LABEL = "Armor model";

const featurePositions = (row: PcCatalogImportRow) => row.references.flatMap((reference, position) => reference.relation === "feature" ? [{ position, reference }] : []);

/** The model names a record prints as named blocks, with the positions of the features each block grants. */
function modelBlocks(row: PcCatalogImportRow, raw: UpstreamRecord, decode: (uid: string) => string | undefined): { name: string; positions: number[] }[] {
  const uids = (entry: unknown): string[] => Array.isArray(entry) ? entry.flatMap(uids) : !isRecord(entry) ? []
    : entry.type === "refSubclassFeature" && typeof entry.subclassFeature === "string" ? [entry.subclassFeature]
      : Object.values(entry).flatMap(uids);
  const blocks = (entry: unknown): { name: string; positions: number[] }[] => {
    if (Array.isArray(entry)) return entry.flatMap(blocks);
    if (!isRecord(entry)) return [];
    if (typeof entry.name === "string") {
      const keys = uids(entry.entries).map(decode);
      const positions = featurePositions(row).flatMap(({ position, reference }) => keys.includes(reference.target.key) ? [position] : []);
      if (positions.length) return [{ name: entry.name, positions }];
    }
    return asArray(entry.entries).flatMap(blocks);
  };
  return blocks(raw.entries);
}

/**
 * The armor model as one saved answer for each edition: a pick of the model features (EFA), or a package of a model's
 * parts (TCE). Perfected Armor follows it: TCE picks the upgrade named like the model, EFA holds that model's counter.
 */
export function armorModels(rows: PcCatalogImportRow[], lookup: PairLookup, decode: (uid: string) => string | undefined): void {
  const byKey = new Map(rows.map(row => [row.key, row]));
  const efa = byKey.get(EFA_MODELS);
  const tce = byKey.get(TCE_MODELS);
  const tcePerfected = byKey.get(TCE_PERFECTED);
  const efaPerfected = byKey.get(EFA_PERFECTED);
  const efaNames: string[] = [];
  if (efa) {
    const models = featurePositions(efa);
    for (const { reference } of models) {
      const name = lookup(reference.target.key)?.name;
      if (name) efaNames.push(name);
    }
    if (models.length > 1) efa.content.choices.push({ kind: "catalog", key: GROUP, label: LABEL, count: 1, positions: models.map(entry => entry.position) });
  }
  if (tce) {
    const record = lookup(TCE_MODELS);
    const blocks = record ? modelBlocks(tce, record.raw, decode) : [];
    if (blocks.length > 1) {
      (tce.content.metadata.groups ??= []).push({
        id: GROUP, label: LABEL, alternatives: blocks.map(block => ({ id: slug(block.name), label: block.name })),
      });
      for (const block of blocks) {
        tce.content.choices.push({
          kind: "catalog", key: `${GROUP}-${slug(block.name)}`, label: block.name, count: block.positions.length, positions: block.positions,
          branch: { groupId: GROUP, alternativeId: slug(block.name) },
        });
      }
    }
  }
  if (tcePerfected) {
    const upgrades = featurePositions(tcePerfected);
    if (upgrades.length > 1) {
      tcePerfected.content.choices.push({ kind: "catalog", key: GROUP, label: LABEL, count: 1, positions: upgrades.map(entry => entry.position) });
    }
  }
  const resources = efaPerfected?.content.metadata.resources;
  if (efaPerfected && resources && efaNames.length > 1) {
    const counted = new Set(resources.map(resource => resource.key));
    (efaPerfected.content.metadata.groups ??= []).push({
      id: GROUP, label: LABEL,
      alternatives: efaNames.map(name => ({ id: slug(name), label: name, ...(counted.has(slug(name)) ? {} : { textOnly: true as const }) })),
    });
    efaPerfected.content.metadata.resources = resources.map(resource => efaNames.some(name => slug(name) === resource.key)
      ? { ...resource, branch: { groupId: GROUP, alternativeId: resource.key } } : resource);
  }
}

// ─── WoW replacements ─────────────────────────────────────────────────────────

/**
 * The progression entries of a class that a WoW feature takes out: the feature itself in the class it is copied from
 * (it is for the WoW class made from it) or anywhere when it is for one subclass (`subclassReplacements`), and in the
 * WoW copy the feature it replaces. `keys`: the class's progression, by position.
 */
export function worldSkipped(rowSource: string, keys: ReadonlyArray<string | undefined>, lookup: PairLookup): Set<number> {
  const skipped = new Set<number>();
  keys.forEach((key, position) => {
    const replacement = key === undefined ? undefined : worldReplacement(key, lookup);
    if (!replacement) return;
    if (replacement.subclass || rowSource !== "WoW") return void skipped.add(position);
    keys.forEach((other, at) => {
      if (other !== undefined && same(lookup(other)?.name ?? "", replacement.replaced)) skipped.add(at);
    });
  });
  return skipped;
}

/** A WoW feature for one subclass (Pet Specialization for a Hunter's Beast Master) is granted by that subclass. */
export function subclassReplacements(rows: PcCatalogImportRow[], keys: Iterable<string>, lookup: PairLookup): void {
  for (const key of keys) {
    const replacement = key.startsWith("classFeature:") ? worldReplacement(key, lookup) : undefined;
    const limit = replacement?.subclass;
    const level = Number(lookup(key)?.raw.level);
    if (!limit || !level) continue;
    const parent = `class:${limit.className}|${limit.classSource}`.toLowerCase();
    const row = rows.find(entry => entry.kind === "subclass" && same(entry.name, limit.name)
      && entry.references.some(reference => reference.relation === "parent" && reference.target.key === parent));
    if (!row) continue;
    row.references.push({ relation: "grant", target: { kind: "classFeature", key }, level });
    // The class goes on granting the replaced feature to every other subclass: this one says it takes its place.
    (row.content.metadata.replacesClassFeatures ??= []).push({
      name: replacement.replaced, source: replacement.replacedSource, level: replacement.replacedLevel,
    });
  }
}
