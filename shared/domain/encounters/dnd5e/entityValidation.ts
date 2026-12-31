import {
  SPELLCASTING_DISPLAYS,
  SPELL_FREQUENCIES,
  type DnD5eEntityDetails,
  type DnD5eEntitySummary,
  type EntitySpellcasting,
  type SpellcastingLevel,
  type SpellEntry,
  type SpellFrequencyGroup,
} from "./entity.js";
import { isPlainObject } from "../settings.js";
import { isPrintedStat, PRINTED_DETAIL_LENGTH, type PrintedDetails } from "./printedDetails.js";
import { validateEntitySettingsPatch } from "./settings.js";
import type { WriteIssue, WriteValidation } from "../../writeValidation.js";
import type { CompendiumPlacement } from "../../compendiumScope.js";
import { ENTITY_RESOLVE_LIMIT, type EntityRef, type EntityResolveRequest } from "../../dnd5e/references.js";
import { validateActionUse, type ActionUse } from "../../dnd5e/actionUse.js";
import { BUILT_IN_VOCABULARY } from "shared/DTO/dnd5eLibrary/types.js";

/**
 * Provenance the importer and the server own: a write never sets them. `source` is the exception: the
 * GM names it (a new code registers a homebrew source), and a create without one stores 'homebrew'.
 */
export type EntityProvenanceField = "source" | "page" | "classification" | "imported" | "locallyEdited" | "origin" | "derivedFromId" | "importRevision";
export type DnD5eEntityWrite = Omit<DnD5eEntityDetails, "iconKey" | "catalog" | "templateId" | "createdAt" | "controllerUserIds" | "controllerRevision" | EntityProvenanceField>
  & { source?: string };
export type CreateEntityRequest = DnD5eEntityWrite;

/**
 * POST /api/dnd5e/entities?campaignId=: the template and where it lives (see
 * shared/domain/compendiumScope.ts). The answer carries the template and its summary as the read's
 * campaign sees it.
 */
export interface CreateEntityBody {
  data: CreateEntityRequest;
  placement: CompendiumPlacement;
}

export interface CreateEntityResponse {
  insertId: number;
  entity: DnD5eEntityDetails;
  summary: DnD5eEntitySummary;
}

/**
 * PUT /entities/:id/visibility and /entities/:id/campaigns (GM): the entity's summary as the read's
 * campaign sees it, or null once that campaign no longer has it (campaigns only).
 */
export interface EntityScopeResult {
  entity: DnD5eEntitySummary | null;
}

const NULLABLE_COLUMNS = [
  "imageUrl", "creatureType", "typeTags", "cr", "hpFormula", "printedDetails", "speeds", "saves", "skills",
  "passivePerception", "languages", "legendaryHeader",
] as const satisfies readonly (keyof DnD5eEntityWrite)[];

type NullableColumn = typeof NULLABLE_COLUMNS[number];
export type UpdateEntityRequest = Partial<{
  [K in keyof DnD5eEntityWrite]: DnD5eEntityWrite[K] | (K extends NullableColumn ? null : never);
}>;

/**
 * The PUT body. Editing an imported entity saves in place and marks it locally edited (`origin`
 * `edited`); GET .../official and POST .../reset restore the upstream version.
 */
export interface UpdateEntityBody {
  data: UpdateEntityRequest;
}

/**
 * POST /entities/:id/duplicate?campaignId= (GM): a homebrew copy with `derivedFromId`, hidden, listed
 * for the read's campaign (every campaign for a library read). `name` defaults to "<name> (copy)" and
 * `source` to 'homebrew'. Not for player characters.
 */
export interface DuplicateEntityBody {
  name?: string;
  source?: string;
}

/**
 * The POST /entities/:id/duplicate body: the short form above, or (recognised by its `data`) a full
 * CreateEntityBody, validated as POST /entities validates it. A full input makes the entity
 * POST /entities would make from it, plus `derivedFromId` :id; nothing else comes from the original.
 * This is how a "Duplicate as homebrew" draft is saved.
 */
export type DuplicateEntityRequest = DuplicateEntityBody | CreateEntityBody;

/**
 * GET /entities/:id/official: the upstream version as the PUT body takes it. `role` and `settings`
 * are the GM's and never part of it.
 */
export interface EntityOfficialResult {
  official: UpdateEntityRequest;
}

export type EntityWriteIssue = WriteIssue;

