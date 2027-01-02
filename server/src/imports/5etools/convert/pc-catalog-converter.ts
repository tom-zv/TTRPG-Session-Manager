import { DAMAGE_TYPES } from "shared/domain/encounters/dnd5e/entityValidation.js";
import {
  PC_CATALOG_KINDS,
  type PcCatalogBranch, type PcCatalogChoice, type PcCatalogDefense, type PcCatalogEdition, type PcCatalogKind, type PcAbilityMinimums, type PcCatalogMetadata,
  type PcCatalogProficiency, type PcCatalogRelationKind, type PcCatalogResource, type PcCatalogSection,
  type PcCatalogEquipmentSuggestion, type PcCatalogSpellcastingRules, type PcCatalogSpellFilter, type PcCatalogSuggestion, type PcCatalogValue,
  type PcCatalogSpellGrant, type PcCatalogSpellGroup, type PcProgressionTable,
} from "shared/DTO/pcCatalog/types.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import { stripInlineTags } from "shared/domain/dnd5e/richText.js";
import { pcSharedDailyListKey } from "shared/DTO/pcCatalog/spellGrants.js";
import type { PcAbility } from "shared/DTO/pcSheets/types.js";
import type { PcPrerequisiteBranch, PcPrerequisiteClause } from "shared/domain/encounters/dnd5e/pcPrerequisites.js";
import { PC_COIN_VALUES, PC_SAVE_DC_ABILITY } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { PC_HIT_DICE } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { PC_NAMED_FORM_SEPARATOR } from "shared/domain/encounters/dnd5e/pcRepeats.js";
import { PC_INITIATE_ABILITY, PC_INVOCATION_ABILITY } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { PC_SPECIES_SPELLS, pcResourceGrant } from "shared/domain/encounters/dnd5e/pcAcquire/lineage.js";
import { ABILITY_NAMES, SIZE_NAMES } from "./constants.js";
import { ITEM_COPY_PROFILE, resolveCopies, type UpstreamRecord } from "./copy.js";
import { asArray, isRecord, titleCase, uniqueBy } from "./primitives.js";
import { consolidateOptionalProgressions, progressionSteps, requiredByLevel, type OptionList } from "./optionalProgression.js";
import { editionOf as poolEditionOf, poolFor as pooledValues, toolPools, type ChoicePools } from "./pcChoicePools.js";
import { createSourceFilter, type SourceFilter } from "./source-filter.js";
import { embeddedStatblocks, type EmbeddedStatblock } from "./embeddedStatblocks.js";
import { DESCRIPTION_TEXT_OPTIONS, render5eToolsText, renderEntry, renderEntryBlocks, type RenderOptions, type TextLinks } from "./text-renderer.js";
import { otherLanguage, parseWeaponFilter, resolvedItemFiles, weaponPools, weaponsMatching, type WeaponPools } from "./trainingGrants.js";
import { pcFixedIdentity, pcTrainingKey } from "shared/domain/encounters/dnd5e/pcTraining.js";
import { FIELD_CORRECTIONS } from "./fieldCorrections.js";
import { attacksByLevel, FEATURE_BENEFITS, PACKAGE_RESISTANCES, type FeaturePick, type FixedTraining, type PickPool, type SavedQuestion } from "./featureBenefits.js";
import { FEATURE_HITS } from "./featureHits.js";
import {
  applyClassRecovery, consumption, diceColumn, FEATURE_DICE_COLUMNS, resourceGrants, reviewedCost, vitalGrants, withPrintedClassPool,
} from "./resourceGrants.js";
import { FEATURE_ROLLS } from "./featureRolls.js";
import { featureUseGrants } from "./featureUses/index.js";
import { featureValueGrants } from "./featureValues.js";
import { paladinGrants, paladinSpellGroups } from "./paladin.js";
import { warcraftRules } from "./warcraftRules.js";
import { wizardRules } from "./wizardRules.js";
import { grantsAllFeatures } from "./reviewedFeatureLists.js";
import { armorModels, optionalReplacements, subclassReplacements, worldSkipped, type PairLookup } from "./classPairs.js";
import { printedUses } from "./printedUses.js";
import { rageDamageEntries } from "./rageDamage.js";
import { classTableColumns } from "./classTableColumns.js";
import { AT_WILL, castsAtWill, ownPrintedSpells, reviewedAdditions, reviewedPackageLabel, reviewedPayments, reviewedSpellbookPicks, spellSlots, writesInBook } from "./spellPayments.js";
import { bonusDisciplines, PSIONIC_FAMILIES, psionicOption, psionicProgressions } from "./psionics.js";
import { applyChoiceRules } from "./choiceRules.js";
import { applyMonkCost, applyMonkRules } from "./monkRules.js";
import { SPELL_CHANGES } from "./spellChanges.js";
import { invocationCondition, reviewedSpellFilter, SCHOOL_CODES, spellEntries } from "./spellGrants.js";
import { masteryAwards, masteryKinds, schoolAwards } from "./catalogAwards.js";

export interface PcCatalogInputs {
  classFiles: Array<{ file: string; data: unknown }>;
  races: unknown;
  backgrounds: unknown;
  feats: unknown;
  optionalFeatures: unknown;
  /** psionics.json: the Mystic's talents and disciplines. Without it the Mystic keeps its text and asks for none. */
  psionics?: unknown;
  /** items-base.json: the instruments and artisan's tools an `any…` tool key picks from. */
  itemsBase?: unknown;
  /** items.json: the gaming sets and kits (Thieves' Tools, Herbalism Kit, …), which upstream keeps out of items-base.json. */
  items?: unknown;
}

interface PcCatalogImportReference {
  relation: PcCatalogRelationKind;
  target: { kind: PcCatalogKind; key: string };
  level?: number;
  grantsSubclass?: boolean;
}

export interface PcCatalogStoredSection extends PcCatalogSection {
  /** Positions of the references which must be visible for this section to be returned. */
  requires?: number[];
}

type PcCatalogStoredChoice =
  | Exclude<PcCatalogChoice, { kind: "lineage" | "variant" | "catalog" }>
  | (Omit<Extract<PcCatalogChoice, { kind: "lineage" | "variant" | "catalog" }>, "options"> & { positions: number[] });

export interface PcCatalogContent {
  sections: PcCatalogStoredSection[];
  prerequisites?: PcCatalogStoredSection[];
  prerequisiteRules?: PcPrerequisiteBranch[];
  metadata: PcCatalogMetadata;
  choices: PcCatalogStoredChoice[];
}

export interface PcCatalogImportRow {
  key: string;
  kind: PcCatalogKind;
  name: string;
  source: string;
  edition?: PcCatalogEdition;
  page?: number;
  level?: number;
  families: string[];
  content: PcCatalogContent;
  references: PcCatalogImportReference[];
  upstream: UpstreamRecord;
}

interface Diagnostic {
  label: string;
  message: string;
}

export interface PcCatalogImportPlan {
  rows: PcCatalogImportRow[];
  counts: Record<PcCatalogKind, number>;
  invalid: Diagnostic[];
  excluded: Diagnostic[];
  unresolved: Diagnostic[];
  cyclic: Diagnostic[];
  unsupported: Diagnostic[];
}

interface Identity {
  kind: PcCatalogKind;
  key: string;
  source: string;
  name: string;
  /** The level in the record or reference. A shared class feature has none of its own. */
  level?: number;
  /** One option for the feature of every class in the source (SHARED_CLASS_FEATURES). */
  shared?: true;
}

interface InputRow {
  identity: Identity;
  raw: UpstreamRecord;
  parent?: Identity;
  /** A shared class feature's printing: the class it was printed for, which is not its parent. */
  owner?: Identity;
  /** A merged shared class feature: the classes of all its printings. */
  owners?: Identity[];
  base?: InputRow;
  /** A record of psionics.json, which is converted as an optional feature. */
  psionic?: true;
  normalized: UpstreamRecord;
}

const CLASS_KINDS = ["class", "subclass", "classFeature", "subclassFeature"] as const;
/**
 * Class features that every class prints per level with the same rules. Each source's printings
 * become one option with no parent and no level, which the classes reference at each level they
 * gain it. Other repeated features (Extra Attack) keep one option per class and level.
 */
const SHARED_CLASS_FEATURES: ReadonlySet<string> = new Set(["ability score improvement", "epic boon"]);
const ASI_FEAT = "feat:ability score improvement|xphb";
/** The kind of option an upstream tag names. */
export const KIND_BY_TAG: ReadonlyMap<string, PcCatalogKind> = new Map([
  ...PC_CATALOG_KINDS.map(kind => [kind.toLowerCase(), kind] as const),
  ["race", "species"], ["subrace", "lineage"], ["optfeature", "optionalFeature"],
]);
const skills = [
  "acrobatics", "animal handling", "arcana", "athletics", "deception", "history", "insight", "intimidation",
  "investigation", "medicine", "nature", "perception", "performance", "persuasion", "religion",
  "sleight of hand", "stealth", "survival",
];

const text = (value: unknown): string | undefined => typeof value === "string" ? value.trim() || undefined : undefined;
const strings = (value: unknown): string[] => asArray(value).flatMap(value => text(value) ?? []);
const records = (value: unknown): UpstreamRecord[] => asArray(value).filter(isRecord);
const integer = (value: unknown, min = 1, max = 255): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
const compact = (value: string): string => value.trim().replace(/\s+/g, " ").toLowerCase();
const keyOf = (kind: PcCatalogKind, ...parts: Array<string | number>): string =>
  `${kind}:${parts.map(part => compact(String(part)).replace(/%/g, "%25").replace(/\|/g, "%7C")).join("|")}`;
const displayName = (value: string): string => value.replace(/;\s*/g, PC_NAMED_FORM_SEPARATOR);
/** The words a title leaves in lower case ("Strike of the Giants"), which `titleCase` capitalises. */
const SMALL_WORDS = /(?<= )(?:A|An|And|For|In|Of|On|Or|The|To)(?= )/g;
const titleLabel = (value: string): string => titleCase(value).replace(/(['’])S\b/g, "$1s");
const editionOf = (record: UpstreamRecord, source: string): PcCatalogEdition | undefined => {
  const edition = text(record.edition)?.toLowerCase();
  if (edition === "one" || edition === "2024") return "2024";
  if (edition === "classic" || edition === "2014") return "2014";
  switch (source.toUpperCase()) {
    case "XPHB": case "XDMG": case "XMM": return "2024";
    case "PHB": case "DMG": case "MM": return "2014";
    default: return undefined;
  }
};

function identityOf(kind: PcCatalogKind, row: UpstreamRecord, parent?: Identity): Identity | undefined {
  const source = text(row.source);
  const name = text(row.name) ?? (kind === "lineage" ? text(row.raceName) : undefined);
  if (!source || !name || name.length > 255 || source.length > 32) return undefined;
  const shortName = text(row.shortName);
  const className = text(row.className);
  const classSource = text(row.classSource);
  const subclassName = text(row.subclassShortName);
  const subclassSource = text(row.subclassSource);
  const level = integer(row.level, 1, 20);
  let key: string | undefined;
  let shared: true | undefined;
  switch (kind) {
    case "subclass":
      if (shortName && className && classSource) key = keyOf(kind, shortName, className, classSource, source);
      break;
    case "classFeature":
      if (SHARED_CLASS_FEATURES.has(compact(name))) {
        key = keyOf(kind, name, source);
        shared = true;
      } else if (className && classSource && level) key = keyOf(kind, name, className, classSource, level, source);
      break;
    case "subclassFeature":
      if (className && classSource && subclassName && subclassSource && level) {
        key = keyOf(kind, name, className, classSource, subclassName, subclassSource, level, source);
      }
      break;
    case "lineage":
      if (parent) key = keyOf(kind, name, parent.name, parent.source, source);
      break;
    default:
      // Feat variants use their own upstream name and source, and separately retain their parent.
      key = keyOf(kind, name, source);
  }
  return key && key.length <= 512 ? { kind, key, source, name, level, ...(shared ? { shared } : {}) } : undefined;
}

/** Mirrors the pinned 5etools UID field order, including the compound omitted-source defaults. */
function decodeUid(kind: PcCatalogKind, uid: string): Identity | undefined {
  const parts = uid.split("|").map(part => part.trim());
  const [name, className, classSource = ""] = parts;
  switch (kind) {
    case "subclass":
      return identityOf(kind, { name, shortName: name, className, classSource: classSource || "PHB", source: parts[3] || "PHB" });
    case "classFeature":
      return identityOf(kind, { name, className, classSource: classSource || "PHB", level: Number(parts[3]), source: parts[4] || classSource || "PHB" });
    case "subclassFeature":
      return identityOf(kind, {
        name, className, classSource: classSource || "PHB", subclassShortName: parts[3],
        subclassSource: parts[4] || "PHB", level: Number(parts[5]), source: parts[6] || parts[4] || "PHB",
      });
    default:
      return identityOf(kind, { name, source: parts[1] || "PHB" });
  }
}

function parentOf(kind: PcCatalogKind, row: UpstreamRecord): Identity | undefined {
  switch (kind) {
    case "subclass":
    case "classFeature":
      return identityOf("class", { name: row.className, source: row.classSource });
    case "subclassFeature":
      return identityOf("subclass", {
        name: row.subclassShortName, shortName: row.subclassShortName,
        className: row.className, classSource: row.classSource, source: row.subclassSource,
      });
    case "lineage":
      return identityOf("species", {
        name: row.raceName ?? (isRecord(row._copy) ? row._copy.raceName : undefined),
        source: row.raceSource ?? (isRecord(row._copy) ? row._copy.raceSource : undefined),
      });
    default:
      return undefined;
  }
}

/**
 * A printed choice that reprints leave empty offers what the left-out records were reprinted as: the College of Swords'
 * two styles are feats in the 2024 book, as are the 2014 feats the Rewarded and Ruined backgrounds name. A choice with
 * anything left to offer keeps its own list, and a saved answer is kept either way.
 */
function offerReprints(rows: PcCatalogImportRow[], index: ReadonlyMap<string, InputRow>, planned: ReadonlyMap<string, PcCatalogImportRow>): void {
  const reprints = (key: string): PcCatalogImportRow[] => {
    const input = index.get(key);
    if (!input || planned.has(key)) return [];
    return asArray(input.raw.reprintedAs).flatMap(value => planned.get(reprintTarget(input.identity.kind, value)?.key ?? "") ?? []);
  };
  for (const row of rows) {
    row.content.choices = row.content.choices.map((choice): PcCatalogStoredChoice => {
      if (choice.kind === "catalog") {
        if (!choice.positions.length || choice.positions.some(position => planned.has(row.references[position].target.key))) return choice;
        for (const position of choice.positions) {
          const [offered] = reprints(row.references[position].target.key);
          if (offered) row.references[position] = { ...row.references[position], target: { kind: offered.kind, key: offered.key } };
        }
        return choice;
      }
      if ((choice.kind !== "feat" && choice.kind !== "optionalFeature") || !choice.filter.families.length) return choice;
      const { kind, filter: { families, sources } } = choice;
      const fits = (kindOf: PcCatalogKind, source: string, held: readonly string[]) =>
        kindOf === kind && (!sources || sources.includes(source)) && held.some(family => families.includes(family));
      if (rows.some(other => fits(other.kind, other.source, other.families))) return choice;
      const offered = uniqueBy([...index].flatMap(([key, { identity, normalized }]) =>
        !planned.has(key) && fits(identity.kind, identity.source, strings(normalized.category ?? normalized.featureType)) ? reprints(key) : []),
      target => target.key);
      if (!offered.length) return choice;
      const positions = offered.map(target => row.references.push({ relation: "grant", target: { kind: target.kind, key: target.key } }) - 1);
      return { kind: "catalog", key: choice.key, label: choice.label, count: choice.count, level: choice.level, positions };
    });
  }
}

/** The catalog keys a record's `reprintedAs` names, by the record's kind. */
export function reprintKeys(kind: PcCatalogKind, reprintedAs: unknown): string[] {
  return asArray(reprintedAs).flatMap(value => reprintTarget(kind, value)?.key ?? []);
}

/** The option a `reprintedAs` entry names, or undefined for an item, a spell or a malformed entry. */
function reprintTarget(own: PcCatalogKind, value: unknown): Identity | undefined {
  const uid = text(isRecord(value) ? value.uid : value);
  const tag = text(isRecord(value) ? value.tag : undefined)?.toLowerCase();
  const kind = tag ? KIND_BY_TAG.get(tag) : own === "lineage" ? "species" : own;
  return uid && kind ? decodeUid(kind, uid) : undefined;
}

function reprintProjection(row: InputRow): UpstreamRecord {
  const reprintedAs = asArray(row.raw.reprintedAs).flatMap(value => {
    const uid = text(isRecord(value) ? value.uid : value);
    const tag = text(isRecord(value) ? value.tag : undefined)?.toLowerCase();
    if (uid && (tag === "item" || tag === "spell")) {
      const [name, source] = uid.split("|").map(part => part.trim());
      return name ? [`${name}|${source || (tag === "item" ? "DMG" : "PHB")}`] : [];
    }
    const target = reprintTarget(row.identity.kind, value);
    return target ? [`${target.name}|${target.source}`] : [];
  });
  return { source: row.identity.source, reprintedAs };
}

function readRows(inputs: PcCatalogInputs, plan: PcCatalogImportPlan): InputRow[] {
  const rows: InputRow[] = [];
  const read = (data: unknown, file: string, fields: ReadonlyArray<readonly [PcCatalogKind, string]>, required?: string) => {
    if (!isRecord(data)) {
      plan.invalid.push({ label: file, message: "Expected a JSON object." });
      return;
    }
    for (const [kind, field] of fields) {
      const list = data[field];
      if (list === undefined && field !== required) continue;
      if (!Array.isArray(list)) {
        plan.invalid.push({ label: file, message: `Expected "${field}" to be an array.` });
        continue;
      }
      list.forEach((raw: unknown, index: number) => {
        const parent = isRecord(raw) ? parentOf(kind, raw) : undefined;
        const identity = isRecord(raw) ? identityOf(kind, raw, parent) : undefined;
        if (!identity || !isRecord(raw)) {
          plan.invalid.push({ label: `${file} ${field}[${index}]`, message: "Missing or invalid option identity." });
          return;
        }
        if (identity.shared) rows.push({ identity, raw, owner: parent, normalized: raw });
        else rows.push({ identity, raw, parent, normalized: raw });
      });
    }
  };
  for (const { file, data } of inputs.classFiles) {
    if (isRecord(data) && !CLASS_KINDS.some(kind => Object.hasOwn(data, kind))) {
      plan.invalid.push({ label: file, message: "Expected class, subclass, or feature rows." });
      continue;
    }
    read(data, file, CLASS_KINDS.map(kind => [kind, kind]));
  }
  read(inputs.races, "races.json", [["species", "race"], ["lineage", "subrace"]], "race");
  read(inputs.backgrounds, "backgrounds.json", [["background", "background"]], "background");
  read(inputs.feats, "feats.json", [["feat", "feat"]], "feat");
  read(inputs.optionalFeatures, "optionalfeatures.json", [["optionalFeature", "optionalfeature"]], "optionalfeature");
  if (inputs.psionics !== undefined) {
    const start = rows.length;
    read(inputs.psionics, "psionics.json", [["optionalFeature", "psionic"]], "psionic");
    for (const row of rows.slice(start)) row.psionic = true;
  }
  return rows;
}

function resolveRows(rows: InputRow[], filter: SourceFilter, plan: PcCatalogImportPlan): void {
  for (const kind of PC_CATALOG_KINDS) {
    const group = rows.filter(row => row.identity.kind === kind);
    const result = resolveCopies(group.map(row => row.raw), row => identityOf(kind, row, parentOf(kind, row))?.key ?? "");
    result.records.forEach((data, index) => {
      if (data) group[index].normalized = data;
    });
    for (const { index, kind, error } of result.failures) {
      const row = group[index];
      if (!filter.reject(reprintProjection(row))) plan[kind].push({ label: row.identity.key, message: error });
    }
  }

  const species = new Map(rows.filter(row => row.identity.kind === "species").map(row => [row.identity.key, row]));
  for (const row of rows) {
    if (row.identity.kind !== "lineage" || !row.parent) continue;
    const base = species.get(row.parent.key);
    if (base) row.normalized = mergeLineage(base.normalized, row.normalized);
  }
}

function mergeLineage(base: UpstreamRecord, lineage: UpstreamRecord): UpstreamRecord {
  const merged = { ...base, ...lineage };
  const entries = [...asArray(base.entries)];
  for (const entry of asArray(lineage.entries)) {
    const override = isRecord(entry) && isRecord(entry.data) ? text(entry.data.overwrite) : undefined;
    const index = override ? entries.findIndex(candidate => isRecord(candidate) && compact(text(candidate.name) ?? "") === compact(override)) : -1;
    if (index < 0) entries.push(entry);
    else entries[index] = entry;
  }
  merged.entries = entries;
  const overwrite = isRecord(lineage.overwrite) ? lineage.overwrite : {};
  for (const field of ["skillProficiencies", "languageProficiencies", "traitTags"]) {
    if (!overwrite[field] && base[field] && lineage[field]) {
      merged[field] = field === "traitTags" ? [...asArray(base[field]), ...asArray(lineage[field])] : [{
        ...Object.assign({}, ...records(base[field])),
        ...Object.assign({}, ...records(lineage[field])),
      }];
    }
  }
  if (lineage.ability && base.ability && !overwrite.ability && records(base.ability).length === records(lineage.ability).length) {
    merged.ability = records(base.ability).map((entry, index) => ({ ...entry, ...records(lineage.ability)[index] }));
  }
  delete merged._versions;
  if (lineage._versions) merged._versions = lineage._versions;
  if (!lineage.edition && compact(text(base.source) ?? "") !== compact(text(lineage.source) ?? "")) delete merged.edition;
  return merged;
}

// The class and level parts of a shared feature's printings: an "{@i 4th-level Expert feature}"
// header, "You gain this feature again at Fighter levels 6, 8, …", "When you reach 4th level, …" and
// a class's pick, "{@feat Boon of Fate|XPHB} is recommended.".
const PRINTING_HEADER = /^\{@i [^{}]*\bfeature\}$/i;
const REPEAT_NOTE = /\s*You gain this feature again at [^.]*\./g;
const RECOMMENDATION = /\s*\{@feat [^{}]*\} is recommended\./g;
const LEVEL_LEAD = /^(?:When you reach|At) \d+(?:st|nd|rd|th) level(?:,? and again at (?:\d+(?:st|nd|rd|th),? (?:and )?)+level)?, /i;

function classNeutralEntries(entries: unknown): unknown[] {
  return asArray(entries).flatMap(entry => {
    if (typeof entry !== "string") return [entry];
    if (PRINTING_HEADER.test(entry.trim())) return [];
    const neutral = entry.replace(REPEAT_NOTE, "").replace(RECOMMENDATION, "").replace(LEVEL_LEAD, "").trim();
    if (neutral === entry) return [entry];
    return neutral ? [neutral.charAt(0).toUpperCase() + neutral.slice(1)] : [];
  });
}

/**
 * One option from a shared feature's printings. Its text is the most common class-neutral text among
 * the printings of the classes the import keeps (all printings when it keeps none of them), so it
 * does not depend on the order of the class files.
 */
function mergeSharedFeature(printings: InputRow[], keepsClass: (owner: Identity) => boolean): InputRow {
  const order = (row: InputRow) => `${row.owner?.key ?? ""}|${String(row.identity.level ?? 0).padStart(2, "0")}`;
  const sorted = [...printings].sort((a, b) => order(a).localeCompare(order(b)));
  const kept = sorted.filter(row => !row.owner || keepsClass(row.owner));
  const pool = kept.length ? kept : sorted;
  // A sidekick's printing speaks of "the sidekick": any other class's sentence serves both.
  const neutral = pool.filter(row => !JSON.stringify(row.normalized.entries ?? []).match(/\bsidekick\b/i));
  const candidates = neutral.length ? neutral : pool;
  const texts = candidates.map(row => JSON.stringify(classNeutralEntries(row.normalized.entries)));
  const counts = new Map<string, number>();
  for (const value of texts) counts.set(value, (counts.get(value) ?? 0) + 1);
  const best = texts.reduce((winner, value) => (counts.get(value) ?? 0) > (counts.get(winner) ?? 0) ? value : winner);
  const chosen = candidates[texts.indexOf(best)];
  // The class, its level and its page belong to one printing.
  const normalized: UpstreamRecord = { ...chosen.normalized, entries: JSON.parse(best) as unknown };
  for (const field of ["className", "classSource", "level", "page"]) delete normalized[field];
  return {
    identity: { ...chosen.identity, level: undefined },
    raw: { name: chosen.identity.name, source: chosen.identity.source, printings: pool.map(row => row.raw) },
    owners: sorted.flatMap(row => row.owner ?? []),
    normalized,
  };
}

function substituteVariables(value: unknown, variables: UpstreamRecord): unknown {
  if (typeof value === "string") return value.replace(/\{\{([^}]+)\}\}/g, (match: string, key: string) => text(variables[key]) ?? match);
  if (Array.isArray(value)) return value.map(entry => substituteVariables(entry, variables));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, substituteVariables(entry, variables)]));
  return value;
}

