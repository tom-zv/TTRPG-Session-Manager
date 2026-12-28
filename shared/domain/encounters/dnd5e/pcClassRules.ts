import type { PcCatalogSpellcasting, PcCatalogSpellcastingRules, PcPactSlots } from "shared/DTO/pcCatalog/types.js";
import type { PcAbility, PcBuild, PcClass, PcPoolDefinition, PcPoolSharer, PcRulesClass } from "shared/DTO/pcSheets/types.js";

export const PC_HIT_DICE: readonly PcClass["hitDie"][] = [4, 6, 8, 10, 12, 20];

// The 2024 multiclass table, indexed by effective caster level.
const SPELL_SLOTS: readonly (readonly number[])[] = [
  [], [2], [3], [4, 2], [4, 3], [4, 3, 2], [4, 3, 3], [4, 3, 3, 1],
  [4, 3, 3, 2], [4, 3, 3, 3, 1], [4, 3, 3, 3, 2], [4, 3, 3, 3, 2, 1],
  [4, 3, 3, 3, 2, 1], [4, 3, 3, 3, 2, 1, 1], [4, 3, 3, 3, 2, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1, 1], [4, 3, 3, 3, 3, 1, 1, 1, 1],
  [4, 3, 3, 3, 3, 2, 1, 1, 1], [4, 3, 3, 3, 3, 2, 2, 1, 1],
];

const BARD_PREPARATION = [4, 5, 6, 7, 9, 10, 11, 12, 14, 15, 16, 16, 17, 17, 18, 18, 19, 20, 21, 22];
const HALF_CASTER_PREPARATION = [2, 3, 4, 5, 6, 6, 7, 7, 9, 9, 10, 10, 11, 11, 12, 12, 14, 14, 15, 15];
const THIRD_CASTER_PREPARATION = [0, 0, 3, 4, 4, 4, 5, 6, 6, 7, 8, 8, 9, 10, 10, 11, 11, 11, 12, 13];
const CLASS_PREPARATION: Partial<Record<PcRulesClass, readonly number[]>> = {
  bard: BARD_PREPARATION,
  cleric: BARD_PREPARATION,
  druid: BARD_PREPARATION,
  paladin: HALF_CASTER_PREPARATION,
  ranger: HALF_CASTER_PREPARATION,
  sorcerer: [2, 4, ...BARD_PREPARATION.slice(2)],
  warlock: [2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15],
  wizard: [...BARD_PREPARATION.slice(0, 13), 18, 19, 21, 22, 23, 24, 25],
};
const CLASS_CASTING_ABILITY: Partial<Record<PcRulesClass, PcAbility>> = {
  bard: "cha", cleric: "wis", druid: "wis", paladin: "cha", ranger: "wis", sorcerer: "cha", warlock: "cha", wizard: "int",
};

type AbilityModifiers = Record<PcAbility, number>;

/** What one class contributes to spellcasting at its current level. */
export interface PcClassCasting {
  ability?: PcAbility;
  /** Levels this class adds to the shared slot table. */
  contribution: number;
  /** Used instead when this is the character's only source of shared slots. */
  ownCasterLevel: number;
  ownSlots: readonly number[];
  pact?: PcPactSlots;
  /** The highest spell level of the class's own progression: 0 covers cantrips only, -1 nothing. */
  maxSpellLevel: number;
  cantripLimit?: number;
  /** Book additions this level and through this level, excluding independently copied spells. */
  book?: { additions: number; total: number; allowLowerLevels: boolean };
  /** Reached awards retain the class level and exact spell level of every pick. */
  fixed?: { unlocks: NonNullable<PcCatalogSpellcastingRules["fixedUnlocks"]>; additions: number; total: number };
  /** Learned leveled spells are ready to cast and count against the limit. */
  knowsSpells?: boolean;
  preparedLimit: (modifiers: AbilityModifiers) => number | undefined;
}

// Fractional factors such as 1/3 or 0.7 must not lose or gain a whole step to floating point.
const roundDown = (value: number) => Math.floor(value + 1e-6);
const roundUp = (value: number) => Math.ceil(value - 1e-6);

/** A table's entry for a level. A table shorter than the level keeps its last entry. */
function atLevel<T>(table: readonly T[] | undefined, level: number): T | undefined {
  return table && level >= 1 ? table[Math.min(level, table.length) - 1] : undefined;
}

/** A build being edited can briefly hold levels outside the table. */
function sharedSlots(casterLevel: number): readonly number[] {
  return SPELL_SLOTS[casterLevel] ?? [];
}

function highestSlot(slots: readonly number[]): number {
  return slots.reduce((highest, count, index) => count > 0 ? index + 1 : highest, 0);
}

function warlockPact(level: number): PcPactSlots {
  return {
    slots: level >= 17 ? 4 : level >= 11 ? 3 : level >= 2 ? 2 : 1,
    slotLevel: Math.min(5, Math.ceil(level / 2)),
  };
}

