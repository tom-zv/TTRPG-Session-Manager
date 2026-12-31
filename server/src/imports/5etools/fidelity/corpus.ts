import { isRecord } from "../convert/primitives.js";
import { prepareBestiary } from "../convert/bestiary.js";
import { transform5eToolsMonster } from "../convert/monster-converter.js";
import { buildItemImportPlan } from "../convert/item-converter.js";
import { buildPcCatalogImportPlan, readPcOptionPrintings, type PcCatalogInputs } from "../convert/pc-catalog-converter.js";
import { buildCreatureLookup, buildOptionLookup, buildReplacementLookup, buildRuleLookup, itemReplacementRecords, replaceOptionReferences } from "../convert/replacements.js";
import { readRuleRecords, RULE_FILES } from "../convert/rules-converter.js";
import { createSourceFilter, type SourceFilter } from "../convert/source-filter.js";
import { buildSpellClassLookup, transform5eToolsSpell } from "../convert/spell-converter.js";
import type { Files } from "./inputs.js";

export const KINDS = ["spell", "item", "creature", "option"] as const;
export type Kind = typeof KINDS[number];
export type Json = Record<string, unknown>;

export const asRecord = (value: unknown): Json => isRecord(value) ? value : {};
export const records = (value: unknown): Json[] => Array.isArray(value) ? value.filter(isRecord) : [];
export const str = (value: unknown): string => typeof value === "string" ? value : "";
export const low = (value: string): string => value.toLowerCase();
export const sourceOf = (record: Json): string => str(record.source) || str(asRecord(record.inherits).source) || "–";
export const nameOf = (record: Json): string => str(record.name) || str(record.abbreviation) || str(record.raceName);

/** Array keys holding the records of each kind. */
export const RECORD_KEYS: Record<Kind, readonly string[]> = {
  spell: ["spell"], creature: ["monster"],
  item: ["item", "itemGroup", "baseitem", "magicvariant", "itemProperty", "itemType", "itemTypeAdditionalEntries", "itemEntry", "itemMastery"],
  option: ["class", "subclass", "classFeature", "subclassFeature", "race", "subrace", "background", "feat", "optionalfeature", "psionic"],
};
const OPTION_FILES = ["races.json", "backgrounds.json", "feats.json", "optionalfeatures.json", "psionics.json", "items-base.json", "items.json"];
const ITEM_FILES = ["items.json", "items-base.json", "magicvariants.json"];

const indexed = (files: Files, dir: string): string[] => Object.values(asRecord(files.get(`${dir}/index.json`))).map(file => `${dir}/${String(file)}`);

/** The raw files each kind reads, following the four import entry points. */
export function kindFiles(files: Files, kind: Kind): string[] {
  if (kind === "spell") return ["generated/gendata-spell-source-lookup.json", ...indexed(files, "spells")];
  if (kind === "creature") return ["bestiary/template.json", ...indexed(files, "bestiary")];
  if (kind === "item") return ITEM_FILES;
  return [...indexed(files, "class"), ...OPTION_FILES];
}

const LEGENDARY_GROUPS = "bestiary/legendarygroups.json";

/** The files the rule links and the glossary are read from. */
export const ruleRecords = (files: Files) => readRuleRecords(new Map(RULE_FILES.map(name => [name, files.get(name)])));

/** Every path the four imports can read, from the index files present. The legendary groups are text for
 *  the creatures that name them and the rules are what texts link to, not records of a kind. */
export const requiredFiles = (files: Files): string[] =>
  [...new Set([...KINDS.flatMap(kind => kindFiles(files, kind)), "spells/index.json", "bestiary/index.json", "class/index.json", LEGENDARY_GROUPS, ...RULE_FILES])];

export interface RawRecord {
  file: string;
  /** The upstream array the record sits in. */
  key: string;
  record: Json;
  id: string;
}

export function rawRecords(files: Files, kind: Kind): RawRecord[] {
  return kindFiles(files, kind).flatMap(file => kind === "option" && file.startsWith("items") ? [] :
    RECORD_KEYS[kind].flatMap(key => records(asRecord(files.get(file))[key])
      .map(record => ({ file, key, record, id: `${nameOf(record)}|${str(record.source) || str(asRecord(record.inherits).source)}` }))));
}

export interface Row {
  id: string;
  /** The upstream record the converter read, copies resolved where it reports that. */
  raw: Json;
  /** The converted record without its stored upstream copy. */
  out: Json;
}

export interface Conversion {
  rows: Row[];
  excluded: Array<{ id: string; reason: string }>;
  issues: Array<{ id: string; message: string }>;
}

export type Selection = "default" | "all";
export const filterOf = (selection: Selection): SourceFilter =>
  selection === "all" ? createSourceFilter({ exclude: [], includeReprinted: true }) : createSourceFilter();

