import { PC_EFFECT_MARK } from "shared/DTO/pcSheets/types.js";
import { pcPlainMark } from "./pcBranchMarks.js";
import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import type {
  PcAbility, PcArmorFormula, PcArmorId, PcBuild, PcCalculatedArmorFormula, PcClass, PcClassId, PcInventoryRow, PcItemModifier, PcOrigin, PcSize,
} from "shared/DTO/pcSheets/types.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import { pcItemPicks } from "./pcItemPicks.js";
import {
  isArmorBase, itemAbilityScore, itemArmorClass, overruleItemArmorClass, pcWornArmor, projectItemEffects, type PcArmorWearer,
} from "./pcItemEffects.js";
import { PC_XP_THRESHOLDS, pcOwesRoll, pcTotalLevel } from "./pcLevels.js";
import { PLAYER_CHARACTER_LIMITS, PLAYER_CHARACTER_SIZES } from "./playerCharacter.js";

function formula(
  id: string, label: string, base: number, abilities: PcAbility[],
  shield: PcArmorFormula["shield"] = "allowed", armor: PcArmorFormula["armor"] = "none",
): PcArmorFormula {
  return { id: `formula:${id}` as PcArmorId, label, base, abilities, armor, shield };
}

// An accepted mark contains only the ID, even when the viewer cannot read the catalog
// option. Import and calculation share its definition. Changed rules need a new ID. The MPMM Tortle
// kept its ID when `cannotWear` became `any`: the printed rule is the same, it was misread. A Tortle
// can't wear armor (MPMM p34), so worn armor never replaces the shell's 17, and a character may have it selected.
export const PC_ARMOR_FORMULAS = {
  barbarian: formula("barbarian", "Unarmored Defense (Barbarian)", 10, ["dex", "con"]),
  monk: formula("monk", "Unarmored Defense (Monk)", 10, ["dex", "wis"], "forbidden"),
  draconic2014: formula("draconic-2014", "Draconic Resilience (2014)", 13, ["dex"]),
  draconic2024: formula("draconic-2024", "Draconic Resilience (2024)", 10, ["dex", "cha"]),
  dance: formula("dance", "Dazzling Footwork", 10, ["dex", "cha"], "forbidden"),
  immortal: formula("immortal", "Immortal Durability", 10, ["dex", "con"], "forbidden"),
  genie: formula("genie", "Genie's Splendor", 10, ["dex", "cha"]),
  autognome: formula("autognome", "Armored Casing", 13, ["dex"]),
  thriKreen: formula("thri-kreen", "Chameleon Carapace", 13, ["dex"]),
  dragonHide: formula("dragon-hide", "Dragon Hide", 13, ["dex"]),
  goblin: formula("goblin", "Grit", 11, ["dex"]),
  tortle: formula("tortle", "Natural Armor (Tortle)", 17, [], "allowed", "any"),
  tortleTtp: formula("tortle-ttp", "Natural Armor (Tortle)", 17, [], "allowed", "any"),
};

const formulas = new Map<string, PcArmorFormula>(Object.values(PC_ARMOR_FORMULAS).map(entry => [entry.id, entry]));
export const pcArmorFormula = (id: string): PcArmorFormula | undefined => formulas.get(id);

type HitPointBonus = NonNullable<PcCatalogMetadata["hitPointBonus"]>;
type ArmorBonus = NonNullable<PcCatalogMetadata["armorBonus"]>;
type SizeByLevel = NonNullable<PcCatalogMetadata["sizeByLevel"]>;
export const PC_VITAL_BONUS_MAX = 100;

interface EffectOwner {
  origin: PcOrigin;
  classId?: PcClassId;
  classGranted: boolean;
  /** The feature's own level, a class level for a class's feature. */
  level?: number;
  /** The owner's answers to its option's choices. */
  choices?: PcOrigin["choices"];
}

/** Keep the class link alongside each mark, including features granted by a subclass. */
export function pcEffectOwners(build: PcBuild): EffectOwner[] {
  const owners: EffectOwner[] = [];
  for (const { id, origin, subclass } of build.classes) {
    owners.push({ origin, classId: id, classGranted: true, choices: origin.choices });
    if (subclass) owners.push({ origin: subclass, classId: id, classGranted: true, choices: subclass.choices });
  }
  if (build.species) owners.push({ origin: build.species, classGranted: false, choices: build.species.choices });
  if (build.background) owners.push({ origin: build.background, classGranted: false, choices: build.background.choices });
  for (const { source, category, classId, level, choices } of build.features) {
    owners.push({ origin: source, classId, classGranted: category === "class" || category === "subclass", level, choices });
  }
  return owners;
}

