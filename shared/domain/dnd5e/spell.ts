import { isCompendiumId, type CompendiumCampaignsInput, type CompendiumPlacement, type CompendiumVisibilityInput } from "../compendiumScope.js";
import type { WriteIssue, WriteValidation } from "../writeValidation.js";
import type { PcCatalogKind } from "../../DTO/pcCatalog/types.js";
import type { RenameResult } from "./references.js";
import { validateSpellCast, type SpellCast } from "./spellCast.js";

/** The built-in codes of the `spellSchool` vocabulary; the GM can add more. */
export const SPELL_SCHOOLS = [
  "abjuration",
  "conjuration",
  "divination",
  "enchantment",
  "evocation",
  "illusion",
  "necromancy",
  "transmutation",
] as const;
/** A `spellSchool` vocabulary code. */
export type SpellSchool = string;

export const SPELL_CASTING_UNITS = ["action", "bonus action", "reaction", "minute", "hour"] as const;
export type SpellCastingUnit = typeof SPELL_CASTING_UNITS[number];

export const SPELL_TAG_TYPES = ["class", "damage", "save", "condition", "attack", "alias"] as const;
export type SpellTagType = typeof SPELL_TAG_TYPES[number];

export type SpellAttackKind = "melee" | "ranged";

/** `imported`: as the importer wrote it. `edited`: imported, then changed in the app. `homebrew`: made in the app. */
export const SPELL_ORIGINS = ["imported", "edited", "homebrew"] as const;
export type SpellOrigin = typeof SPELL_ORIGINS[number];

// Source of spells made in the app.
export const HOMEBREW_SPELL_SOURCE = "homebrew";

/**
 * GM-only state; player responses never carry it. Visibility is as the read's campaign sees it
 * (see shared/domain/compendiumScope.ts), or the library defaults for a read without a campaign.
 */
export interface SpellVisibility {
  hidden: boolean;
  campaignIds?: number[];     // a listed spell's campaigns, ascending; absent for an every-campaign spell
}

export interface SpellGmState extends SpellVisibility {
  /** Every-campaign spells: the library default, which `hidden` differs from only through an override. */
  libraryHidden?: boolean;
  /** Every-campaign spells read in a campaign: that campaign overrides the library default. */
  overridden?: true;
}

// Index row: everything the browser filters, sorts and lists by.
export interface SpellSummary {
  id: number;
  name: string;
  source: string;
  level: number;              // 0 = cantrip
  school: SpellSchool;
  ritual: boolean;
  concentration: boolean;
  castingTime: string;        // '1 action', '1 bonus action', '10 minutes'
  castingUnit: SpellCastingUnit;
  components: { v: boolean; s: boolean; m: boolean };
  classes: string[];
  damageTypes: string[];
  saves: string[];            // ability names: 'dexterity', 'wisdom'
  aliases: string[];
  /** On every server answer; the editor's unsaved spell has none. */
  origin?: SpellOrigin;
  /** A renamed imported spell's upstream name and source, in lower case. Imported text still uses them. */
  formerly?: { name: string; source: string };
  gm?: SpellVisibility;
}

export interface Spell extends Omit<SpellSummary, "gm"> {
  page?: number;
  castingTrigger?: string;    // reactions: 'which you take when you are hit by an attack roll...'
  range: string;              // 'Self', 'Touch', '150 feet', 'Self (15-foot cone)'
  rangeFeet?: number;
  material?: string;
  materialCostCp?: number;
  materialConsumed: boolean;
  duration: string;           // 'Instantaneous', 'Concentration, up to 1 minute'
  description: string;        // rich text, see shared/domain/dnd5e/richText.ts
  higherLevels?: string;      // rich text; heading depends on level
  conditions: string[];
  attack?: SpellAttackKind;
  cast: SpellCast;
  revision: number;           // advances on every content change
  locallyEdited: boolean;     // an imported spell changed in the app (origin `edited`); never a homebrew one
  derivedFromId?: number;     // GM only: the spell this one was duplicated from
  gm?: SpellGmState;
}

/** GET /api/dnd5e/spells filters. `listOptionId`: on that class's or subclass's spell list. */
export interface SpellListQuery {
  origin?: SpellOrigin;
  source?: string;
  listOptionId?: number;
}

/** PUT /api/dnd5e/spells/:id and POST /api/dnd5e/spells/:id/reset. `renamed`: the name or source changed. */
export interface SpellWriteResult {
  spell: Spell;
  renamed?: RenameResult;
}

/** POST /api/dnd5e/spells/:id/duplicate. Defaults: "<name> (copy)" and the homebrew source. */
export interface SpellDuplicateInput {
  name?: string;
  source?: string;
}