function expandVersions(row: InputRow, plan: PcCatalogImportPlan, filter: SourceFilter): InputRow[] {
  const { _versions, ...base } = row.normalized;
  const variants: InputRow[] = [];
  for (const version of asArray(_versions)) {
    const template = isRecord(version) && isRecord(version._abstract) ? version._abstract : undefined;
    const overrides = template && isRecord(version) ? asArray(version._implementations) : [version];
    for (const implementation of overrides) {
      const variables = isRecord(implementation) && isRecord(implementation._variables) ? implementation._variables : {};
      const expanded = substituteVariables(template, variables);
      const data = isRecord(expanded) && isRecord(implementation) ? { ...expanded, ...implementation } : implementation;
      if (!isRecord(data)) {
        if (filter.keepsSource(row.identity.source)) plan.invalid.push({ label: row.identity.key, message: "Malformed version." });
        continue;
      }
      const versionKind = row.identity.kind === "species" ? "lineage" : row.identity.kind;
      const parent = row.identity.kind === "lineage" ? row.parent : row.identity;
      const versionSource = text(data.source) ?? row.identity.source;
      const overridesWithSource = { ...data, source: versionSource };
      // Chromatic Dragonborn puts its resistance in the template variables, unlike Gem and Metallic.
      if (row.identity.key === "species:dragonborn (chromatic)|ftd" && data.resist === undefined && Array.isArray(variables.resist)) {
        Object.assign(overridesWithSource, { resist: variables.resist });
      }
      const identity = identityOf(versionKind, { ...base, ...overridesWithSource, name: data.name }, parent);
      if (!identity || identity.key === row.identity.key) {
        if (filter.keepsSource(versionSource)) plan.invalid.push({ label: row.identity.key, message: "Invalid version identity." });
        continue;
      }
      const { _mod, _preserve, _templates, ...overridesToCopy } = overridesWithSource as UpstreamRecord;
      const copy = { ...overridesToCopy, _copy: { name: base.name, _mod, _templates, _preserve: _preserve ?? { "*": true } } };
      const resolved = resolveCopies([base, copy], candidate => candidate === copy ? "version" : "base", ITEM_COPY_PROFILE);
      const failure = resolved.failures[0];
      if (failure && filter.keepsSource(versionSource)) plan[failure.kind].push({ label: identity.key, message: failure.error });
      variants.push({
        identity, raw: { base: row.raw, version, implementation: template ? implementation : undefined },
        parent: row.identity, base: row,
        normalized: resolved.records[1] ?? { ...base, ...overridesToCopy },
      });
    }
  }
  return variants;
}

/** One printed option: what a mention of it can open. */
export interface PcOptionPrinting {
  key: string;
  kind: PcCatalogKind;
  /** The name and book the option is stored under. */
  name: string;
  source: string;
  /** Whether a whole import stores it. */
  kept: boolean;
  /** The keys of the options that replace it. */
  reprints: string[];
  /** The species a lineage is printed for. */
  species?: string;
}

/**
 * Every option the files print, for the lookup of mentions. Which of them an import stores also depends on what other
 * options name (a feature of a left-out class, a subclass printed for two classes), so this converts them all; that
 * takes about half a second.
 */
export function readPcOptionPrintings(inputs: PcCatalogInputs, filter: SourceFilter): PcOptionPrinting[] {
  const { rows } = buildPcCatalogImportPlan(inputs, filter.wholeCatalog);
  const kept = new Map(rows.map(row => [row.key, row]));
  const printings = new Map<string, PcOptionPrinting>();
  for (const input of readRows(inputs, { rows: [], counts: {} as PcCatalogImportPlan["counts"], invalid: [], excluded: [], unresolved: [], cyclic: [], unsupported: [] })) {
    const { key, kind, name, source } = input.identity;
    if (printings.has(key)) continue;
    printings.set(key, {
      key, kind, name: displayName(name), source, kept: kept.has(key),
      reprints: reprintKeys(input.identity.kind, input.raw.reprintedAs),
      ...(kind === "lineage" && input.parent ? { species: input.parent.name } : {}),
    });
  }
  // The versions a record holds (Magic Initiate; Cleric) are options of their own.
  for (const { key, kind, name, source } of rows) {
    if (!printings.has(key)) printings.set(key, { key, kind, name, source, kept: true, reprints: [] });
  }
  return [...printings.values()];
}

/**
 * The keys an option mention can mean, best first: `{@feat Alert}`, `{@classFeature Rage|Barbarian|XPHB|1}`. A name
 * without its book is the revised printing, else the 2014 Player's Handbook's, which upstream means then. A class
 * mention that goes on to a subclass (`{@class Cleric|PHB|War|War|PHB}`) means the subclass.
 */
export function mentionedPcOptionKeys(tag: string, body: string, revisedBooks: Iterable<string>): string[] {
  const kind = KIND_BY_TAG.get(tag);
  if (!kind) return [];
  const [name = "", source = "", , subclass = "", subclassSource = ""] = body.split("|").map(part => part.trim());
  const keysOf = (kind: PcCatalogKind, ...uids: string[]) => uids.flatMap(uid => decodeUid(kind, uid)?.key ?? []);
  if (kind === "class" && subclass) return keysOf("subclass", [subclass, name, source, subclassSource].join("|"));
  const bookless = ["class", "feat", "species", "background"].includes(kind) && !source;
  return keysOf(kind, ...(bookless ? [...revisedBooks].map(book => `${name}|${book}`) : []), body);
}

/** The item lists finite training values come from, read once per import. */
interface TrainingPools {
  tools: ChoicePools;
  weapons: WeaponPools;
  statblock: EmbeddedStatblock;
  links: TextLinks;
}

type FeatureList = OptionList & { grantsAll: boolean };

type NormalizeContext = {
  row: PcCatalogImportRow;
  pools: ChoicePools;
  weapons: WeaponPools;
  statblock: EmbeddedStatblock;
  /** What the mentions of a section text open. */
  links: TextLinks;
  /** The edition whose tool, language and weapon lists the option's choices use (pcChoicePools.editionOf). */
  poolEdition?: PcCatalogEdition;
  /** The option's rendered rules text, which names a literal "other" language. */
  paragraphs: () => string[];
  /** Its list items with a single `entry` ("Languages: Choose one of Elvish, Giant, or Kraul"), as `name entry`. */
  itemLines: () => string[];
  inferSpellChoices: boolean;
  unsupported: (message: string) => void;
  invalid: (message: string) => void;
  /** `level`: the level a grant is given at, when its target names none. */
  reference: (relation: PcCatalogRelationKind, kind: PcCatalogKind, uid: unknown, options?: { progression?: boolean; grantsSubclass?: boolean; level?: number }) => number | undefined;
  /** The feature's `options` entries made only of linked options, for the progression check. */
  optionLists: FeatureList[];
  /** The rules-text spell prompt a reviewed school award replaces (catalogAwards.schoolAwards), with its warning. */
  supersededChoice?: string;
  /** The style feats a level offers instead of a Fighting Style feat, as printed below its text. */
  styleLinks: string[];
};

/** Reviewed awards computed once for the whole plan, before any row is normalized. */
interface CatalogAwards {
  /** The weapon-kind vocabulary mastery choices offer, and its melee part for the classes that print only that. */
  masteryKinds: PcCatalogValue[];
  meleeMasteryKinds: PcCatalogValue[];
  /** Paired school subclasses: their book choices and the `additionalSpells` left for ordinary processing. */
  schools: ReadonlyMap<string, NonNullable<ReturnType<typeof schoolAwards>>>;
  /** Savant feature key → the inferred prompt key its subclass's book choices replace. */
  superseded: ReadonlyMap<string, string>;
  /** Shared dice features reached by a copy whose resolved column differs, with those copies' keys. */
  diceConflicts: ReadonlyMap<string, string[]>;
}

const NO_AWARDS: CatalogAwards = { masteryKinds: [], meleeMasteryKinds: [], schools: new Map(), superseded: new Map(), diceConflicts: new Map() };

/** The keys a class or subclass progression lists, decoded exactly. */
function progressionKeys(raw: UpstreamRecord, kind: "classFeature" | "subclassFeature"): string[] {
  return asArray(raw[`${kind}s`]).flatMap(entry => {
    const uid = isRecord(entry) ? entry[kind] : entry;
    const key = typeof uid === "string" ? decodeUid(kind, uid)?.key : undefined;
    return key ? [key] : [];
  });
}

function catalogAwards(inputs: PcCatalogInputs, index: ReadonlyMap<string, InputRow>, kept: ReadonlySet<string>): CatalogAwards {
  const resolved = (key: string) => kept.has(key) ? index.get(key)?.normalized : undefined;
  const keptOf = (kind: PcCatalogKind) => [...kept].flatMap(key => {
    const input = index.get(key);
    return input?.identity.kind === kind ? [input] : [];
  });
  const subclasses = keptOf("subclass");
  // Every result first: a copy compares with its original's unchanged record, whichever runs first.
  const paired = new Map(subclasses.flatMap(input => {
    const result = schoolAwards(input.identity.key, resolved);
    return result ? [[input.identity.key, result] as const] : [];
  }));
  // A Savant feature shared by a paired subclass and one that did not pair (a changed copy) keeps its prompt on
  // both: the original and the copy must agree before the shared feature loses it.
  const features = new Map(subclasses.map(input => [input.identity.key, progressionKeys(input.normalized, "subclassFeature")]));
  for (let changed = true; changed;) {
    changed = false;
    for (const key of [...paired.keys()]) {
      const own = new Set(features.get(key));
      if (subclasses.some(other => !paired.has(other.identity.key) && features.get(other.identity.key)!.some(feature => own.has(feature)))) {
        paired.delete(key);
        changed = true;
      }
    }
  }
  const superseded = new Map([...paired.values()].map(({ superseded }) => [superseded.featureKey, superseded.choiceKey]));

  // A copy of the dice owner that reaches the same feature row but resolves another column keeps the dice as text.
  const classes = keptOf("class");
  const quiet = () => undefined;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const diceConflicts = new Map(Object.entries(FEATURE_DICE_COLUMNS).flatMap(([featureKey, { owner, column }]) => {
    const expected = diceColumn(index.get(owner)?.normalized, column, quiet);
    const conflicting = classes.filter(input => input.identity.key !== owner &&
      progressionKeys(input.normalized, "classFeature").includes(featureKey) &&
      !same(diceColumn(input.normalized, column, quiet), expected)).map(input => input.identity.key);
    return conflicting.length ? [[featureKey, conflicting] as const] : [];
  }));
  return { masteryKinds: masteryKinds(inputs.itemsBase), meleeMasteryKinds: masteryKinds(inputs.itemsBase, true), schools: paired, superseded, diceConflicts };
}

function valuesOf(list: string[], names?: Readonly<Record<string, string>>): PcCatalogValue[] {
  return uniqueBy(list.map(value => ({ value, label: names?.[value] ?? titleLabel(value) })), option => option.value);
}

function resilientSave(raw: UpstreamRecord, row: PcCatalogImportRow) {
  if (!records(raw.ability).some(entry => isRecord(entry.choose))) return undefined;
  if (row.key === "feat:resilient|xphb") return "untrained";
  if (row.key === "feat:resilient|phb") return "any";
  return undefined;
}

function abilityChoices(raw: UpstreamRecord, context: NormalizeContext): void {
  const { row } = context;
  if (row.key === ASI_FEAT) {
    // The two unweighted forms on this feat are alternatives, just like a background's weighted ones.
    row.content.choices.push({
      kind: "weightedAbility", key: "ability-1", label: "Ability score increases", values: valuesOf(Object.keys(ABILITY_NAMES), ABILITY_NAMES),
      distributions: [[2], [1, 1]], ceiling: 20,
    });
    return;
  }
  const linkedSave = resilientSave(raw, row);
  // A feat or background increase stops at 20 unless it prints its own maximum (an Epic Boon's 30).
  const printedDefault = row.kind === "feat" || row.kind === "background" ? 20 : undefined;
  const dragonmark = row.key === "feat:potent dragonmark|efa";
  const weighted = new Map<string, Extract<PcCatalogChoice, { kind: "weightedAbility" }>>();
  const fixed: NonNullable<PcCatalogMetadata["abilityIncreases"]> = [];
  records(raw.ability).forEach((entry, index) => {
    const choice = isRecord(entry.choose) ? entry.choose : undefined;
    const key = dragonmark ? "dragonmark-ability" : `ability-${index + 1}`;
    const ceiling = linkedSave || dragonmark ? 20 : integer(entry.max, 1, 30) ?? printedDefault;
    const limit = ceiling ? { ceiling } : {};
    if (choice) {
      const distribution = isRecord(choice.weighted) ? choice.weighted : undefined;
      const from = strings((distribution ?? choice).from).filter(value => Object.hasOwn(ABILITY_NAMES, value));
      if (distribution) {
        const weights = asArray(distribution.weights).map(value => integer(value, 1, 30));
        if (!weights.length || !weights.every(weight => weight !== undefined) || weights.length > from.length) {
          context.unsupported("Unsupported weighted ability distribution.");
          return;
        }
        const group = [...from].sort().join(",");
        const existing = weighted.get(group);
        if (existing) existing.distributions.push(weights);
        else {
          const definition: Extract<PcCatalogChoice, { kind: "weightedAbility" }> = {
            kind: "weightedAbility", key, label: "Ability score increases", values: valuesOf(from, ABILITY_NAMES), distributions: [weights], ...limit,
          };
          weighted.set(group, definition);
          row.content.choices.push(definition);
        }
      } else {
        const count = integer(choice.count) ?? 1;
        if (from.length < count) context.unsupported("Unsupported ability choice.");
        else row.content.choices.push({
          kind: "ability", key, label: linkedSave ? "Ability score and saving throw proficiency" : dragonmark ? "Dragonmark spellcasting ability" : "Ability score increase",
          count, values: valuesOf(from, ABILITY_NAMES), amount: integer(choice.amount, 1, 30) ?? 1, ...limit, ...(linkedSave ? { linkedSave } : {}),
        });
      }
    }
    for (const [ability, amount] of Object.entries(entry)) {
      if (Object.hasOwn(ABILITY_NAMES, ability) && typeof amount === "number" && Number.isInteger(amount)) fixed.push({ ability, amount, ...limit });
    }
  });
  if (fixed.length) row.content.metadata.abilityIncreases = fixed;
}

const PROFICIENCY_FIELDS = [
  ["skill", "skillProficiencies", "skills"], ["tool", "toolProficiencies", "tools"],
  ["weapon", "weaponProficiencies", "weapons"], ["armor", "armorProficiencies", "armor"],
  ["language", "languageProficiencies", "languages"], ["save", "savingThrowProficiencies", "savingThrows"],
] as const;

/**
 * The values an `any…` tool or language key picks from, in the option's edition (pcChoicePools). An option of
 * an unknown source reads the 2024 lists and says so once.
 */
function poolFor(kind: string, value: string, context: NormalizeContext): PcCatalogValue[] | undefined {
  const values = pooledValues(kind, value, { row: { edition: context.poolEdition }, pools: context.pools });
  if (values && !context.poolEdition) context.unsupported(`Unknown edition of source ${context.row.source}: the 2024 lists are offered.`);
  return values;
}

const POOL_PHRASES: Record<string, string> = {
  anyMusicalInstrument: "musical instrument", anyArtisansTool: "artisan's tool", anyGamingSet: "gaming set", anyStandard: "standard language",
};

/** Upstream names a tool category where its text means "one of these" (SCAG p148: "a gaming set"), by the pool it asks from. */
const TOOL_CATEGORIES: Readonly<Record<string, string>> = {
  "gaming set": "anyGamingSet", "musical instrument": "anyMusicalInstrument", anyartisanstool: "anyArtisansTool",
};
const toolCategory = (name: string): string | undefined => TOOL_CATEGORIES[name.toLowerCase()];

/** "If you already have proficiency in it, you gain Expertise in it" (XPHB p205), by catalog key. */
const SKILL_UPGRADES = new Set(["feat:keen mind|xphb", "feat:observant|xphb"]);

/** Tool picks whose text also offers an extra language instead (PHB p133, Guild Merchant), by catalog key. */
const OR_A_LANGUAGE = new Set(["background:variant guild artisan (guild merchant)|phb"]);

/** The label of alternatives merged into one pick, naming every pool ("Choose 1 artisan's tool or musical instrument"). The key and values stay those of the first pool. */
function mergedLabel(kind: string, count: number, poolKeys: string[]): string {
  const names = [...new Set(poolKeys.map(key => POOL_PHRASES[key]))];
  return names.every(Boolean) && names.length > 1 ? `Choose ${count} ${names.join(" or ")}` : `Choose ${kind} proficiencies`;
}

/** `{@item hand crossbow|phb|hand crossbows}` or `battleaxe|phb` as a name and source. */
function itemUid(entry: string): [string, string | undefined] {
  const tagged = /\{@item ([^|}]+)(?:\|([^|}]*))?[^}]*\}/i.exec(entry);
  const [value, source] = (tagged ? `${tagged[1]}|${tagged[2] ?? ""}` : entry).split("|");
  return [value.trim(), source?.trim() || undefined];
}

/** One listed value of a non-skill choice as a typed answer (`language:elvish`, `save:wis`), a tool as its pool's value. */
function typedValue(kind: PcCatalogProficiency["kind"], entry: string, context: NormalizeContext): PcCatalogValue | undefined {
  const [name] = itemUid(entry);
  if (!name) return undefined;
  if (kind === "save") {
    const ability = Object.hasOwn(ABILITY_NAMES, name.toLowerCase()) ? name.toLowerCase() : undefined;
    return ability ? { category: "save", value: `save:${ability}`, label: ABILITY_NAMES[ability] } : undefined;
  }
  if (kind === "skill") {
    const skill = compact(name);
    return skills.includes(skill) ? { category: "skill", value: `skill:${skill}`, label: titleLabel(skill) } : undefined;
  }
  const value = `${kind}:${pcTrainingKey(name)}`;
  if (kind === "tool") {
    const pooled = poolFor("tool", "any", context)?.find(candidate => candidate.value === value);
    if (pooled) return pooled;
  }
  return { category: kind, value, label: titleLabel(name) };
}

/** A typed fallback for training the catalog cannot list: the answer is written to `kind` (design §2). */
function manualTraining(
  context: NormalizeContext, key: string, kind: PcCatalogProficiency["kind"], count: number, label: string, text: string, phase?: "starting" | "multiclass",
): void {
  // A class's starting or multiclass training is asked only in that context (02-R12).
  context.row.content.choices.push({ kind: "manual", key, label, text, training: { kind, count }, ...(phase ? { context: phase } : {}) });
}

const LANGUAGE_FALLBACK = "Choose the other language this option names.";

function normalizeProficiencies(raw: UpstreamRecord, context: NormalizeContext, phase?: "starting" | "multiclass"): PcCatalogProficiency[] {
  const proficiencies: PcCatalogProficiency[] = [];
  for (const [kind, field, alternate] of PROFICIENCY_FIELDS) {
    if (kind === "language" && !phase && Object.hasOwn(CURATED_LANGUAGES, context.row.key)) {
      proficiencies.push(...CURATED_LANGUAGES[context.row.key](context));
      continue;
    }
    if (kind === "language" && !phase && printsBookLanguages(raw, context.row)) {
      proficiencies.push(...commonAndOne(context));
      continue;
    }
    if (kind === "save" && !phase && resilientSave(raw, context.row)) continue;
    const entries = asArray(raw[field] ?? raw[alternate]);
    if (kind === "tool" && !phase && Object.hasOwn(TOOL_PACKAGES, context.row.key)) {
      proficiencies.push(...toolPackages(pairedKinds(entries), TOOL_PACKAGES[context.row.key], context));
      continue;
    }
    // Upstream lists alternatives as separate entries ("artisan's tools or a musical instrument"): one pick over their union.
    const anyPick = (entry: unknown): [string, number] | undefined => {
      const keys = isRecord(entry) ? Object.entries(entry) : [];
      const [value, count] = keys.length === 1 ? keys[0] : [];
      return value && typeof count === "number" && integer(count) && poolFor(kind, value, context)?.length ? [value, count] : undefined;
    };
    const picks = entries.map(anyPick);
    const alternatives = picks.map((pick, index) => (pick ? index : -1)).filter(index => index >= 0);
    const merged = alternatives.length > 1 && picks.every(pick => !pick || pick[1] === picks[alternatives[0]]![1]) ? alternatives : [];
    // The languages the option lists by name, which "other" is not one of.
    const listedLanguages = kind === "language" ? entries.flatMap(entry => isRecord(entry)
      ? Object.entries(entry).flatMap(([value, enabled]) => enabled === true && value !== "other" ? [value]
        : value === "choose" && isRecord(enabled) ? strings(enabled.from).filter(name => name !== "other") : [])
      : []) : [];
    const other = () => otherLanguage([...context.paragraphs(), ...context.itemLines()], listedLanguages);
    entries.forEach((entry, index) => {
      const add = (uid: string) => {
        const [value, source] = itemUid(uid);
        if (!value) return;
        const label = kind === "save" ? ABILITY_NAMES[value] ?? titleLabel(value) : titleLabel(value);
        proficiencies.push({ kind, value, ...(source ? { source } : {}), label });
      };
      if (typeof entry === "string") {
        add(entry);
        return;
      }
      if (!isRecord(entry)) return;
      const prefix = [phase, kind, index + 1].filter(Boolean).join("-");
      if (merged.includes(index)) {
        if (index !== merged[0]) return;
        const [first, count] = picks[index]!;
        const values = uniqueBy(merged.flatMap(position => poolFor(kind, picks[position]![0], context) ?? []), value => value.value);
        if (values.length >= count) {
          context.row.content.choices.push({ kind: "proficiency", key: `${prefix}-${first}`, label: mergedLabel(kind, count, merged.map(position => picks[position]![0])), context: phase, count, values });
          return;
        }
      }
      // An optional rule (TCE firearms) is opt-in: nothing is granted, and the player can type it.
      if (entry.optional === true) {
        const name = text(entry.proficiency) ?? kind;
        manualTraining(context, `${prefix}-optional`, kind, 1, `Optional ${name} proficiency`, `If your table uses it, add ${name} proficiency.`, phase);
        return;
      }
      for (const [value, enabled] of Object.entries(entry)) {
        const filter = isRecord(enabled) ? text(enabled.fromFilter) : undefined;
        if (enabled === true && kind === "language" && value === "other") {
          const name = other();
          if (name) proficiencies.push({ kind, value: pcTrainingKey(name), label: name });
          else {
            manualTraining(context, `${prefix}-other`, "language", 1, "Other language", LANGUAGE_FALLBACK, phase);
            context.unsupported("The \"other\" language is not named in the rules text.");
          }
        } else if (enabled === true && kind === "tool" && toolCategory(value)) {
          const pool = toolCategory(value)!;
          const values = poolFor(kind, pool, context);
          if (values?.length) context.row.content.choices.push({ kind: "proficiency", key: `${prefix}-${pool}`, label: `Choose 1 ${POOL_PHRASES[pool]}`, context: phase, count: 1, values });
          else context.unsupported(`Unsupported ${kind} proficiency choice.`);
        } else if (enabled === true) {
          add(value);
        } else if (filter !== undefined && kind === "weapon" && (value === "all" || value === "choose")) {
          const parsed = parseWeaponFilter(filter);
          const values = parsed && weaponsMatching(context.weapons, context.poolEdition ?? "2024", parsed);
          const count = value === "choose" && isRecord(enabled) ? integer(enabled.count) ?? 1 : undefined;
          if (!values?.length || (count !== undefined && values.length < count)) context.unsupported(`Unsupported weapon filter "${filter}".`);
          else if (count === undefined) {
            for (const weapon of values) proficiencies.push({ kind, value: weapon.label.toLowerCase(), label: weapon.label, ...(weapon.item?.source ? { source: weapon.item.source } : {}) });
          } else context.row.content.choices.push({ kind: "proficiency", key: prefix, label: "Choose weapon proficiencies", context: phase, count, values });
        } else if (value === "choose" && isRecord(enabled) || value === "any" && kind === "skill") {
          const count = isRecord(enabled) ? integer(enabled.count) ?? 1 : integer(enabled);
          if (kind === "skill") {
            const values = valuesOf(isRecord(enabled) ? strings(enabled.from) : skills);
            if (count && values.length >= count) {
              context.row.content.choices.push({ kind: "skill", key: prefix, label: "Choose skill proficiencies", context: phase, count, values,
                ...(SKILL_UPGRADES.has(context.row.key) ? { upgrade: true as const } : {}) });
            } else context.unsupported(`Unsupported ${kind} proficiency choice.`);
            continue;
          }
          const from = isRecord(enabled) ? strings(enabled.from) : [];
          // A listed "other" the text does not name leaves the list incomplete: the player types the pick (02-R8).
          if (kind === "language" && from.includes("other") && !other()) {
            const named = from.filter(name => name !== "other").map(titleLabel);
            manualTraining(context, `${prefix}-other`, "language", count ?? 1, "Choose a language",
              `Choose ${count ?? 1} of ${[...named, "the other language this option names"].join(", ")}.`, phase);
            context.unsupported("The \"other\" language is not named in the rules text.");
            continue;
          }
          const named = from.flatMap(name => name !== "other" ? [name] : kind === "language" ? other() ?? [] : []);
          const categories = kind === "tool" ? named.flatMap(name => toolCategory(name) ?? []) : [];
          const values = uniqueBy([
            // A category is its tools; with none imported it stays the category itself, so the pick is not lost.
            ...named.flatMap(name => {
              const pool = kind === "tool" ? toolCategory(name) : undefined;
              const tools = pool ? poolFor(kind, pool, context) : undefined;
              return tools?.length ? tools : typedValue(kind, name, context) ?? [];
            }),
            ...kind === "tool" && OR_A_LANGUAGE.has(context.row.key) ? poolFor("language", "anyStandard", context) ?? [] : [],
          ], entry => entry.value);
          if (count && values.length >= count) {
            const label = OR_A_LANGUAGE.has(context.row.key) && kind === "tool" ? "Choose 1 artisan's tool, navigator's tools or a language"
              : categories.length && categories.length === named.length ? `Choose ${count} ${categories.map(pool => POOL_PHRASES[pool]).join(" or ")}`
              : `Choose ${kind} proficiencies`;
            context.row.content.choices.push({ kind: "proficiency", key: prefix, label, context: phase, count, values });
          } else context.unsupported(`Unsupported ${kind} proficiency choice.`);
        } else if (integer(enabled) && (poolFor(kind, value, context)?.length ?? 0) >= integer(enabled)!) {
          const values = poolFor(kind, value, context)!;
          context.row.content.choices.push({ kind: "proficiency", key: `${prefix}-${value}`, label: `Choose ${kind} proficiencies`, context: phase, count: integer(enabled)!, values });
        } else if (enabled) {
          const label = titleCase(value);
          const count = integer(enabled) ?? 1;
          const text = `Choose ${typeof enabled === "number" ? `${enabled} ` : ""}${label.toLowerCase()} (${kind}).`;
          // A count of a kind the lists cannot name is typed by the player into that destination.
          if (typeof enabled === "number") manualTraining(context, `${prefix}-${value}`, kind, count, label, text, phase);
          else context.row.content.choices.push({ kind: "manual", key: `${prefix}-${value}`, label, text, ...(phase ? { context: phase } : {}) });
          context.unsupported(`Manual ${kind} proficiency choice "${value}".`);
        }
      }
    });
  }
  if (!phase) mixedChoices(raw, context);
  return uniqueBy(proficiencies, ({ kind, value, source, branch }) => `${kind}|${value}|${source ?? ""}|${branch?.alternativeId ?? ""}`);
}