export interface PcVitalEffects {
  hp?: (HitPointBonus & { classId?: PcClassId })[];
  armor?: (PcArmorFormula & { classGranted: boolean })[];
  armorBonus?: ArmorBonus[];
  mediumArmorDexterity?: number;
  size?: SizeByLevel;
}

function hitPointBonus(value: string): HitPointBonus | undefined {
  const match = /^(level|class|flat):([1-9]\d*)$/.exec(value);
  if (!match || Number(match[2]) > PC_VITAL_BONUS_MAX) return undefined;
  return { by: match[1] as HitPointBonus["by"], amount: Number(match[2]) };
}

function armorBonus(value: string): ArmorBonus | undefined {
  const match = /^(always|body|heavy|notHeavy):([1-9]\d*)$/.exec(value);
  if (!match || Number(match[2]) > PC_VITAL_BONUS_MAX) return undefined;
  return { when: match[1] as ArmorBonus["when"], amount: Number(match[2]) };
}

function sizeByLevel(value: string): SizeByLevel | undefined {
  const sizes: SizeByLevel = [];
  for (const part of value.split(",")) {
    const match = /^([a-z]+)@([1-9]\d*)$/.exec(part);
    if (!match) return undefined;
    const size = PLAYER_CHARACTER_SIZES.find(candidate => candidate === match[1]);
    const level = Number(match[2]);
    if (!size || level > PC_XP_THRESHOLDS.length || (sizes.length ? level <= sizes[sizes.length - 1].level : level !== 1)) return undefined;
    sizes.push({ level, size });
  }
  return sizes;
}

/** A response-local group for copies of a hidden grant. Never a catalog ID or a stored mark. */
export const PC_VITAL_GROUP_MARK = "effect.vitalGroup=";

/** What makes two marks one grant: the same catalog option, also as a viewer it is hidden from reads it. */
export const pcEffectIdentity = (origin: PcOrigin): number | string | PcOrigin =>
  origin.catalogId ?? origin.applied?.find(mark => mark.startsWith(PC_VITAL_GROUP_MARK)) ?? origin;

const UNARMORED_DEFENSE: readonly string[] = [PC_ARMOR_FORMULAS.barbarian.id, PC_ARMOR_FORMULAS.monk.id, PC_ARMOR_FORMULAS.dance.id];

/**
 * The owners whose Unarmored Defense the 2014 rules never gave: a character who has the feature does not gain it again from
 * another class (SRD 5.1 p56). It is a rule of the later feature, so of that feature's own book. Without level records or
 * a class link nothing says which came first, and both stay.
 */
function ungainedDefenses(build: PcBuild, owners: readonly EffectOwner[]): Set<EffectOwner> {
  const held = owners.flatMap(owner => {
    const { origin, classId, level } = owner;
    if (!origin.applied?.some(mark => UNARMORED_DEFENSE.includes(mark.slice("effect.armor=".length)) && mark.startsWith("effect.armor="))) return [];
    const gained = level === undefined ? undefined : build.levels?.filter(record => record.classId === classId)[level - 1]?.level;
    return gained === undefined ? [] : [{ owner, gained }];
  });
  return new Set(held.filter(({ owner, gained }) => owner.origin.book === "PHB"
    && held.some(other => other.owner.classId !== owner.classId && other.gained < gained)).map(({ owner }) => owner));
}