/** GET and PUT /api/dnd5e/spells/:id/lists (GM): the classes and subclasses, in the read's campaign, whose list has the spell. */
export interface SpellLists {
  optionIds: number[];
}

/**
 * PATCH /api/dnd5e/spells/:id/lists (GM): puts the spell on these classes' and subclasses' lists and
 * takes it off those. Every list it does not name stays. Answered with SpellLists.
 */
export interface SpellListsChange {
  add?: number[];
  remove?: number[];
}

/** POST /api/dnd5e/spells: the form's snapshot and where the new spell lives. */
export interface SpellCreateRequest extends SpellInput {
  placement: CompendiumPlacement;
}

/**
 * The POST /api/dnd5e/spells/:id/duplicate body: the short form, or (recognised by its `placement`) a
 * full SpellCreateRequest, validated as POST /spells validates it. A full input makes the spell
 * POST /spells would make from it, plus `derivedFromId` :id and, where it has no `cast`, the original's; nothing
 * else (spell lists included) comes from the original. This is how a "Duplicate as homebrew" draft is saved.
 */
export type SpellDuplicateRequest = SpellDuplicateInput | SpellCreateRequest;

/** PUT /api/dnd5e/spells/:id/visibility (GM); see CompendiumVisibilityInput. */
export type SpellVisibilityInput = CompendiumVisibilityInput;

/** PUT /api/dnd5e/spells/:id/campaigns (GM); see CompendiumCampaignsInput. */
export type SpellCampaignsInput = CompendiumCampaignsInput;

/** Its answer: the spell as the read's campaign sees it, or null once that campaign no longer has it. */
export interface SpellCampaignsResult {
  spell: Spell | null;
}

/** GM usage reads list the selected campaign by default. Affected records share at least one
 * campaign with the spell and are used for warnings before renaming or deleting it. */
export type SpellUsageScope = "campaign" | "affected";

/** GET /api/dnd5e/spells/:id/usage (GM): the records that use the spell, by name. */
export interface SpellUsage {
  /** Stat blocks with the spell in a spell list. */
  entities: Array<{ id: number; name: string }>;
  /** Items that let their wielder cast it. */
  items: Array<{ id: number; name: string; source: string }>;
  /** Classes and subclasses with it on their spell list. */
  options: Array<{ id: number; kind: PcCatalogKind; name: string; source: string }>;
  /** Player characters with it on their sheet. */
  characters: Array<{ id: number; name: string }>;
}

// A mention of a spell: a monster's spell list entry or an inline {@spell Name|SRC} tag.
export interface SpellRef {
  /** The catalog spell, for stored references that know it. */
  spellId?: number;
  name: string;
  source?: string;
}

type SpellLookupEntry = Pick<SpellSummary, "name" | "source" | "aliases" | "formerly"> & { id?: number };

export interface SpellLookup<T extends SpellLookupEntry> {
  byId: Map<number, T>;
  byName: Map<string, T[]>;
  byAlias: Map<string, T[]>;
  byFormerName: Map<string, T[]>;
}

export const spellKey = (name: string, source?: string): string =>
  `${name.trim().toLowerCase()}|${source?.trim().toLowerCase() ?? ""}`;

export function buildSpellLookup<T extends SpellLookupEntry>(spells: readonly T[]): SpellLookup<T> {
  const byId = new Map<number, T>();
  const byName = new Map<string, T[]>();
  const byAlias = new Map<string, T[]>();
  const byFormerName = new Map<string, T[]>();
  const add = (map: Map<string, T[]>, key: string, spell: T) => {
    const normalized = key.trim().toLowerCase();
    const list = map.get(normalized);
    if (list) list.push(spell);
    else map.set(normalized, [spell]);
  };

  for (const spell of spells) {
    if (spell.id !== undefined) byId.set(spell.id, spell);
    add(byName, spell.name, spell);
    for (const alias of spell.aliases) add(byAlias, alias, spell);
    if (spell.formerly) add(byFormerName, spell.formerly.name, spell);
  }
  return { byId, byName, byAlias, byFormerName };
}

