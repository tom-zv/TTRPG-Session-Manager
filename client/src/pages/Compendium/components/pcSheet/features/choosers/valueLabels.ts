const WEAPON_GROUPS = new Set(["simple", "martial"]);
const ARMOR_GROUPS = new Set(["light", "medium", "heavy"]);

/**
 * A proficiency value as a player reads it: "Sleight of Hand", "Simple weapons", "Light armor". The import
 * names a weapon or armor group by its bare word and cases skills by word; `kind` is the choice's own
 * (the "weapon" of "Choose weapon proficiencies"), when it has one.
 */
export function valueLabel(label: string, kind?: string): string {
  const fixed = label.replace(/ Of /g, " of ");
  const key = fixed.toLowerCase();
  if (kind === "weapon" && WEAPON_GROUPS.has(key)) return `${fixed} weapons`;
  if (kind === "armor" && ARMOR_GROUPS.has(key)) return `${fixed} armor`;
  return fixed;
}

/** The kind a stock "Choose <kind> proficiencies" label names. */
export const proficiencyKindOf = (label: string): string | undefined => /^Choose (\w+) proficiencies$/.exec(label)?.[1];