export function pcVitalEffects(build: PcBuild, owners = pcEffectOwners(build)): PcVitalEffects {
  const effects: PcVitalEffects = {};
  const creditedHp = new Set<number | string | PcOrigin>();
  const creditedArmor = new Set<number | string | PcOrigin>();
  const ungained = ungainedDefenses(build, owners);
  for (const owner of owners) {
    const { origin, classId, classGranted } = owner;
    const identity = pcEffectIdentity(origin);
    for (const mark of (origin.applied ?? []).map(pcPlainMark)) {
      if (mark.startsWith("effect.hp=")) {
        const bonus = hitPointBonus(mark.slice("effect.hp=".length));
        if (!bonus || creditedHp.has(identity) || (bonus.by === "class" && !classId)) continue;
        (effects.hp ??= []).push({ ...bonus, classId });
        creditedHp.add(identity);
      } else if (mark.startsWith("effect.armorBonus=")) {
        const bonus = armorBonus(mark.slice("effect.armorBonus=".length));
        if (!bonus || creditedArmor.has(identity)) continue;
        (effects.armorBonus ??= []).push(bonus);
        creditedArmor.add(identity);
      } else if (mark.startsWith("effect.armor=")) {
        const entry = pcArmorFormula(mark.slice("effect.armor=".length));
        // One the character already uses stays its own choice.
        if (!entry || (ungained.has(owner) && UNARMORED_DEFENSE.includes(entry.id) && build.armor.selectedId !== entry.id)) continue;
        const held = effects.armor?.find(candidate => candidate.id === entry.id);
        if (held) held.classGranted ||= classGranted;
        else (effects.armor ??= []).push({ ...entry, classGranted });
      } else if (mark.startsWith("effect.mediumArmorDexterity=")) {
        const most = /^(?:[3-9]|10)$/.exec(mark.slice("effect.mediumArmorDexterity=".length));
        if (most) effects.mediumArmorDexterity = Math.max(effects.mediumArmorDexterity ?? 0, Number(most[0]));
      } else if (origin === build.species && mark.startsWith("effect.size=")) {
        const sizes = sizeByLevel(mark.slice("effect.size=".length));
        if (sizes) effects.size = sizes;
      }
    }
  }
  return effects;
}

export function pcHitPointBonus(
  build: PcBuild, classLevels: readonly Pick<PcClass, "id" | "level">[] = build.classes, effects = pcVitalEffects(build),
): number {
  const level = classLevels.reduce((total, entry) => total + entry.level, 0);
  let total = 0;
  for (const bonus of effects.hp ?? []) {
    const multiplier = bonus.by === "flat" ? 1 : bonus.by === "level" ? level
      : classLevels.find(entry => entry.id === bonus.classId)?.level ?? 0;
    total += bonus.amount * multiplier;
  }
  return total;
}


/**
 * How far the hit points of the levels of `after` move when the Constitution score `from` becomes `to`. A level with a
 * recorded die gives at least 1. One `before` already held without a die, a roll counted in a typed total included, moves by
 * the whole difference of the modifiers. One that arrives without a die, gives it up to be asked again, or owes its roll
 * before or after moves nothing.
 */
export function pcConstitutionChange(before: PcBuild, after: PcBuild, from: number, to: number): number {
  const [held, next] = [scoreModifier(from), scoreModifier(to)];
  if (held === next) return 0;
  const dice = (build: PcBuild) => new Map(build.levels?.flatMap(({ level, hp }) => hp ? [[level, hp.value] as const] : []));
  const [was, now] = [dice(before), dice(after)];
  const heldLevels = pcTotalLevel(before);
  const owed = new Set([...before.levels ?? [], ...after.levels ?? []].filter(pcOwesRoll).map(({ level }) => level));
  let moved = 0;
  for (let level = 1; level <= pcTotalLevel(after); level++) {
    const die = now.get(level);
    if (die !== undefined) moved += Math.max(1, die + next) - Math.max(1, die + held);
    else if (level <= heldLevels && !was.has(level) && !owed.has(level)) moved += next - held;
  }
  return moved;
}

/** What items add to maximum HP by changing Constitution from the character's `own` score to `withItems`. Negative when they lower it. */
export const pcItemHitPoints = (build: PcBuild, own: number, withItems: number): number => pcConstitutionChange(build, build, own, withItems);

/** The Constitution score `own` becomes with what `rows` do. */
export const pcConstitutionWithItems = (build: PcBuild, own: number, rows: readonly PcInventoryRow[]): number =>
  itemAbilityScore(projectItemEffects(rows, pcItemPicks(build, rows), build).modifiers, "con", own);

/** Everything the HP credit counts: the accepted owners' bonus and what items add through Constitution. `con` is the own score. */
export const pcMaximumBonus = (build: PcBuild, con: number, rows: readonly PcInventoryRow[]): number =>
  pcHitPointBonus(build) + pcItemHitPoints(build, con, pcConstitutionWithItems(build, con, rows));

