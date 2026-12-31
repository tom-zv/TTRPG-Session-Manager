import type { SpellTagDB, SpellWriteDB } from "src/api/compendium/spells/types.js";
import { validateSpellCast, type SpellCast } from "shared/domain/dnd5e/spellCast.js";
import type { SpellCastingUnit, SpellSchool } from "shared/domain/dnd5e/spell.js";
import { SPELL_CASTING_UNITS } from "shared/domain/dnd5e/spell.js";
import { asArray, asNumber, asString, fitField, isRecord, unique } from "./primitives.js";
import { spellCastOf } from "./spellRules.js";
import { supplementSpellLists } from "./supplementSpellLists.js";
import { replaceReferenceTags, type Replacements } from "./replacements.js";
import { DESCRIPTION_TEXT_OPTIONS, render5eToolsText, renderEntryBlocks, type RenderOptions, type TextLinks } from "./text-renderer.js";

export type FiveEToolsSpell = Record<string, unknown>;

// Class names per spell from 5etools generated/gendata-spell-source-lookup.json.
export type SpellClassLookup = (name: string, source: string) => string[];

/** The classes and subclasses with a spell on their list, as the PC catalog's import keys. */
export type SpellListLookup = (name: string, source: string) => string[];

export interface FiveEToolsSpellImportPayload {
  spell: SpellWriteDB;
  tags: SpellTagDB[];
  warnings: string[];
}

// Description text keeps spell and item references. Lead-in names and the casting trigger keep
// only spell tags, as before item links: they render as plain text.
// Notes and adventure titles hold tags of their own, so nested ones resolve too.
const SPELL_TEXT_OPTIONS: RenderOptions = { ...DESCRIPTION_TEXT_OPTIONS, nested: true };
const LABEL_TEXT_OPTIONS: RenderOptions = { keepTags: ["spell"], nested: true };

// The AI book's fourth component has no column, so its spells lead with it.
const ROYALTY = "**Royalty component (R).** Casting this spell requires a royalty payment.";

const SCHOOLS: Record<string, SpellSchool> = {
  A: "abjuration",
  C: "conjuration",
  D: "divination",
  E: "enchantment",
  V: "evocation",
  I: "illusion",
  N: "necromancy",
  T: "transmutation",
};

// Class sources from the official books; the lookup also lists third-party and Unearthed Arcana classes.
const CLASS_SOURCES = new Set(["XPHB", "PHB", "TCE", "EFA"]);

const SPELL_ATTACKS: Record<string, string> = { M: "melee", R: "ranged" };

const AREA_SHAPES: Record<string, (size: string) => string> = {
  cone: size => `${size} cone`,
  line: size => `${size} line`,
  cube: size => `${size} cube`,
  emanation: size => `${size} emanation`,
  sphere: size => `${size}-radius sphere`,
  hemisphere: size => `${size}-radius hemisphere`,
  radius: size => `${size} radius`,
  cylinder: size => `${size}-radius cylinder`,
};

const FEET_PER_MILE = 5280;

type TagField = "spellAttack" | "savingThrow" | "conditionInflict";

interface TagCorrection {
  page: number;
  field: TagField;
  /** The pinned record's values. Any other value is upstream's newer word and stays. */
  from: readonly string[];
  to: readonly string[];
}

// XPHB records whose tag fields disagree with the printed spell, by lowercase name. A tag names an effect
// the spell can have, not one every casting has.
const XPHB_TAG_CORRECTIONS = new Map<string, TagCorrection>([
  ["conjure fey", { page: 255, field: "spellAttack", from: [], to: ["M"] }],
  ["contact other plane", { page: 255, field: "conditionInflict", from: [], to: ["incapacitated"] }], // the caster
  ["demiplane", { page: 261, field: "conditionInflict", from: [], to: ["prone"] }], // leaving, by choice
  ["earthquake", { page: 267, field: "savingThrow", from: ["constitution", "dexterity"], to: ["dexterity"] }],
  ["eyebite", { page: 270, field: "conditionInflict", from: ["frightened", "unconscious"], to: ["frightened", "unconscious", "poisoned"] }],
  ["otiluke's freezing sphere", { page: 302, field: "conditionInflict", from: [], to: ["restrained"] }],
  ["symbol", { page: 329, field: "savingThrow", from: ["constitution", "wisdom", "intelligence"], to: ["constitution", "wisdom"] }],
]);

