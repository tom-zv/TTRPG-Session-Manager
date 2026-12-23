import type { PcCatalogOptionSummary } from "shared/DTO/pcCatalog/types.js";

/**
 * The 2014 Arcane Trickster and Eldritch Knight (PHB p97, p74): "You know three 1st-level wizard spells of your
 * choice, two of which you must choose from" the subclass's two schools, every later spell is from them too, and
 * "the spells you learn at 8th, 14th, and 20th level can come from any school of magic". A replacement keeps the
 * same limit unless it replaces one of those free spells, so the number of off-school spells never passes one for
 * each of those class levels reached. Cantrips are not limited. The 2024 printings have no such rule.
 */
const FREE_SPELL_LEVELS = [3, 8, 14, 20];

const RULES = [
  { subclass: "Arcane Trickster", parent: "Rogue", schools: ["enchantment", "illusion"] },
  { subclass: "Eldritch Knight", parent: "Fighter", schools: ["abjuration", "evocation"] },
];

export type PcSchoolRule = typeof RULES[number];

/** The rule of an imported PHB subclass, of either printing of its class, unchanged. A homebrew or edited one has none. */
export function pcSchoolRule(option: Pick<PcCatalogOptionSummary, "kind" | "name" | "source" | "origin" | "parent">): PcSchoolRule | undefined {
  const { kind, name, source, origin, parent } = option;
  if (kind !== "subclass" || origin !== "imported" || source !== "PHB" || (parent?.source !== "PHB" && parent?.source !== "XPHB")) return undefined;
  return RULES.find(rule => rule.subclass === name && rule.parent === parent.name);
}

/**
 * How many leveled spells are from outside the rule's schools, and how many the class level allows, when there are
 * too many of them. A school that cannot be read (`undefined`) is not counted.
 */
export function pcOffSchoolExcess(rule: PcSchoolRule, classLevel: number, schools: readonly (string | undefined)[]) {
  const off = schools.filter(school => school !== undefined && !rule.schools.includes(school)).length;
  const free = FREE_SPELL_LEVELS.filter(level => level <= classLevel).length;
  return off > free ? { off, free } : undefined;
}