/** The official class whose built-in behaviour applies. A class with its own rules never uses its name. */
export function pcRulesClass(entry: PcClass): PcRulesClass {
  if (entry.rules) return "custom";
  const name = entry.origin.name.trim().toLowerCase();
  return entry.rulesClass ?? (Object.hasOwn(CLASS_CASTING_ABILITY, name) || name === "fighter" || name === "rogue"
    ? name as PcRulesClass : "custom");
}

function legacyProgression(entry: PcClass): NonNullable<PcClass["spellcasting"]> {
  if (entry.spellcasting !== undefined) return entry.spellcasting;
  const kind = pcRulesClass(entry);
  if (kind === "paladin" || kind === "ranger") return "half";
  if (kind === "warlock") return "pact";
  const subclass = entry.subclass?.name.trim().toLowerCase();
  if ((kind === "fighter" && subclass === "eldritch knight") || (kind === "rogue" && subclass === "arcane trickster")) return "third";
  return Object.hasOwn(CLASS_CASTING_ABILITY, kind) ? "full" : "none";
}

export function hasArcaneRecovery(entry: PcClass): boolean {
  if (entry.rules) return entry.rules.arcaneRecovery === true;
  return pcRulesClass(entry) === "wizard" && legacyProgression(entry) === "full";
}

/** Builds without a rules block: the 2024 rules by class name, with the stored overrides on top. */
function legacyCasting(entry: PcClass): PcClassCasting {
  const { level } = entry;
  const kind = pcRulesClass(entry);
  const progression = legacyProgression(entry);
  const contribution = progression === "full" ? level
    : progression === "half" ? Math.ceil(level / 2)
    : progression === "third" ? Math.floor(level / 3) : 0;
  // EK and AT first get Spellcasting at level 3. Their single-class progression is
  // ahead of their rounded-down contribution when combined with another Spellcasting class.
  const ownCasterLevel = progression === "third" && level >= 3 ? Math.ceil(level / 3) : contribution;
  const ownSlots = sharedSlots(ownCasterLevel);
  const pact = progression === "pact" ? warlockPact(level) : undefined;
  const defaults = progression === "third" ? THIRD_CASTER_PREPARATION : CLASS_PREPARATION[kind];
  return {
    ability: CLASS_CASTING_ABILITY[kind] ?? (progression === "third" ? "int" : undefined),
    contribution, ownCasterLevel, ownSlots, pact,
    maxSpellLevel: (pact?.slotLevel ?? highestSlot(ownSlots)) || -1,
    preparedLimit: () => progression === "none" ? 0 : (entry.preparedByLevel ?? defaults)?.[level - 1],
  };
}

/**
 * Only the multiclass sum rounds down. A lone half or third caster starts at class level 2 or 3 (level
 * 1 with `roundUp`) and then rounds up, as the official class tables do.
 */
function casterLevels(rules: PcCatalogSpellcastingRules, level: number): Pick<PcClassCasting, "contribution" | "ownCasterLevel"> {
  const weight = { full: 1, half: 1 / 2, third: 1 / 3, custom: rules.multiclassWeight ?? 0, pact: 0, none: 0 }[rules.progression];
  const contribution = (rules.roundUp ? roundUp : roundDown)(level * weight);
  const partial = rules.progression === "half" || rules.progression === "third";
  return { contribution, ownCasterLevel: partial && contribution > 0 ? roundUp(level * weight) : contribution };
}

/** Compare at the award's class level, independently of pooled multiclass slots.
 * Pact Magic and a feature that only adds cantrips do not grant Spellcasting. */
export function pcSpellcastingLevel(rules?: PcCatalogSpellcastingRules | null): number | null {
  if (!rules || rules.progression === "none" || rules.progression === "pact") return null;
  if (rules.progression === "custom") {
    const first = rules.slotsByLevel?.findIndex(row => row.some(count => count > 0)) ?? -1;
    return first < 0 ? null : first + 1;
  }
  return rules.progression === "third" ? 3 : rules.progression === "half" && !rules.roundUp ? 2 : 1;
}

function rulesCasting(rules: PcCatalogSpellcastingRules, entry: PcClass): PcClassCasting {
  const { level } = entry;
  const { contribution, ownCasterLevel } = casterLevels(rules, level);
  const ownSlots = rules.progression === "custom" ? atLevel(rules.slotsByLevel, level) ?? [] : sharedSlots(ownCasterLevel);
  const pact = rules.progression === "pact" ? atLevel(rules.pactByLevel, level) ?? warlockPact(level) : undefined;
  const cantripLimit = atLevel(rules.cantripsByLevel, level);
  const additions = atLevel(rules.bookByLevel, level);
  const unlocks = rules.fixedUnlocks?.filter(row => row.level <= level);
  const slotLevel = pact ? (pact.slots > 0 ? pact.slotLevel : 0) : highestSlot(ownSlots);
  return {
    ability: rules.ability ?? branchedAbility(rules, entry), contribution, ownCasterLevel, ownSlots, pact, cantripLimit,
    book: additions === undefined ? undefined : {
      additions, allowLowerLevels: rules.allowLowerBookLevels === true,
      total: Array.from({ length: level }, (_, index) => atLevel(rules.bookByLevel, index + 1) ?? 0)
        .reduce((sum, count) => sum + count, 0),
    },
    fixed: unlocks && {
      unlocks,
      additions: unlocks.reduce((sum, row) => sum + (row.level === level ? row.count : 0), 0),
      total: unlocks.reduce((sum, row) => sum + row.count, 0),
    },
    knowsSpells: rules.preparation === "known",
    maxSpellLevel: slotLevel || (cantripLimit ? 0 : -1),
    preparedLimit: modifiers => {
      if (rules.progression === "none" || rules.preparation === "none") return 0;
      const { countByLevel, countFormula } = rules;
      if (countByLevel) return atLevel(countByLevel, level);
      if (countFormula) return Math.max(1, modifiers[countFormula.ability] + roundDown(level * countFormula.levelFactor));
      return entry.preparedByLevel?.[level - 1];
    },
  };
}

