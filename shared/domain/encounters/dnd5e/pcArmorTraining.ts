import type { PcAbility, PcBuild, PcCalculatedSheet, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { PC_NO_SHIELD_MARK } from "./pcVitals.js";

type ArmorIssue = NonNullable<PcCalculatedSheet["untrainedArmor"]>;
type ArmorView = Pick<PcCalculatedSheet, "untrainedArmor">;

const categories = ["light", "medium", "heavy"] as const;

/**
 * XPHB, Armor Training. Use the effective worn rows (including a selected printed armor option)
 * and the character's own acquired training. An empty, unrecorded manual build tells us nothing.
 */
export function pcUntrainedArmor(build: PcBuild, rows: readonly PcInventoryRow[]): ArmorIssue | undefined {
  const first = build.classes.find(entry => entry.id === build.startingClassId) ?? build.classes[0];
  if (!first?.origin.book || !["XPHB", "EFA", "WoW"].includes(first.origin.book)
    || !build.classes.every(entry => entry.origin.catalogRevision !== undefined)) return;
  const { armor } = build.training;
  if (!armor.length && !build.classes.every(entry => entry.origin.applied?.includes(PC_NO_SHIELD_MARK))) return;
  const training = new Set(armor.flatMap(entry => entry.toLowerCase().match(/\b(?:light|medium|heavy|all)\b/g) ?? []));
  if (training.has("all")) return;
  const missing = categories.filter(weight => !training.has(weight) && rows.some(row =>
    row.equipped && row.quantity > 0 && !row.rules?.armorTraining
    && (row.rules?.category ?? row.category) === weight + " armor"));
  if (!missing.length) return;
  return {
    categories: missing,
    reason: "You lack training with " + missing.join(" and ") + " armor. Remove it to cast spells. While wearing it, you have Disadvantage on Strength and Dexterity D20 Tests.",
  };
}

export function pcArmorCastingIssue(calculated: ArmorView): string | undefined {
  return calculated.untrainedArmor?.reason;
}

/** Marks the roll, never changes a modifier. Advantage can cancel Disadvantage at the table. */
export function pcArmorDisadvantage(calculated: ArmorView, ability?: PcAbility): boolean {
  return !!calculated.untrainedArmor && (ability === "str" || ability === "dex");
}