/**
 * Tool packages a background lists as alternatives, by the printed table that names each one (ERLW House Agent, p. 53:
 * "Two proficiencies from the House Tool Proficiencies table"). Each package is matched to its row by its exact tools, never
 * by position: Orien prints Deneith's tools, so 13 houses share 12 upstream packages.
 */
const TOOL_PACKAGES: Readonly<Record<string, { groupId: string; label: string; rows: ReadonlyArray<readonly [string, readonly string[]]> }>> = {
  "background:house agent|erlw": {
    groupId: "house", label: "Your house",
    rows: [
      ["Cannith", ["alchemist's supplies", "tinker's tools"]],
      ["Deneith", ["anyGamingSet", "vehicles (land)"]],
      ["Ghallanda", ["brewer's supplies", "cook's utensils"]],
      ["Jorasco", ["alchemist's supplies", "herbalism kit"]],
      ["Kundarak", ["thieves' tools", "tinker's tools"]],
      ["Lyrandar", ["navigator's tools", "vehicles (air)", "vehicles (water)"]],
      ["Medani", ["disguise kit", "thieves' tools"]],
      ["Orien", ["anyGamingSet", "vehicles (land)"]],
      ["Phiarlan", ["anyMusicalInstrument", "disguise kit"]],
      ["Sivis", ["calligrapher's supplies", "forgery kit"]],
      ["Tharashk", ["anyGamingSet", "thieves' tools"]],
      ["Thuranni", ["anyMusicalInstrument", "poisoner's kit"]],
      ["Vadalis", ["herbalism kit", "vehicles (land)"]],
    ],
  },
  // "Two from among one type of gaming set, one type of musical instrument, and thieves' tools" (SCAG p153).
  "background:urban bounty hunter|scag": {
    groupId: "tools", label: "Your two tool proficiencies",
    rows: [
      ["Gaming set and musical instrument", ["anyGamingSet", "anyMusicalInstrument"]],
      ["Gaming set and thieves' tools", ["anyGamingSet", "thieves' tools"]],
      ["Musical instrument and thieves' tools", ["anyMusicalInstrument", "thieves' tools"]],
    ],
  },
};

/** "Choose two" of the listed kinds, as each pair of them: a package takes one of a kind, never two of one. */
function pairedKinds(entries: unknown[]): unknown[] {
  return entries.flatMap(entry => {
    const choose = isRecord(entry) && isRecord(entry.choose) ? entry.choose : undefined;
    if (!choose || integer(choose.count) !== 2) return [entry];
    const kinds = strings(choose.from).map(name => toolCategory(name) ? [toolCategory(name)!, 1] : [name, true]);
    return kinds.flatMap((first, at) => kinds.slice(at + 1).map(second => Object.fromEntries([first, second])));
  });
}

function toolPackages(entries: unknown[], packages: (typeof TOOL_PACKAGES)[string], context: NormalizeContext): PcCatalogProficiency[] {
  const keysOf = (entry: unknown) => isRecord(entry) ? Object.keys(entry).sort().join("|") : "";
  const matched = packages.rows.map(([name, tools]) => [name, entries.find(entry => keysOf(entry) === [...tools].sort().join("|"))] as const);
  if (matched.some(([, entry]) => !isRecord(entry))) {
    context.row.content.choices.push({ kind: "manual", key: "tool-packages", label: packages.label, text: "Choose the tools of your package." });
    context.unsupported("A tool package does not match its printed table.");
    return [];
  }
  const grants: PcCatalogProficiency[] = [];
  const alternatives = matched.map(([name, entry]) => {
    const id = compact(name).replace(/[^a-z0-9]+/g, "-");
    const branch = { groupId: packages.groupId, alternativeId: id };
    for (const [value, enabled] of Object.entries(entry as UpstreamRecord)) {
      const count = integer(enabled);
      const values = typeof enabled === "number" ? poolFor("tool", value, context) : undefined;
      if (enabled === true) grants.push({ kind: "tool", value, label: titleLabel(value), branch });
      else if (count && values && values.length >= count) {
        context.row.content.choices.push({ kind: "proficiency", key: `tool-${id}-${value}`, label: "Choose tool proficiencies", count, values, branch });
      } else {
        context.row.content.choices.push({
          kind: "manual", key: `tool-${id}-${value}`, label: titleCase(value), text: `Choose ${titleCase(value).toLowerCase()} (tool).`, training: { kind: "tool", count: count ?? 1 }, branch,
        });
        context.unsupported(`Manual tool proficiency choice "${value}".`);
      }
    }
    return { id, label: name };
  });
  context.row.content.metadata.groups = [...context.row.content.metadata.groups ?? [], { id: packages.groupId, label: packages.label, alternatives }];
  return grants;
}

const MIXED_POOLS: Readonly<Record<string, [PcCatalogProficiency["kind"], string]>> = {
  anySkill: ["skill", "any"], anyTool: ["tool", "any"], anyLanguage: ["language", "any"],
};

/**
 * `skillToolLanguageProficiencies`: one pick over skills, tools and languages together (Skilled), each value
 * typed with its own destination. Several entries are alternatives (PHB Custom Background) and stay manual.
 */
function mixedChoices(raw: UpstreamRecord, context: NormalizeContext): void {
  const entries = records(raw.skillToolLanguageProficiencies);
  if (!entries.length || Object.hasOwn(CURATED_TRAINING, context.row.key)) return;
  const choose = entries.length === 1 ? records(entries[0].choose) : [];
  if (!choose.length || Object.keys(entries[0]).length !== 1) {
    context.row.content.choices.push({ kind: "manual", key: "skill-tool-language", label: "Skill, tool or language proficiencies", text: "Choose the proficiencies this option offers." });
    context.unsupported("Alternative skill, tool and language proficiencies are a manual choice.");
    return;
  }
  choose.forEach((pick, index) => {
    const count = integer(pick.count) ?? 1;
    const pools = strings(pick.from).map(name => MIXED_POOLS[name]);
    const values = pools.every(Boolean) ? uniqueBy(pools.flatMap(([kind, key]) => kind === "skill"
      ? skills.map(skill => ({ category: "skill" as const, value: `skill:${skill}`, label: titleLabel(skill) }))
      : poolFor(kind, key, context) ?? []), value => value.value) : [];
    const kinds = [...new Set(pools.flatMap(pool => pool ? [pool[0]] : []))];
    if (values.length < count) context.unsupported("Unsupported skill, tool or language proficiency choice.");
    else context.row.content.choices.push({
      kind: "proficiency", key: `skill-tool-language-${index + 1}`, label: `Choose ${count} ${kinds.join(" or ")} proficienc${count === 1 ? "y" : "ies"}`, count, values,
    });
  });
}

/**
 * `expertise` of a feat: `anyProficientSkill: N` is a choice of Expertise among the skills the character has (N2).
 * A named skill (Aberrant Anatomy's Perception) is fixed Expertise, applied after the option's proficiency.
 */
function normalizeExpertise(raw: UpstreamRecord, context: NormalizeContext): void {
  const { metadata } = context.row.content;
  for (const entry of records(raw.expertise)) {
    for (const [value, enabled] of Object.entries(entry)) {
      const count = value === "anyProficientSkill" ? integer(enabled) : undefined;
      const skill = compact(value);
      if (enabled === true && skills.includes(skill)) {
        const list = metadata.proficiencies ?? [];
        const held = list.find(entry => entry.kind === "skill" && compact(entry.value) === skill);
        if (held) held.rank = "expertise";
        else list.push({ kind: "skill", value: skill, label: titleLabel(skill), rank: "expertise" });
        metadata.proficiencies = list;
      } else if (count && !context.row.content.choices.some(choice => choice.key === "expertise-1")) {
        context.row.content.choices.push({ kind: "expertise", key: "expertise-1", label: EXPERTISE_LABEL, count, values: valuesOf(skills) });
      } else context.unsupported(`Unsupported expertise "${value}".`);
    }
  }
}

const EXPERTISE_LABEL = "Choose skills for Expertise";
const COUNT_WORDS: Readonly<Record<string, number>> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
/** Expertise in any of the character's skills: 2024 ("gain Expertise in two of your skill proficiencies"), 2014 ("choose two of your skill proficiencies. Your proficiency bonus is doubled"). */
const EXPERTISE_ANY = [
  /\bgain Expertise in (one|two|three|four) (?:more )?of your skill proficiencies of your choice\b/i,
  /\bchoose (?:(one|two|three|four) (?:more )?of your|another (one|two|three|four)) skill proficiencies(?: with which you lack Expertise)?\. (?:You gain Expertise in th(?:at|ose) skills?|Your proficiency bonus is doubled)/i,
];
/** Expertise in one listed skill the character has (2024 Wizard's Scholar). */
const EXPERTISE_LIST = /\bchoose (one|two) of the following skills in which you have proficiency: ([^.]+)\. You have Expertise in the chosen skills?\b/i;
const SKILLS_ANY = /\bgain proficiency (?:with|in) (one|two|three|four|five) skills of your choice\./i;
const SKILLS_LIST = /\bgain proficiency (?:with|in) (one|two|three) (?:of the following skills(?: of your choice)?|skills from the following list): ([^.]+)\./i;
/** Words that make a sentence more than a pick of skills: a tool, an alternative, a skill held already. */
const NOT_A_SKILL_PICK = /\btools?\b|alternatively|already/i;

/** Each list item with a single string `entry` as `name entry`, nested ones included: text `paragraphs` leaves out. */
function itemLines(entries: unknown): string[] {
  return asArray(entries).flatMap(entry => !isRecord(entry) ? []
    : typeof entry.entry === "string" && typeof entry.name === "string" ? [`${render5eToolsText(entry.name)} ${render5eToolsText(entry.entry)}`]
      : itemLines(entry.entries ?? entry.items));
}

/** The plain text of each paragraph, nested ones included, in order. */
function paragraphs(entries: unknown): string[] {
  return asArray(entries).flatMap(entry => typeof entry === "string" ? [render5eToolsText(entry)]
    : isRecord(entry) ? paragraphs(entry.entries ?? entry.items) : []);
}

/** "Arcana, History, or Religion" as skill keys, or undefined when one is not a skill. */
function skillList(text: string): string[] | undefined {
  const names = text.split(/,\s*(?:and |or )?|\s+(?:and|or)\s+/).map(name => compact(name)).filter(Boolean);
  return names.length > 0 && names.every(name => skills.includes(name)) ? names : undefined;
}

/**
 * A class or subclass feature's skill picks, which upstream states only in its text (N2, N3): Expertise in
 * skills the character has (Bard, Rogue, Ranger, Scholar) and proficiency in skills of the player's choice
 * (College of Lore's Bonus Proficiencies). The first sentence of each kind counts: later ones repeat a
 * later level's own feature. A pick that may also take a tool or another benefit stays text.
 */
function featureSkillChoices(raw: UpstreamRecord, context: NormalizeContext): void {
  if (Object.hasOwn(CURATED_TRAINING, context.row.key) || picksSkills(context.row.key)) return;
  const { choices } = context.row.content;
  let expertise = choices.some(choice => choice.kind === "expertise");
  let skillPick = choices.some(choice => choice.kind === "skill");
  for (const paragraph of paragraphs(raw.entries)) {
    const excluded = NOT_A_SKILL_PICK.test(paragraph);
    if (!expertise && /Expertise|proficiency bonus is doubled/i.test(paragraph)) {
      if (excluded) {
        if (/skill proficiencies/i.test(paragraph)) context.unsupported("Expertise that can also take a tool is a manual choice.");
        continue;
      }
      const any = EXPERTISE_ANY.map(pattern => pattern.exec(paragraph)).find(Boolean);
      const listed = any ? undefined : EXPERTISE_LIST.exec(paragraph);
      const list = listed ? skillList(listed[2]) : skills;
      const count = COUNT_WORDS[(any?.[1] ?? any?.[2] ?? listed?.[1] ?? "").toLowerCase()];
      if (count && list && count <= list.length) {
        choices.push({ kind: "expertise", key: "expertise-1", label: EXPERTISE_LABEL, count, values: valuesOf(list) });
        expertise = true;
        continue;
      }
    }
    if (!skillPick && !excluded) {
      const any = SKILLS_ANY.exec(paragraph);
      const listed = any ? undefined : SKILLS_LIST.exec(paragraph);
      const list = listed ? skillList(listed[2]) : skills;
      const count = COUNT_WORDS[(any?.[1] ?? listed?.[1] ?? "").toLowerCase()];
      if (count && list && count <= list.length) {
        choices.push({ kind: "skill", key: "skill-1", label: "Choose skill proficiencies", count, values: valuesOf(list) });
        skillPick = true;
      }
    }
  }
}

// ─── Training upstream states only in text, by catalog key (02-R9, R10) ─────────

const BARBARIAN_SKILLS = ["animal handling", "athletics", "intimidation", "nature", "perception", "survival"];
const KNOWLEDGE_SKILLS = ["arcana", "history", "nature", "religion"];
const typedSkill = (skill: string, extra: Partial<PcCatalogValue> = {}): PcCatalogValue => ({ category: "skill", value: `skill:${skill}`, label: titleLabel(skill), ...extra });
const addFixed = (context: NormalizeContext, ...grants: PcCatalogProficiency[]) => {
  const { metadata } = context.row.content;
  metadata.proficiencies = uniqueBy([...metadata.proficiencies ?? [], ...grants], ({ kind, value, rank }) => `${kind}|${value}|${rank ?? ""}`);
};
/** PHB Rogue Expertise: two of the character's skills, or one and thieves' tools. */
const rogueExpertise = (context: NormalizeContext) => {
  const thieves = typedValue("tool", "thieves' tools|phb", context);
  // Typed, as one choice holds typed values or none.
  context.row.content.choices.push({ kind: "expertise", key: "expertise-1", label: EXPERTISE_LABEL, count: 2, values: [...skills.map(skill => typedSkill(skill)), ...(thieves ? [thieves] : [])] });
};
const barbarianSkill = (key: string, level?: number) => (context: NormalizeContext) => {
  context.row.content.choices.push({ kind: "skill", key, label: "Choose a skill proficiency", count: 1, values: valuesOf(BARBARIAN_SKILLS), ...(level ? { level } : {}) });
};
/** Knowledge Domain: two of four skills, at proficiency and then Expertise. */
const knowledgeSkills = (context: NormalizeContext) => {
  context.row.content.choices.push({ kind: "skill", key: "skill-1", label: "Choose skill proficiencies with Expertise", count: 2, values: KNOWLEDGE_SKILLS.map(skill => typedSkill(skill, { rank: "expertise" })) });
};
const sidekickExpertise = (context: NormalizeContext) => {
  context.row.content.choices.push({ kind: "expertise", key: "expertise-1", label: EXPERTISE_LABEL, count: 2, values: valuesOf(skills) });
};
/** The Armorer's heavy armor, named like 15's keyed grants so a refresh that drops it releases it (15-R4). */
const heavyArmor = (context: NormalizeContext) => addFixed(context, { kind: "armor", value: "heavy", label: "Heavy", grantId: "armor-heavy" });

/**
 * One rule per audited award, keyed by catalog key, that the text reader cannot state: a restricted list, a rank, a
 * later award of the same feature or exclusive alternatives. Each replaces inference for its row. Smith's tools and
 * other keyed tool grants of these rows belong to step 15.
 */
const CURATED_TRAINING: Readonly<Record<string, (context: NormalizeContext) => void>> = {
  // TCE p9: "Your proficiency bonus is now doubled for any ability check you make that uses your proficiency with a tool."
  "classFeature:tool expertise|artificer|tce|6|tce": context => { context.row.content.metadata.toolExpertise = true; },
  // "Two of your choice": the printed rule, two from languages and tools together. The raw third alternative,
  // `anyTool: 1`, gives one (02-D2); its separate two standard languages are the same two picks.
  "background:custom background|phb": context => {
    const { content } = context.row;
    content.choices = content.choices.filter(choice => !(choice.kind === "proficiency" && choice.key.startsWith("language-")));
    const values = uniqueBy([...poolFor("language", "any", context) ?? [], ...poolFor("tool", "any", context) ?? []], value => value.value);
    content.choices.push({ kind: "proficiency", key: "skill-tool-language-1", label: "Choose 2 language or tool proficiencies", count: 2, values });
  },
  "classFeature:expertise|rogue|phb|1|phb": rogueExpertise,
  "classFeature:expertise|rogue|phb|6|phb": rogueExpertise,
  // TCE: at 3rd level and again at 10th, from the barbarian's level-1 list.
  "classFeature:primal knowledge|barbarian|phb|3|tce": context => {
    barbarianSkill("skill-1")(context);
    barbarianSkill("skill-10", 10)(context);
  },
  "classFeature:primal knowledge|barbarian|xphb|3|xphb": barbarianSkill("skill-1"),
  "subclassFeature:survivalist|rogue|phb|scout|xge|3|xge": context => addFixed(context,
    { kind: "skill", value: "nature", label: "Nature", rank: "expertise" }, { kind: "skill", value: "survival", label: "Survival", rank: "expertise" }),
  // The Persuasion proficiency, or held already one of four other skills instead; Persuasion at Expertise either way.
  "subclassFeature:royal envoy|fighter|phb|purple dragon knight (banneret)|scag|7|scag": context => {
    addFixed(context, { kind: "skill", value: "persuasion", label: "Persuasion", grantId: "royal-envoy" },
      { kind: "skill", value: "persuasion", label: "Persuasion", rank: "expertise" });
    context.row.content.choices.push({
      kind: "proficiency", key: "skill-instead", label: "Choose a skill instead of Persuasion", count: 1, substituteFor: "royal-envoy",
      values: ["animal handling", "insight", "intimidation", "performance"].map(skill => typedSkill(skill, { eligibility: "untrained" })),
    });
  },
  "subclassFeature:blessings of knowledge|cleric|phb|knowledge|phb|1|phb": context => {
    const languages = poolFor("language", "any", context);
    if (languages) context.row.content.choices.push({ kind: "proficiency", key: "language-1", label: "Choose 2 languages", count: 2, values: languages });
    knowledgeSkills(context);
  },
  "subclassFeature:blessings of knowledge|cleric|xphb|knowledge|frhof|3|frhof": context => {
    const tools = poolFor("tool", "anyArtisansTool", context);
    if (tools) context.row.content.choices.push({ kind: "proficiency", key: "tool-1", label: "Choose 1 artisan's tool", count: 1, values: tools });
    knowledgeSkills(context);
  },
  "classFeature:expertise|expert sidekick|tce|3|tce": sidekickExpertise,
  "classFeature:expertise|expert sidekick|tce|15|tce": sidekickExpertise,
  "subclassFeature:tools of the trade|artificer|tce|armorer|tce|3|tce": heavyArmor,
  "subclassFeature:tools of the trade|artificer|efa|armorer|efa|3|efa": heavyArmor,
  // A Divine Order role: acquired only when the cleric chooses it.
  "classFeature:protector|cleric|xphb|1|xphb": context => addFixed(context, { kind: "weapon", value: "martial", label: "Martial" }, { kind: "armor", value: "heavy", label: "Heavy" }),
};

/** A reviewed skill pick replaces the one read from the text. */
const picksSkills = (key: string): boolean => [...FEATURE_BENEFITS[key]?.picks ?? [], ...FEATURE_BENEFITS[key]?.instead ?? []]
  .some(({ from }) => from.some(pool => pool === "anySkill" || (typeof pool === "object" && "skills" in pool)));

const TOOL_POOLS = {
  anyArtisansTool: "artisan's tools", anyGamingSet: "gaming sets", anyTool: "tools", anyHandbookTool: "tools", anyWeapon: "weapons",
} as const;

/** The typed values of one reviewed pool, in the option's edition. A list the edition lacks is reported. */
function pickValues(pool: PickPool, context: NormalizeContext): PcCatalogValue[] {
  if (pool === "anySkill") return skills.map(skill => typedSkill(skill));
  if (typeof pool === "object") {
    if ("weapons" in pool) {
      const listed = (poolFor("weapon", "any", context) ?? []).filter(value => pool.weapons.includes(value.label));
      if (listed.length !== pool.weapons.length) context.unsupported("The one-handed melee weapons of this edition are not all listed.");
      return listed;
    }
    if ("languages" in pool) return pool.languages.map(label => ({ category: "language", value: `language:${pcTrainingKey(label)}`, label }));
    if ("resistances" in pool) return pool.resistances.map(type => ({ category: "resistances", value: `resistances:${type}`, label: titleCase(type) }));
    return "skills" in pool ? pool.skills.map(skill => typedSkill(skill))
      : pool.saves.map(ability => ({ category: "save", value: `save:${ability}`, label: ABILITY_NAMES[ability] }));
  }
  const values = pool === "anyLanguage" ? poolFor("language", "any", context)
    : pool === "anyWeapon" ? poolFor("weapon", "any", context)
    : pool === "anyHandbookTool" ? poolFor("tool", "any", context)?.filter(value => context.pools.handbookTools.has(value.value))
    : poolFor("tool", pool === "anyTool" ? "any" : pool, context);
  if (!values?.length) context.unsupported(`No ${pool === "anyLanguage" ? "languages" : TOOL_POOLS[pool]} to choose from in this edition.`);
  return values ?? [];
}

const typedIdentity = (value: PcCatalogValue): string => {
  const kind = value.category as PcCatalogProficiency["kind"];
  return pcFixedIdentity({ kind, value: value.value.slice(kind.length + 1), label: value.label });
};

/** One reviewed pick. A pick of skills alone stays a skill choice; any other is typed, each value with its destination. */
function reviewedPick(
  { key, label, count = 1, from, edition, untrained, expertise }: FeaturePick, own: ReadonlySet<string>, context: NormalizeContext,
): PcCatalogImportRow["content"]["choices"][number] | undefined {
  const [only] = from;
  if (from.length === 1 && typeof only === "object" && "skills" in only) {
    return { kind: "skill", key, label, count, values: valuesOf([...only.skills]) };
  }
  if (expertise) return { kind: "expertise", key, label, count, values: valuesOf(skills) };
  if (from.length === 1 && only === "anySkill") return { kind: "skill", key, label, count, values: valuesOf(skills) };
  const scoped = edition ? { ...context, poolEdition: edition } : context;
  const values = uniqueBy(from.flatMap(pool => pickValues(pool, scoped)), value => value.value)
    .filter(value => !own.has(typedIdentity(value)))
    .map(value => untrained ? { ...value, eligibility: "untrained" as const } : value);
  return values.length < count ? undefined : { kind: "proficiency", key, label, count, values };
}

/**
 * A reviewed feature's benefits by catalog key (`featureBenefits.ts`, 15): fixed training, a substitute for each named
 * grant held before the option, picks in the option's edition, permanent defenses and senses and an attunement limit. A pool that the
 * edition cannot list leaves its pick out and says so.
 */
function featureBenefits(context: NormalizeContext): void {
  const { key } = context.row, benefit = FEATURE_BENEFITS[key];
  const changes = [...FEATURE_HITS[key] ?? [], ...FEATURE_ROLLS[key] ?? []];
  if (changes.length) context.row.content.metadata.changes = changes.map(row => ({ row }));
  if (!benefit) return;
  const { metadata, choices } = context.row.content;
  if (benefit.fixed) addFixed(context, ...benefit.fixed.map(entry => ({ ...entry })));
  const own = new Set((benefit.fixed ?? []).map(pcFixedIdentity));
  for (const { grantId, key, label, from } of benefit.instead ?? []) {
    const primary = benefit.fixed?.find(entry => entry.grantId === grantId);
    if (!primary) continue;
    const values = from.flatMap(pool => pickValues(pool, context))
      .filter(value => typedIdentity(value) !== pcFixedIdentity(primary))
      .map(value => ({ ...value, eligibility: "untrained" as const }));
    if (values.length) choices.push({ kind: "proficiency", key, label, count: 1, substituteFor: grantId, values });
  }
  for (const question of benefit.saved ?? []) savedQuestion(question, benefit.fixed ?? [], context, benefit.uses ?? []);
  for (const pick of benefit.picks ?? []) {
    const choice = reviewedPick(pick, own, context);
    if (!choice) continue;
    // A reviewed pick of a key the record's fields ask is that question as the text words it, so its saved answers stay.
    const at = choices.findIndex(entry => entry.key === choice.key);
    if (at >= 0) choices[at] = choice;
    else choices.push(choice);
  }
  if (benefit.saveAbility) {
    const { label, from } = benefit.saveAbility;
    choices.push({ kind: "ability", key: PC_SAVE_DC_ABILITY, label, count: 1, values: valuesOf([...from], ABILITY_NAMES), context: "spellcasting" });
  }
  if (benefit.uses) (metadata.resources ??= []).push(...benefit.uses.map(entry => ({ ...entry })));
  if (benefit.changes) metadata.changes = [...metadata.changes ?? [], ...benefit.changes.map(entry => ({ ...entry }))];
  if (benefit.unarmedBranches) metadata.unarmedBranches = { ...benefit.unarmedBranches };
  for (const key of benefit.expertisePicks ?? []) {
    const choice = choices.find(entry => entry.key === key);
    if (choice?.kind === "proficiency") choice.values = choice.values.map(value => ({ ...value, rank: "expertise" }));
    else context.unsupported(`Reviewed Expertise names no choice "${key}".`);
  }
  for (const { category, value, conditionNote } of benefit.defenses ?? []) {
    const defenses = metadata.defenses ?? [];
    const grantId = `${category}-${pcTrainingKey(value)}`;
    if (!defenses.some(entry => entry.grantId === grantId)) {
      metadata.defenses = [...defenses, { category, value, grantId, ...(conditionNote ? { conditionNote } : {}) }];
    }
  }
  for (const sense of benefit.senses ?? []) {
    (metadata.senseEffects ??= []).push({ ...sense, grantId: `${sense.sense}-${sense.mode}` });
  }
  if (benefit.speeds) metadata.speeds = { ...metadata.speeds, ...benefit.speeds };
  if (benefit.walking) metadata.walkingSpeeds = [...metadata.walkingSpeeds ?? [], ...benefit.walking.map(mode => ({ mode }))];
  if (benefit.speedBonus) metadata.speedBonus = { ...benefit.speedBonus, modes: [...benefit.speedBonus.modes] };
  if (benefit.itemPick) metadata.itemPick = benefit.itemPick;
  if (benefit.weaponRules) metadata.weaponRules = [...benefit.weaponRules];
  if (benefit.unarmedRules) metadata.unarmedRules = [...benefit.unarmedRules];
  if (benefit.attacks) metadata.attacksByLevel = attacksByLevel(benefit.attacks);
  if (benefit.pactWeaponAttacks) metadata.pactWeaponAttacks = benefit.pactWeaponAttacks;
  if (benefit.extraCantrip) {
    metadata.spellGroups = [{ id: "extra-cantrip", label: "Extra cantrip" }];
    choices.push({ kind: "spell", key: "extra-cantrip", label: `Choose an extra ${benefit.extraCantrip} cantrip`, count: 1,
      filter: { levels: [0], classes: [benefit.extraCantrip] }, mode: "known", spellGrant: { groupId: "extra-cantrip" } });
  }
  if (benefit.attunementLimit !== undefined) metadata.attunementLimit = benefit.attunementLimit;
}

