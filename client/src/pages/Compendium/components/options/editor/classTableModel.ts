import type { PcCatalogKind, PcCatalogReferenceInput, PcCatalogResource, PcCatalogSpellcasting, PcPactSlots } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcClass, PcClassId } from "shared/DTO/pcSheets/types.js";
import { classCasting, poolCapacity } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { referenceKeys } from "./model/optionFields.js";
import { TABLE_LEVELS } from "./model/progressionTable.js";

// The Class table of a class or subclass: its features by level (the `progression` links) beside
// the values its rules give at each level. Pure, so the table follows the draft as it changes.

type Reference = PcCatalogReferenceInput;

/** What the table reads from the option being edited. */
export type ClassTableSource = {
  kind: PcCatalogKind;
  references: readonly Reference[];
  subclassEntryLevel?: number;
  spellcasting?: PcCatalogSpellcasting;
  resources?: readonly PcCatalogResource[];
};

/** A feature gained at a level: one `progression` link, by its key (`referenceKeys`). */
export type ClassTableFeature = { key: string; optionId: number; grantsSubclass: boolean };

export type ClassTableRow = {
  level: number;
  proficiency: number;
  /** In stored order. */
  features: ClassTableFeature[];
  /** The subclass is chosen at this level. */
  subclass: boolean;
  cantrips?: number;
  /** Prepared or known spells. */
  spells?: number;
  /** Spell slots by spell level (index 0 is level 1). */
  slots: readonly number[];
  pact?: PcPactSlots;
  /** One value per resource column. */
  resources: number[];
};

export type ClassTableColumns = {
  cantrips: boolean;
  spells?: "Prepared" | "Known";
  /** The highest spell level any row has a slot of. */
  slotLevels: number;
  pact: boolean;
  resources: ReadonlyArray<{ key: string; label: string }>;
};

export type ClassTable = {
  columns: ClassTableColumns;
  rows: ClassTableRow[];
  /** Progression links stored without a level (none are written by the editor). */
  unleveled: ClassTableFeature[];
};

/** A formula that adds an ability modifier assumes this one, as the resource preview does. */
export const PREVIEW_MODIFIER = 3;

const PREVIEW_CLASS = "class-table" as PcClassId;
const MODIFIERS: Record<PcAbility, number> = {
  str: PREVIEW_MODIFIER, dex: PREVIEW_MODIFIER, con: PREVIEW_MODIFIER, int: PREVIEW_MODIFIER, wis: PREVIEW_MODIFIER, cha: PREVIEW_MODIFIER,
};

export const proficiencyAt = (level: number): number => 2 + Math.floor((Math.max(level, 1) - 1) / 4);

const isProgression = (reference: Reference) => reference.relation === "progression";

/**
 * The level the subclass is chosen at: the first feature marked as granting it, else the class's
 * `subclassEntryLevel`. Reads a draft's links or a stored class's (whose links carry `option`).
 */
export function subclassLevel(references: ReadonlyArray<{ relation: string; level?: number; grantsSubclass?: boolean }>, subclassEntryLevel?: number): number | undefined {
  const marked = references.filter(reference => reference.relation === "progression" && reference.grantsSubclass && reference.level !== undefined)
    .map(reference => reference.level as number);
  return marked.length > 0 ? Math.min(...marked) : subclassEntryLevel;
}

/** The casting rules this option feeds into, or none when it gives no spellcasting. */
const castingRules = (spellcasting: PcCatalogSpellcasting | undefined): PcCatalogSpellcasting | undefined =>
  spellcasting && (spellcasting.progression !== "none" || spellcasting.preparation !== "none" || spellcasting.cantripsByLevel) ? spellcasting : undefined;

/**
 * The table's rows, 1 to 20. A subclass's table shows only its own features; `entryLevel` marks the
 * parent class's subclass level there. Its spellcasting is read as a subclass's.
 */
export function classTable(source: ClassTableSource, entryLevel?: number): ClassTable {
  const { kind, references } = source;
  const keys = referenceKeys([...references]);
  const features = references.flatMap((reference, index) => isProgression(reference)
    ? [{ feature: { key: keys[index], optionId: reference.optionId, grantsSubclass: reference.grantsSubclass === true }, level: reference.level }]
    : []);
  const subclassAt = kind === "subclass" ? entryLevel : subclassLevel(references, source.subclassEntryLevel);
  const rules = castingRules(source.spellcasting);
  const resources = source.resources ?? [];
  const rows = Array.from({ length: TABLE_LEVELS }, (_, index): ClassTableRow => {
    const level = index + 1;
    const proficiency = proficiencyAt(level);
    const entry: PcClass = {
      id: PREVIEW_CLASS, origin: { name: "" }, level, hitDie: 8,
      rules: rules ? (kind === "subclass" ? { subclassSpellcasting: rules } : { spellcasting: rules }) : {},
    };
    const casting = rules ? classCasting(entry) : undefined;
    const context = { classes: [entry], characterLevel: level, proficiency, modifiers: MODIFIERS };
    return {
      level,
      proficiency,
      features: features.filter(feature => feature.level === level).map(({ feature }) => feature),
      subclass: subclassAt === level,
      cantrips: casting?.cantripLimit,
      spells: rules && rules.preparation !== "none" ? casting?.preparedLimit(MODIFIERS) : undefined,
      slots: casting && !casting.pact ? casting.ownSlots : [],
      pact: casting?.pact,
      resources: resources.map(resource => poolCapacity({ capacity: 0, scaling: { ...resource.capacity, classId: PREVIEW_CLASS } }, context)),
    };
  });
  const slotLevels = Math.max(0, ...rows.map(row => row.slots.reduce((highest, count, at) => count > 0 ? at + 1 : highest, 0)));
  return {
    columns: {
      cantrips: rows.some(row => row.cantrips !== undefined),
      spells: rows.some(row => row.spells !== undefined) ? (rules?.preparation === "known" ? "Known" : "Prepared") : undefined,
      slotLevels,
      pact: rows.some(row => row.pact !== undefined),
      resources: resources.map(({ key, label }) => ({ key, label })),
    },
    rows,
    unleveled: features.filter(feature => feature.level === undefined).map(({ feature }) => feature),
  };
}