/** Correct the known XPHB rows before normalization. Keep other printings and upstream fixes intact. */
function reviewedSpell(spell: FiveEToolsSpell): FiveEToolsSpell {
  if (spell.source !== "XPHB") return spell;
  const name = asString(spell.name)?.trim().toLowerCase() ?? "";
  if (name === "commune" && spell.page === 251) return { ...spell, page: 252 };
  if (name === "elemental weapon" && spell.page === 267) return { ...spell, page: 268 };
  if (name === "passwall" && spell.page === 304) return { ...spell, page: 303 };
  const { range } = spell;
  if (name === "goodberry" && spell.page === 280 && isRecord(range) && range.type === "point"
    && isRecord(range.distance) && range.distance.type === "touch") {
    return { ...spell, range: { type: "point", distance: { type: "self" } } };
  }
  const correction = XPHB_TAG_CORRECTIONS.get(name);
  if (!correction || spell.page !== correction.page) return spell;
  const values = asArray(spell[correction.field]);
  const pinned = values.length === correction.from.length && correction.from.every(value => values.includes(value));
  return pinned ? { ...spell, [correction.field]: correction.to } : spell;
}

export function parse5eToolsSpells(input: unknown): FiveEToolsSpell[] {
  if (Array.isArray(input)) return input.filter(isRecord);
  if (!isRecord(input)) throw new Error("5etools spell data must be a JSON object or array.");
  if (Array.isArray(input.spell)) return input.spell.filter(isRecord);
  if (typeof input.name === "string") return [input];
  throw new Error('No spell array found. Expected a "spell" array or a bare array of spells.');
}

export function buildSpellClassLookup(input: unknown): SpellClassLookup {
  return (name, source) => {
    const bySource = isRecord(input) ? input[source.toLowerCase()] : undefined;
    const entry = isRecord(bySource) ? bySource[name.toLowerCase()] : undefined;
    if (!isRecord(entry)) return [];

    const names = recordEntries(entry.class)
      .filter(([classSource, byName]) => CLASS_SOURCES.has(classSource) && isRecord(byName))
      .flatMap(([, byName]) => Object.keys(byName as Record<string, unknown>));
    const supplements = supplementSpellLists(entry.classVariant, name, source);
    return unique([...names, ...supplements.map(list => list.className)]).sort();
  };
}

const keyPart = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase().replace(/%/g, "%25").replace(/\|/g, "%7C");
/** As pc-catalog-converter.ts builds them. */
const optionKey = (kind: "class" | "subclass", ...parts: string[]) => `${kind}:${parts.map(keyPart).join("|")}`;
const recordEntries = (value: unknown) => Object.entries(isRecord(value) ? value : {});

// WoW pp. 6–7, 34–36: the Ranger header is a display tag, but only Hunter gains these spells.
const HUNTER_SPELLS = new Set(["freezing trap", "serpent sting", "explosive trap"]);

/**
 * Reads the same lookup file. Every source counts here: a list is linked only where the class is
 * imported. Only reviewed supplement lists contribute additional memberships.
 */