/** A question the text asks, as a group whose answer gives what the sheet can calculate (`SavedQuestion`). */
function savedQuestion(
  { id: groupId, label, distinct, level, except, unless, list, alternatives }: SavedQuestion, fixed: readonly FixedTraining[], context: NormalizeContext,
  uses: readonly PcCatalogResource[],
): void {
  const { metadata, choices } = context.row.content;
  const listed = alternatives.map(entry => typeof entry === "string" ? { label: entry } : entry)
    .map(entry => ({ ...entry, id: entry.id ?? pcTrainingKey(entry.label) }));
  (metadata.groups ??= []).push({ id: groupId, label, ...(distinct ? { distinct } : {}), ...(level ? { level } : {}), ...(except ? { except } : {}), ...(unless ? { unless } : {}), ...(list ? { list } : {}), alternatives: listed.map(({ id, label: name, conditionNote: _note, level: opens, ...gives }) => ({
    id, label: name, ...(fixed.length || Object.keys(gives).length || uses.some(({ branch }) => branch?.groupId === groupId && branch.alternativeId === id)
      ? {} : { textOnly: true as const }), ...(opens ? { level: opens } : {}),
  })) });
  for (const { id, label: name, resistance, conditionNote, sense, walking, casting, cantrip, typed, typedLabel, picks, save, saveSwap, speed } of listed) {
    const branch = { groupId, alternativeId: id };
    if (cantrip) {
      const spellGroup = `cantrip-${id}`;
      (metadata.spellGroups ??= []).push({ id: spellGroup, label: name, branch, ability: cantrip.ability });
      (metadata.spellSuggestions ??= []).push({ name: cantrip.name, source: cantrip.source, mode: "innate",
        level: context.row.level, spellGrant: { groupId: spellGroup, levelBasis: "classLevel" } });
    }
    if (casting) {
      // A spell package of this answer that only widens the class's own list (TCE's Spellcaster Sidekick has none).
      const spellGroup = `${groupId}-${id}`;
      (metadata.spellGroups ??= []).push({ id: spellGroup, label: name, branch });
      (metadata.spellLists ??= []).push({ groupId: spellGroup, classes: [...casting.classes] });
      if (metadata.spellcasting) (metadata.spellcasting.abilityBranches ??= []).push({ ability: casting.ability, branch });
      else context.unsupported("A role's casting ability needs a class that casts.");
    }
    for (const { kind, value, label: training } of fixed) (metadata.proficiencies ??= []).push({ kind, value, label: training, branch });
    for (const value of [resistance ?? []].flat()) {
      (metadata.defenses ??= []).push({ category: "resistances", value, branch, ...(conditionNote ? { conditionNote } : {}) });
    }
    if (save) (metadata.proficiencies ??= []).push({ kind: "save", value: save, label: ABILITY_NAMES[save], branch });
    if (saveSwap) (metadata.saveSwaps ??= []).push({ ...saveSwap, branch });
    if (speed) {
      // One bonus, held by whichever alternative names it.
      (metadata.speedBonus ??= { amount: speed, modes: ["walk"], branches: [] }).branches!.push(branch);
    }
    if (sense) {
      // Grant IDs are distinct within an option: a sense two questions offer names its question the second time.
      const plain = `${sense.sense}-${sense.mode}`;
      const taken = metadata.senseEffects?.some(entry => entry.grantId === plain && entry.branch?.groupId !== groupId);
      const repeated = metadata.senseEffects?.some(entry => entry.grantId === plain && entry.branch?.groupId === groupId);
      (metadata.senseEffects ??= []).push({ ...sense, grantId: taken || repeated ? `${plain}-${branch.groupId}-${branch.alternativeId}` : plain, branch });
    }
    if (walking) (metadata.walkingSpeeds ??= []).push({ mode: walking, branch });
    for (const pick of picks ?? []) {
      const choice = reviewedPick(pick, new Set(), context);
      if (choice) choices.push({ ...choice, branch });
    }
    if (typed) choices.push({ kind: "manual", key: `${groupId}-${branch.alternativeId}`, label: typedLabel ?? name, text: typed, branch });
  }
}

const COMMON: PcCatalogProficiency = { kind: "language", value: "common", label: "Common" };

const college = (name: string) => [1, 2, 3].map(position => `spells-named-${name}-${position}`);

/** What a background's text leaves open in the feat it grants, by catalog key (reviewed): the record only names the feat. */
const GRANTED_PACKAGES: Readonly<Record<string, readonly string[]>> = {
  "background:astral drifter|aag": ["spells-named-cleric-spells"],
  "background:lorehold student|scc": college("lorehold"),
  "background:prismari student|scc": college("prismari"),
  "background:quandrix student|scc": college("quandrix"),
  "background:silverquill student|scc": college("silverquill"),
  "background:witherbloom student|scc": college("witherbloom"),
};

/** Common, and one standard language asked once. */
function commonAndOne(context: NormalizeContext): PcCatalogProficiency[] {
  const values = poolFor("language", "anyStandard", context);
  if (values) context.row.content.choices.push({ kind: "proficiency", key: "language-1-anyStandard", label: "Choose language proficiencies", count: 1, values });
  return [COMMON];
}

/**
 * A species printed under the later books' shared rules (`lineage: "VRGR"`: Van Richten's, Fizban's, Monsters of the
 * Multiverse) takes its languages from them: Common and one other. Its own record lists none.
 */
const printsBookLanguages = (raw: UpstreamRecord, row: PcCatalogImportRow) =>
  row.kind === "species" && raw.lineage === "VRGR" && raw.languageProficiencies === undefined;

/**
 * Languages the text reader cannot state, by catalog key (owner, Q38). Each replaces the row's language entries, so
 * neither asks for typed input.
 */
const CURATED_LANGUAGES: Readonly<Record<string, (context: NormalizeContext) => PcCatalogProficiency[]>> = {
  // FRHoF p37: "You know Draconic. If you already know Draconic when you select this feat, you instead learn one language".
  "feat:cult of the dragon initiate|frhof": context => {
    const values = poolFor("language", "any", context);
    if (values) context.row.content.choices.push({
      kind: "proficiency", key: "language-instead", label: "Choose a language instead of Draconic", count: 1, substituteFor: "cult-draconic", values,
    });
    return [{ kind: "language", value: "draconic", label: "Draconic", grantId: "cult-draconic" }];
  },
  // SCAG p145: "Dwarvish or one of your choice if you already speak Dwarvish": one language (ruled, background-143).
  "background:clan crafter|scag": context => {
    const values = poolFor("language", "anyStandard", context);
    if (values) context.row.content.choices.push({
      kind: "proficiency", key: "language-instead", label: "Choose a language instead of Dwarvish", count: 1, substituteFor: "clan-crafter-dwarvish", values,
    });
    return [{ kind: "language", value: "dwarvish", label: "Dwarvish", grantId: "clan-crafter-dwarvish" }];
  },
  // Common and one standard language, asked once. The national variant stays in the description for manual adjustment.
  "species:human (ixalan)|psx": commonAndOne,
  "species:kor|psz": () => [COMMON, { kind: "language", value: pcTrainingKey("Kor Silent Speech"), label: "Kor Silent Speech" }],
};

const DEFENSE_FIELDS = [
  ["resist", "resistances", "Damage resistance"], ["immune", "immunities", "Damage immunity"],
  ["vulnerable", "vulnerabilities", "Damage vulnerability"], ["conditionImmune", "conditionImmunities", "Condition immunity"],
] as const;

/** SatO's one plane determines both the resistance and the named cantrip package. */
const PLANAR_INFUSION: Record<string, string> = {
  "Chaotic Outer Plane": "poison", "Evil Outer Plane": "necrotic", "Good Outer Plane": "radiant",
  "Lawful Outer Plane": "force", "The Outlands": "psychic",
};

function normalizeDefenses(raw: UpstreamRecord, { row, unsupported }: NormalizeContext): void {
  const { metadata, choices } = row.content;
  const defenses: NonNullable<PcCatalogMetadata["defenses"]> = [];
  const fixed = (category: PcCatalogDefense, value: string) => {
    const grantId = `${category}-${pcTrainingKey(value)}`;
    if (!defenses.some(entry => entry.grantId === grantId)) defenses.push({ category, value, grantId });
  };
  for (const [field, category, label] of DEFENSE_FIELDS) {
    for (const [index, entry] of asArray(raw[field]).entries()) {
      if (typeof entry === "string" && entry.trim()) {
        fixed(category, entry.trim().toLowerCase());
        continue;
      }
      const choose = isRecord(entry) && isRecord(entry.choose) ? entry.choose : undefined;
      const from = [...new Set(strings(choose?.from).map(value => value.toLowerCase()))];
      const count = integer(choose?.count ?? 1, 1, from.length);
      if (!count) {
        unsupported(`Unsupported ${label.toLowerCase()} selection.`);
        continue;
      }
      if (row.key === "feat:scion of the outer planes|sato" && field === "resist" && count === 1) {
        const alternatives = records(raw.additionalSpells).flatMap(group => {
          const name = text(group.name);
          return name && from.includes(PLANAR_INFUSION[name]) ? [{ id: pcTrainingKey(name), label: name }] : [];
        });
        if (alternatives.length === from.length && new Set(alternatives.map(entry => entry.id)).size === Object.keys(PLANAR_INFUSION).length) {
          metadata.groups = [{ id: "planar-infusion", label: "Planar Infusion", alternatives }];
          metadata.spellGroups = alternatives.map(({ id, label }) => ({
            id: `cantrip-${id}`, label, branch: { groupId: "planar-infusion", alternativeId: id },
          }));
          for (const { id, label } of alternatives) {
            defenses.push({ category, value: PLANAR_INFUSION[label], branch: { groupId: "planar-infusion", alternativeId: id } });
          }
          continue;
        }
      }
      choices.push({
        kind: "proficiency", key: `${field}-${index + 1}`, label, count,
        values: from.map(value => ({ category, value: `${category}:${value}`, label: titleCase(value) })),
      });
    }
  }
  if (defenses.length) metadata.defenses = defenses;
}

/** `PACKAGE_RESISTANCES`, each on the answer of the package the record was converted to. */
function applyPackageResistances({ key, content: { metadata } }: PcCatalogImportRow): void {
  if (!Object.hasOwn(PACKAGE_RESISTANCES, key)) return;
  const { level, byPackage } = PACKAGE_RESISTANCES[key];
  for (const { branch, id } of metadata.spellGroups ?? []) {
    const value = branch && byPackage[id.replace("spells-named-", "")];
    if (value) (metadata.defenses ??= []).push({ category: "resistances", value, level, branch, grantId: `resistances-${value}` });
  }
}

const CALCULATED_EFFECTS: Readonly<Record<string, Pick<PcCatalogMetadata, "jackOfAllTrades">>> = {
  "classFeature:jack of all trades|bard|xphb|2|xphb": { jackOfAllTrades: "skills" },
  "classFeature:jack of all trades|bard|phb|2|phb": { jackOfAllTrades: "skillsAndInitiative" },
};

/**
 * Level 20 features whose printed text raises two scores, by catalog key. The 2024 records also serve the WoW Shaman and
 * Monk, whose classes refer to them.
 */
const FEATURE_INCREASES: Readonly<Record<string, { abilities: readonly string[]; amount: number; ceiling: number }>> = {
  "classFeature:primal champion|barbarian|xphb|20|xphb": { abilities: ["str", "con"], amount: 4, ceiling: 25 },
  "classFeature:primal champion|barbarian|phb|20|phb": { abilities: ["str", "con"], amount: 4, ceiling: 24 },
  "classFeature:body and mind|monk|xphb|20|xphb": { abilities: ["dex", "wis"], amount: 4, ceiling: 25 },
};

/** A flying speed equal to the walking speed that its printing bars in medium or heavy armor (08), by catalog key. */
const WALKING_SPEED_RESTRICTIONS: Readonly<Record<string, NonNullable<PcCatalogMetadata["walkingSpeeds"]>[number]["restriction"]>> = {
  "species:aarakocra|mpmm": "noMediumOrHeavyArmor",
  // A copy of the MPMM Fairy, with its flight rule.
  "species:faerie|lfl": "noMediumOrHeavyArmor",
  "species:fairy|mpmm": "noMediumOrHeavyArmor",
  "species:fairy|wbtw": "noMediumOrHeavyArmor",
  "species:owlin|scc": "noMediumOrHeavyArmor",
};

/** A speed of a fixed distance its text bars in armor, by catalog key. "While encumbered" stays text. */
const FIXED_SPEED_RESTRICTIONS: Readonly<Record<string, NonNullable<PcCatalogMetadata["speedRestrictions"]>[number]>> = {
  "species:aarakocra|eepc": { mode: "fly", restriction: "noMediumOrHeavyArmor" },
  "species:aven|psa": { mode: "fly", restriction: "noMediumOrHeavyArmor" },
  "species:aven|psd": { mode: "fly", restriction: "noMediumOrHeavyArmor" },
  "species:siren|psx": { mode: "fly", restriction: "noMediumOrHeavyArmor" },
  "species:kor|psz": { mode: "climb", restriction: "noHeavyArmor" },
  "lineage:variant; winged|tiefling|phb|scag": { mode: "fly", restriction: "noHeavyArmor" },
  "lineage:ixalan|goblin|psz|psx": { mode: "climb", restriction: "noMediumOrHeavyArmor" },
};

/** Classes whose table's speed bonus applies only without armor or shield (Unarmored Movement, 08), by catalog key. */
const UNARMORED_MOVEMENT_CLASSES: ReadonlySet<string> = new Set(["class:monk|phb", "class:monk|xphb", "class:monk|wow"]);

/** The class table column of `bonusSpeed` cells, one per class level, or undefined. */
function bonusSpeedTable(raw: UpstreamRecord): number[] | undefined {
  for (const group of records(raw.classTableGroups)) {
    if (!Array.isArray(group.rows) || group.rows.length !== 20 || !group.rows.every(Array.isArray)) continue;
    const rows = group.rows as unknown[][];
    const width = Math.max(...rows.map(row => row.length));
    for (let column = 0; column < width; column += 1) {
      const cells = rows.map(row => {
        const cell = row[column];
        return isRecord(cell) && cell.type === "bonusSpeed" ? integer(cell.value, 0, 999) : undefined;
      });
      if (cells.every(cell => cell !== undefined)) return cells as number[];
    }
  }
  return undefined;
}

function calculatedEffects({ row, unsupported }: NormalizeContext, raw: UpstreamRecord): void {
  const { metadata } = row.content;
  Object.assign(metadata, CALCULATED_EFFECTS[row.key]);
  const increases = FEATURE_INCREASES[row.key];
  if (increases) metadata.abilityIncreases = increases.abilities.map(ability => ({ ability, amount: increases.amount, ceiling: increases.ceiling }));
  if (row.kind !== "class" || !UNARMORED_MOVEMENT_CLASSES.has(row.key)) return;
  const table = bonusSpeedTable(raw);
  if (table) metadata.unarmoredMovementByLevel = table;
  else unsupported("Unarmored Movement has no speed bonus table.");
}

function normalizeMovement(raw: UpstreamRecord, row: PcCatalogImportRow): void {
  const { metadata } = row.content;
  const sizes = strings(raw.size).map(code => SIZE_NAMES[code]).filter(Boolean);
  if (sizes.length) metadata.sizes = sizes;
  const speeds: Record<string, number> = {};
  const walkingSpeeds: NonNullable<PcCatalogMetadata["walkingSpeeds"]> = [];
  if (typeof raw.speed === "number") speeds.walk = raw.speed;
  if (isRecord(raw.speed)) {
    for (const mode of ["walk", "climb", "swim", "fly", "burrow"] as const) {
      const speed = raw.speed[mode];
      const distance = isRecord(speed) ? integer(speed.number, 0, 999) : integer(speed, 0, 999);
      if (distance !== undefined) speeds[mode] = distance;
      // `true` is a speed equal to the walking speed: a relation the sheet derives, never a copied number (08).
      if (speed === true && mode !== "walk") {
        const restriction = mode === "fly" ? WALKING_SPEED_RESTRICTIONS[row.key] : undefined;
        walkingSpeeds.push({ mode, ...(restriction ? { restriction } : {}) });
      }
    }
  }
  if (Object.keys(speeds).length) metadata.speeds = { ...metadata.speeds, ...speeds };
  const restricted = FIXED_SPEED_RESTRICTIONS[row.key];
  if (restricted && metadata.speeds?.[restricted.mode] !== undefined) metadata.speedRestrictions = [{ ...restricted }];
  if (walkingSpeeds.length) metadata.walkingSpeeds = [...metadata.walkingSpeeds ?? [], ...walkingSpeeds];
  const senses: Record<string, number> = {};
  for (const sense of ["darkvision", "blindsight", "tremorsense", "truesight"] as const) {
    const ranges = [raw, ...records(raw.senses)].flatMap(entry => integer(entry[sense], 0, 999) ?? []);
    if (ranges.length) {
      const distance = Math.max(...ranges);
      if (row.key === "optionalFeature:stone rune|tce" && sense === "darkvision") {
        (metadata.senseEffects ??= []).push({ sense, mode: "absolute", distance, conditionNote: "While wearing or carrying an object inscribed with this rune" });
      } else senses[sense] = distance;
    }
    for (const entry of records(raw.bonusSenses)) {
      const distance = integer(entry[sense], 1, 999);
      if (distance !== undefined) (metadata.senseEffects ??= []).push({ sense, mode: "add", distance });
    }
  }
  if (Object.keys(senses).length) metadata.senses = senses;
}

function spellFilter(expression: string, allowSchool = false): PcCatalogSpellFilter | undefined {
  const filter: PcCatalogSpellFilter = {};
  for (const clause of expression.split("|")) {
    const [key, value] = clause.split("=");
    if (!value || clause.split("=").length !== 2) return undefined;
    const values = value.split(";").map(part => part.trim()).filter(Boolean);
    const field = key.toLowerCase().trim();
    if (!values.length || values.some(part => part.startsWith("~") || (field !== "source" && part.startsWith("!")))) return undefined;
    switch (field) {
      case "level": {
        const levels = values.map(value => /^\d$/.test(value) ? Number(value) : undefined);
        if (!levels.every(level => level !== undefined)) return undefined;
        filter.levels = levels;
        break;
      }
      case "class": filter.classes = values; break;
      case "source": {
        const sources = values.filter(part => !part.startsWith("!"));
        if (!sources.length || sources.some(source => values.some(value => value.toLowerCase() === "!" + source.toLowerCase()))) return undefined;
        filter.sources = sources;
        break;
      }
      case "school": {
        if (!allowSchool) return undefined;
        const schools = values.map(code => SCHOOL_CODES.get(code.toUpperCase()));
        if (!schools.every(school => school !== undefined)) return undefined;
        filter.schools = schools;
        break;
      }
      case "components & miscellaneous":
        if (values.length !== 1 || values[0] !== "ritual") return undefined;
        filter.ritual = true;
        break;
      case "damage type": filter.damageTypes = values; break;
      default: return undefined;
    }
  }
  return filter;
}

function suggestion(uid: string, defaultSource: "PHB" | "DMG"): PcCatalogSuggestion | undefined {
  const [name, source, label] = uid.split("#")[0].split("|").map(part => part.trim());
  return name ? { name, source: source || defaultSource, label } : undefined;
}

/** The level upstream prints a granted spell is cast at (`hellish rebuke#2`). `#c` marks a cantrip. */
function printedCastLevel(uid: string): Pick<PcCatalogSpellGrant, "castLevel"> {
  const level = /#([1-9])$/.exec(uid)?.[1];
  return level ? { castLevel: Number(level) } : {};
}

const MAGIC_CONNOISSEUR = "feat:magic connoisseur|au";
/** Feats whose spells use the ability chosen for another held feat. Each links that feat, so the held one is found by ID. */
const FOLLOWED_CASTING: Readonly<Record<string, string>> = {
  [MAGIC_CONNOISSEUR]: "that Magic Initiate",
  "feat:adept of the black robes|dsotdq": "your Initiate of High Sorcery",
  "feat:adept of the red robes|dsotdq": "your Initiate of High Sorcery",
  "feat:adept of the white robes|dsotdq": "your Initiate of High Sorcery",
  "feat:outlands envoy|sato": "your Scion of the Outer Planes",
  "feat:warlike familiar|au": "your Familiar Friend",
};
/** The sentence that makes a feat's own increase its casting ability, whether upstream has it as "inherit", a question or nothing. */
const INCREASED_ABILITY = /\bspellcasting ability\b[^.]*\bis the ability increased by this feat\b/i;
/** Features whose pick is the one an earlier feature's answer names ("based on the environment you chose for your Storm Aura"). */
const FOLLOWED_ANSWERS: ReadonlyArray<{ answer: string; followers: readonly string[] }> = [{
  answer: "Storm Aura|Barbarian|PHB|Storm Herald|XGE|3|XGE",
  followers: ["Storm Soul|Barbarian|PHB|Storm Herald|XGE|6|XGE", "Raging Storm|Barbarian|PHB|Storm Herald|XGE|14|XGE"],
}, {
  // Perfected Armor follows the model answered at Armor Model, in each edition.
  answer: "Armor Model|Artificer|EFA|Armorer|EFA|3|EFA", followers: ["Perfected Armor|Artificer|EFA|Armorer|EFA|15|EFA"],
}, {
  answer: "Armor Model|Artificer|TCE|Armorer|TCE|3|TCE", followers: ["Perfected Armor|Artificer|TCE|Armorer|TCE|15|TCE"],
}, {
  // Lunar Empowerment's benefit is the one of the phase answered at Lunar Embodiment.
  answer: "Lunar Embodiment|Sorcerer|PHB|Lunar|DSotDQ|1|DSotDQ", followers: ["Lunar Empowerment|Sorcerer|PHB|Lunar|DSotDQ|14|DSotDQ"],
}];

/** TCE p79: "Your spellcasting ability for the invocation is Intelligence, Wisdom, or Charisma". One the class gives never asks. */
const INVOCATION_ABILITY = {
  kind: "ability", key: PC_INVOCATION_ABILITY, label: "Spellcasting ability", count: 1, values: valuesOf(["int", "wis", "cha"], ABILITY_NAMES), context: "spellcasting",
} satisfies PcCatalogStoredChoice;
/** The invocations that cast nothing but force a save against the character's spell save DC. */
const INVOCATIONS_WITH_DC = new Set(["optionalFeature:investment of the chain master|tce", "optionalFeature:investment of the chain master|xphb"]);

function spellPackages(raw: UpstreamRecord, groups: UpstreamRecord[], { row, unsupported }: NormalizeContext): PcCatalogSpellGroup[] {
  const { metadata, choices } = row.content;
  const followed = FOLLOWED_CASTING[row.key];
  const increased = INCREASED_ABILITY.test(JSON.stringify(raw.entries ?? []));
  // Scion already pairs each cantrip with its resistance under one Planar Infusion answer.
  const planar = metadata.spellGroups;
  // An invocation a feat gives outside the class casts with the ability the player names (Eldritch Adept), and
  // until then with the one its record names.
  const invocation = row.kind === "optionalFeature" && row.families.includes("EI");
  const ids = new Set<string>();
  const packages = groups.map((group, index): PcCatalogSpellGroup => {
    const name = text(group.name);
    const namedId = name && `spells-named-${pcTrainingKey(name)}`;
    const id = namedId && !ids.has(namedId) ? namedId : `spells-${index + 1}`;
    ids.add(id);
    const label = reviewedPackageLabel(row.key) ?? name ?? `Spell package ${index + 1}`;
    const branch = groups.length > 1 ? { groupId: "spell-package", alternativeId: id } : undefined;
    const entry: PcCatalogSpellGroup = planar?.[index] ?? { id, label, ...(branch ? { branch } : {}) };
    const ability = abilityCode(group.ability);
    if (invocation) entry.abilityChoiceKey = PC_INVOCATION_ABILITY;
    if (followed) entry.abilityChoiceKey = PC_INITIATE_ABILITY;
    else if (increased) return entry; // `linkIncreasedAbility` names it once the increase is read.
    else if (ability) {
      entry.ability = ability;
      if (groups.length === 1) metadata.spellcastingAbility = ability;
    } else if (isRecord(group.ability)) {
      const values = valuesOf(strings(group.ability.choose).filter(value => abilityCode(value)), ABILITY_NAMES);
      if (values.length) {
        const key = entry.branch ? `spellcasting-ability-${entry.id}` : "spellcasting-ability";
        choices.push({ kind: "ability", key, label: "Spellcasting ability", count: 1, values, context: "spellcasting", branch: entry.branch });
        entry.abilityChoiceKey = key;
      } else unsupported("Unsupported spellcasting ability choice.");
    }
    return entry;
  });
  // One answer for every package: the ability of the held feat.
  if (followed) {
    choices.push({ kind: "ability", key: PC_INITIATE_ABILITY, label: `Spellcasting ability of ${followed} feat`, count: 1,
      values: valuesOf(["int", "wis", "cha"], ABILITY_NAMES), context: "spellcasting" });
  }
  if (packages.length > 1 && !planar) {
    const alternatives = packages.map(({ id, label }) => ({ id, label }));
    (metadata.groups ??= []).push({ id: "spell-package", label: "Spell package", alternatives });
  }
  metadata.spellGroups = packages;
  if (invocation) choices.push({ ...INVOCATION_ABILITY });
  return packages;
}