export const ENTITY_LIMITS = {
  name: 128,
  imageUrl: 256,
  creatureType: 64,
  cr: 8,
  hpFormula: 255,
  alignment: 64,
  source: 32,
  sense: 128,
  /** A trait or an action. */
  entryName: 255,
  /** A spell, and a spellcasting block. */
  spellName: 64,
  actionType: 64,
  conditionName: 64,
  conditionNote: 256,
  spellSource: 16,
  spellNote: 512,
  descriptionBytes: 65_535,
  tinyInt: [-128, 127],
  smallInt: [-32_768, 32_767],
  int: [-2_147_483_648, 2_147_483_647],
} as const;

export const DAMAGE_TYPES = [
  "acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic",
  "piercing", "poison", "psychic", "radiant", "slashing", "thunder",
] as const;

/**
 * The terms a write is checked against: the GM-extensible lists (shared/DTO/dnd5eLibrary/types.ts).
 * The server passes the stored vocabulary; without it the built-in terms apply.
 */
export interface EntityVocabulary {
  damageType: readonly string[];
  condition: readonly string[];
  creatureSize: readonly string[];
}

export const BUILT_IN_ENTITY_VOCABULARY: EntityVocabulary = {
  damageType: BUILT_IN_VOCABULARY.damageType,
  condition: BUILT_IN_VOCABULARY.condition,
  creatureSize: BUILT_IN_VOCABULARY.creatureSize,
};

const ROLES = ["pc", "npc", "creature"] as const satisfies readonly DnD5eEntityWrite["role"][];
const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"] as const;
const DEFAULT_ABILITIES = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
const descriptionEncoder = new TextEncoder();
// The sense key uses an accent- and case-insensitive Unicode collation in MySQL.
const senseCollator = new Intl.Collator("en", { sensitivity: "base" });
// Under the u flag a surrogate pair is one code point, so this matches only unpaired surrogates.
// MySQL's UTF-8 encoding would replace them with U+FFFD and could collide on a unique key.
const unpairedSurrogate = /\p{Cs}/u;

type Reader<T> = (value: unknown, path: string) => T | undefined;
type Input = Record<string, unknown>;

