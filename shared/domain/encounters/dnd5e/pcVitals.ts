import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import type {
  PcAbility, PcArmorFormula, PcArmorId, PcBuild, PcCalculatedArmorFormula, PcClass, PcClassId, PcInventoryRow, PcItemModifier, PcOrigin, PcSize,
} from "shared/DTO/pcSheets/types.js";
import { itemArmorClass, overruleItemArmorClass, pcWornArmor, projectItemEffects } from "./pcItemEffects.js";
import { PC_XP_THRESHOLDS } from "./pcLevels.js";
import { PLAYER_CHARACTER_LIMITS, PLAYER_CHARACTER_SIZES } from "./playerCharacter.js";

function formula(
  id: string, label: string, base: number, abilities: PcAbility[],
  shield: PcArmorFormula["shield"] = "allowed", armor: PcArmorFormula["armor"] = "none",
): PcArmorFormula {
  return { id: `formula:${id}` as PcArmorId, label, base, abilities, armor, shield };
}

// An accepted mark contains only the ID, even when the viewer cannot read the catalog
// option. Import and calculation share its definition. Changed rules need a new ID.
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
  goblin: formula("goblin", "Grit", 11, ["dex"]),
  tortle: formula("tortle", "Natural Armor (Tortle)", 17, [], "allowed", "cannotWear"),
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
}

/** Keep the class link alongside each mark, including features granted by a subclass. */
export function pcEffectOwners(build: PcBuild): EffectOwner[] {
  const owners: EffectOwner[] = [];
  for (const { id, origin, subclass } of build.classes) {
    owners.push({ origin, classId: id, classGranted: true });
    if (subclass) owners.push({ origin: subclass, classId: id, classGranted: true });
  }
  if (build.species) owners.push({ origin: build.species, classGranted: false });
  if (build.background) owners.push({ origin: build.background, classGranted: false });
  for (const { source, category, classId } of build.features) {
    owners.push({ origin: source, classId, classGranted: category === "class" || category === "subclass" });
  }
  return owners;
}

export interface PcVitalEffects {
  hp?: (HitPointBonus & { classId?: PcClassId })[];
  armor?: (PcArmorFormula & { classGranted: boolean })[];
  armorBonus?: ArmorBonus[];
  size?: SizeByLevel;
}

function hitPointBonus(value: string): HitPointBonus | undefined {
  const match = /^(level|class|flat):([1-9]\d*)$/.exec(value);
  if (!match || Number(match[2]) > PC_VITAL_BONUS_MAX) return undefined;
  return { by: match[1] as HitPointBonus["by"], amount: Number(match[2]) };
}

function armorBonus(value: string): ArmorBonus | undefined {
  const match = /^(always|body|heavy):([1-9]\d*)$/.exec(value);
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

export function pcVitalEffects(build: PcBuild, owners = pcEffectOwners(build)): PcVitalEffects {
  const effects: PcVitalEffects = {};
  const creditedHp = new Set<number | string | PcOrigin>();
  const creditedArmor = new Set<number | string | PcOrigin>();
  for (const { origin, classId, classGranted } of owners) {
    const identity = origin.catalogId ?? origin.applied?.find(mark => mark.startsWith(PC_VITAL_GROUP_MARK)) ?? origin;
    for (const mark of origin.applied ?? []) {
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
        if (!entry) continue;
        const held = effects.armor?.find(candidate => candidate.id === entry.id);
        if (held) held.classGranted ||= classGranted;
        else (effects.armor ??= []).push({ ...entry, classGranted });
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
    if (when === "always" || (when === "body" ? armor.size > 0 : armor.has("heavy"))) total += amount;
  }
  return total;
}

/** Worn armor supplies the base when available, even for a character with high Dexterity. */
export function pcFallbackArmorClass(items: readonly PcItemModifier[], rows: readonly PcInventoryRow[], dexterity: number): number {
  const armored = items.some(({ effect }) => effect.kind === "armorClass" && effect.mode === "base");
  return itemArmorClass(items, rows, { base: armored ? -Infinity : 10 + dexterity, shield: 0 }, dexterity);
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
  return granted.map(entry => {
    let reason: string | undefined;
    if (armor.size && entry.armor !== "any") {
      reason = entry.armor === "cannotWear" ? "Cannot wear armor." : "Armor is equipped.";
    } else if (entry.shield === "forbidden" && shield) {
      reason = "A shield is equipped.";
    }
    let items = entry.id === build.armor.selectedId && selectedItems ? selectedItems : projectItemEffects(worn).modifiers;
    if (reason) {
      const total = pcFallbackArmorClass(items, worn, modifiers.dex) + pcArmorBonus(build, worn, effects);
      return { ...entry, total, eligible: false, reason };
    }
    const bonus = entry.abilities.reduce((sum, ability) => sum + modifiers[ability], 0);
    const base = entry.base + Math.min(bonus, entry.maximumAbilityBonus ?? Infinity);
    // The original Tortle shell ignores body armor, including magic bonuses on that armor.
    let rows = worn;
    if (entry.armor === "any" && armor.size) {
      const ignored = new Set(worn.filter(row => pcWornArmor([row]).armor.size).map(row => row.rowId));
      overruleItemArmorClass(items.filter(item => ignored.has(item.rowId)));
      items = items.filter(item => !ignored.has(item.rowId));
      rows = worn.filter(row => !ignored.has(row.rowId));
    }
    const total = itemArmorClass(items, rows, { base, shield: 0 }, modifiers.dex) + pcArmorBonus(build, rows, effects);
    return { ...entry, total, eligible: true };
  });
}
