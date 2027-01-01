import { armorClass, type StatCard } from "shared/domain/dnd5e/armorClass.js";
import { isArmorChange, type ArmorChange } from "shared/domain/dnd5e/statChange.js";
import type { DnD5eEntityDetails } from "../entity.js";
import { changesNow, type BoardChange } from "./changesNow.js";

export type BoardArmorChange = BoardChange<ArmorChange>;

/** The same of Armor Class alone. */
export const armorChangesNow = (...args: Parameters<typeof changesNow>): BoardArmorChange[] => changesNow(...args).flatMap(change => {
  const rows = change.rows.filter(isArmorChange);
  return rows.length ? [{ ...change, rows }] : [];
});

const PRINTED_ARMOR = /\b(?:leather|hide|mail|plate|splint|breastplate|padded|chain shirt|scale)\b/i;

/** A creature's Armor Class: the printed total and what the board has added since. `fight`: typed for this fight. What it wears is known from the printed line alone. */
export function creatureArmor({ ac, abilityScores, printedDetails }: Pick<DnD5eEntityDetails, "ac" | "abilityScores" | "printedDetails">,
  changes: readonly BoardArmorChange[], fight?: number): StatCard {
  const line = printedDetails?.ac ?? "";
  return armorClass({
    typed: { fight },
    own: { source: line ? `Printed: ${line}` : "Printed", total: ac },
    reasons: changes.map(change => ({ ...change, running: true })),
    worn: { armor: new Set(PRINTED_ARMOR.test(line) ? ["other"] : []), shield: /\bshield\b/i.test(line) },
    // An effect holds settled numbers. Only a base still reads its bearer.
    number: of => of === "proficiency" ? 0 : Math.floor((abilityScores[of] - 10) / 2),
  }).card;
}