export function validateDnD5eEntityWrite(
  value: unknown, mode?: "create", vocabulary?: EntityVocabulary,
): WriteValidation<CreateEntityRequest>;
export function validateDnD5eEntityWrite(
  value: unknown, mode: "update", vocabulary?: EntityVocabulary,
): WriteValidation<UpdateEntityRequest>;
export function validateDnD5eEntityWrite(
  value: unknown,
  mode: "create" | "update" = "create",
  vocabulary?: EntityVocabulary,
): WriteValidation<CreateEntityRequest | UpdateEntityRequest> {
  if (!isPlainObject(value)) return { ok: false, issues: [{ path: "", message: "Entity data must be an object." }] };

  const issues: EntityWriteIssue[] = [];
  const limits = ENTITY_LIMITS;
  const issue = (path: string, message: string) => {
    issues.push({ path, message });
    return undefined;
  };
  const optional = <T>(read: Reader<T>): Reader<T> => (raw, path) =>
    raw === undefined ? undefined : read(raw, path);
  const object: Reader<Input> = (raw, path) =>
    isPlainObject(raw) ? raw : issue(path, "Must be an object.");
  const text = (max?: number, required = false): Reader<string> => (raw, path) => {
    if (typeof raw !== "string") return issue(path, "Must be text.");
    if (unpairedSurrogate.test(raw)) return issue(path, "Must be valid Unicode text.");
    const trimmed = raw.trim();
    if (required && !trimmed) return issue(path, "Must not be empty.");
    if (max !== undefined && [...trimmed].length > max) {
      return issue(path, `Must have at most ${max} characters.`);
    }
    return trimmed;
  };
  const description: Reader<string> = (raw, path) => {
    const trimmed = text()(raw, path);
    if (trimmed !== undefined && descriptionEncoder.encode(trimmed).length > limits.descriptionBytes) {
      return issue(path, `Must have at most ${limits.descriptionBytes} UTF-8 bytes.`);
    }
    return trimmed;
  };
  const integer = (min: number, max: number): Reader<number> => (raw, path) =>
    typeof raw === "number" && Number.isInteger(raw) && raw >= min && raw <= max
      ? raw
      : issue(path, `Must be a whole number from ${min} to ${max}.`);
  const choice = <T extends string>(choices: readonly T[]): Reader<T> => (raw, path) => {
    const trimmed = typeof raw === "string" ? raw.trim() : undefined;
    return choices.find(candidate => candidate === trimmed)
      ?? issue(path, `Must be one of ${choices.join(", ")}.`);
  };
  // A term matches its code regardless of case (the vocabulary column's collation) and is stored as its code.
  // Without a vocabulary (the client's preview check) damage types and sizes use the built-in terms and
  // condition names stay free text; the server always passes the registry's terms.
  const terms = vocabulary ?? BUILT_IN_ENTITY_VOCABULARY;
  const term = (kind: keyof EntityVocabulary): Reader<string> => (raw, path) => {
    const trimmed = typeof raw === "string" ? raw.trim().toLowerCase() : undefined;
    return terms[kind].find(code => code.toLowerCase() === trimmed)
      ?? issue(path, `Must be one of the ${kind} terms: ${terms[kind].join(", ")}.`);
  };
  const flag: Reader<boolean> = (raw, path) =>
    typeof raw === "boolean" ? raw : issue(path, "Must be true or false.");
  const list = <T>(read: Reader<T>, maxLength?: number): Reader<T[]> => (raw, path) => {
    if (!Array.isArray(raw)) return issue(path, "Must be an array.");
    if (maxLength !== undefined && raw.length > maxLength) {
      return issue(path, `Must have at most ${maxLength} entries.`);
    }
    const entries: T[] = [];
    for (const [index, item] of raw.entries()) {
      const parsed = read(item, `${path}.${index}`);
      if (parsed !== undefined) entries.push(parsed);
    }
    return entries;
  };
  const row = <T>(read: (entry: Input, path: string) => T | undefined): Reader<T> => (raw, path) => {
    const entry = object(raw, path);
    return entry && read(entry, path);
  };
  const map = <T>(read: Reader<T>, foldCase = false) => row((entry, path) => {
    const values = new Map<string, T>();
    for (const [key, raw] of Object.entries(entry)) {
      const trimmed = key.trim();
      const normalized = foldCase ? trimmed.toLowerCase() : trimmed;
      const keyPath = `${path}.${normalized}`;
      if (!normalized) {
        issue(path, "Keys must not be empty.");
      } else if (unpairedSurrogate.test(normalized)) {
        issue(path, "Keys must be valid Unicode text.");
      } else if (values.has(normalized)) {
        issue(keyPath, "Duplicate key.");
      } else {
        const parsed = read(raw, keyPath);
        if (parsed !== undefined) values.set(normalized, parsed);
      }
    }
    return Object.fromEntries(values);
  });

  const entryName = text(limits.entryName, true);
  const spellName = text(limits.spellName, true);
  const nonnegativeInt = integer(0, limits.int[1]);
  const maxOrderedRows = limits.smallInt[1] + 1; // Implicit sort orders start at zero.
  const strings = list(text());
  const actionUse: Reader<ActionUse> = (raw, path) => {
    const checked = validateActionUse(raw, path);
    if (checked.ok) return checked.value;
    checked.issues.forEach(({ path: at, message }) => issue(at, message));
    return undefined;
  };
  const traitFields = (entry: Input, path: string) => ({
    name: entryName(entry.name, `${path}.name`) ?? "",
    description: description(entry.description, `${path}.description`) ?? "",
    use: optional(actionUse)(entry.use, `${path}.use`),
    sortOrder: optional(integer(...limits.smallInt))(entry.sortOrder, `${path}.sortOrder`),
  });
  const action = row((entry, path) => ({
    ...traitFields(entry, path),
    actionType: optional(text(limits.actionType, true))(entry.actionType, `${path}.actionType`) ?? "action",
  }));
  const conditionNote = (entry: Input, path: string) =>
    optional(text(limits.conditionNote))(entry.conditionNote ?? undefined, `${path}.conditionNote`);
  const damage = row((entry, path) => ({
    damageType: term("damageType")(entry.damageType, `${path}.damageType`) ?? "",
    conditionNote: conditionNote(entry, path),
  }));
  const condition = row((entry, path) => ({
    conditionName: (vocabulary ? term("condition") : text(limits.conditionName, true))(entry.conditionName, `${path}.conditionName`) ?? "",
    conditionNote: conditionNote(entry, path),
  }));
  const spell = row<SpellEntry>((entry, path) => ({
    name: spellName(entry.name, `${path}.name`) ?? "",
    source: optional(text(limits.spellSource))(entry.source, `${path}.source`),
    note: optional(text(limits.spellNote))(entry.note, `${path}.note`),
  }));
  const spells = list(spell, maxOrderedRows);
  const level = row<SpellcastingLevel>((entry, path) => {
    const spellLevel = integer(0, 9)(entry.level, `${path}.level`);
    const lowerLevel = optional(integer(0, spellLevel ?? 9))(entry.lowerLevel, `${path}.lowerLevel`);
    const slots = optional(nonnegativeInt)(entry.slots, `${path}.slots`);
    const entries = spells(entry.spells, `${path}.spells`);
    if (spellLevel === undefined || entries === undefined) return undefined;
    return { level: spellLevel, lowerLevel, slots, spells: entries };
  });
  const frequencyGroup = row<SpellFrequencyGroup>((entry, path) => {
    const frequency = choice(SPELL_FREQUENCIES)(entry.frequency, `${path}.frequency`);
    const count = optional(integer(1, Number.MAX_SAFE_INTEGER))(entry.count, `${path}.count`);
    const each = optional(flag)(entry.each, `${path}.each`);
    const entries = spells(entry.spells, `${path}.spells`);
    if (frequency === undefined || entries === undefined) return undefined;
    return { frequency, count, each, spells: entries };
  });
  const spellcasting = row<EntitySpellcasting>((entry, path) => {
    const seen = new Set<number>();
    const levels = optional(list((raw, levelPath) => {
      const group = level(raw, levelPath);
      if (group) {
        if (seen.has(group.level)) issue(`${levelPath}.level`, "Duplicate spell level.");
        seen.add(group.level);
      }
      return group;
    }))(entry.levels, `${path}.levels`);
    const frequencyGroups = optional(list(frequencyGroup))(entry.frequencyGroups, `${path}.frequencyGroups`);
    const spellCount = [...(levels ?? []), ...(frequencyGroups ?? [])]
      .reduce((total, group) => total + group.spells.length, 0);
    if (spellCount > maxOrderedRows) issue(path, `Must have at most ${maxOrderedRows} spells per block.`);
    return {
      name: spellName(entry.name, `${path}.name`) ?? "",
      displayAs: optional(choice(SPELLCASTING_DISPLAYS))(entry.displayAs, `${path}.displayAs`),
      ability: optional(choice(ABILITIES))(entry.ability, `${path}.ability`),
      saveDc: optional(integer(0, limits.tinyInt[1]))(entry.saveDc, `${path}.saveDc`),
      spellAttackBonus: optional(integer(...limits.tinyInt))(entry.spellAttackBonus, `${path}.spellAttackBonus`),
      descriptions: optional(list(description))(entry.descriptions, `${path}.descriptions`) ?? [],
      hideSpellList: optional(flag)(entry.hideSpellList, `${path}.hideSpellList`),
      levels,
      frequencyGroups,
    };
  });

  const printedLine = text(PRINTED_DETAIL_LENGTH, true);
  const printedDetails = row<PrintedDetails>((entry, path) => {
    const lines: PrintedDetails = {};
    for (const [stat, raw] of Object.entries(entry)) {
      const statPath = `${path}.${stat}`;
      if (!isPrintedStat(stat)) {
        issue(statPath, "Is not a stat with a printed line.");
        continue;
      }
      const line = printedLine(raw, statPath);
      if (line !== undefined && /<[a-z/!]/i.test(line)) issue(statPath, "Must be plain text, without HTML.");
      else if (line !== undefined) lines[stat] = line;
    }
    return lines;
  });

  const read = <T>(key: keyof DnD5eEntityWrite, reader: Reader<T>) => optional(reader)(value[key], key);
  const nullable = <T>(key: NullableColumn, reader: Reader<T>) => optional(reader)(value[key] ?? undefined, key);
  const name = mode === "create"
    ? text(limits.name, true)(value.name, "name")
    : read("name", text(limits.name, true));
  const abilityScores = read("abilityScores", row((entry, path) => {
    const scores = ABILITIES.map(key => [key, nonnegativeInt(entry[key], `${path}.${key}`) ?? 0]);
    return Object.fromEntries(scores) as DnD5eEntityWrite["abilityScores"];
  }));
  const senses = read("senses", list(text(limits.sense, true)));
  const uniqueSenses = senses && deduplicateSenses(senses);
  const settings = read("settings", (raw, path) => {
    try {
      return validateEntitySettingsPatch(raw);
    } catch (error) {
      return issue(path, (error as Error).message);
    }
  });

  const fields = {
    name,
    imageUrl: nullable("imageUrl", text(limits.imageUrl)),
    role: read("role", choice(ROLES)),
    settings,
    creatureType: nullable("creatureType", text(limits.creatureType)),
    typeTags: nullable("typeTags", strings),
    cr: nullable("cr", text(limits.cr)),
    ac: read("ac", nonnegativeInt),
    hp: read("hp", nonnegativeInt),
    hpFormula: nullable("hpFormula", text(limits.hpFormula)),
    printedDetails: nullable("printedDetails", printedDetails),
    speeds: nullable("speeds", map(nonnegativeInt)),
    size: read("size", term("creatureSize")),
    source: read("source", text(limits.source, true)),
    alignment: read("alignment", text(limits.alignment)),
    abilityScores,
    saves: nullable("saves", map(text(undefined, true), true)),
    skills: nullable("skills", map(text(undefined, true), true)),
    passivePerception: nullable("passivePerception", integer(0, limits.smallInt[1])),
    senses: uniqueSenses,
    languages: nullable("languages", strings),
    resistances: read("resistances", list(damage)),
    immunities: read("immunities", list(damage)),
    vulnerabilities: read("vulnerabilities", list(damage)),
    conditionImmunities: read("conditionImmunities", list(condition)),
    traits: read("traits", list(row(traitFields), maxOrderedRows)),
    actions: read("actions", list(action, maxOrderedRows)),
    spellcasting: read("spellcasting", list(spellcasting, maxOrderedRows)),
    legendaryActionCount: read("legendaryActionCount", integer(0, limits.tinyInt[1])),
    legendaryHeader: nullable("legendaryHeader", strings),
  } satisfies Partial<DnD5eEntityWrite>;
  if (issues.length > 0) return { ok: false, issues };

  if (mode === "update") {
    const nullEntries = NULLABLE_COLUMNS.filter(key => value[key] === null).map(key => [key, null]);
    const cleared = Object.fromEntries(nullEntries) as Partial<Record<NullableColumn, null>>;
    const patch = { ...fields, ...cleared };
    return Object.values(patch).some(field => field !== undefined)
      ? { ok: true, value: patch }
      : { ok: false, issues: [{ path: "", message: "Update data is required." }] };
  }

  return { ok: true, value: {
    ...fields,
    name: name!,
    role: fields.role ?? "creature",
    ac: fields.ac ?? 10,
    hp: fields.hp ?? 1,
    speeds: fields.speeds ?? { walk: 30 },
    size: fields.size ?? "medium",
    alignment: fields.alignment ?? "unaligned",
    abilityScores: fields.abilityScores ?? { ...DEFAULT_ABILITIES },
  } };
}