export function buildSpellListLookup(input: unknown): SpellListLookup {
  return (name, source) => {
    const bySource = isRecord(input) ? input[source.toLowerCase()] : undefined;
    const entry = isRecord(bySource) ? bySource[name.toLowerCase()] : undefined;
    if (!isRecord(entry)) return [];
    const hunterSpell = source.toLowerCase() === "wow" && HUNTER_SPELLS.has(name.toLowerCase());
    return unique([
      ...recordEntries(entry.class).flatMap(([classSource, classes]) =>
        recordEntries(classes).map(([className]) => optionKey("class", className, classSource)))
        .filter(key => !hunterSpell || key !== "class:ranger|xphb"),
      ...supplementSpellLists(entry.classVariant, name, source).map(list => optionKey("class", list.className, list.classSource)),
      ...recordEntries(entry.subclass).flatMap(([classSource, classes]) =>
        recordEntries(classes).flatMap(([className, subclassSources]) =>
          recordEntries(subclassSources).flatMap(([subclassSource, subclasses]) =>
            recordEntries(subclasses).map(([shortName]) => optionKey("subclass", shortName, className, classSource, subclassSource))))),
    ]).sort();
  };
}

/** The lists a spell names itself (homebrew files), or undefined without any. */
export function spellOwnLists(spell: FiveEToolsSpell): string[] | undefined {
  const classes = isRecord(spell.classes) ? asArray(spell.classes.fromClassList).filter(isRecord) : [];
  const keys = classes.flatMap(entry => {
    const name = asString(entry.name);
    return name ? [optionKey("class", name, asString(entry.source) ?? "PHB")] : [];
  });
  return keys.length > 0 ? keys : undefined;
}

/** A cast read into something the format refuses leaves the steps to the table, and the spell is imported. */
function readCast(spell: FiveEToolsSpell, warnings: string[]): SpellCast {
  const derived = spellCastOf(spell);
  const cast = validateSpellCast(derived, "cast");
  if (cast.ok) return cast.value;
  warnings.push(`Left out what the cast does: ${cast.issues.map(issue => `${issue.path} ${issue.message}`).join(" ")}`);
  const kept = validateSpellCast({ steps: [], ...(derived.effect && { effect: derived.effect }) });
  return kept.ok ? kept.value : { steps: [] };
}

// Throws when a required field (name, level, school) is missing or invalid.
export function transform5eToolsSpell(
  input: FiveEToolsSpell,
  classLookup?: SpellClassLookup,
  replacements: Replacements = {},
): FiveEToolsSpellImportPayload {
  const spell = reviewedSpell(input);
  const warnings: string[] = [];
  const rawName = asString(spell.name)?.trim();
  if (!rawName) throw new Error("Spell without a name.");
  const name = fitField(rawName, 64, "name", warnings);
  const source = fitField(asString(spell.source)?.trim() || "homebrew", 16, "source", warnings);

  const level = asNumber(spell.level);
  if (level === undefined || !Number.isInteger(level) || level < 0 || level > 9) {
    throw new Error(`${name}: level must be 0-9, got ${String(spell.level)}.`);
  }
  const school = SCHOOLS[asString(spell.school)?.toUpperCase() ?? ""];
  if (!school) throw new Error(`${name}: unknown school ${String(spell.school)}.`);

  const cast_rules = readCast(spell, warnings);
  const casting = normalizeCastingTime(spell.time, warnings);
  const range = normalizeRange(spell.range, warnings);
  const components = normalizeComponents(spell.components, warnings);
  const durations = asArray(spell.duration).filter(isRecord);
  const meta = isRecord(spell.meta) ? spell.meta : {};
  const moved = (text: string) => replaceReferenceTags(text, replacements);

  const row: SpellWriteDB = {
    name,
    source,
    page: asNumber(spell.page) ?? null,
    level,
    school,
    ritual: meta.ritual === true,
    concentration: durations.some(duration => duration.concentration === true),
    casting_time: fitField(casting.text, 64, "casting time", warnings),
    casting_unit: casting.unit,
    casting_trigger: casting.trigger ? fitField(moved(casting.trigger), 512, "casting trigger", warnings) : null,
    range_text: fitField(range.text, 64, "range", warnings),
    range_feet: range.feet ?? null,
    comp_v: components.v,
    comp_s: components.s,
    comp_m: components.m,
    material: components.material ? fitField(components.material, 512, "material", warnings) : null,
    material_cost_cp: components.costCp ?? null,
    material_consumed: components.consumed,
    duration: fitField(normalizeDuration(durations, warnings), 64, "duration", warnings),
    description: moved([components.royalty ? ROYALTY : "", renderSpellEntries(spell.entries, warnings, replacements)].filter(Boolean).join("\n\n")),
    higher_levels: moved(renderHigherLevels(spell.entriesHigherLevel, warnings, replacements)) || null,
    cast_rules,
  };

  return { spell: row, tags: buildSpellTags(spell, row, classLookup, warnings), warnings };
}