export function optionInputs(files: Files): PcCatalogInputs {
  const file = (name: string) => structuredClone(files.get(name));
  return {
    classFiles: indexed(files, "class").map(name => ({ file: name, data: file(name) })),
    races: file("races.json"), backgrounds: file("backgrounds.json"), feats: file("feats.json"),
    optionalFeatures: file("optionalfeatures.json"), psionics: file("psionics.json"), itemsBase: file("items-base.json"), items: file("items.json"),
  };
}

export function convert(files: Files, kind: Kind, selection: Selection): Conversion {
  const filter = filterOf(selection);
  const result: Conversion = { rows: [], excluded: [], issues: [] };
  const file = (name: string) => structuredClone(files.get(name));
  const issue = (id: string, message: string) => result.issues.push({ id, message });
  const allSpells = () => rawRecords(files, "spell").map(entry => entry.record);
  const replacementsOf = () => ({
    spell: buildReplacementLookup("spell", allSpells(), filter),
    item: buildReplacementLookup("item", itemReplacementRecords(file("items.json"), file("items-base.json"), file("magicvariants.json")), filter),
  });
  const linksOf = () => ({
    rule: buildRuleLookup(ruleRecords(files), filter),
    option: buildOptionLookup(readPcOptionPrintings(optionInputs(files), filter)),
    creature: buildCreatureLookup(rawRecords(files, "creature").map(entry => entry.record), filter),
  });
  if (kind === "spell") {
    const lookup = buildSpellClassLookup(file("generated/gendata-spell-source-lookup.json"));
    const replacements = { ...replacementsOf(), ...linksOf() };
    for (const { record } of rawRecords(files, kind)) {
      const id = `${str(record.name)}|${str(record.source)}`;
      const reason = filter.reject(record);
      if (reason) {
        result.excluded.push({ id, reason });
        continue;
      }
      const out = transform5eToolsSpell(structuredClone(record) as unknown as Parameters<typeof transform5eToolsSpell>[0], lookup, replacements);
      out.warnings.forEach(message => issue(id, message));
      // What a cast does is read from the text, not copied from a field. spellRules.test.ts checks its written rules.
      result.rows.push({ id, raw: record, out: { ...out.spell, cast_rules: undefined, tags: out.tags } });
    }
  } else if (kind === "creature") {
    const raw = rawRecords(files, kind).map(entry => structuredClone(entry.record)) as unknown as Parameters<typeof prepareBestiary>[0];
    const prepared = prepareBestiary(raw, filter, file("bestiary/template.json"), file(LEGENDARY_GROUPS));
    prepared.excluded.forEach(entry => result.excluded.push({ id: entry.label, reason: entry.reason }));
    [...prepared.failures, ...prepared.templateFailures, ...prepared.groups.missing, ...prepared.groups.empty].forEach(entry => issue(entry.label, entry.message));
    const replacements = { ...replacementsOf(), ...linksOf() };
    for (const record of prepared.monsters) {
      const out = transform5eToolsMonster(record, replacements);
      const id = `${record.name}|${record.source}`;
      out.warnings.forEach(message => issue(id, message));
      result.rows.push({ id, raw: record as unknown as Json, out: { ...out.entity, tags: out.tags, source: out.source, page: out.page } });
    }
  } else if (kind === "item") {
    const plan = buildItemImportPlan({ items: file("items.json"), base: file("items-base.json"), variants: file("magicvariants.json") } as
      Parameters<typeof buildItemImportPlan>[0], { filter, spells: allSpells(), links: linksOf() });
    plan.excluded.forEach(entry => result.excluded.push({ id: entry.label, reason: entry.message }));
    for (const list of ["failures", "unresolved", "cyclic", "unsupported"] as const) {
      plan[list].forEach(entry => issue(entry.label, `${list}: ${entry.message}`));
    }
    for (const row of plan.records) {
      const { upstream, ...details } = row.details as unknown as Json;
      row.warnings.forEach(message => issue(`${row.name}|${row.source}`, message));
      const wrapper = asRecord(upstream);
      result.rows.push({ id: row.importKey, raw: asRecord(wrapper.resolved ?? wrapper.record ?? upstream), out: { ...row, details, warnings: undefined } });
    }
  } else {
    const plan = replaceOptionReferences(buildPcCatalogImportPlan(optionInputs(files), filter, linksOf()), replacementsOf());
    plan.excluded.forEach(entry => result.excluded.push({ id: entry.label, reason: entry.message }));
    for (const list of ["invalid", "unresolved", "cyclic", "unsupported"] as const) {
      plan[list].forEach(entry => issue(entry.label, `${list}: ${entry.message}`));
    }
    result.rows = plan.rows.map(row => ({ id: row.key, raw: asRecord(row.upstream), out: { ...row, upstream: undefined } }));
  }
  return result;
}

export type Corpus = Record<Kind, Record<Selection, Conversion>>;

/** Each converter once per source selection. */
export const convertAll = (files: Files): Corpus => Object.fromEntries(
  KINDS.map(kind => [kind, { default: convert(files, kind, "default"), all: convert(files, kind, "all") }]),
) as Corpus;