/** A feat that casts with the ability it raises asks once: its packages take the increase's answer, or its one fixed increase. */
function linkIncreasedAbility(raw: UpstreamRecord, { row, unsupported }: NormalizeContext): void {
  const { metadata, choices } = row.content;
  if (!metadata.spellGroups || !INCREASED_ABILITY.test(JSON.stringify(raw.entries ?? []))) return;
  const raises = choices.filter(choice => choice.kind === "ability" && !choice.context && choice.count === 1);
  const fixed = metadata.abilityIncreases ?? [];
  for (const group of metadata.spellGroups) {
    if (raises.length === 1 && !fixed.length) group.abilityChoiceKey = raises[0].key;
    else if (!raises.length && fixed.length === 1) group.ability = abilityCode(fixed[0].ability);
    else unsupported("Unsupported spellcasting ability choice.");
  }
}

function normalizeSpells(raw: UpstreamRecord, context: NormalizeContext): void {
  const { row, unsupported } = context;
  // Dread Allegiance grants the selected god's cantrip. The upstream subclass lists the same three as a separate pick.
  if (row.key === "subclass:scion of the three|rogue|xphb|frhof") return;
  const listed = paladinSpellGroups(row.key, records(raw.additionalSpells));
  const own = listed.length ? [] : ownPrintedSpells(row.key);
  const picks = listed.length ? [] : reviewedSpellbookPicks(row.key);
  const groups: UpstreamRecord[] = own.length || picks.length ? [{ ability: own[0]?.ability }] : listed;
  if (INVOCATIONS_WITH_DC.has(row.key)) row.content.choices.push({ ...INVOCATION_ABILITY });
  if (!groups.length) return;
  const packages = spellPackages(raw, groups, context);
  const suggestions: PcCatalogSuggestion[] = [];
  const sharedUses = new Map<string, number>();
  const basis = CLASS_KINDS.some(kind => kind === row.kind) ? "classLevel" : "characterLevel";
  const slots = spellSlots(row.key, raw.entries);
  groups.forEach((group, index) => {
    const { id: groupId, label, branch } = packages[index];
    const groupName = branch ? label : reviewedPackageLabel(row.key) ?? text(group.name);
    const payments = groups.length === 1 || group.name !== undefined ? reviewedPayments(row.key, group) : [];
    if (payments.length && row.key === "subclass:wild heart|barbarian|xphb|xphb") {
      packages[index].ability = "wis";
      row.content.metadata.spellcastingAbility = "wis";
    }
    for (const mode of ["known", "innate", "prepared", "expanded"] as const) {
      const levels = group[mode];
      if (!isRecord(levels)) continue;
      for (const [atLevel, entry] of Object.entries(levels)) {
        const slot = /^s[1-9]$/.test(atLevel);
        const rankExpansion = mode === "expanded" && (slot || atLevel === "s0");
        const level = rankExpansion ? undefined : slot ? Number(atLevel.slice(1))
          : /^\d+$/.test(atLevel) ? integer(Number(atLevel), 1, 20) : undefined;
        if (atLevel !== "_" && !level && !rankExpansion) {
          unsupported("Spell grant uses a slot-level or special unlock.");
          continue;
        }
        const rules = payments.filter(item => (item.mode ?? "innate") === mode && item.level === atLevel);
        for (const { value, path, daily, payment } of spellEntries(entry, unsupported, rules)) {
          let benefit = payment ?? (mode === "prepared"
            ? payments.find(item => item.mergePrepared?.at === atLevel && item.mergePrepared.spell === value) : undefined);
          if (benefit?.only && !benefit.only.some(spell => spell === value)) benefit = undefined;
          if (typeof value === "string" && (payment?.atWill?.includes(value)
            || (!payment && !daily && mode === "innate" && castsAtWill(raw.entries, value)))) benefit = AT_WILL;
          const spellGrant: PcCatalogSpellGrant = { groupId };
          // A payment is for a cast the character has, not a spell of its known list.
          const cast = benefit?.terms && mode === "known" ? "innate" : mode;
          if (benefit?.terms) {
            spellGrant.terms = benefit.terms;
            spellGrant.withSlot = benefit.withSlot;
            if (benefit.castTerms) spellGrant.castTerms = benefit.castTerms;
          }
          else if (slots.prepared && mode === "prepared") spellGrant.withSlot = true;
          if (level) spellGrant.levelBasis = slot ? "slotLevel" : basis;
          // The class whose pool pays: an optional feature has no class of its own to name it.
          else if (benefit?.terms?.kind === "resource") spellGrant.levelBasis = "classLevel";
          if (daily && mode !== "expanded") {
            spellGrant.daily = daily;
            const list = pcSharedDailyListKey({ spellGrant, mode, level });
            if (list !== undefined) {
              if (sharedUses.has(list) && sharedUses.get(list) !== daily.uses) {
                context.invalid("Shared daily spell allowances disagree.");
                continue;
              }
              sharedUses.set(list, daily.uses);
            }
            spellGrant.withSlot = slots.daily;
          }
          if (typeof value === "string") {
            if (mode === "known" && writesInBook(row.key, value)) spellGrant.book = true;
            const spell = suggestion(value, "PHB");
            if (spell) suggestions.push({ ...spell, group: groupName, level, mode: benefit?.prepared ? "prepared" : cast,
              spellGrant: mode === "expanded" ? spellGrant : { ...spellGrant, ...printedCastLevel(value) } });
            continue;
          }
          if (mode === "expanded" && value.choose === undefined) {
            const list = typeof value.all === "string" && spellFilter(value.all);
            if (list && (list.classes || list.sources) && !list.damageTypes && !list.ritual) {
              (row.content.metadata.spellLists ??= []).push({ groupId, level, ...list });
            } else unsupported("Spell list expansion is not imported.");
            continue;
          }
          const choose = value.choose;
          // A failed Savant pairing must not turn a book award into an ordinary spell grant.
          const allowSchool = !(row.kind === "subclass" && raw.className === "Wizard");
          let filter = reviewedSpellFilter(row.key, mode, atLevel, value.choose, levels[atLevel])
            ?? (typeof choose === "string" ? spellFilter(choose, allowSchool) : undefined);
          let quantity = value.count;
          if (isRecord(choose) && Array.isArray(choose.from) && value.count === undefined) {
            const names = choose.from.map(uid => typeof uid === "string" ? suggestion(uid, "PHB")?.name : undefined);
            if (names.length && names.every(name => name !== undefined)) filter = { names };
            quantity = choose.count;
          }
          const count = quantity === undefined ? 1 : integer(quantity, 1, PC_CATALOG_LIMITS.entries);
          const key = `${groupId}-${mode}-${atLevel}${path}`;
          if (filter && count && (!filter.names || count <= filter.names.length)) {
            if (row.key === "feat:boon of magic school mastery|au" && mode === "prepared" && path === "-will-1"
              && filter.levels?.length === 1 && filter.levels[0] === 1 && filter.schools) filter.ownList = true;
            row.content.choices.push({ kind: "spell", key, label: "Choose spells", count, filter, level, mode, branch, spellGrant });
          } else {
            row.content.choices.push({ kind: "manual", key, label: "Choose spells", text: "Use the spell selection rules in this option.", level, branch });
            unsupported("Unsupported spell grant or filter.");
          }
        }
      }
    }
    for (const { spell, level, terms, withSlot, castTerms, book } of [...reviewedAdditions(row.key, group), ...own]) {
      const added = suggestion(spell, "PHB");
      const spellGrant: PcCatalogSpellGrant = {
        groupId, ...(terms ? { terms, withSlot } : {}), ...(castTerms ? { castTerms } : {}), ...(level ? { levelBasis: basis } : {}), ...(book ? { book } : {}),
      };
      if (added) suggestions.push({ ...added, group: groupName, level, mode: terms ? "innate" : "known", spellGrant });
    }
  });
  for (const { terms, withSlot, ...pick } of picks) {
    row.content.choices.push({ kind: "spell", ...pick, spellGrant: { groupId: packages[0].id, terms, withSlot, levelBasis: basis } });
  }
  if (suggestions.length) row.content.metadata.spellSuggestions = uniqueBy(suggestions, value => JSON.stringify(value));
  if (row.kind === "subclass" && raw.className === "Wizard" && (raw.source === "PHB" || raw.source === "XPHB")) substituteCantrip(row.content, "minor illusion");
}

/**
 * The Illusionist's Minor Illusion reads "if you already know it, you learn a different Wizard cantrip" (PHB p. 118, XPHB
 * p. 175), which upstream keeps as a plain grant. It becomes the two packages the feats with that wording have (Cold
 * Caster): one names the cantrip, the other asks for one. The subclass's other spells stay outside them.
 */
function substituteCantrip({ metadata, choices }: PcCatalogImportRow["content"], cantrip: string): void {
  const grant = metadata.spellSuggestions?.find(entry => entry.name.toLowerCase() === cantrip && entry.mode === "known");
  if (!grant?.spellGrant) return;
  const groupId = "granted-cantrip";
  const alternatives = [{ id: "spells-named-cantrip", label: "Minor Illusion" }, { id: "spells-other-cantrip", label: "A different Wizard cantrip" }];
  const [named, other] = alternatives;
  (metadata.groups ??= []).push({ id: groupId, label: "Minor Illusion, or another cantrip if you know it", alternatives });
  metadata.spellGroups = [...metadata.spellGroups ?? [], ...alternatives.map(({ id, label }) => ({ id, label, branch: { groupId, alternativeId: id } }))];
  grant.spellGrant = { ...grant.spellGrant, groupId: named.id };
  choices.push({
    kind: "spell", key: `${other.id}-known`, label: "Choose spells", count: 1, filter: { levels: [0], classes: ["Wizard"] }, mode: "known",
    // No level of its own, so no level basis: the pick is asked with the package, where the school arrives (the 2014 grant is
    // keyed at level 1).
    branch: { groupId, alternativeId: other.id }, spellGrant: { groupId: other.id },
  });
}

/** Upstream's `equipmentType` keys: gear the player picks from a kind, not one item. */
const EQUIPMENT_TYPES: Record<string, string> = {
  instrumentMusical: "Musical instrument", toolArtisan: "Artisan's tools", setGaming: "Gaming set",
  weaponSimple: "Simple weapon", weaponSimpleMelee: "Simple melee weapon", weaponMartial: "Martial weapon",
  weaponMartialMelee: "Martial melee weapon", focusSpellcastingArcane: "Arcane focus",
  focusSpellcastingDruidic: "Druidic focus", focusSpellcastingHoly: "Holy symbol",
};
const equipmentType = (key: string): string => EQUIPMENT_TYPES[key] ?? titleCase(key.replace(/([a-z])([A-Z])/g, "$1 $2"));

/** Copper as the sheet's purse writes coins: "11 GP", "10 GP 5 SP". */
function coinText(copper: number): string {
  let left = copper;
  const parts = (["gp", "sp", "cp"] as const).flatMap(coin => {
    const count = Math.floor(left / PC_COIN_VALUES[coin]);
    left -= count * PC_COIN_VALUES[coin];
    return count > 0 ? [`${count} ${coin.toUpperCase()}`] : [];
  });
  return parts.join(" ");
}
const copper = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;

/**
 * Starting equipment per package ("A", "B"; `_` is none), in upstream order. Multi-pack options carry
 * a zero-based `pack` ordinal alongside the displayed group key so repeated `a`/`b` choices and
 * intervening common rows stay separate. An item is a link by name and source (keeping any authored
 * `displayName` beside it); a kind to pick (`equipmentType`), a keepsake (`special`), coins (`value`,
 * or what a pouch contains) and `goldAlternative` are text entries that name no item.
 */
function normalizeEquipment(raw: UpstreamRecord): PcCatalogEquipmentSuggestion[] {
  const data = isRecord(raw.startingEquipment) ? raw.startingEquipment.defaultData : raw.startingEquipment;
  const goldAlternative = isRecord(raw.startingEquipment) ? text(raw.startingEquipment.goldAlternative) : undefined;
  const rolledGold = goldAlternative ? render5eToolsText(goldAlternative).trim() : "";
  const packs = records(data);
  const multiPack = packs.length > 1 || (packs.length > 0 && Boolean(rolledGold));
  const suggestions: PcCatalogEquipmentSuggestion[] = [];
  let nextPack = 0;
  for (const pack of packs) {
    const start = suggestions.length;
    const ordinal = multiPack ? nextPack : undefined;
    for (const [key, entries] of Object.entries(pack)) {
      const group = key === "_" ? undefined : key;
      const add = (label: string, quantity?: number) => suggestions.push({
        kind: "text", label: label.slice(0, PC_CATALOG_LIMITS.name), group,
        ...quantity === undefined ? {} : { quantity },
        ...ordinal === undefined ? {} : { pack: ordinal },
      });
      for (const value of asArray(entries)) {
        const entry = isRecord(value) ? value : {};
        const quantity = integer(entry.quantity, 1, 999);
        const uid = text(isRecord(value) ? value.item : value);
        const item = uid && suggestion(uid, "DMG");
        const types = [...strings(entry.equipmentType), ...strings(entry.equipmentTypes)];
        const special = text(entry.special);
        const worth = copper(entry.worthValue);
        const shown = text(entry.displayName);
        const authoredName = shown ? render5eToolsText(shown).trim().slice(0, PC_CATALOG_LIMITS.name) || undefined : undefined;
        if (item) {
          suggestions.push({
            ...item, group, quantity,
            ...ordinal === undefined ? {} : { pack: ordinal },
            ...authoredName ? { displayName: authoredName } : {},
          });
        } else if (types.length) add(authoredName ?? types.map(equipmentType).join(" or "), quantity);
        else if (special) add(worth === undefined ? special : `${special} (worth ${coinText(worth)})`, quantity);
        const coins = copper(entry.value) ?? copper(entry.containsValue);
        if (coins !== undefined) add(coinText(coins));
      }
    }
    if (suggestions.length > start) nextPack += 1;
  }
  if (rolledGold) {
    const rollLabel = (/\bgp$/i.test(rolledGold) ? rolledGold : `${rolledGold} GP`).slice(0, PC_CATALOG_LIMITS.name);
    suggestions.push({
      kind: "text", label: "Or roll starting gold", rollLabel,
      ...multiPack ? { pack: nextPack } : {},
    });
  }
  return suggestions;
}

const CUSTOM_LINEAGE = "species:custom lineage|tce";
const CUSTOM_DARKVISION = "lineage:custom lineage; darkvision|custom lineage|tce|tce";
const CUSTOM_SKILL = "lineage:custom lineage; skill proficiency|custom lineage|tce|tce";
const CUSTOM_LINEAGE_VARIANTS = new Set([CUSTOM_DARKVISION, CUSTOM_SKILL]);

function singleAnyGrant(value: unknown): boolean {
  return Array.isArray(value) && value.length === 1 && isRecord(value[0])
    && Object.keys(value[0]).length === 1 && value[0].any === 1;
}

/**
 * The fields a species or lineage holds for its versions to choose from: at least one version clears each (`null`). MPMM's
 * Kobold has the skill of Craftiness and the cantrip of Draconic Sorcery, SCAG's Drow Descent the skills and the spells,
 * TCE's Custom Lineage the skill and the darkvision. Each version keeps its own, so the record itself gives none of them.
 */
function offeredFields({ identity, normalized }: InputRow, variants: readonly InputRow[]): Set<string> {
  if (identity.kind !== "species" && identity.kind !== "lineage") return new Set();
  const versions = variants.filter(({ base }) => base?.identity.key === identity.key);
  return new Set(Object.keys(normalized).filter(field => normalized[field] != null && versions.some(version => version.normalized[field] == null)));
}

// WoW p. 18 offers both Ranger's alternative and Void Warrior. Upstream labels
// both FS:R, which would also offer Void Warrior to Rangers and Hunters.
const DEMON_HUNTER_STYLE = "FS:DH";
const VOID_WARRIOR = "feat:void warrior|wow";
const STYLE_ALTERNATIVES: Record<string, string[]> = {
  "classFeature:fighting style|paladin|xphb|2|xphb": ["feat:blessed warrior|xphb"],
  "classFeature:fighting style|ranger|xphb|2|xphb": ["feat:druidic warrior|xphb"],
  "classFeature:fighting style|demon hunter|wow|2|wow": ["feat:druidic warrior|xphb", VOID_WARRIOR],
};

/** The printed wording of a species' creature type, where it is not Humanoid. */
const CREATURE_TYPE_WORDS: Readonly<Record<string, string>> = {
  aberration: "an Aberration", construct: "a Construct", dragon: "a Dragon", fey: "a Fey",
  monstrosity: "a Monstrosity", ooze: "an Ooze", undead: "Undead",
};

// Eberron, Ravenloft, Lorwyn and WoW species record a type their text never prints. A text that already
// says it keeps its own line.
function creatureTypeSection(raw: UpstreamRecord, { row, unsupported }: NormalizeContext): void {
  const [type, ...others] = strings(raw.creatureTypes);
  if (row.kind !== "species" || !type || type === "humanoid" && !others.length) return;
  if (row.content.sections.some(({ title, text }) => /creature type/i.test(stripInlineTags(`${title ?? ""} ${text}`)))) return;
  const words = others.length ? undefined : CREATURE_TYPE_WORDS[type];
  if (words) row.content.sections.unshift({ title: "Creature Type", text: `You are ${words}.` });
  else unsupported("Unsupported creature type.");
}

// XGE p. 28 names its options Arrows and AU p. 9 names them Shots: each subclass printing offers its own book's.
const ARCANE_SHOT_SOURCES: Record<string, string> = {
  "subclass:arcane archer|fighter|phb|xge": "XGE",
  "subclass:arcane archer|fighter|xphb|xge": "XGE",
  "subclass:arcane archer|fighter|xphb|au": "AU",
};

function normalizeGroups(raw: UpstreamRecord, context: NormalizeContext, parent?: InputRow): void {
  const { row } = context;
  for (const [kind, field, familyField] of [
    ["feat", "featProgression", "category"], ["optionalFeature", "optionalfeatureProgression", "featureType"],
  ] as const) {
    records(raw[field]).forEach((group, index) => {
      const families = strings(group[familyField]);
      if (row.key === "class:demon hunter|wow" && kind === "feat" && families.includes("FS:R") && families.includes("FS")) {
        families.push(DEMON_HUNTER_STYLE);
      }
      // The level 19 award reads "an Epic Boon or another feat of your choice for which you qualify": any feat answers it.
      const boonAward = kind === "feat" && families.length === 1 && families[0] === "EB";
      const label = boonAward ? "Epic Boon or another feat"
        : text(group.name) ?? (kind === "feat" ? "Choose feats" : "Choose optional features");
      // A required optional feature is granted at its level and counts towards that level's total.
      const required = kind === "optionalFeature" ? requiredByLevel(group) : new Map<number, string[]>();
      for (const [level, uids] of required) for (const uid of uids) context.reference("grant", "optionalFeature", uid, { level });
      let previous = 0;
      for (const { atLevel, level, total } of progressionSteps(group.progression)) {
        if (!families.length || total === undefined || level === undefined && atLevel !== "*") {
          context.unsupported(`Unsupported progression for "${label}".`);
          continue;
        }
        const gained = atLevel === "*" ? total : total - previous - (required.get(level!)?.length ?? 0);
        if (atLevel !== "*") previous = total;
        const source = kind === "optionalFeature" && families.includes("AS") ? ARCANE_SHOT_SOURCES[row.key] : undefined;
        const filter = { families: boonAward ? [] : families, ...(source ? { sources: [source] } : {}) };
        if (gained > 0) row.content.choices.push({ kind, key: `${field}-${index + 1}-${atLevel}`, label, count: gained, filter, level });
      }
    });
  }
  // Normalize identical inherited picks alike so stripLineageSpeciesGrants removes only the duplicate.
  if (singleAnyGrant(raw.feats) && (row.key === CUSTOM_LINEAGE ||
    (CUSTOM_LINEAGE_VARIANTS.has(row.key) && parent?.identity.key === CUSTOM_LINEAGE && singleAnyGrant(parent.normalized.feats)))) {
    row.content.choices.push({ kind: "feat", key: "custom-lineage-feat", label: "Choose a feat", count: 1, filter: { families: [] } });
    return;
  }
  if (records(raw.feats).length > 1) {
    featPackages(records(raw.feats), context);
    return;
  }
  records(raw.feats).forEach((grants, index) => {
    for (const [key, value] of Object.entries(grants)) {
      if (key === "anyFromCategory" && isRecord(value)) {
        const families = strings(value.category);
        if (families.length) row.content.choices.push({ kind: "feat", key: `feats-${index + 1}`, label: "Choose feats", count: integer(value.count) ?? 1, filter: { families } });
      } else if (key === "any" || key === "anyFromCategory") {
        row.content.choices.push({ kind: "manual", key: `feats-${index + 1}-${key}`, label: "Choose feats", text: "Choose feats using the option's rules." });
        context.unsupported("Unrestricted or unsupported feat choice.");
      } else if (value === true) {
        context.reference("grant", "feat", key);
      }
    }
  });
}

const NO_PSIONICS = "The input has no psionics.json: its talents and disciplines stay text.";

/**
 * A class's psionic columns become progressions, which `normalizeGroups` then reads. An order's Bonus Disciplines
 * become a pick from that order's own list. It stands on the order, like every other pick that becomes a held feature.
 */
function psionicPicks(raw: UpstreamRecord, context: NormalizeContext, index: ReadonlyMap<string, InputRow>): void {
  const { row } = context;
  if (row.kind === "class") {
    const groups = psionicProgressions(raw);
    if (!groups.length) return;
    if ([...index.values()].some(({ psionic }) => psionic)) raw.optionalfeatureProgression = [...asArray(raw.optionalfeatureProgression), ...groups];
    else context.unsupported(NO_PSIONICS);
  } else if (row.kind === "subclass") {
    for (const { identity, parent, normalized } of index.values()) {
      if (identity.kind !== "subclassFeature" || parent?.key !== row.key) continue;
      const bonus = bonusDisciplines(normalized.entries);
      if (!bonus) continue;
      const positions = [...index.values()].flatMap(option => {
        if (!option.psionic || !strings(option.normalized.featureType).includes(PSIONIC_FAMILIES.D) || option.normalized.order !== bonus.order) return [];
        return context.reference("mention", "optionalFeature", `${option.identity.name}|${option.identity.source}`) ?? [];
      });
      if (positions.length && bonus.count) {
        row.content.choices.push({
          kind: "catalog", key: "bonus-disciplines", label: identity.name, level: identity.level, count: bonus.count, positions,
        });
      } else context.unsupported(positions.length ? "Unsupported count of bonus disciplines." : NO_PSIONICS);
    }
  }
}

/** Feat family codes in words, for an alternative that picks from one (no hidden target text). */
const FAMILY_WORDS: Readonly<Record<string, string>> = {
  G: "General feat", O: "Origin feat", FS: "Fighting style", EB: "Epic Boon", D: "Dragonmark", DG: "Dark Gift",
};

/** The one group a background's alternative feat packages make: `feats` (14b). */
const FEAT_PACKAGES = "feats";

/**
 * Several `feats` entries are alternatives, one package each (Haunted One: Survivor or a Dark Gift; Rewarded: one of three
 * PHB feats). Each becomes a branch of one group: a named feat as a linked pick of that one target, so an unavailable
 * printing leaves its branch unavailable instead of granting it, and a family pick as a feat choice. Labels never name a
 * target, which may be hidden: the sheet shows a visible target's own name.
 */
function featPackages(packages: UpstreamRecord[], context: NormalizeContext): void {
  const { row } = context;
  const alternatives: Array<{ id: string; label: string }> = [];
  packages.forEach((grants, index) => {
    const id = `feats-${index + 1}`;
    const branch = { groupId: FEAT_PACKAGES, alternativeId: id };
    const entries = Object.entries(grants);
    const [key, value] = entries.length === 1 ? entries[0] : [];
    if (key === "anyFromCategory" && isRecord(value) && strings(value.category).length) {
      const families = strings(value.category);
      alternatives.push({ id, label: `${families.map(family => FAMILY_WORDS[family] ?? family).join(" or ")} of your choice` });
      row.content.choices.push({ kind: "feat", key: id, label: "Choose feats", count: integer(value.count) ?? 1, filter: { families }, branch });
    } else if (key !== undefined && value === true) {
      const position = context.reference("grant", "feat", key);
      if (position === undefined) return;
      alternatives.push({ id, label: `Feat ${index + 1}` });
      row.content.choices.push({ kind: "catalog", key: id, label: "Feat", count: 1, positions: [position], branch });
    } else {
      row.content.choices.push({ kind: "manual", key: `${id}-other`, label: "Choose feats", text: "Choose feats using the option's rules." });
      context.unsupported("Unrestricted or unsupported feat choice.");
    }
  });
  if (alternatives.length > 1) {
    row.content.metadata.groups = [...row.content.metadata.groups ?? [], { id: FEAT_PACKAGES, label: "Choose a feat", alternatives }];
  } else {
    // A lone package is no alternative: a named feat is granted (its link stays), a family pick stands on its own.
    row.content.choices = row.content.choices.flatMap(choice => choice.branch?.groupId !== FEAT_PACKAGES ? [choice]
      : choice.kind === "catalog" ? [] : [withoutBranch(choice)]);
  }
}

function withoutBranch<T extends { branch?: unknown }>(entry: T): T {
  const next = { ...entry };
  delete next.branch;
  return next;
}

const RENDERED_TAGS = new Set([
  "5etools", "action", "actresponse", "actsave", "actsavefail", "actsavesuccess", "acttrigger", "adventure", "atk", "atkr",
  "b", "book", "chance", "class", "classfeature", "condition", "creature", "damage", "dc", "deity", "dice",
  "filter", "h", "hit", "i", "item", "language", "quickref", "recharge", "scaledamage", "scaledice", "sense",
  "skill", "spell", "status", "subclass", "subclassfeature", "table", "u", "variantrule",
]);