/** Keep the first spelling and original order without comparing every pair of senses. */
function deduplicateSenses(senses: string[]): string[] {
  const sorted = senses.map((sense, index) => ({ sense, index }))
    .sort((a, b) => senseCollator.compare(a.sense, b.sense));
  const duplicates = new Set<number>();
  for (let index = 1; index < sorted.length; index++) {
    if (senseCollator.compare(sorted[index - 1].sense, sorted[index].sense) === 0) {
      duplicates.add(sorted[index].index);
    }
  }
  return senses.filter((_, index) => !duplicates.has(index));
}

/** The body of POST /entities/resolve, its names and sources trimmed. */
export function validateEntityResolve(input: unknown): WriteValidation<EntityResolveRequest> {
  const issue = (path: string, message: string) => ({ ok: false as const, issues: [{ path, message }] });
  if (!isPlainObject(input) || !Array.isArray(input.refs)) return issue("refs", "List the creatures to look up.");
  if (input.refs.length > ENTITY_RESOLVE_LIMIT) return issue("refs", `Look up at most ${ENTITY_RESOLVE_LIMIT} creatures at once.`);
  const text = (value: unknown, limit: number) => {
    const trimmed = typeof value === "string" ? value.trim() : "";
    return trimmed && trimmed.length <= limit ? trimmed : undefined;
  };
  const refs: EntityRef[] = [];
  for (const [index, ref] of input.refs.entries()) {
    const given = isPlainObject(ref) ? ref : {};
    const name = text(given.name, ENTITY_LIMITS.name);
    const source = text(given.source, ENTITY_LIMITS.source);
    if (name === undefined || (given.source !== undefined && source === undefined)) {
      return issue(`refs.${index}`, "Name a creature and optionally its book.");
    }
    refs.push({ name, ...(source === undefined ? {} : { source }) });
  }
  return { ok: true, value: { refs } };
}