function normalizeCastingTime(
  value: unknown,
  warnings: string[]
): { text: string; unit: SpellCastingUnit; trigger?: string } {
  const times = asArray(value).filter(isRecord);
  if (times.length === 0) {
    warnings.push("No casting time; using 1 action.");
    return { text: "1 action", unit: "action" };
  }

  const parts = times.map(time => {
    const number = asNumber(time.number) ?? 1;
    const unit = normalizeCastingUnit(asString(time.unit), warnings);
    const label = unit === "minute" || unit === "hour" ? pluralize(unit, number) : unit;
    const note = asString(time.note);
    return { unit, text: `${number} ${label}${note ? ` (${note})` : ""}`, condition: asString(time.condition) };
  });

  const condition = parts.find(part => part.condition)?.condition;
  return {
    // Plant Growth: "1 action (Overgrowth) or 8 hours (Enrichment)"
    text: parts.map(part => part.text).join(" or "),
    unit: parts[0].unit,
    ...(condition ? { trigger: render5eToolsText(condition, LABEL_TEXT_OPTIONS) } : {}),
  };
}

function normalizeCastingUnit(value: string | undefined, warnings: string[]): SpellCastingUnit {
  const unit = value === "bonus" ? "bonus action" : value;
  if ((SPELL_CASTING_UNITS as readonly string[]).includes(unit ?? "")) return unit as SpellCastingUnit;
  warnings.push(`Unknown casting time unit "${value ?? ""}"; using action.`);
  return "action";
}

function normalizeRange(value: unknown, warnings: string[]): { text: string; feet?: number } {
  if (!isRecord(value)) {
    warnings.push("No range; using Self.");
    return { text: "Self" };
  }
  const type = asString(value.type);
  const distance = isRecord(value.distance) ? value.distance : {};
  const distanceType = asString(distance.type);
  const amount = asNumber(distance.amount);

  if (type === "special") return { text: "Special" };

  if (type === "point") {
    switch (distanceType) {
      case "self": return { text: "Self" };
      case "touch": return { text: "Touch" };
      case "sight": return { text: "Sight" };
      case "unlimited": return { text: "Unlimited" };
      case "feet": return { text: `${amount ?? 0} ${amount === 1 ? "foot" : "feet"}`, feet: amount };
      case "miles":
        return { text: `${amount ?? 0} ${pluralize("mile", amount ?? 0)}`, feet: (amount ?? 0) * FEET_PER_MILE };
    }
  }

  const shape = type ? AREA_SHAPES[type] : undefined;
  if (shape && amount !== undefined && (distanceType === "feet" || distanceType === "miles")) {
    const size = `${amount}-${distanceType === "feet" ? "foot" : "mile"}`;
    return { text: `Self (${shape(size)})` };
  }

  warnings.push(`Unknown range ${JSON.stringify(value)}; using Special.`);
  return { text: "Special" };
}

function normalizeComponents(value: unknown, warnings: string[]): {
  v: boolean;
  s: boolean;
  m: boolean;
  material?: string;
  costCp?: number;
  consumed: boolean;
  royalty: boolean;
} {
  const components = isRecord(value) ? value : {};
  const material = components.m;
  const base = {
    v: components.v === true, s: components.s === true, m: material !== undefined && material !== false,
    royalty: components.r !== undefined && components.r !== false,
  };

  if (typeof material === "string") return { ...base, material: render5eToolsText(material), consumed: false };
  if (isRecord(material)) {
    const text = asString(material.text);
    if (!text) warnings.push("Material component without text.");
    return {
      ...base,
      ...(text ? { material: render5eToolsText(text) } : {}),
      ...(asNumber(material.cost) !== undefined ? { costCp: asNumber(material.cost) } : {}),
      // "optional" consumption is described in the text; only a definite consume is flagged.
      consumed: material.consume === true,
    };
  }
  return { ...base, consumed: false };
}

