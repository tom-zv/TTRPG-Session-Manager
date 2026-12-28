import type { DamageModifier, DnD5eEntityDetails } from "../entity.js";
import type { PcBuild, PcCalculatedSheet, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { pcItemPicks } from "../pcItemPicks.js";
import { itemDefenses, projectItemEffects } from "../pcItemEffects.js";

export type DefenseKind = "resistance" | "immunity" | "vulnerability";

export interface DamageDefense extends DamageModifier {
  kind: DefenseKind;
}

/**
 * What one viewer may use to adjust a hit on one recipient.
 * - `known`: the current rules. An empty list means the recipient has none stored.
 * - `unknown`: the viewer may inspect the recipient, but its stat block could not be read.
 * - `settled`: enter the amount agreed at the table. It never says why, or whether a rule exists.
 */
export type RecipientDefenses = { targetId: number } & (
  | { status: "known"; defenses: DamageDefense[]; criticalProtection?: PcCalculatedSheet["criticalProtection"] }
  | { status: "unknown" }
  | { status: "settled" }
);

/** Comparison form of a damage type or qualifier. Blank reads the same as absent. */
export function defenseText(value: string | null | undefined): string {
  return value?.trim().toLowerCase() ?? "";
}

/** Equal for rules that differ only in case, surrounding space or a blank qualifier. */
export function damageDefenseKey({ damageType, kind, conditionNote }: DamageDefense): string {
  return JSON.stringify([defenseText(damageType), kind, defenseText(conditionNote)]);
}

/**
 * Drops rules without a damage type, which name nothing a hit can match, and repeats of one rule.
 * Conflicting kinds and different qualifiers stay. The first wording of a qualifier is kept as stored.
 */
export function normalizeDamageDefenses(rules: readonly DamageDefense[]): DamageDefense[] {
  const unique = new Map<string, DamageDefense>();
  for (const rule of rules) {
    const damageType = defenseText(rule.damageType);
    const key = damageDefenseKey(rule);
    if (!damageType || unique.has(key)) continue;
    const { kind, conditionNote } = rule;
    unique.set(key, { damageType, kind, ...(defenseText(conditionNote) ? { conditionNote } : {}) });
  }
  return [...unique.values()];
}

/**
 * The stat block's damage rules, with those of active items when `items` are a player character's rows, and of the
 * infusions and runes its `build` puts on them.
 * Uses the sheet's own item calculation. Condition immunities are not damage rules.
 */
export function damageDefenses(
  entity: Pick<DnD5eEntityDetails, "resistances" | "immunities" | "vulnerabilities">, items: readonly PcInventoryRow[] = [],
  build?: Pick<PcBuild, "classes" | "features" | "story"> | null,
): DamageDefense[] {
  return resolvedDamageDefenses(itemDefenses(projectItemEffects(items, build ? pcItemPicks(build, items) : [], build ?? undefined).modifiers, entity));
}

/** A sheet has already applied its form, active gear, and class rules. Only damage types and conditions leave it. */
export function resolvedDamageDefenses({ resist, immune, vulnerable }: PcCalculatedSheet["defenses"]): DamageDefense[] {
  const rules = (entries: typeof resist, kind: DefenseKind) =>
    entries.map(({ value, note }): DamageDefense => ({ damageType: value, kind, ...(note ? { conditionNote: note } : {}) }));
  return normalizeDamageDefenses([
    ...rules(resist, "resistance"), ...rules(immune, "immunity"), ...rules(vulnerable, "vulnerability"),
  ]);
}
