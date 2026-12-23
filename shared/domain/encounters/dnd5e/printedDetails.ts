import type { DnD5eEntityDetails } from "./entity.js";

/**
 * What the book prints for a stat, where the stored number alone says less than the page: when an
 * Armor Class applies, a rule in place of hit points, "Medium or Small". Each is the whole line and
 * stands in place of the number on the stat block. It is text for reading only; rolls, encounters
 * and budgets use the numbers. A stat without a text shows its number.
 *
 * `gear` and `summonedBy` stand for no number: they name the creature's items and the spell that calls
 * it, as {@item} and {@spell} references. A host that does not link them prints `gear` as words.
 */
export const PRINTED_STATS = [
  "ac", "hp", "speed", "size", "initiative", "abilities", "cr", "proficiencyBonus", "gear", "summonedBy",
] as const;
export type PrintedStat = typeof PRINTED_STATS[number];
export type PrintedDetails = Partial<Record<PrintedStat, string>>;

export const PRINTED_DETAIL_LENGTH = 512;

export const isPrintedStat = (key: string): key is PrintedStat => (PRINTED_STATS as readonly string[]).includes(key);

type Nullable<T> = { [K in keyof T]?: T[K] | null };
/** The numbers the texts stand for, and the texts. */
export type PrintedBlock = Nullable<Pick<DnD5eEntityDetails,
  "ac" | "hp" | "hpFormula" | "speeds" | "size" | "abilityScores" | "cr" | "printedDetails">>;

const ABILITIES = ["str", "dex", "con", "int", "wis", "cha"] as const;

/** The field an editor changes for each stat. Gear and the summoning spell have none, so theirs never go stale. */
const FIELDS: Record<PrintedStat, (block: PrintedBlock) => unknown> = {
  ac: block => block.ac,
  hp: block => [block.hp, block.hpFormula ?? ""],
  speed: block => Object.entries(block.speeds ?? {}).sort(([a], [b]) => a < b ? -1 : 1),
  size: block => block.size,
  initiative: block => block.abilityScores?.dex,
  abilities: block => ABILITIES.map(ability => block.abilityScores?.[ability]),
  cr: block => block.cr ?? "",
  proficiencyBonus: block => block.cr ?? "",
  gear: () => "",
  summonedBy: () => "",
};

/**
 * The texts that still hold after an edit: a changed number drops the text that described the old
 * one, unless the edit brings its own. Null when none is left.
 */
export function printedAfterEdit(before: PrintedBlock, after: PrintedBlock): PrintedDetails | null {
  const kept = PRINTED_STATS.flatMap(stat => {
    const text = after.printedDetails?.[stat];
    const changed = JSON.stringify(FIELDS[stat](before)) !== JSON.stringify(FIELDS[stat](after));
    return text && !(changed && text === before.printedDetails?.[stat]) ? [[stat, text] as const] : [];
  });
  return kept.length > 0 ? Object.fromEntries(kept) : null;
}