function normalizeDuration(durations: Record<string, unknown>[], warnings: string[]): string {
  if (durations.length === 0) {
    warnings.push("No duration; using Instantaneous.");
    return "Instantaneous";
  }
  return durations.map(duration => {
    switch (asString(duration.type)) {
      case "instant":
        return "Instantaneous";
      case "timed": {
        const timed = isRecord(duration.duration) ? duration.duration : {};
        const amount = asNumber(timed.amount) ?? 1;
        const text = `${amount} ${pluralize(asString(timed.type) ?? "round", amount)}`;
        if (duration.concentration === true) return `Concentration, up to ${text}`;
        return timed.upTo === true ? `Up to ${text}` : text;
      }
      case "permanent": {
        const ends = asArray(duration.ends).map(asString);
        if (ends.includes("dispel") && ends.includes("trigger")) return "Until dispelled or triggered";
        if (ends.includes("dispel")) return "Until dispelled";
        if (ends.includes("trigger")) return "Until triggered";
        return "Permanent";
      }
      case "special":
        return "Special";
      default:
        warnings.push(`Unknown duration ${JSON.stringify(duration)}; using Special.`);
        return "Special";
    }
  }).join(" or ");
}

function pluralize(unit: string, amount: number): string {
  return amount === 1 ? unit : `${unit}s`;
}


// 5etools entries -> rich text blocks, as `renderEntryBlocks` writes them.
export function renderSpellEntries(value: unknown, warnings: string[], links?: TextLinks): string {
  return renderEntryBlocks(value, { text: { ...SPELL_TEXT_OPTIONS, links }, label: LABEL_TEXT_OPTIONS, warnings, complete: true, keepListLead: true });
}

// The heading ("Using a Higher-Level Spell Slot" / "Cantrip Upgrade") is dropped; the display supplies it by level.
function renderHigherLevels(value: unknown, warnings: string[], links?: TextLinks): string {
  return asArray(value)
    .map(entry => isRecord(entry) && entry.entries !== undefined ? renderSpellEntries(entry.entries, warnings, links) : renderSpellEntries([entry], warnings, links))
    .filter(Boolean)
    .join("\n\n");
}

function buildSpellTags(
  spell: FiveEToolsSpell,
  row: SpellWriteDB,
  classLookup: SpellClassLookup | undefined,
  warnings: string[]
): SpellTagDB[] {
  const list = (value: unknown) => asArray(value).map(asString).filter((item): item is string => Boolean(item));
  const tags: SpellTagDB[] = [
    ...(classLookup?.(row.name, row.source) ?? []).map(tag => ({ tag_type: "class" as const, tag })),
    ...list(spell.damageInflict).map(tag => ({ tag_type: "damage" as const, tag: tag.toLowerCase() })),
    ...list(spell.savingThrow).map(tag => ({ tag_type: "save" as const, tag: tag.toLowerCase() })),
    ...list(spell.conditionInflict).map(tag => ({ tag_type: "condition" as const, tag: tag.toLowerCase() })),
    ...list(spell.spellAttack).flatMap(tag => {
      const attack = SPELL_ATTACKS[tag.toUpperCase()];
      if (!attack) warnings.push(`Unknown spell attack "${tag}".`);
      return attack ? [{ tag_type: "attack" as const, tag: attack }] : [];
    }),
    ...list(spell.alias).map(tag => ({ tag_type: "alias" as const, tag })),
  ];

  const seen = new Set<string>();
  return tags
    .map(tag => ({ ...tag, tag: fitField(tag.tag.trim(), 64, `${tag.tag_type} tag`, warnings) }))
    .filter(tag => {
      const key = `${tag.tag_type}|${tag.tag.toLowerCase()}`;
      if (!tag.tag || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