function processText(value: string, context: NormalizeContext, requires: number[], key: string): void {
  const { row } = context;
  let spellChoices = 0;
  for (const match of value.matchAll(/\{@([a-zA-Z0-9]+)(?: ([^{}]*?))?\}/g)) {
    const tag = match[1].toLowerCase();
    const uid = match[2] ?? "";
    const kind = KIND_BY_TAG.get(tag);
    if (kind && kind !== "lineage") {
      const target = decodeUid(kind, uid);
      if (target?.key === row.key) continue;
      const position = context.reference("mention", kind, uid);
      if (position !== undefined) requires.push(position);
    } else if (tag === "filter" && context.inferSpellChoices && /^\s*choose\b/i.test(value)) {
      const [label, page, ...expression] = uid.split("|");
      if (page !== "spells") continue;
      const rule = expression.join("|");
      const condition = invocationCondition(row.key, rule);
      const filter = condition ? { classes: ["Warlock"], levels: [0], damageTypes: [...DAMAGE_TYPES] } : spellFilter(rule);
      const choiceKey = `spell-rule-${key}-${++spellChoices}`;
      if (choiceKey === context.supersededChoice) continue;
      if (filter) {
        const count = Number(/\bchoose\s+(\d+)\b/i.exec(value)?.[1] ?? 1);
        const known = !!condition || /\byour known\b/i.test(value) || undefined;
        row.content.choices.push({ kind: "spell", key: choiceKey, label: condition ? `Choose a known damaging Warlock cantrip (${condition})` : `Choose ${label}`, count, filter: { ...filter, known } });
      } else {
        row.content.choices.push({ kind: "manual", key: choiceKey, label: `Choose ${label}`, text: render5eToolsText(value) });
        context.unsupported("Unsupported spell filter in rules text.");
      }
    } else if (!RENDERED_TAGS.has(tag)) {
      context.unsupported(`Text uses "@${tag}"; its readable label was kept.`);
    }
  }
}

const MIXED_OPTIONS = "Mixed or unsupported entry options.";
const ENTRY_REFERENCE_FIELDS = [
  ["refClassFeature", "classFeature", "classFeature"], ["refSubclassFeature", "subclassFeature", "subclassFeature"],
  ["refOptionalfeature", "optionalFeature", "optionalfeature"], ["refFeat", "feat", "feat"],
] as const;

// Section text keeps its spell and item links, and the ones `NormalizeContext.links` finds; a lead-in is
// printed as plain words. Everything this file reads out of a text reads the printed entries, never a section.
const SECTION_TEXT_OPTIONS: RenderOptions = { ...DESCRIPTION_TEXT_OPTIONS, nested: true };
const SECTION_LABEL_OPTIONS: RenderOptions = { nested: true };
const NAMED_TEXT_TYPES = new Set(["statblock", "abilityDc", "abilityAttackMod"]);

function normalizeSections(entries: unknown, context: NormalizeContext): PcCatalogStoredSection[] {
  const visit = (entry: unknown, requires: number[], key: string): unknown => {
    if (typeof entry === "string") {
      processText(entry, context, requires, key);
      return entry;
    }
    if (Array.isArray(entry)) return entry.map((child, index) => visit(child, requires, `${key}-${index + 1}`)).filter(child => child !== undefined);
    if (!isRecord(entry)) return entry;
    const reference = ENTRY_REFERENCE_FIELDS.find(([type]) => entry.type === type);
    if (reference) {
      context.reference("feature", reference[1], entry[reference[2]]);
      return undefined;
    }
    const start = context.row.references.length;
    const data = { ...entry };
    for (const field of ["name", "entry", "entries", "items", "rows", "caption"]) {
      if (data[field] !== undefined) data[field] = visit(data[field], requires, `${key}-${field}`);
    }
    if (entry.type === "options") {
      const count = integer(entry.count);
      const positions = context.row.references.slice(start).flatMap((ref, offset) => ref.relation === "feature" ? [start + offset] : []);
      const label = text(entry.name) ?? "Choose features";
      if (positions.length && positions.length === asArray(entry.entries).length) {
        context.optionLists.push({ key: `options-${key}`, name: text(entry.name), count, positions, grantsAll: grantsAllFeatures(context.row.key, key, entry) });
      }
      if (count && positions.length && positions.length === asArray(entry.entries).length) {
        context.row.content.choices.push({ kind: "catalog", key: `options-${key}`, label, count, positions });
      } else {
        const readable = renderEntry(data);
        context.row.content.choices.push({ kind: "manual", key: `options-${key}`, label, text: requires.length ? "Choose using the option's rules." : readable || "Choose using the option's rules." });
        context.unsupported(MIXED_OPTIONS);
      }
    }
    if (typeof entry.type === "string" && entry.type.startsWith("ref")) context.unsupported(`Unsupported nested reference "${entry.type}".`);
    return data;
  };
  const parts = asArray(entries).flatMap(value => {
    // Backgrounds use a hanging list of independent fields, including the fixed feat grant.
    if (isRecord(value) && value.type === "list" && asArray(value.items).every(item => isRecord(item) && text(item.name))) return asArray(value.items);
    return [value];
  });
  return parts.flatMap((entry, index) => {
    const requires: number[] = [];
    const processed = visit(entry, requires, String(index + 1));
    // The name of a stat block or a formula is part of what it says, not a heading.
    const name = isRecord(processed) && !NAMED_TEXT_TYPES.has(String(processed.type)) ? text(processed.name) : undefined;
    const title = name ? render5eToolsText(name, SECTION_LABEL_OPTIONS).replace(/:$/, "") : undefined;
    if (title === "Feat") {
      context.row.references.forEach((reference, position) => {
        if (reference.relation === "grant") requires.push(position);
      });
    }
    const warnings: string[] = [];
    const rendered = renderEntryBlocks(name && isRecord(processed) ? { ...processed, name: undefined } : processed, {
      text: { ...SECTION_TEXT_OPTIONS, links: context.links }, label: SECTION_LABEL_OPTIONS, complete: true, statblock: context.statblock, warnings,
    });
    warnings.forEach(context.unsupported);
    return rendered ? [{ title, text: rendered, requires: requires.length ? [...new Set(requires)] : undefined }] : [];
  });
}

function prerequisiteLevel(value: unknown): number | undefined {
  return integer(isRecord(value) ? value.level : value, 1, 20);
}

/** A level clause from upstream `level`, or undefined when its shape is not understood. */
function levelClause(value: unknown): PcPrerequisiteClause | undefined {
  const minimum = prerequisiteLevel(value);
  if (!minimum) return undefined;
  if (!isRecord(value)) return { kind: "level", minimum };
  const subject = (field: unknown): { name: string; source?: string } | null | undefined => {
    if (field === undefined) return undefined;
    const name = isRecord(field) ? text(field.name) : undefined;
    if (!name || !isRecord(field) || field.source !== undefined && !text(field.source)) return null;
    const source = text(field.source);
    return source ? { name, source } : { name };
  };
  const classSubject = subject(value.class);
  const subclassSubject = subject(value.subclass);
  if (classSubject === null || subclassSubject === null || subclassSubject && !classSubject) return undefined;
  return {
    kind: "level", minimum,
    ...(classSubject ? { class: classSubject } : {}),
    ...(subclassSubject ? { subclass: subclassSubject } : {}),
  };
}

/** What each spellcasting field's feats print. 2014 asks for a spell, 2024 for one of the two features. */
const SPELLCASTING_PHRASES: Readonly<Record<string, string>> = {
  spellcasting: "Ability to cast at least one spell",
  spellcasting2020: "Spellcasting or Pact Magic",
  spellcastingFeature: "Spellcasting feature",
};

/** A linked record's printed name. A feat UID's third part is what the book prints, down to the choice it needs. */
function prerequisiteName(kind: PcCatalogKind, uid: string, name: string): string {
  // Class feature and subclass UIDs hold the class source there.
  return displayName(titleCase(kind === "feat" && uid.split("|")[2]?.trim() || name)).replace(SMALL_WORDS, word => word.toLowerCase());
}

/** Capital first letters, keeping the hyphen of "Half-Elf" that `titleCase` drops. */
const capitalise = (value: string): string => value.replace(/\b\w/g, char => char.toUpperCase());

/** A species or background requirement recorded as fields. Only a tagged display text names a printing. */
function describedPrerequisite(kind: PcCatalogKind, entry: UpstreamRecord, addText: (value: string) => string): string | undefined {
  const printed = text(entry.displayEntry);
  const name = text(entry.name);
  const subrace = text(entry.subrace);
  const label = printed ? addText(printed)
    : !name ? undefined
    : subrace ? `${capitalise(subrace)} ${name.toLowerCase()}`
    : capitalise(name);
  return label && kind === "background" ? `${label} background` : label;
}

/** The feat category a pick needs, or forbids a second of. */
function categoryPrerequisite(codes: string[], excluded: boolean): string {
  const words = codes.map(code => FAMILY_WORDS[code] ?? code).join(" or ");
  const feats = /feat$/i.test(words) ? words : `${words} feat`;
  return excluded ? `no other ${feats}` : `requires ${/^[aeiou]/i.test(feats) ? "an" : "a"} ${feats}`;
}

/**
 * The rendered prerequisite sections and, beside them, one rule branch per original alternative,
 * built from the resolved upstream before any text is flattened. A branch keeps every reference
 * position its text is guarded by, even when it renders no text.
 */
function normalizePrerequisites(raw: unknown, context: NormalizeContext): { sections: PcCatalogStoredSection[]; rules: PcPrerequisiteBranch[] } {
  const sections: PcCatalogStoredSection[] = [];
  const rules: PcPrerequisiteBranch[] = [];
  let index = 0;
  for (const branch of asArray(raw)) {
    if (!isRecord(branch)) {
      rules.push({ requires: [], clauses: [{ kind: "unsupported" }] });
      continue;
    }
    const textKey = `prerequisite-${++index}`;
    const requires: number[] = [];
    const clauses: PcPrerequisiteClause[] = [];
    const guidance = (field: string, value: unknown) => clauses.push({ kind: "guidance", field, value });
    const addText = (value: string) => {
      processText(value, context, requires, textKey);
      return render5eToolsText(value);
    };
    const parts: string[] = [];
    for (const [key, value] of Object.entries(branch)) {
      const kind = KIND_BY_TAG.get(key.toLowerCase());
      if (key === "level") {
        clauses.push(levelClause(value) ?? { kind: "unsupported" });
        const level = prerequisiteLevel(value);
        const classInfo = isRecord(value) && isRecord(value.class) ? value.class : undefined;
        const className = text(classInfo?.name);
        const subclassInfo = isRecord(value) && isRecord(value.subclass) ? value.subclass : undefined;
        const subclassName = text(subclassInfo?.name);
        const classSource = text(classInfo?.source);
        const subclassSource = text(subclassInfo?.source);
        // Structured prerequisites can describe a class or subclass without identifying its printing.
        if (className && classSource) {
          const position = context.reference("mention", "class", `${className}|${classSource}`);
          if (position !== undefined) requires.push(position);
          if (subclassName && subclassSource) {
            const position = context.reference("mention", "subclass", `${subclassName}|${className}|${classSource}|${subclassSource}`);
            if (position !== undefined) requires.push(position);
          }
        }
        if (level) parts.push(`${[subclassName, className].filter(Boolean).join(" ") || "Character"} level ${level}+`);
      } else if (value === undefined || value === null || value === false) {
        continue;
      } else if (key === "ability") {
        guidance(key, value);
        const groups = records(value).map(group => Object.entries(group).map(([ability, score]) => `${ABILITY_NAMES[ability] ?? ability} ${String(score)}+`).join(" and "));
        if (groups.length) parts.push(groups.join(" or "));
      } else if (key.toLowerCase().startsWith("spellcasting") || key === "pact") {
        guidance(key, value);
        if (value) {
          const pact = String(value);
          parts.push(key === "pact"
            ? pact.toLowerCase() === "talisman"
              ? "Pact of the Talisman (a 2024 Warlock has no way to take this pact)"
              : `Pact of the ${titleCase(pact)}`
            : SPELLCASTING_PHRASES[key] ?? "Spellcasting");
        }
      } else if (kind && kind !== "lineage") {
        guidance(key, value);
        const names = asArray(value).flatMap(entry => {
          if (isRecord(entry)) return describedPrerequisite(kind, entry, addText) ?? [];
          const uid = text(entry);
          const target = uid ? decodeUid(kind, uid) : undefined;
          if (!uid || !target) return [];
          const position = context.reference("mention", kind, uid);
          if (position !== undefined) requires.push(position);
          return [prerequisiteName(kind, uid, target.name)];
        });
        if (names.length) parts.push(names.join(" or "));
      } else if (key === "spell") {
        guidance(key, value);
        const labels = asArray(value).flatMap(entry => {
          const label = isRecord(entry) ? text(entry.entry) ?? text(entry.entrySummary) : text(entry)?.split(/[|#]/)[0];
          return label ? [addText(label)] : [];
        });
        if (labels.length) parts.push(labels.join(" or "));
      } else if ((key === "featCategory" || key === "exclusiveFeatCategory") && strings(value).length) {
        guidance(key, value);
        parts.push(categoryPrerequisite(strings(value), key === "exclusiveFeatCategory"));
      } else if (key === "proficiency") {
        guidance(key, value);
        const labels = records(value).flatMap(group => Object.entries(group).map(([type, name]) => `${String(name)} ${type === "weaponGroup" ? "weapon" : type} proficiency`));
        if (labels.length) parts.push(labels.join(" or "));
      } else {
        const labels = asArray(value).flatMap(entry => {
          const readable = isRecord(entry) ? text(entry.entry) ?? text(entry.entrySummary) ?? text(entry.name) : text(entry);
          return readable ? [addText(readable)] : [];
        });
        if (labels.length) {
          guidance(key, value);
          // The books say what a named class feature is: "Fighting Style Feature".
          parts.push(`${labels.join(" or ")}${key === "feature" ? " Feature" : ""}`);
        } else if (value) {
          clauses.push({ kind: "unsupported" });
          parts.push(titleCase(key));
          context.unsupported(`Unsupported prerequisite "${key}".`);
        }
      }
    }
    const guards = [...new Set(requires)];
    rules.push({ requires: guards, clauses: clauses.length ? clauses : [{ kind: "unsupported" }] });
    if (parts.length) sections.push({ text: parts.join(" and "), requires: guards.length ? guards : undefined });
  }
  return { sections, rules };
}

function abilityCode(value: unknown): PcAbility | undefined {
  const code = text(value);
  return code && Object.hasOwn(ABILITY_NAMES, code) ? code as PcAbility : undefined;
}

function progressionTable(value: unknown, max = 999): PcProgressionTable | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) return undefined;
  const numbers = Array.from(value, entry => integer(entry, 0, max));
  return numbers.every(entry => entry !== undefined) ? numbers : undefined;
}