/**
 * `credit` once the own Constitution goes from `held` to `con` without moving HP. The items' part changes with the own
 * score (from 14 to 16, an item that sets 19 gives 5 less at level 5), and the maximum already holds the rest.
 */
export const pcRebasedCredit = (build: PcBuild, held: number, con: number, rows: readonly PcInventoryRow[], credit = 0): number =>
  credit + pcMaximumBonus(build, con, rows) - pcMaximumBonus(build, held, rows);

/**
 * `build` once the own Constitution goes from `held` to `con` without moving the maximum, or leaving it owed. A level that a
 * typed total counts gained nothing by it, so its `covered.modifier` takes the step too, and Undo of the total takes nothing
 * off for it. The step is that of the modifier with the items: where they gave the difference, the credit follows instead
 * (`pcRebasedCredit`) and the level does hold it.
 */
export function pcWithRebasedCovered(build: PcBuild, held: number, con: number, rows: readonly PcInventoryRow[]): PcBuild {
  const step = scoreModifier(pcConstitutionWithItems(build, con, rows)) - scoreModifier(pcConstitutionWithItems(build, held, rows));
  if (step === 0 || !build.levels?.some(({ covered }) => covered)) return build;
  return { ...build, levels: build.levels.map(record => record.covered
    ? { ...record, covered: { ...record.covered, modifier: record.covered.modifier + step } } : record) };
}

/**
 * The maximum HP and credit a save of `build` leaves, for the server and every preview of it. `base`: the maximum before the
 * bonus, with Constitution already followed (`pcConstitutionHitPoints`). `held` and `con`: the own score before and after.
 * What is owed is measured at the held score, since `base` moved for the change with the items worn. A `typed` whole
 * maximum stays as it is. While an encounter holds the vitals (`bound`) `base` stays and the amount stays owed. So does
 * `gained`, what the change of Constitution would have moved the maximum by (`pcConstitutionGain`): `base` does not hold it then.
 */
export function pcSettledMaximum(
  build: PcBuild, rows: readonly PcInventoryRow[],
  { base, credit = 0, held, con, typed = false, bound = false, gained = 0 }: {
    base: number; credit?: number; held: number; con: number; typed?: boolean; bound?: boolean; gained?: number;
  },
): { maximum: number; credit: number; owed: number } {
  const owed = pcOwedHitPoints(pcMaximumBonus(build, held, rows), credit);
  if (bound) return { maximum: base, credit: pcRebasedCredit(build, held, con, rows, credit) - gained, owed: owed + gained };
  return { maximum: typed ? base : pcAdjustedMaximum(base, owed), credit: pcMaximumBonus(build, con, rows), owed };
}

export const pcOwedHitPoints = (bonus: number, credit = 0): number => bonus - credit;

/** Clamp the resulting maximum, keeping the full credit independent of that limit. */
export function pcAdjustedMaximum(maximum: number, owed: number): number {
  const [min, max] = PLAYER_CHARACTER_LIMITS.hp;
  return Math.min(max, Math.max(min, maximum + owed));
}

/** Undefined leaves the stat block alone, even if an earlier species had an override. */
export function pcDerivedSize(build: PcBuild, level: number, effects = pcVitalEffects(build)): PcSize | undefined {
  const sizes = effects.size;
  if (!sizes) return undefined;
  const current = sizes.filter(entry => entry.level <= level).at(-1);
  return build.sizeOverride ?? current?.size;
}

/** Add to derived AC once, regardless of the number of equipped pieces. */
export function pcArmorBonus(build: PcBuild, worn: readonly PcInventoryRow[], effects = pcVitalEffects(build)): number {
  const { armor } = pcWornArmor(worn);
  let total = 0;
  for (const { when, amount } of effects.armorBonus ?? []) {
    if (when === "always" || (when === "body" ? armor.size > 0 : armor.has("heavy") === (when === "heavy"))) total += amount;
  }
  return total;
}

// The books whose classes and shields settle an edition. Any other book says nothing.
const BOOKS_2014: readonly string[] = ["PHB", "TCE", "UATheMysticClass"];
const BOOKS_2024: readonly string[] = ["XPHB", "XDMG", "EFA", "WoW"];

/** Whether the 2024 rules hold: the starting class's edition decides, as it does for origins; without a known one, the own
 * book of the shield or spell it is about. */