/** The ability of the alternative the class's or subclass's answers select. */
function branchedAbility(rules: PcCatalogSpellcasting, { origin, subclass }: PcClass): PcAbility | undefined {
  const answers = [...origin.choices ?? [], ...subclass?.choices ?? []];
  return rules.abilityBranches?.find(({ branch }) =>
    answers.find(({ key }) => key === `branch.${branch.groupId}`)?.selections[0]?.key === branch.alternativeId)?.ability;
}

/**
 * Resolves a class's spellcasting: its rules block (the subclass's when the class itself does not
 * cast), then the older fields on the class, then the official tables by class name.
 */
export function classCasting(entry: PcClass): PcClassCasting {
  const { spellcasting, subclassSpellcasting } = entry.rules ?? {};
  const rules = spellcasting && spellcasting.progression !== "none" ? spellcasting : subclassSpellcasting ?? spellcasting;
  return rules ? rulesCasting(rules, entry) : legacyCasting(entry);
}

/** The shared Spellcasting slots, by spell level. Pact Magic stays separate. */
export function spellcastingSlots(classes: readonly PcClass[]): { effectiveCasterLevel: number; slots: readonly number[]; only?: PcClass } {
  const casters = classes.map(entry => ({ entry, casting: classCasting(entry) }))
    .filter(({ casting }) => casting.contribution > 0 || highestSlot(casting.ownSlots) > 0);
  if (casters.length === 1) {
    const [{ entry, casting }] = casters;
    return { effectiveCasterLevel: casting.ownCasterLevel, slots: casting.ownSlots, only: entry };
  }
  const effectiveCasterLevel = casters.reduce((sum, { casting }) => sum + casting.contribution, 0);
  return { effectiveCasterLevel, slots: sharedSlots(effectiveCasterLevel) };
}

export interface PcCapacityContext {
  classes: PcBuild["classes"];
  characterLevel: number;
  proficiency: number;
  modifiers: AbilityModifiers;
}

/** The classes whose level tables size a pool: its own, then the ones that share it. */
export function poolClasses(scaling: PcPoolDefinition["scaling"]): PcPoolSharer[] {
  if (scaling?.kind !== "table" || scaling.by !== "classLevel" || scaling.classId === undefined) return [];
  return [{ classId: scaling.classId, table: scaling.table }, ...scaling.sharers ?? []];
}

/** The largest maximum any of the pool's classes gives at its level. */
export const poolClassUses = (from: readonly PcPoolSharer[], classes: PcBuild["classes"]): number =>
  Math.max(0, ...from.map(({ classId, table }) => atLevel(table, classes.find(entry => entry.id === classId)?.level ?? 0) ?? 0));

/** Whether the pool's level has reached the one from which its uses have no limit (`unlimitedFrom`). */
export function poolUnlimited({ scaling }: Pick<PcPoolDefinition, "scaling">, context: Pick<PcCapacityContext, "classes" | "characterLevel">): boolean {
  if (scaling?.kind !== "table" || scaling.unlimitedFrom === undefined) return false;
  const level = scaling.by === "characterLevel" ? context.characterLevel : context.classes.find(entry => entry.id === scaling.classId)?.level ?? 0;
  return level >= scaling.unlimitedFrom;
}

/** A pool's maximum uses: its scaling rule when it has one, otherwise the stored number. */
export function poolCapacity({ capacity, scaling }: Pick<PcPoolDefinition, "capacity" | "scaling">, context: PcCapacityContext): number {
  if (!scaling) return capacity;
  if (scaling.kind === "fixed") return scaling.amount;
  if (scaling.kind === "table" && scaling.by === "classLevel") return poolClassUses(poolClasses(scaling), context.classes);
  const amount = {
    classLevel: context.classes.find(entry => entry.id === scaling.classId)?.level ?? 0,
    characterLevel: context.characterLevel,
    proficiency: context.proficiency,
  }[scaling.by];
  if (scaling.kind === "table") return atLevel(scaling.table, amount) ?? 0;
  const total = roundDown(amount * scaling.factor) + (scaling.plus ?? 0) + (scaling.ability ? context.modifiers[scaling.ability] * (scaling.abilityTimes ?? 1) : 0);
  return Math.max(scaling.minimum ?? 0, total, 0);
}