function parsePreparedFormula(value: unknown): PcCatalogSpellcastingRules["countFormula"] | undefined {
  const formula = text(value);
  if (!formula) return undefined;
  const terms = formula.split("+").map(part => part.trim()).filter(Boolean);
  if (terms.length !== 2) return undefined;
  let ability: PcAbility | undefined;
  let levelFactor: number | undefined;
  for (const term of terms) {
    const abilityMatch = /^<\$(str|dex|con|int|wis|cha)_mod\$>$/i.exec(term);
    if (abilityMatch) {
      ability = abilityMatch[1].toLowerCase() as PcAbility;
      continue;
    }
    const levelMatch = /^<\$level\$>(?:\s*([/*])\s*(\d+(?:\.\d+)?))?$/i.exec(term);
    if (levelMatch) {
      const [, operator, rawNumber] = levelMatch;
      const operand = rawNumber ? Number(rawNumber) : 1;
      if (operator === "/" && operand > 0) levelFactor = 1 / operand;
      else if (operator === "*" && operand >= 0) levelFactor = operand;
      else if (!operator) levelFactor = 1;
    }
  }
  return ability && levelFactor !== undefined && Number.isFinite(levelFactor) && levelFactor >= 0 && levelFactor <= 99
    ? { ability, levelFactor } : undefined;
}

function extractCustomSlots(raw: UpstreamRecord, kind: PcCatalogKind): number[][] | undefined {
  const groups = records(raw[kind === "subclass" ? "subclassTableGroups" : "classTableGroups"]);
  for (const group of groups) {
    if (!Array.isArray(group.rowsSpellProgression)) continue;
    const rows = group.rowsSpellProgression;
    if (rows.length < 1 || rows.length > 20) continue;
    const parsed = rows.map(row => {
      if (!Array.isArray(row) || row.length > 9) return undefined;
      const slots = row.map(cell => integer(cell, 0, 99));
      return slots.every(slot => slot !== undefined) ? slots : undefined;
    });
    if (parsed.every(row => row !== undefined)) return parsed;
  }
  return undefined;
}

function fixedSpellUnlocks(value: unknown): PcCatalogSpellcastingRules["fixedUnlocks"] {
  if (!isRecord(value)) return undefined;
  const unlocks: NonNullable<PcCatalogSpellcastingRules["fixedUnlocks"]> = [];
  for (const [at, awards] of Object.entries(value)) {
    if (!/^(?:[1-9]|1\d|20)$/.test(at) || !isRecord(awards) || !Object.keys(awards).length) return undefined;
    for (const [spell, amount] of Object.entries(awards)) {
      const count = integer(amount, 1, PC_CATALOG_LIMITS.entries);
      if (!/^[1-9]$/.test(spell) || !count || unlocks.length >= PC_CATALOG_LIMITS.level) return undefined;
      unlocks.push({ level: Number(at), spellLevel: Number(spell), count });
    }
  }
  return unlocks.length ? unlocks : undefined;
}

function normalizeClassSpellcasting(raw: UpstreamRecord, { row: { kind, edition }, unsupported }: NormalizeContext): PcCatalogSpellcastingRules | undefined {
  if (kind !== "class" && kind !== "subclass") return undefined;
  let progression: PcCatalogSpellcastingRules["progression"] | undefined;
  let roundUp: true | undefined;
  let slotsByLevel: number[][] | undefined;
  switch (text(raw.casterProgression)) {
    case "full": progression = "full"; break;
    case "1/2":
      progression = "half";
      if (edition === "2024") roundUp = true;
      break;
    case "artificer":
      progression = "half";
      roundUp = true;
      break;
    case "1/3": progression = "third"; break;
    case "pact": progression = "pact"; break;
    default: {
      const customSlots = extractCustomSlots(raw, kind);
      if (!customSlots) return undefined;
      progression = "custom";
      slotsByLevel = customSlots;
    }
  }
  const ability = abilityCode(raw.spellcastingAbility);
  const cantripsByLevel = progressionTable(raw.cantripProgression);
  const preparedTable = progressionTable(raw.preparedSpellsProgression);
  const preparedFormula = parsePreparedFormula(raw.preparedSpells);
  const knownTable = progressionTable(raw.spellsKnownProgression);
  const preparation: PcCatalogSpellcastingRules["preparation"] = preparedTable || preparedFormula
    ? "prepared" : knownTable ? "known" : "none";
  const countByLevel = preparedTable ?? (preparedFormula ? undefined : knownTable);
  const countFormula = preparedTable ? undefined : preparedFormula;
  const bookByLevel = progressionTable(raw.spellsKnownProgressionFixed, PC_CATALOG_LIMITS.entries);
  const allowLowerBookLevels = raw.spellsKnownProgressionFixedAllowLowerLevel;
  const fixedUnlocks = fixedSpellUnlocks(raw.spellsKnownProgressionFixedByLevel);
  if (raw.spellsKnownProgressionFixed !== undefined && !bookByLevel) unsupported("Invalid spellbook progression.");
  if (allowLowerBookLevels !== undefined && (!bookByLevel || typeof allowLowerBookLevels !== "boolean")) unsupported("Invalid spellbook level permission.");
  if (raw.spellsKnownProgressionFixedByLevel !== undefined && !fixedUnlocks) unsupported("Invalid fixed spell unlocks.");
  return {
    ...(ability ? { ability } : {}),
    progression,
    ...(roundUp ? { roundUp } : {}),
    ...(slotsByLevel ? { slotsByLevel } : {}),
    ...(cantripsByLevel ? { cantripsByLevel } : {}),
    preparation,
    ...(countByLevel ? { countByLevel } : {}),
    ...(countFormula ? { countFormula } : {}),
    ...(bookByLevel ? { bookByLevel } : {}),
    ...(bookByLevel && typeof allowLowerBookLevels === "boolean" ? { allowLowerBookLevels } : {}),
    ...(fixedUnlocks ? { fixedUnlocks } : {}),
  };
}

const NON_RESOURCE_FILTER = /\{@filter\s+[^{}]*\|(?:spells|optionalfeatures|psionics)(?:\||})/i;
const NON_RESOURCE_LABEL = /^(?:cantrips?(?: known)?|spells? (?:known|prepared)|prepared spells|spell slots|slot level|invocations?(?: known)?|infusions? known|plans? known|weapon mastery|talents? known|disciplines? known|magic items|infused items|psi limit|\d+(?:st|nd|rd|th))$/i;

function tableCellCount(value: unknown): number | undefined {
  const num = integer(value, 0, 999);
  if (num !== undefined) return num;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "—" || trimmed === "-" || trimmed === "–") return 0;
  return /^\d+$/.test(trimmed) ? integer(Number(trimmed), 0, 999) : undefined;
}

function normalizeClassResources(raw: UpstreamRecord): PcCatalogResource[] | undefined {
  const resources: PcCatalogResource[] = [];
  const usedKeys = new Set<string>();
  for (const group of records(raw.classTableGroups)) {
    const title = text(group.title);
    if (title && /spell slots/i.test(title)) continue;
    if (!Array.isArray(group.colLabels) || !Array.isArray(group.rows) || group.rows.length < 1 || group.rows.length > 20) continue;
    if (!group.rows.every(Array.isArray)) continue;
    group.colLabels.forEach((rawCol: unknown, colIndex: number) => {
      const colLabel = text(rawCol);
      if (!colLabel || NON_RESOURCE_FILTER.test(colLabel)) return;
      const label = render5eToolsText(colLabel).trim();
      if (!label || NON_RESOURCE_LABEL.test(label)) return;
      const cells = (group.rows as unknown[][]).map(row => tableCellCount(row[colIndex]));
      if (!cells.every(cell => cell !== undefined) || !cells.some(cell => cell > 0)) return;
      const baseKey = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 56) || `resource-${resources.length + 1}`;
      let key = baseKey;
      for (let suffix = 2; usedKeys.has(key); suffix += 1) key = `${baseKey}-${suffix}`;
      usedKeys.add(key);
      resources.push({ key, label, capacity: { kind: "table", by: "classLevel", table: cells }, recovery: [{ on: "long", kind: "all" }] });
    });
  }
  return resources.length ? resources : undefined;
}

function normalizePrimaryAbilities(raw: UpstreamRecord): PcAbility[] | undefined {
  const abilities: PcAbility[] = [];
  for (const entry of records(raw.primaryAbility)) {
    for (const [key, enabled] of Object.entries(entry)) {
      const ability = enabled === true ? abilityCode(key) : undefined;
      if (ability && !abilities.includes(ability)) abilities.push(ability);
    }
  }
  return abilities.length ? abilities : undefined;
}

/**
 * What multiclassing asks of a class. 2014 classes print `requirements` (`{dex, wis}` is both, `{or: [{str, dex}]}` either);
 * 2024 classes print only the primary ability, needed at 13 (one object with two keys is both, two objects either).
 * A class with neither (Mystic, sidekicks) stays unknown. A reskin reads what it copies, as it does for its features.
 */
function normalizeMulticlassRequirements(raw: UpstreamRecord, context: NormalizeContext): PcAbilityMinimums[] | undefined {
  const printed = isRecord(raw.multiclassing) ? raw.multiclassing.requirements : undefined;
  if (printed === undefined) {
    const primary = records(raw.primaryAbility).map(entry => Object.fromEntries(Object.entries(entry).flatMap(([key, enabled]) => {
      const ability = enabled === true ? abilityCode(key) : undefined;
      return ability ? [[ability, 13]] : [];
    })) as PcAbilityMinimums).filter(minimums => Object.keys(minimums).length);
    return primary.length ? primary : undefined;
  }
  let complete = true;
  const read = (entry: unknown): [PcAbility, number][] => isRecord(entry) ? Object.entries(entry).flatMap(([key, value]) => {
    if (key === "or") return [];
    const ability = abilityCode(key);
    const minimum = integer(value, 1, 30);
    if (!ability || !minimum) complete = false;
    return ability && minimum ? [[ability, minimum]] : [];
  }) : [];
  const all = read(printed);
  const either = isRecord(printed) ? records(printed.or) : [];
  // Each key of an `or` entry is a way in, on top of whatever is asked alongside.
  const alternatives = either.length === 1 ? read(either[0]).map(one => Object.fromEntries([...all, one])) : [Object.fromEntries(all)];
  if (!complete || either.length > 1 || !alternatives.every(minimums => Object.keys(minimums).length)) {
    context.unsupported("The multiclass requirement is not read; nothing is marked.");
    return undefined;
  }
  return alternatives;
}

/** Restrictions printed as text, by option key: the species that may take it. */
const REQUIRED_SPECIES: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  // Battlerager, SCAG p121 (and its copy under the 2024 Barbarian): dwarves only. Duergar are dwarves.
  ["phb", "xphb"].map(source => [`subclass:battlerager|barbarian|${source}|scag`, ["Dwarf", "Dwarf (Kaladesh)", "Duergar"]]),
);

/**
 * Base features whose later progression entries reprint them unchanged (design §4): the class grants each once, at its
 * reviewed base entry, and the counter it owns scales with the class level. Reviewed for the XPHB Fighter and its
 * unmodified WoW copy only, by exact base and later keys. The later rows stay in the catalog to browse.
 */
const FIGHTER_REPRINTS: readonly { base: string; later: readonly string[] }[] = [
  { base: "classFeature:action surge|fighter|xphb|2|xphb", later: ["classFeature:action surge|fighter|xphb|17|xphb"] },
  { base: "classFeature:indomitable|fighter|xphb|9|xphb", later: ["classFeature:indomitable|fighter|xphb|13|xphb", "classFeature:indomitable|fighter|xphb|17|xphb"] },
];
const REPEATED_GRANTS: Readonly<Record<string, typeof FIGHTER_REPRINTS>> = {
  "class:fighter|xphb": FIGHTER_REPRINTS,
  "class:warrior|wow": FIGHTER_REPRINTS,
};
/** Record fields a reprint may change: where it is printed, not what it grants. Every other field must be equal. */
const REPRINT_FIELDS = new Set(["level", "page", "srd", "srd52", "basicRules", "basicRules2024"]);

const withoutFields = (record: UpstreamRecord, fields: ReadonlySet<string>) =>
  JSON.stringify(Object.entries(record).filter(([field]) => !fields.has(field)).sort(([a], [b]) => a.localeCompare(b)));

/**
 * The progression entries of `ownerKey` that reprint a reviewed base feature, to grant nothing: a reviewed later key whose
 * base key is granted too, by an entry with the same edge flags, and whose resolved record equals the base's apart from
 * its level and page. A later entry without its base, or one that differs, stays a grant and is reported.
 */
function repeatedGrants(ownerKey: string, entries: unknown[], index: Map<string, InputRow>, unsupported: (message: string) => void): Set<number> {
  const skipped = new Set<number>();
  const reprints = REPEATED_GRANTS[ownerKey];
  if (!reprints) return skipped;
  // The first entry of each key, by position.
  const byKey = new Map<string, number>();
  for (const [position, entry] of entries.entries()) {
    const uid = isRecord(entry) ? entry.classFeature : entry;
    const key = typeof uid === "string" ? decodeUid("classFeature", uid)?.key : undefined;
    if (key && !byKey.has(key)) byKey.set(key, position);
  }
  const flags = (entry: unknown) => isRecord(entry) ? withoutFields(entry, new Set(["classFeature"])) : "[]";
  for (const { base, later } of reprints) {
    const basePosition = byKey.get(base);
    const baseRow = index.get(base);
    for (const key of later) {
      const position = byKey.get(key);
      if (position === undefined) continue;
      const row = index.get(key);
      const name = row?.identity.name ?? key;
      const level = row?.identity.level ?? "?";
      if (basePosition === undefined || basePosition > position || !baseRow) {
        unsupported(`Repeated "${name}" at level ${level} has no reviewed base grant and stays a grant.`);
      } else if (!row || flags(entries[position]) !== flags(entries[basePosition])
        || withoutFields(row.normalized, REPRINT_FIELDS) !== withoutFields(baseRow.normalized, REPRINT_FIELDS)) {
        unsupported(`Repeated "${name}" at level ${level} differs from its first grant and stays a grant.`);
      } else {
        skipped.add(position);
      }
    }
  }
  return skipped;
}

const pairLookup = (index: ReadonlyMap<string, InputRow>, kept?: ReadonlyMap<string, unknown>): PairLookup => key => {
  const input = !kept || kept.has(key) ? index.get(key) : undefined;
  return input && { name: input.identity.name, source: input.identity.source, raw: input.normalized };
};

/** Table instructions for payments and timing that the sheet leaves to the player. */
const TABLE_NOTES: Readonly<Record<string, { title: string; text: string }>> = {
  "subclassFeature:ethereal step|ranger|phb|horizon walker|xge|7|xge": { title: "Ethereal Step at the table",
    text: "As a Bonus Action, spend one use for Etherealness until the end of this turn. Track the return manually." },
  "subclassFeature:double jump|demon hunter|wow|demon hunter|wow|3|wow": { title: "Double Jump at the table",
    text: "Spend one Soul Fragment manually. Cast Jump as a Bonus Action or Feather Fall as a Reaction to a fall. These casts use no spell slot." },
  "subclassFeature:warglaive mastery|demon hunter|wow|demon hunter|wow|11|wow": { title: "Warglaive Mastery at the table",
    text: "As a Bonus Action, spend one Soul Fragment manually for Throw Glaive instead of a spell slot. Use one ricochet as a table ruling. The ordinary Cast button still spends a slot." },
  "subclassFeature:disrupt|demon hunter|wow|demon hunter|wow|11|wow": { title: "Disrupt at the table",
    text: "Use your Reaction when a creature triggers Counterspell. Spend two Soul Fragments and a spell slot of level 3 or higher for Counterspell. Track both payments manually." },
  "subclassFeature:ancient might|ranger|xphb|hollow warden|rhw|15|rhw": { title: "Persistent Wrath at the table",
    text: "While transformed, settle the hit before applying zero HP. If the hit would drop you to zero without killing you, you can set your Hit Points to twice your class level and spend one use. Keep your form and concentration." },
};

function normalizeRow(
  input: InputRow, index: Map<string, InputRow>, variants: InputRow[], plan: PcCatalogImportPlan, pools: TrainingPools,
  optionLists?: Map<string, FeatureList[]>, awards: CatalogAwards = NO_AWARDS,
): PcCatalogImportRow {
  const { identity } = input;
  const school = awards.schools.get(identity.key);
  // Ordinary processing reads the spells the school award leaves, on a copy: the index keeps every record unchanged.
  const raw: UpstreamRecord = { ...input.normalized, ...(school ? { additionalSpells: school.additionalSpells } : {}) };
  for (const field of offeredFields(input, variants)) delete raw[field];
  const prerequisiteLevels = records(raw.prerequisite).map(branch => prerequisiteLevel(branch.level));
  const row: PcCatalogImportRow = {
    key: identity.key, kind: identity.kind, name: displayName(identity.name), source: identity.source,
    edition: editionOf(raw, identity.source), page: integer(raw.page, 1, 65535), level: identity.level,
    families: identity.key === VOID_WARRIOR && raw.category === "FS:R"
      ? [DEMON_HUNTER_STYLE] : strings(raw.category ?? raw.featureType),
    content: { sections: [], metadata: {}, choices: [] }, references: [], upstream: input.raw,
  };
  if (row.level === undefined && prerequisiteLevels.length && prerequisiteLevels.every(level => level !== undefined)) {
    row.level = Math.min(...prerequisiteLevels);
  }
  const unsupportedMessages = new Set<string>();
  let renderedParagraphs: string[] | undefined;
  // An option's own name in its text opens nothing new.
  const { option } = pools.links;
  const links: TextLinks = option ? { ...pools.links, option: (tag, body) => {
    const target = option(tag, body);
    return target?.key === row.key ? undefined : target;
  } } : pools.links;
  const context: NormalizeContext = {
    row, pools: pools.tools, weapons: pools.weapons, statblock: pools.statblock, links, optionLists: [], styleLinks: [], supersededChoice: awards.superseded.get(identity.key),
    poolEdition: poolEditionOf(raw, identity.source),
    paragraphs: () => (renderedParagraphs ??= paragraphs(raw.entries)),
    itemLines: () => itemLines(raw.entries),
    inferSpellChoices: raw.additionalSpells === undefined,
    unsupported: message => unsupportedMessages.add(message),
    invalid: message => plan.invalid.push({ label: identity.key, message }),
    reference(relation, kind, uid, options) {
      const target = typeof uid === "string" ? decodeUid(kind, uid) : undefined;
      if (!target) {
        context.invalid(`Malformed ${kind} reference.`);
        return undefined;
      }
      // These inline feats describe the class progression's alternatives.
      // Keep text mentions so hidden targets still gate the whole paragraph.
      if (relation === "feature" && kind === "feat" && STYLE_ALTERNATIVES[row.key]?.includes(target.key)) {
        context.styleLinks.push(String(uid));
        return undefined;
      }
      if (relation === "mention") {
        const existing = row.references.findIndex(reference => reference.target.key === target.key);
        if (existing >= 0) return existing;
      }
      row.references.push({
        relation, target: { kind, key: target.key },
        level: options?.progression ? target.level : options?.level, grantsSubclass: options?.grantsSubclass,
      });
      return row.references.length - 1;
    },
  };

  if (input.parent) row.references.push({ relation: "parent", target: { kind: input.parent.kind, key: input.parent.key } });
  const progressionKind = row.kind === "class" ? "classFeature" : row.kind === "subclass" ? "subclassFeature" : undefined;
  if (progressionKind) {
    const entries = asArray(raw[`${progressionKind}s`]);
    const repeated = repeatedGrants(row.key, entries, index, context.unsupported);
    const replaced = row.kind !== "class" ? new Set<number>() : worldSkipped(row.source, entries.map(entry => {
      const uid = isRecord(entry) ? entry.classFeature : entry;
      return typeof uid === "string" ? decodeUid("classFeature", uid)?.key : undefined;
    }), pairLookup(index));
    for (const [position, entry] of entries.entries()) {
      if (repeated.has(position) || replaced.has(position)) continue;
      const uid = isRecord(entry) ? entry[progressionKind] : entry;
      context.reference("progression", progressionKind, uid, { progression: true, grantsSubclass: isRecord(entry) && entry.gainSubclassFeature === true });
    }
  }
  if (row.kind === "class") for (const uid of asArray(raw.includeSubclassesFrom)) context.reference("mention", "class", uid, { grantsSubclass: true });
  const variantPositions: number[] = [];
  for (const variant of variants) {
    variantPositions.push(row.references.length);
    row.references.push({ relation: "variant", target: { kind: variant.identity.kind, key: variant.identity.key } });
  }
  if (variantPositions.length) {
    const lineage = row.kind === "species" || row.kind === "lineage";
    row.content.choices.push({
      kind: lineage ? "lineage" : "variant", key: lineage ? "lineage" : "variant",
      label: lineage ? "Choose a lineage" : "Choose a variant", count: 1, positions: variantPositions,
    });
  }

  const { metadata } = row.content;
  // Read from the record before any source is left out: a printed feat this catalog lacks is not owed.
  if (row.kind === "background") {
    const owes = [...(raw.ability === undefined ? ["abilities" as const] : []), ...(raw.feats === undefined ? ["feat" as const] : [])];
    if (owes.length) metadata.owes = owes;
    if (Object.hasOwn(GRANTED_PACKAGES, row.key)) metadata.grantedPackages = [...GRANTED_PACKAGES[row.key]];
  }
  normalizeDefenses(raw, context);
  if (!variantPositions.length || records(raw.additionalSpells).length <= 1) normalizeSpells(raw, context);
  if (school) row.content.choices.push(...school.choices);
  if (isRecord(raw.hd)) {
    const count = integer(raw.hd.number, 1, 20);
    const upstreamFaces = integer(raw.hd.faces);
    const faces = PC_HIT_DICE.find(die => die === upstreamFaces);
    if (count && faces) metadata.hitDie = { count, faces };
  }
  const savingThrows = strings(raw.proficiency).filter(ability => Object.hasOwn(ABILITY_NAMES, ability));
  if (savingThrows.length) metadata.savingThrows = savingThrows;
  const spellcasting = normalizeClassSpellcasting(raw, context);
  const spellChanges = spellcasting && SPELL_CHANGES.get(row.key);
  if (spellChanges) metadata.spellChanges = spellChanges;
  if (spellcasting) metadata.spellcasting = spellcasting;
  else {
    const spellcastingAbility = abilityCode(raw.spellcastingAbility);
    if (spellcastingAbility) metadata.spellcastingAbility = spellcastingAbility;
  }
  if (row.kind === "class") {
    const progression = new Set(row.references.flatMap(ref =>
      ref.relation === "progression" && index.has(ref.target.key) ? [ref.target.key] : []));
    const resources = withPrintedClassPool(
      row.key, normalizeClassResources(raw), progression, key => index.has(key), context.unsupported);
    applyClassRecovery(row.key, resources, progression, context.unsupported);
    if (resources) metadata.resources = resources;
    const primaryAbilities = normalizePrimaryAbilities(raw);
    if (primaryAbilities) metadata.primaryAbilities = primaryAbilities;
    const requirements = normalizeMulticlassRequirements(raw, context);
    if (requirements) metadata.multiclassRequirements = requirements;
  }
  if (Object.hasOwn(REQUIRED_SPECIES, row.key)) {
    metadata.requiredSpecies = [...REQUIRED_SPECIES[row.key]];
  }
  if (isRecord(raw.startingProficiencies)) metadata.startingProficiencies = normalizeProficiencies(raw.startingProficiencies, context, "starting");
  if (isRecord(raw.multiclassing) && isRecord(raw.multiclassing.proficienciesGained)) {
    metadata.multiclassProficiencies = normalizeProficiencies(raw.multiclassing.proficienciesGained, context, "multiclass");
  }
  if (row.kind === "subclass") {
    const levels = row.references.flatMap(ref => ref.relation === "progression" && ref.level ? [ref.level] : []);
    if (levels.length) {
      row.level = Math.min(...levels);
      metadata.subclassEntryLevel = row.level;
    }
  }
  const proficiencies = normalizeProficiencies(raw, context);
  if (proficiencies.length) metadata.proficiencies = proficiencies;
  normalizeExpertise(raw, context);
  if (row.kind === "classFeature" || row.kind === "subclassFeature") featureSkillChoices(raw, context);
  CURATED_TRAINING[row.key]?.(context);
  featureBenefits(context);
  resourceGrants(row.key, metadata, raw.entries, context.unsupported);
  featureValueGrants(row.key, metadata);
  featureUseGrants(row.key, metadata);
  paladinGrants(row.key, metadata);
  wizardRules(row.key, metadata);
  warcraftRules(row.key, metadata);
  printedUses({ key: row.key, kind: row.kind, name: row.name, entries: raw.entries }, metadata);
  const diceSource = FEATURE_DICE_COLUMNS[row.key];
  const diceConflict = awards.diceConflicts.get(row.key);
  if (diceSource && diceConflict) {
    context.unsupported(`Dice column "${diceSource.column}" differs on ${diceConflict.join(", ")}; the dice stay text.`);
  } else if (diceSource) {
    const featureDice = diceColumn(index.get(diceSource.owner)?.normalized, diceSource.column, context.unsupported);
    if (featureDice) metadata.featureDice = featureDice;
  }
  vitalGrants(row.key, metadata);
  const equipment = normalizeEquipment(raw);
  if (equipment.length) metadata.equipmentSuggestions = equipment;
  normalizeMovement(raw, row);
  calculatedEffects(context, raw);
  if (row.kind === "class" || row.kind === "subclass") {
    const tableColumns = classTableColumns(raw, row.kind, metadata, context.unsupported);
    if (tableColumns) metadata.tableColumns = tableColumns;
  }
  abilityChoices(raw, context);
  linkIncreasedAbility(raw, context);
  const mastery = masteryAwards(row.key, raw, awards.masteryKinds, awards.meleeMasteryKinds);
  row.content.choices.push(...mastery.choices);
  if (mastery.diagnostic) context.unsupported(mastery.diagnostic);
  psionicPicks(raw, context, index);
  normalizeGroups(raw, context, input.parent && index.get(input.parent.key));
  const entries = [
    ...asArray(raw.entries), ...rageDamageEntries(row.key, key => index.get(key)?.normalized, context.unsupported),
    ...(isRecord(raw.startingEquipment) && raw.startingEquipment.entries
      ? [{ name: "Starting equipment", entries: raw.startingEquipment.entries }]
      : []),
  ];
  row.content.sections = normalizeSections(entries, context);
  const note = TABLE_NOTES[row.key];
  if (note) row.content.sections.unshift({ ...note });
  creatureTypeSection(raw, context);
  // The books print those feats under the text that says "the option below", so each gets a linked line there.
  // It is guarded by the feat, so a hidden or left out one is not named.
  for (const uid of context.styleLinks) {
    const [name = "", source = ""] = uid.split("|");
    const position = context.reference("mention", "feat", uid);
    if (position !== undefined) row.content.sections.push({ text: `{@option ${name}|${source}|feat}`, requires: [position] });
  }
  // The 2014, sidekick and Mystic improvement prints no feat link, but is the same rule as the feat: the link makes
  // the Level stop ask for it. A hidden XPHB feat is left out of a player's read with the link.
  if (row.key.startsWith("classFeature:ability score improvement|") && !row.references.some(reference => reference.target.key === ASI_FEAT)) {
    context.reference("mention", "feat", "ability score improvement|xphb");
  }
  // Magic Connoisseur continues a held Magic Initiate, which is held as one of these records.
  if (row.key === MAGIC_CONNOISSEUR) {
    for (const uid of ["cleric", "druid", "wizard"]) context.reference("mention", "feat", `magic initiate; ${uid}|xphb`);
  }
  // Each side links the other, so a sheet that reads one knows which held features its answer belongs with.
  for (const { answer, followers } of FOLLOWED_ANSWERS) {
    const is = (uid: string) => row.key === `subclassFeature:${uid.toLowerCase()}`;
    for (const uid of is(answer) ? followers : followers.some(is) ? [answer] : []) context.reference("mention", "subclassFeature", uid);
  }
  // XPHB p. 211 specifically requires Spellcasting. The data's spellcasting2020 also accepts Pact Magic.
  if (row.key === "feat:boon of spell recall|xphb") metadata.spellRecall = true;
  if (row.key === "subclassFeature:psionic sorcery|sorcerer|phb|aberrant mind|tce|6|tce") metadata.psionicSorcery = true;
  const prerequisites = normalizePrerequisites(metadata.spellRecall ? [{ level: 19, spellcastingFeature: true }] : raw.prerequisite, context);
  row.content.prerequisites = prerequisites.sections;
  // Only voluntary picks are judged. A row without prerequisites states that it has none.
  if (row.kind === "feat" || row.kind === "optionalFeature") row.content.prerequisiteRules = prerequisites.rules;
  for (const reference of row.references) {
    const target = index.get(reference.target.key);
    if (!target) plan.unresolved.push({ label: row.key, message: `Missing ${reference.relation} "${reference.target.key}".` });
  }
  for (const message of unsupportedMessages) plan.unsupported.push({ label: row.key, message });
  if (context.optionLists.length) optionLists?.set(row.key, context.optionLists);
  return row;
}

/** `ownSpells`: the lineages whose spells replace the species': each keeps a spell both have, as its own. */
function stripLineageSpeciesGrants(
  rows: PcCatalogImportRow[], ownSpells: ReadonlySet<string>,
  resolveAncestor?: (key: string) => PcCatalogImportRow | undefined,
) {
  const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  // The Duergar of a later book names the page of the same three tools in another printing.
  const sameGrant = (a: unknown, b: unknown) => {
    const [mine, theirs] = [a, b].map(entry => JSON.stringify(entry, (key, value: unknown) => key === "item" ? undefined : value));
    return mine === theirs;
  };
  const GRANT_RELATIONS = new Set<PcCatalogRelationKind>(["feature", "grant", "progression"]);
  type AncestorSnapshot = { metadata: PcCatalogMetadata; choices: PcCatalogStoredChoice[]; references: PcCatalogImportReference[] };
  const snapshot = new Map<string, AncestorSnapshot | undefined>(rows.map(row => [row.key, {
    metadata: row.content.metadata, choices: row.content.choices, references: row.references,
  }]));
  const getSnapshot = (key: string): AncestorSnapshot | undefined => {
    if (snapshot.has(key)) return snapshot.get(key);
    const resolved = resolveAncestor?.(key);
    const entry = resolved ? { metadata: resolved.content.metadata, choices: resolved.content.choices, references: resolved.references } : undefined;
    snapshot.set(key, entry);
    return entry;
  };
  const choiceShape = (choice: PcCatalogStoredChoice, refs: readonly PcCatalogImportReference[]) =>
    "positions" in choice ? { ...choice, positions: choice.positions.map(index => refs[index]) } : choice;
  const subtractEqual = <T>(items: readonly T[], inherited: readonly T[]): T[] => {
    const pool = [...inherited];
    return items.filter(item => {
      const at = pool.findIndex(other => sameJson(item, other));
      if (at < 0) return true;
      pool.splice(at, 1);
      return false;
    });
  };
  const ancestorsOf = (key: string) => {
    const list: AncestorSnapshot[] = [];
    const seen = new Set<string>([key]);
    let cursor = getSnapshot(key);
    while (cursor) {
      const parentKey = cursor.references.find(ref => ref.relation === "parent")?.target.key;
      if (!parentKey || seen.has(parentKey)) break;
      seen.add(parentKey);
      const parent = getSnapshot(parentKey);
      if (!parent) break;
      list.push(parent);
      cursor = parent;
    }
    return list;
  };

  for (const row of rows) {
    if (row.kind !== "lineage") continue;
    const ancestors = ancestorsOf(row.key);
    if (ancestors.length === 0) continue;

    const spellAncestors = ownSpells.has(row.key) ? [] : ancestors;

    const metadata: PcCatalogMetadata = { ...row.content.metadata };
    if (metadata.defenses) {
      const kept = subtractEqual(metadata.defenses, ancestors.flatMap(ancestor => ancestor.metadata.defenses ?? []));
      if (kept.length) metadata.defenses = kept;
      else delete metadata.defenses;
    }
    if (metadata.senseEffects) {
      const kept = subtractEqual(metadata.senseEffects, ancestors.flatMap(ancestor => ancestor.metadata.senseEffects ?? []));
      if (kept.length) metadata.senseEffects = kept;
      else delete metadata.senseEffects;
    }
    if (metadata.speeds) {
      const kept = Object.entries(metadata.speeds).filter(([mode, distance]) => !ancestors.some(ancestor => ancestor.metadata.speeds?.[mode] === distance));
      if (kept.length > 0) metadata.speeds = Object.fromEntries(kept);
      else delete metadata.speeds;
    }
    if (metadata.speedRestrictions) {
      const kept = metadata.speedRestrictions.filter(({ mode }) => metadata.speeds?.[mode] !== undefined);
      if (kept.length) metadata.speedRestrictions = kept;
      else delete metadata.speedRestrictions;
    }
    if (metadata.walkingSpeeds) {
      // The species' mode, under its restriction, covers the lineage's copy of it (the Faerie lineages' flight).
      const kept = metadata.walkingSpeeds.filter(({ mode }) => !ancestors.some(ancestor => ancestor.metadata.walkingSpeeds?.some(other => other.mode === mode)));
      if (kept.length) metadata.walkingSpeeds = kept;
      else delete metadata.walkingSpeeds;
    }
    if (metadata.senses) {
      const kept = Object.entries(metadata.senses).filter(([sense, distance]) => !ancestors.some(ancestor => ancestor.metadata.senses?.[sense] === distance));
      if (kept.length > 0) metadata.senses = Object.fromEntries(kept);
      else delete metadata.senses;
    }
    if (metadata.proficiencies) {
      const kept = metadata.proficiencies.filter(entry => !ancestors.some(ancestor => (ancestor.metadata.proficiencies ?? []).some(other => sameGrant(entry, other))));
      if (kept.length > 0) metadata.proficiencies = kept;
      else delete metadata.proficiencies;
    }
    if (metadata.abilityIncreases) {
      const inherited = ancestors.flatMap(ancestor => ancestor.metadata.abilityIncreases ?? []);
      const kept = subtractEqual(metadata.abilityIncreases, inherited);
      if (kept.length > 0) metadata.abilityIncreases = kept;
      else delete metadata.abilityIncreases;
    }
    if (metadata.spellSuggestions) {
      const kept = metadata.spellSuggestions.filter(entry => !spellAncestors.some(ancestor => (ancestor.metadata.spellSuggestions ?? []).some(other => repeatsSpell(entry, other))));
      if (kept.length > 0) metadata.spellSuggestions = kept;
      else delete metadata.spellSuggestions;
    }
    if (metadata.resources) {
      const kept = metadata.resources.filter(entry => !ancestors.some(ancestor => (ancestor.metadata.resources ?? []).some(other => sameJson(entry, other))));
      if (kept.length > 0) metadata.resources = kept;
      else delete metadata.resources;
    }
    if (metadata.equipmentSuggestions) {
      const kept = metadata.equipmentSuggestions.filter(entry => !ancestors.some(ancestor => (ancestor.metadata.equipmentSuggestions ?? []).some(other => sameJson(entry, other))));
      if (kept.length > 0) metadata.equipmentSuggestions = kept;
      else delete metadata.equipmentSuggestions;
    }

    const oldRefs = row.references;
    const indexMap = new Map<number, number>();
    const keptRefs: PcCatalogImportReference[] = [];
    for (const [index, ref] of oldRefs.entries()) {
      if (GRANT_RELATIONS.has(ref.relation) && ancestors.some(ancestor => ancestor.references.some(other => sameJson(ref, other)))) continue;
      indexMap.set(index, keptRefs.length);
      keptRefs.push(ref);
    }

    // A lineage inherits whole spell packages as well as individual spells. A surviving
    // pick or suggestion still needs its local casting ability question.
    const inheritedChoice = (choice: PcCatalogStoredChoice) => {
      const shape = choiceShape(choice, oldRefs);
      const from = choice.kind === "spell" || (choice.kind === "ability" && choice.context === "spellcasting") ? spellAncestors : ancestors;
      return from.some(ancestor => ancestor.choices.some(other => sameGrant(shape, choiceShape(other, ancestor.references))));
    };
    if (metadata.spellGroups) {
      const kept = metadata.spellGroups.filter(group =>
        metadata.spellSuggestions?.some(spell => spell.spellGrant?.groupId === group.id)
        || row.content.choices.some(choice => choice.kind === "spell" && choice.spellGrant?.groupId === group.id && !inheritedChoice(choice))
        || !spellAncestors.some(ancestor => ancestor.metadata.spellGroups?.some(other => sameJson(group, other))));
      if (kept.length) metadata.spellGroups = kept;
      else delete metadata.spellGroups;
      if (metadata.groups) {
        const remaining = metadata.groups.filter(group => group.id !== "spell-package" || kept.length);
        if (remaining.length) metadata.groups = remaining;
        else delete metadata.groups;
      }
    }
    const keptChoices = row.content.choices.flatMap((choice): PcCatalogStoredChoice[] => {
      if (inheritedChoice(choice) && !metadata.spellGroups?.some(group => group.abilityChoiceKey === choice.key)) return [];
      if ("positions" in choice) {
        return [{ ...choice, positions: choice.positions.flatMap(index => indexMap.has(index) ? [indexMap.get(index)!] : []) }];
      }
      return [choice];
    });
    const remapSection = (section: PcCatalogStoredSection): PcCatalogStoredSection => {
      if (!section.requires) return section;
      const requires = section.requires.flatMap(index => indexMap.has(index) ? [indexMap.get(index)!] : []);
      const next = { ...section };
      if (requires.length > 0) next.requires = requires;
      else delete next.requires;
      return next;
    };

    // A rule keeps only guards that still exist, like its section. Mentions are never dropped here.
    const remapRule = (rule: PcPrerequisiteBranch): PcPrerequisiteBranch =>
      ({ ...rule, requires: rule.requires.flatMap(index => indexMap.has(index) ? [indexMap.get(index)!] : []) });

    row.content = {
      ...row.content,
      sections: row.content.sections.map(remapSection),
      ...(row.content.prerequisites ? { prerequisites: row.content.prerequisites.map(remapSection) } : {}),
      ...(row.content.prerequisiteRules ? { prerequisiteRules: row.content.prerequisiteRules.map(remapRule) } : {}),
      metadata,
      choices: keptChoices,
    };
    row.references = keptRefs;
  }
}

/** The fields a lineage can overwrite on its parent (`overwrite`), and how the parent's grants of each are found. */
const OVERWRITTEN: ReadonlyArray<{ field: string; choice: RegExp; proficiency?: PcCatalogProficiency["kind"]; increases?: true }> = [
  { field: "ability", choice: /^ability-\d+$/, increases: true },
  { field: "skillProficiencies", choice: /^skill-\d+(?:-|$)/, proficiency: "skill" },
  { field: "languageProficiencies", choice: /^language-\d+(?:-|$)/, proficiency: "language" },
];

/** Whether a lineage's spell grant repeats one of its species'. SCAG's Infernal Legacy leaves out the level Hellish Rebuke is cast at. */
function repeatsSpell(own: PcCatalogSuggestion, other: PcCatalogSuggestion): boolean {
  const grant = (entry: PcCatalogSuggestion) => JSON.stringify({ ...entry, spellGrant: entry.spellGrant && { ...entry.spellGrant, castLevel: undefined } });
  return JSON.stringify(own) === JSON.stringify(other) || (!own.spellGrant?.castLevel && grant(own) === grant(other));
}

/** A lineage's replacement of named species grants: indices into the species' lists, and IDs (choice keys and packages). */
interface LineageReplacement {
  lineage: string;
  species: PcCatalogImportRow;
  increases: number[];
  proficiencies: number[];
  ids: string[];
}

/**
 * The species grants a lineage replaces (14b), read from its resolved record against the species':
 * - A field it sets to `null` clears the species' grants of it (Mark of Detection's skills, Winged's spells).
 * - An explicit `overwrite` replaces each increase, proficiency or choice its own field does not repeat. Draconblood's
 *   INT +2 / CHA +1 replaces Dragonborn's STR +2 and keeps CHA +1. A field repeated in full (High Elf's Common and Elvish
 *   beside its extra language) replaces nothing: that lineage stays additive.
 * - Another number for an ability stands for the species' one (Cosi Creed's CHA +2, not +3), as the merged record reads.
 * - Other spells stand for the species' spells as one package, unless they repeat every one of them.
 * - Text that overwrites a trait by name replaces the counter of that name (Finder's Magic for Relentless Endurance).
 * A lineage picked in another names only what that one does not already replace. What it holds for its versions to choose
 * from (`offers`) replaces nothing yet: the version picked does.
 */
function lineageReplacements(
  rows: PcCatalogImportRow[], normalized: (key: string) => UpstreamRecord | undefined,
  resolveAncestor: (key: string) => PcCatalogImportRow | undefined, offers: (key: string) => ReadonlySet<string>,
): LineageReplacement[] {
  const byKey = new Map(rows.map(row => [row.key, row]));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const unmatched = <T>(theirs: readonly T[], ours: readonly T[]): number[] => {
    const pool = [...ours];
    return theirs.flatMap((entry, index) => {
      const at = pool.findIndex(other => same(other, entry));
      if (at >= 0) pool.splice(at, 1);
      return at >= 0 ? [] : [index];
    });
  };
  const parentOfRow = (row: PcCatalogImportRow) => {
    const key = row.references.find(reference => reference.relation === "parent")?.target.key;
    return key === undefined ? undefined : byKey.get(key) ?? resolveAncestor(key);
  };
  const replacementOf = (row: PcCatalogImportRow): LineageReplacement | undefined => {
    const parent = parentOfRow(row);
    if (!parent) return undefined;
    const above = parent.kind === "lineage" ? replacementOf(parent) : undefined;
    const species = parent.kind === "lineage" ? above?.species : parent;
    if (!species) return undefined;
    const raw = normalized(row.key);
    const overwrite = isRecord(raw?.overwrite) ? raw.overwrite : {};
    const offered = offers(row.key);
    const theirs = species.content;
    const ours = row.content;
    const replacement: LineageReplacement = { lineage: row.key, species, increases: [], proficiencies: [], ids: [] };
    // Compare resolved fields before stripping inheritance. A fixed element settles its parent's
    // alternative. Explicit null (Draconblood, Ravenite, Ixalan) removes the field altogether.
    for (const [field, category] of DEFENSE_FIELDS) {
      const cleared = raw?.[field] === null;
      if (cleared) {
        for (const grant of theirs.metadata.defenses ?? []) {
          if (grant.category === category && grant.grantId) replacement.ids.push(grant.grantId);
        }
      }
      const fixed = ours.metadata.defenses?.some(entry => entry.category === category);
      for (const choice of theirs.choices) {
        if (choice.key.startsWith(`${field}-`) && (cleared || (fixed && !ours.choices.some(entry => entry.key === choice.key)))) {
          replacement.ids.push(choice.key);
        }
      }
    }
    for (const { field, choice, proficiency, increases } of OVERWRITTEN) {
      if (offered.has(field)) continue;
      const replaces = !!overwrite[field] || raw?.[field] === null;
      if (increases) {
        const own = ours.metadata.abilityIncreases ?? [];
        const printed = theirs.metadata.abilityIncreases ?? [];
        replacement.increases.push(...unmatched(printed, own).filter(at => replaces || own.some(entry => entry.ability === printed[at].ability)));
      }
      if (!replaces) continue;
      if (proficiency) {
        const parentList = theirs.metadata.proficiencies ?? [];
        const own = (ours.metadata.proficiencies ?? []).filter(entry => entry.kind === proficiency);
        const listed = parentList.flatMap((entry, index) => entry.kind === proficiency ? [index] : []);
        const gone = unmatched(listed.map(index => parentList[index]), own);
        replacement.proficiencies.push(...gone.map(at => listed[at]));
      }
      const asked = theirs.choices.filter(entry => choice.test(entry.key));
      const kept = ours.choices.filter(entry => choice.test(entry.key));
      replacement.ids.push(...unmatched(asked, kept).map(at => asked[at].key));
    }
    const spells = theirs.metadata.spellSuggestions?.filter(spell => spell.mode !== "expanded") ?? [];
    const spellChoices = theirs.choices.filter(entry => entry.kind === "spell");
    if ((spells.length || spellChoices.length) && !offered.has("additionalSpells")
      && !(spells.every(spell => ours.metadata.spellSuggestions?.some(own => repeatsSpell(own, spell)))
        && spellChoices.every(entry => ours.choices.some(own => same(own, entry))))) replacement.ids.push(PC_SPECIES_SPELLS);
    const overwritten = new Set(records(raw?.entries).flatMap(entry => isRecord(entry.data) ? text(entry.data.overwrite) ?? [] : []));
    for (const resource of theirs.metadata.resources ?? []) {
      if (overwritten.has(resource.label) && !ours.metadata.resources?.some(entry => entry.label === resource.label)) replacement.ids.push(pcResourceGrant(resource.key));
    }
    const fresh = <T>(own: readonly T[], inherited: readonly T[] = []) => [...new Set(own)].filter(entry => !inherited.includes(entry));
    return {
      ...replacement, increases: fresh(replacement.increases, above?.increases), proficiencies: fresh(replacement.proficiencies, above?.proficiencies),
      ids: fresh(replacement.ids, above?.ids),
    };
  };
  return rows.flatMap(row => {
    const found = row.kind === "lineage" ? replacementOf(row) : undefined;
    return found && (found.increases.length || found.proficiencies.length || found.ids.length) ? [found] : [];
  });
}

/**
 * Names the replaced species grants (`grantId`, stable from the grant itself) and lists them, with the replaced choices and packages,
 * in the lineage's `replacesParentGrants`. Runs after the lineages hold only their difference, which compares grants
 * without these IDs.
 */
function applyLineageReplacements(rows: PcCatalogImportRow[], replacements: readonly LineageReplacement[]): void {
  const byKey = new Map(rows.map(row => [row.key, row]));
  const nth = <T>(list: readonly T[], index: number, sameAs: (entry: T) => boolean) => list.slice(0, index).filter(sameAs).length;
  for (const { lineage, species, increases, proficiencies, ids } of replacements) {
    const { metadata } = species.content;
    const named = [
      ...increases.map(index => {
        const entry = metadata.abilityIncreases![index];
        const repeat = nth(metadata.abilityIncreases!, index, other => other.ability === entry.ability);
        return entry.grantId ??= `ability-${entry.ability}${repeat ? `-${repeat + 1}` : ""}`;
      }),
      ...proficiencies.map(index => {
        const entry = metadata.proficiencies![index];
        const repeat = nth(metadata.proficiencies!, index, other => other.kind === entry.kind && other.value === entry.value);
        return entry.grantId ??= `${entry.kind}-${pcTrainingKey(entry.value)}${repeat ? `-${repeat + 1}` : ""}`;
      }),
    ];
    const row = byKey.get(lineage);
    if (row) row.content.metadata.replacesParentGrants = [...new Set([...named, ...ids])];
  }
  markSettledChoices(rows);
}

/**
 * Marks a species' choice of a defense that its lineages settle (`context: "lineage"`): a Dragonborn's color gives its
 * resistance, so the element is not asked before the color. Every lineage must replace the choice, itself or by each version
 * it offers, and one must give a defense instead: a trait lineages only take away (a half-elf's skills) stays the species' own.
 */
function markSettledChoices(rows: PcCatalogImportRow[]): void {
  const children = new Map<string, PcCatalogImportRow[]>();
  for (const row of rows) {
    const parent = row.kind === "lineage" ? row.references.find(reference => reference.relation === "parent")?.target.key : undefined;
    if (parent !== undefined) children.set(parent, [...children.get(parent) ?? [], row]);
  }
  const settles = (row: PcCatalogImportRow, key: string): boolean => row.content.metadata.replacesParentGrants?.includes(key)
    || (children.get(row.key)?.every(version => settles(version, key)) ?? false);
  const defends = (row: PcCatalogImportRow): boolean => !!row.content.metadata.defenses?.length || (children.get(row.key)?.some(defends) ?? false);
  for (const species of rows) {
    const lineages = species.kind === "species" ? children.get(species.key) : undefined;
    if (!lineages?.some(defends)) continue;
    species.content.choices = species.content.choices.map(choice => choice.kind === "proficiency" && choice.context === undefined
      && DEFENSE_FIELDS.some(([field]) => choice.key.startsWith(`${field}-`)) && lineages.every(lineage => settles(lineage, choice.key)) ? { ...choice, context: "lineage" } : choice);
  }
}

const sameBranch = (a: PcCatalogBranch | undefined, b: PcCatalogBranch | undefined) => a?.groupId === b?.groupId && a?.alternativeId === b?.alternativeId;

/**
 * The 2014 rule for any two sources of one proficiency (SRD 5.1, Backgrounds): a fixed skill or tool of a 2014
 * background, species, lineage or class that the character already holds may be taken as another of the same kind, asked
 * on the option taken second (`substituteFor`). The grant ID is the one a lineage names the grant it replaces by. A grant
 * with a printed substitute of its own keeps that one.
 */
function sameProficiencySubstitutes({ content: { metadata, choices } }: PcCatalogImportRow, tools: readonly PcCatalogValue[]): void {
  const lists = [
    ["", metadata.proficiencies, undefined], ["starting-", metadata.startingProficiencies, "starting"],
    ["multiclass-", metadata.multiclassProficiencies, "multiclass"],
  ] as const;
  for (const [prefix, list, phase] of lists) {
    for (const [index, entry] of (list ?? []).entries()) {
      if ((entry.kind !== "skill" && entry.kind !== "tool") || entry.rank === "expertise") continue;
      // Two alternatives of a group may give one value (House Agent's thieves' tools): each has a grant and a question of its own.
      const grantId = entry.grantId ?? `${prefix}${entry.kind}-${pcTrainingKey(entry.value)}${entry.branch ? `-${entry.branch.alternativeId}` : ""}`;
      if (choices.some(choice => choice.kind === "proficiency" && choice.substituteFor === grantId && sameBranch(choice.branch, entry.branch))) continue;
      const own = pcFixedIdentity(entry);
      const values = (entry.kind === "skill" ? skills.map(skill => typedSkill(skill)) : tools)
        .filter(value => typedIdentity(value) !== own).map(value => ({ ...value, eligibility: "untrained" as const }));
      if (values.length === 0) continue;
      list![index] = { ...entry, grantId };
      choices.push({
        kind: "proficiency", key: `${grantId}-instead`, label: `Choose a ${entry.kind} instead of ${entry.label}`, count: 1, substituteFor: grantId,
        values, ...(phase ? { context: phase } : {}), ...(entry.branch ? { branch: entry.branch } : {}),
      });
    }
  }
}

const SAME_PROFICIENCY_KINDS = new Set<PcCatalogKind>(["background", "species", "lineage", "class"]);

/** `links`: what the mentions of the options' section texts open. Without them every mention is words. */
export function buildPcCatalogImportPlan(
  inputs: PcCatalogInputs, filter: SourceFilter = createSourceFilter({}), links: TextLinks = {},
): PcCatalogImportPlan {
  const counts = Object.fromEntries(PC_CATALOG_KINDS.map(kind => [kind, 0])) as Record<PcCatalogKind, number>;
  const plan: PcCatalogImportPlan = { counts, rows: [], invalid: [], excluded: [], unresolved: [], cyclic: [], unsupported: [] };
  const raw = readRows(inputs, plan);
  resolveRows(raw, filter, plan);
  const expanded = raw.flatMap(row => [row, ...expandVersions(row, plan, filter)]).map(input => {
    if (input.psionic) return { ...input, normalized: psionicOption(input.normalized) };
    const correct = FIELD_CORRECTIONS[input.identity.key];
    return correct ? { ...input, normalized: correct(input.normalized) } : input;
  });
  const index = new Map<string, InputRow>();
  const kept = new Set<string>();
  const variants = new Map<string, InputRow[]>();
  const sharedPrintings = new Map<string, InputRow[]>();
  for (const input of expanded) {
    const { identity, base } = input;
    // A shared feature's printings become one row, kept or excluded by its source like the first one.
    if (identity.shared) {
      const printings = sharedPrintings.get(identity.key);
      if (printings) {
        printings.push(input);
        continue;
      }
      sharedPrintings.set(identity.key, [input]);
    }
    const reason = filter.reject(reprintProjection(input));
    if (reason) plan.excluded.push({ label: identity.key, message: reason });
    else if (kept.has(identity.key)) {
      plan.invalid.push({ label: identity.key, message: "Duplicate option identity." });
      continue;
    } else kept.add(identity.key);
    if (!index.has(identity.key) || reason === undefined) index.set(identity.key, input);
    // Standalone subraces and materialized versions are both choices under their recorded parent.
    const parent = base?.identity ?? (identity.kind === "lineage" ? input.parent : undefined);
    if (parent) {
      const siblings = variants.get(parent.key) ?? [];
      if (!siblings.length) variants.set(parent.key, siblings);
      if (identity.key !== parent.key && (reason === undefined || !siblings.some(sibling => sibling.identity.key === identity.key))) siblings.push(input);
    }
  }
  const firstInvalid = new Set(plan.invalid.map(issue => issue.label));
  const itemFiles = resolvedItemFiles([inputs.itemsBase, inputs.items]);
  const pools: TrainingPools = { tools: toolPools(itemFiles, filter), weapons: weaponPools(itemFiles, filter), statblock: embeddedStatblocks(itemFiles), links };

  // When a 2014 base class is excluded (e.g. PHB) and 5etools provides a 2024-compatible twin
  // subclass on a kept class (same shortName, className, source), drop the orphaned 2014 copy.
  const keptSubclassSignatures = new Map<string, string>();
  const subclassSignature = (input: InputRow): string | undefined => {
    if (input.identity.kind !== "subclass") return undefined;
    const shortName = text(input.normalized.shortName);
    const className = text(input.normalized.className);
    if (!shortName || !className) return undefined;
    return `${compact(shortName)}|${compact(className)}|${compact(input.identity.source)}`;
  };
  for (const key of kept) {
    const input = index.get(key);
    if (!input || input.identity.kind !== "subclass") continue;
    if (input.parent && index.has(input.parent.key) && !kept.has(input.parent.key)) continue;
    const sig = subclassSignature(input);
    if (sig) keptSubclassSignatures.set(sig, key);
  }
  for (const key of [...kept]) {
    const input = index.get(key);
    if (!input || input.identity.kind !== "subclass") continue;
    if (!input.parent || !index.has(input.parent.key) || kept.has(input.parent.key)) continue;
    const sig = subclassSignature(input);
    const twin = sig ? keptSubclassSignatures.get(sig) : undefined;
    if (twin && twin !== key) {
      kept.delete(key);
      plan.excluded.push({ label: key, message: `superseded by ${twin}` });
    }
  }

  for (const [key, printings] of sharedPrintings) {
    index.set(key, mergeSharedFeature(printings, owner => !index.has(owner.key) || kept.has(owner.key)));
  }

  const optionLists = new Map<string, FeatureList[]>();
  const awards = catalogAwards(inputs, index, kept);
  for (const key of kept) {
    const input = index.get(key);
    if (!input || firstInvalid.has(key)) continue;
    const row = normalizeRow(input, index, uniqueBy(variants.get(key) ?? [], variant => variant.identity.key), plan, pools, optionLists, awards);
    plan.rows.push(row);
  }
  const invalid = new Set(plan.invalid.map(issue => issue.label));
  plan.rows = plan.rows.filter(row => !invalid.has(row.key));

  // Prune structural class/subclass features whose parent was excluded, unless a kept option
  // (such as a 2024 subclass twin that reuses 2014 feature entries) still references them. A shared
  // feature goes when the classes of all its printings were excluded.
  const PRUNABLE_CHILDREN = new Set<PcCatalogKind>(["classFeature", "subclassFeature"]);
  let pruned = true;
  while (pruned) {
    pruned = false;
    const active = new Set(plan.rows.map(row => row.key));
    const referenced = new Set<string>();
    for (const row of plan.rows) {
      for (const ref of row.references) {
        if (ref.relation !== "parent") referenced.add(ref.target.key);
      }
    }
    const nextRows: PcCatalogImportRow[] = [];
    for (const row of plan.rows) {
      const parentRef = row.references.find(ref => ref.relation === "parent");
      const excluded = (identity: { key: string }) => index.has(identity.key) && !active.has(identity.key);
      const owners = parentRef ? [] : index.get(row.key)?.owners ?? [];
      const orphaned = parentRef ? excluded(parentRef.target) : owners.length > 0 && owners.every(excluded);
      if (PRUNABLE_CHILDREN.has(row.kind) && orphaned && !referenced.has(row.key)) {
        plan.excluded.push({ label: row.key, message: parentRef ? `excluded parent ${parentRef.target.key}` : "excluded classes" });
        pruned = true;
        continue;
      }
      nextRows.push(row);
    }
    plan.rows = nextRows;
  }

  const emptyPlan = (): PcCatalogImportPlan => ({
    counts: Object.fromEntries(PC_CATALOG_KINDS.map(kind => [kind, 0])) as Record<PcCatalogKind, number>,
    rows: [], invalid: [], excluded: [], unresolved: [], cyclic: [], unsupported: [],
  });
  const resolveAncestor = (parentKey: string) => {
    const input = index.get(parentKey);
    if (!input || firstInvalid.has(parentKey)) return undefined;
    const scratch = emptyPlan();
    const row = normalizeRow(input, index, uniqueBy(variants.get(parentKey) ?? [], variant => variant.identity.key), scratch, pools);
    return scratch.invalid.some(issue => issue.label === parentKey) ? undefined : row;
  };
  // Read before the lineages are reduced to their difference: the lineage's whole field against its parent's.
  const offers = (key: string) => {
    const input = index.get(key);
    return input ? offeredFields(input, variants.get(key) ?? []) : new Set<string>();
  };
  const replacements = lineageReplacements(plan.rows, key => index.get(key)?.normalized, resolveAncestor, offers);
  const ownSpells = new Set(replacements.filter(({ ids }) => ids.includes(PC_SPECIES_SPELLS)).map(({ lineage }) => lineage));
  stripLineageSpeciesGrants(plan.rows, ownSpells, resolveAncestor);
  applyLineageReplacements(plan.rows, replacements);

  // Keep the fallback if a reviewed target failed validation or was filtered out.
  const planned = new Map(plan.rows.map(row => [row.key, row]));
  for (const row of plan.rows) {
    // A pending mention has no target ID, so the player visibility check
    // cannot redact it. Omit paragraphs naming a filtered style alternative.
    const alternatives = STYLE_ALTERNATIVES[row.key];
    if (alternatives) {
      row.content.sections = row.content.sections.filter(section => !section.requires?.some(position => {
        const key = row.references[position].target.key;
        return alternatives.includes(key) && !planned.has(key);
      }));
    }
    for (const list of optionLists.get(row.key) ?? []) {
      if (list.grantsAll && list.positions.every(position => planned.has(row.references[position].target.key))) {
        row.content.choices = row.content.choices.filter(choice => choice.key !== list.key);
      }
    }
  }

  consolidateOptionalProgressions({
    reprintedFamilies: key => {
      const input = index.get(key);
      return input && !planned.has(key) && input.raw.reprintedAs ? strings(input.normalized.featureType) : undefined;
    },
    rows: plan.rows,
    groupsOf: (row: PcCatalogImportRow) => records(index.get(row.key)?.normalized.optionalfeatureProgression),
    keyOf: (uid: string) => decodeUid("optionalFeature", uid)?.key,
    listsOf: optionLists,
    // Owners and features of the input that the plan leaves out still reach the shared features they link.
    outside: () => {
      const inPlan = new Set(plan.rows.map(row => row.key));
      return [...index].flatMap(([key, input]) => {
        if (inPlan.has(key) || firstInvalid.has(key)) return [];
        return [normalizeRow(input, index, uniqueBy(variants.get(key) ?? [], variant => variant.identity.key), emptyPlan(), pools)];
      });
    },
  });
  // A list the progression answers is no longer an unsupported entry.
  const mixed = new Set(plan.rows.filter(row => row.content.choices.some(choice => choice.kind === "manual" && choice.key.startsWith("options-"))).map(row => row.key));
  plan.unsupported = plan.unsupported.filter(issue => issue.message !== MIXED_OPTIONS || mixed.has(issue.label) || !optionLists.has(issue.label));

  offerReprints(plan.rows, index, planned);
  // Both read only planned records: a variant this selection leaves out leaves the printed feature alone.
  const printed = pairLookup(index, planned);
  optionalReplacements(plan.rows, printed);
  armorModels(plan.rows, printed, uid => decodeUid("subclassFeature", uid)?.key);
  subclassReplacements(plan.rows, planned.keys(), printed);
  // Last, so the choices a progression adds are there to be marked.
  plan.rows.forEach(applyPackageResistances);
  plan.rows.forEach(applyChoiceRules);
  plan.rows.forEach(row => applyMonkRules(row, pools.weapons));
  // After the lineages are reduced and replace their species' grants, which read the grants without these IDs.
  for (const row of plan.rows) {
    const input = index.get(row.key);
    if (!SAME_PROFICIENCY_KINDS.has(row.kind) || !input || poolEditionOf(input.normalized, row.source) !== "2014") continue;
    sameProficiencySubstitutes(row, pooledValues("tool", "any", { row: { edition: "2014" }, pools: pools.tools }) ?? []);
  }

  const classResources = plan.rows.flatMap(row => row.kind === "class" ? row.content.metadata.resources ?? [] : []);
  // A kept subclass printing on another class reuses features written for a class this selection leaves out. Their counters
  // are those of the class the subclass is on.
  const borrowedClass = (feature: string) => plan.rows.find(row => {
    if (row.kind !== "subclass") return false;
    const reached = new Set<string>();
    const reaches = (from: PcCatalogImportRow): boolean => from.references.some(({ relation, target }) => {
      if (relation !== "progression" && relation !== "feature") return false;
      if (target.key === feature) return true;
      const next = planned.get(target.key);
      if (!next || reached.has(next.key)) return false;
      reached.add(next.key);
      return reaches(next);
    });
    return reaches(row);
  })?.references.find(reference => reference.relation === "parent")?.target.key;
  for (const row of plan.rows) {
    const raw = index.get(row.key)?.normalized;
    if ((planned.has("class:monk|xphb") || planned.has("class:monk|wow")) && applyMonkCost(row)) continue;
    const consumes = raw && reviewedCost(row.key, raw.consumes);
    if (!raw || !consumes) continue;
    let ownerKey = parentOf("classFeature", raw)?.key;
    if (ownerKey && !planned.has(ownerKey)) ownerKey = borrowedClass(row.key);
    const resources = ownerKey !== undefined ? planned.get(ownerKey)?.content.metadata.resources : row.kind === "optionalFeature" ? classResources : undefined;
    const links = consumption(row.key, raw.featureType, consumes, resources ?? [],
      provider => planned.get(provider)?.content.metadata.resources, message => plan.unsupported.push({ label: row.key, message }));
    if (links) row.content.metadata.consumes = links;
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (row: PcCatalogImportRow) => {
    if (visited.has(row.key)) return;
    visiting.add(row.key);
    for (const ref of row.references) {
      const key = ref.target.key;
      if (!index.has(key)) continue;
      const target = planned.get(key);
      if (!target) {
        plan.unresolved.push({ label: row.key, message: `${invalid.has(key) ? "Invalid" : "Excluded"} ${ref.relation} "${key}".` });
      } else if (ref.relation === "feature") {
        if (visiting.has(key)) plan.cyclic.push({ label: row.key, message: `Cyclic nested feature "${key}".` });
        else visit(target);
      }
    }
    visiting.delete(row.key);
    visited.add(row.key);
  };
  for (const row of plan.rows) {
    counts[row.kind] += 1;
    visit(row);
  }
  return plan;
}