// A reference with an id means that spell only: when the viewer does not have it (deleted or hidden), a
// namesake is not a substitute. The name decides without an id, or in a lookup built without ids: name +
// source, then alias + source. A reference without a source prefers homebrew, then the first match. The
// upstream name of a renamed imported spell comes last.
// A reference whose source has no match stays unresolved: it names a book that is not imported.
export function resolveSpell<T extends SpellLookupEntry>(lookup: SpellLookup<T>, ref: SpellRef): T | undefined {
  if (ref.spellId !== undefined && lookup.byId.size > 0) return lookup.byId.get(ref.spellId);
  const name = ref.name.trim().toLowerCase();
  const source = ref.source?.trim().toLowerCase();
  const former = lookup.byFormerName.get(name) ?? [];
  const candidates = lookup.byName.get(name) ?? [];
  const aliasCandidates = lookup.byAlias.get(name) ?? [];

  if (source) {
    const bySource = (spell: T) => spell.source.toLowerCase() === source;
    return candidates.find(bySource) ?? aliasCandidates.find(bySource) ?? former.find(spell => spell.formerly?.source === source);
  }

  const all = [...candidates, ...aliasCandidates];
  return all.find(spell => spell.source.toLowerCase() === HOMEBREW_SPELL_SOURCE) ?? all[0] ?? former[0];
}

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

// "Level 3 Evocation", "Evocation Cantrip"
export const formatSpellLevelSchool = (level: number, school: SpellSchool): string =>
  level === 0 ? `${capitalize(school)} Cantrip` : `Level ${level} ${capitalize(school)}`;

// "V, S, M (a ball of bat guano and sulfur)"
export function formatSpellComponents(
  components: SpellSummary["components"],
  material?: string
): string {
  const parts: string[] = [];
  if (components.v) parts.push("V");
  if (components.s) parts.push("S");
  if (components.m) parts.push(material ? `M (${material})` : "M");
  return parts.join(", ");
}

// What POST and PUT /api/dnd5e/spells accept. The form sends a full snapshot.
export interface SpellInput {
  name: string;
  source: string;
  page?: number;
  level: number;
  school: SpellSchool;
  ritual: boolean;
  concentration: boolean;
  castingTime: string;
  castingUnit: SpellCastingUnit;
  castingTrigger?: string;
  range: string;
  rangeFeet?: number;
  components: { v: boolean; s: boolean; m: boolean };
  material?: string;
  materialCostCp?: number;
  materialConsumed: boolean;
  duration: string;
  description: string;
  higherLevels?: string;
  classes: string[];
  damageTypes: string[];
  saves: string[];
  conditions: string[];
  attack?: SpellAttackKind;
  aliases: string[];
  /** Without it an edit keeps the stored one, and a new spell has nothing to record. */
  cast?: SpellCast;
}

// Field limits, matching dnd5e.spells and dnd5e.spell_tags.
export const SPELL_LIMITS = {
  name: 64,
  source: 16,
  castingTime: 64,
  castingTrigger: 512,
  range: 64,
  material: 512,
  duration: 64,
  description: 65535,
  higherLevels: 65535,
  tag: 64,
} as const;

/** At most this many classes and subclasses in one list of a PUT or PATCH .../lists. */
const SPELL_LIST_LIMIT = 1000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isWholeNumber = (value: unknown, min = 0): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min;