export function follows2024(build: PcBuild, own?: string): boolean {
  const book = (build.classes.find(entry => entry.id === build.startingClassId) ?? build.classes[0])?.origin.book;
  if (book !== undefined && BOOKS_2014.includes(book)) return false;
  return [book, own].some(source => source !== undefined && BOOKS_2024.includes(source));
}

/** On a class whose record gives no shield (`pcWithOptionMarks`); written here to keep this module below `pcSheet.ts`. */
export const PC_NO_SHIELD_MARK = `${PC_EFFECT_MARK}shieldTraining=none`;

/**
 * What the character's training and features change about worn armor. The 2024 rules give a shield's Armor Class only with
 * training (SRD 5.2.1 p92), the 2014 rules always. No armor training at all is a sheet that never recorded any, so it
 * counts as trained unless every class is known to give no shield.
 */
export function pcArmorWearer(build: PcBuild, rows: readonly PcInventoryRow[], effects = pcVitalEffects(build)): PcArmorWearer {
  const { armor } = build.training;
  const trained = armor.length === 0
    ? build.classes.length === 0 || !build.classes.every(entry => entry.origin.applied?.includes(PC_NO_SHIELD_MARK))
    : armor.some(entry => /shield|\ball\b/i.test(entry));
  return {
    ...(!trained && follows2024(build) && { untrainedOwnShield: true as const }),
    untrainedShields: new Set(trained ? [] : rows
      .filter(row => row.rules?.category === "shield" && follows2024(build, row.item?.source)).map(row => row.rowId)),
    mediumDexterity: effects.mediumArmorDexterity,
  };
}

/** Worn armor supplies the base when available, even for a character with high Dexterity. */
export function pcFallbackArmorClass(items: readonly PcItemModifier[], rows: readonly PcInventoryRow[], dexterity: number, wearer?: PcArmorWearer): number {
  const armored = items.some(({ effect }) => isArmorBase(effect));
  return itemArmorClass(items, rows, { base: armored ? -Infinity : 10 + dexterity, shield: 0 }, dexterity, wearer);
}

/** Preview each alternative independently. An unavailable formula shows the fallback total.
 * Only the active formula can mark items overruled on the sheet.
 */
export function pcArmorFormulas(
  build: PcBuild, worn: readonly PcInventoryRow[], modifiers: Record<PcAbility, number>,
  effects = pcVitalEffects(build), selectedItems?: readonly PcItemModifier[],
): PcCalculatedArmorFormula[] {
  const granted = effects.armor;
  if (!granted) return [];
  const { armor, shield } = pcWornArmor(worn);
  const wearer = pcArmorWearer(build, worn, effects);
  return granted.map(entry => {
    let reason: string | undefined;
    if (armor.size && entry.armor !== "any") {
      reason = "Armor is equipped.";
    } else if (entry.shield === "forbidden" && shield) {
      reason = "A shield is equipped.";
    }
    let items = entry.id === build.armor.selectedId && selectedItems ? selectedItems : projectItemEffects(worn, pcItemPicks(build, worn), build).modifiers;
    if (reason) {
      const total = pcFallbackArmorClass(items, worn, modifiers.dex, wearer) + pcArmorBonus(build, worn, effects);
      return { ...entry, total, eligible: false, reason };
    }
    const bonus = entry.abilities.reduce((sum, ability) => sum + modifiers[ability], 0);
    const base = entry.base + Math.min(bonus, entry.maximumAbilityBonus ?? Infinity);
    // A Tortle's shell ignores body armor, including magic bonuses on that armor. It is still worn, so what counts
    // only without armor does not.
    let rows = worn;
    if (entry.armor === "any" && armor.size) {
      const ignored = new Set(worn.filter(row => pcWornArmor([row]).armor.size).map(row => row.rowId));
      const counts = ({ rowId, effect }: PcItemModifier) => !ignored.has(rowId) && !(effect.kind === "armorClass" && effect.when);
      overruleItemArmorClass(items.filter(item => !counts(item)));
      items = items.filter(counts);
      rows = worn.filter(row => !ignored.has(row.rowId));
    }
    const total = itemArmorClass(items, rows, { base, shield: 0 }, modifiers.dex, wearer) + pcArmorBonus(build, rows, effects);
    return { ...entry, total, eligible: true };
  });
}
