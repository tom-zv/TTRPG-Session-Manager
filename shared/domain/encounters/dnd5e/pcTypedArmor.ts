import type { PcArmorOption, PcBuild, PcInventoryRow } from "shared/DTO/pcSheets/types.js";

// An armor option typed on the build has no weight and no link. One that names a printed armor, with that armor's own
// numbers, is that armor worn. "Mage Armor" and own names say nothing about armor, so they never count.

interface PrintedArmor {
  weight: "light" | "medium" | "heavy";
  base: number;
  strength?: number;
}
/** The armor table (PHB p145; XPHB prints the same numbers). */
const PRINTED_ARMOR: Readonly<Record<string, PrintedArmor>> = {
  "padded": { weight: "light", base: 11 },
  "leather": { weight: "light", base: 11 },
  "studded leather": { weight: "light", base: 12 },
  "hide": { weight: "medium", base: 12 },
  "chain shirt": { weight: "medium", base: 13 },
  "scale mail": { weight: "medium", base: 14 },
  "breastplate": { weight: "medium", base: 14 },
  "half plate": { weight: "medium", base: 15 },
  "ring mail": { weight: "heavy", base: 14 },
  "chain mail": { weight: "heavy", base: 16, strength: 13 },
  "splint": { weight: "heavy", base: 17, strength: 15 },
  "plate": { weight: "heavy", base: 18, strength: 15 },
};
const SHIELD_BONUS = 2;

/** "Plate", "Plate armor", "+1 Plate", "Plate +1", each also "and shield" or after "Shield and". */
function readLabel(label: string): { name: string; bonus: number; shield: boolean } {
  const text = label.trim().toLowerCase().replaceAll("-", " ").replace(/\s+/g, " ");
  const armor = text.replace(/^shield (?:and|with|&|\+) | (?:and|with|&|\+) (?:a )?shield$/, "");
  const bonus = /^\+([1-3]) | \+([1-3])$/.exec(armor);
  const name = armor.replace(/^\+[1-3] | \+[1-3]$/, "").replace(/ armou?r$/, "");
  return { name, bonus: Number(bonus?.[1] ?? bonus?.[2] ?? 0), shield: armor !== text };
}

function printedArmor({ label, base, ability, maximumAbilityBonus, shieldBonus, adjustment = 0 }: PcArmorOption): PrintedArmor | undefined {
  const { name, bonus, shield } = readLabel(label);
  const armor = Object.hasOwn(PRINTED_ARMOR, name) ? PRINTED_ARMOR[name] : undefined;
  if (!armor || (shield && shieldBonus !== SHIELD_BONUS)) return undefined;
  // A bonus in the name stands in the base or in the adjustment.
  if (base !== armor.base + bonus && !(base === armor.base && adjustment >= bonus)) return undefined;
  const agrees = armor.weight === "heavy" ? ability === undefined
    : ability === "dex" && maximumAbilityBonus === (armor.weight === "medium" ? 2 : undefined);
  return agrees ? armor : undefined;
}

/**
 * The rows with the printed armor `option` names as one more, equipped. It has the weight and Strength rules of the item
 * and no effects: the option gives the Armor Class itself, and its shield is the build's own.
 */
function withTypedArmor(rows: readonly PcInventoryRow[], option: PcArmorOption): readonly PcInventoryRow[] {
  const armor = printedArmor(option);
  if (!armor) return rows;
  const { weight, strength } = armor;
  return [...rows, {
    rowId: `option:${option.id}`, name: option.label, quantity: 1, equipped: true,
    rules: { category: `${weight} armor`, ...(strength ? { strength } : {}) },
  }];
}

/** What the character wears: the rows with the build's selected armor option. */
export function pcWornRows({ armor }: PcBuild, rows: readonly PcInventoryRow[]): readonly PcInventoryRow[] {
  const selected = armor.options.find(option => option.id === armor.selectedId);
  return selected ? withTypedArmor(rows, selected) : rows;
}