/** Validates a spell snapshot and reports every problem by input path. `schools`: the codes of the `spellSchool` vocabulary. */
export function validateSpellInput(input: unknown, schools: readonly string[] = SPELL_SCHOOLS): WriteValidation<SpellInput> {
  if (!isRecord(input)) return { ok: false, issues: [{ path: "", message: "The spell must be an object." }] };
  const issues: WriteIssue[] = [];
  const issue = (path: string, message: string) => issues.push({ path, message });

  const text = (key: keyof typeof SPELL_LIMITS, label: string, required: boolean) => {
    const value = input[key];
    if (value === undefined || value === null || value === "") {
      if (required) issue(key, `${label} is required.`);
      return;
    }
    if (typeof value !== "string") issue(key, `${label} must be text.`);
    else if (required && !value.trim()) issue(key, `${label} is required.`);
    else if (value.length > SPELL_LIMITS[key]) issue(key, `${label} can be at most ${SPELL_LIMITS[key]} characters.`);
  };
  const flag = (key: string, label: string) => {
    if (typeof input[key] !== "boolean") issue(key, `${label} must be true or false.`);
  };
  const list = (key: string, label: string) => {
    const value = input[key];
    if (!Array.isArray(value)) {
      issue(key, `${label} must be a list of names.`);
      return;
    }
    const invalid = value.findIndex((item, index) => index in value && (typeof item !== "string" || !item.trim()));
    if (invalid !== -1) {
      issue(`${key}.${invalid}`, `${label} must be a list of names.`);
      return;
    }
    const tooLong = value.findIndex((item, index) => index in value && (item as string).length > SPELL_LIMITS.tag);
    if (tooLong !== -1) issue(`${key}.${tooLong}`, `${label} can be at most ${SPELL_LIMITS.tag} characters each.`);
  };

  text("name", "Name", true);
  text("source", "Source", true);
  if (input.page !== undefined && !isWholeNumber(input.page, 1)) issue("page", "Page must be a whole number of at least 1.");
  if (!isWholeNumber(input.level) || (input.level as number) > 9) issue("level", "Level must be a whole number from 0 (cantrip) to 9.");
  if (!(schools as readonly unknown[]).includes(input.school)) issue("school", "Choose a school of magic.");
  flag("ritual", "Ritual");
  flag("concentration", "Concentration");
  text("castingTime", "Casting time", true);
  if (!(SPELL_CASTING_UNITS as readonly unknown[]).includes(input.castingUnit)) issue("castingUnit", "Choose a casting time unit.");
  text("castingTrigger", "Trigger", false);
  text("range", "Range", true);
  if (input.rangeFeet !== undefined && !isWholeNumber(input.rangeFeet)) issue("rangeFeet", "Range in feet must be a whole number.");

  const components = input.components;
  if (!isRecord(components) || ["v", "s", "m"].some(key => typeof components[key] !== "boolean")) {
    issue("components", "Components must say which of V, S and M apply.");
  }
  text("material", "Material", false);
  if (input.materialCostCp !== undefined && !isWholeNumber(input.materialCostCp)) {
    issue("materialCostCp", "Material cost must be a whole number of copper pieces.");
  }
  flag("materialConsumed", "Material consumed");
  if (isRecord(components) && components.m !== true && (input.material || input.materialCostCp !== undefined)) {
    issue(input.material ? "material" : "materialCostCp", "A material or its cost needs the M component.");
  }

  text("duration", "Duration", true);
  text("description", "Description", true);
  text("higherLevels", "Higher levels", false);
  list("classes", "Classes");
  list("damageTypes", "Damage types");
  list("saves", "Saving throws");
  list("conditions", "Conditions");
  list("aliases", "Aliases");
  if (input.attack !== undefined && input.attack !== "melee" && input.attack !== "ranged") {
    issue("attack", "Spell attack must be melee or ranged.");
  }
  if (input.cast !== undefined) {
    const cast = validateSpellCast(input.cast, "cast");
    if (!cast.ok) issues.push(...cast.issues);
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: input as unknown as SpellInput };
}

/** Validates a duplicate request; an absent field takes its default. */
export function validateSpellDuplicate(input: unknown): WriteValidation<SpellDuplicateInput> {
  if (!isRecord(input)) return { ok: false, issues: [{ path: "", message: "The duplicate request must be an object." }] };
  const issues = (["name", "source"] as const).flatMap((key): WriteIssue[] => {
    const value = input[key];
    return value === undefined || typeof value === "string" && value.trim() && value.length <= SPELL_LIMITS[key]
      ? [] : [{ path: key, message: `Enter a ${key} of 1 to ${SPELL_LIMITS[key]} characters.` }];
  });
  const { name, source } = input as SpellDuplicateInput;
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: { name, source } };
}

/** Option IDs without duplicates, or null for anything else. */
const listOptionIds = (value: unknown): number[] | null =>
  Array.isArray(value) && value.length <= SPELL_LIST_LIMIT && value.every(isCompendiumId) ? [...new Set(value)] : null;

const listIssue = (path: string): WriteIssue => ({ path, message: `Spell lists must be at most ${SPELL_LIST_LIMIT} option IDs.` });

/** Validates PUT .../lists; duplicates are dropped. */
export function validateSpellLists(input: unknown): WriteValidation<SpellLists> {
  const optionIds = listOptionIds(isRecord(input) ? input.optionIds : undefined);
  return optionIds ? { ok: true, value: { optionIds } } : { ok: false, issues: [listIssue("optionIds")] };
}

/** Validates PATCH .../lists: at least one list to change, and none both added and removed. Duplicates are dropped. */
export function validateSpellListsChange(input: unknown): WriteValidation<Required<SpellListsChange>> {
  const { add: added = [], remove: removed = [] } = isRecord(input) ? input : {};
  const add = listOptionIds(added);
  const remove = listOptionIds(removed);
  if (!add || !remove) return { ok: false, issues: [...add ? [] : [listIssue("add")], ...remove ? [] : [listIssue("remove")]] };
  if (add.length + remove.length === 0) return { ok: false, issues: [{ path: "", message: "Name a spell list to add or remove." }] };
  if (add.some(id => remove.includes(id))) return { ok: false, issues: [{ path: "remove", message: "A spell list cannot be both added and removed." }] };
  return { ok: true, value: { add, remove } };
}