/**
 * The first level with spell slots when the GM's typed prepared or known table gives an earlier level
 * spells and that level has no slots at all (a half or third caster's first levels without "Slots from
 * level 1"); none otherwise. A count from a formula is the rules' own and is left alone. `byToggle`
 * says whether the round-up toggle would give those levels slots: only a half or third progression
 * reads its own slots from it.
 */
export function slotlessPreparedLevel(table: ClassTable, spellcasting: PcCatalogSpellcasting | undefined): { level: number; byToggle: boolean } | undefined {
  if (!spellcasting?.countByLevel) return undefined;
  const hasSlots = (row: ClassTableRow) => row.slots.some(count => count > 0) || (row.pact?.slots ?? 0) > 0;
  const firstSlots = table.rows.find(hasSlots);
  if (!firstSlots) return undefined;
  const stranded = table.rows.some(row => row.level < firstSlots.level && (row.spells ?? 0) > 0 && !hasSlots(row));
  return stranded ? { level: firstSlots.level, byToggle: spellcasting.progression === "half" || spellcasting.progression === "third" } : undefined;
}

/**
 * Puts one progression link (`moved`, or none) among the others at `at` in progression order, in
 * the array places progression links held. Links of other relations keep their places.
 */
function placeProgression(references: readonly Reference[], without: number, moved: Reference, place: (order: readonly Reference[]) => number): Reference[] {
  const slots = references.flatMap((reference, index) => isProgression(reference) ? [index] : []);
  const others = slots.filter(index => index !== without).map(index => references[index]);
  const at = place(others);
  const order = [...others.slice(0, at), moved, ...others.slice(at)];
  const next = [...references];
  // A new link takes a new place at the end; the progression links then fill their places in order.
  const places = without === -1 ? [...slots, next.push(moved) - 1] : slots;
  places.forEach((index, position) => { next[index] = order[position]; });
  return next;
}

/** After the last link at or below the level, so the new one comes last in its level. */
const afterLevel = (level: number) => (order: readonly Reference[]): number => {
  const last = order.findLastIndex(reference => (reference.level ?? 0) <= level);
  return last + 1;
};

/** A new feature at a level, last in it. */
export function addFeature(references: readonly Reference[], optionId: number, level: number): Reference[] {
  return placeProgression(references, -1, { relation: "progression", optionId, level }, afterLevel(level));
}

/**
 * Moves a feature to `level`, before the feature `beforeKey` there, or last in the level. Only that
 * link's level and its place among the progression links change.
 */
export function moveFeature(references: readonly Reference[], key: string, level: number, beforeKey?: string): Reference[] {
  const keys = referenceKeys([...references]);
  const from = keys.indexOf(key);
  if (from === -1 || !isProgression(references[from]) || key === beforeKey) return [...references];
  const before = beforeKey === undefined ? undefined : references[keys.indexOf(beforeKey)];
  const moved = { ...references[from], level };
  return placeProgression(references, from, moved, order => {
    const at = before && before.level === level ? order.indexOf(before) : -1;
    return at === -1 ? afterLevel(level)(order) : at;
  });
}

/** One step up or down within its level; unchanged at either end. */
export function stepFeature(references: readonly Reference[], key: string, by: -1 | 1): Reference[] {
  const keys = referenceKeys([...references]);
  const at = keys.indexOf(key);
  const level = references[at]?.level;
  const same = references.flatMap((reference, index) => isProgression(reference) && reference.level === level ? [keys[index]] : []);
  const position = same.indexOf(key);
  const target = position + by;
  if (level === undefined || position === -1 || target < 0 || target >= same.length) return [...references];
  // Down: before the one after the next, or last.
  return moveFeature(references, key, level, by === -1 ? same[target] : same[target + 1]);
}

export function removeFeature(references: readonly Reference[], key: string): Reference[] {
  const at = referenceKeys([...references]).indexOf(key);
  return references.filter((_, index) => index !== at);
}
