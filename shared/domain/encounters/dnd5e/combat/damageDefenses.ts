import type { DamageModifier, DnD5eEntityDetails } from "../entity.js";
import type { PcBuild, PcCalculatedSheet, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { pcItemPicks } from "../pcItemPicks.js";
import { itemDefenses, projectItemEffects } from "../pcItemEffects.js";
import { isDefenseChange } from "shared/domain/dnd5e/statChange.js";
import { recipientEffect } from "./applications.js";
import type { EffectsState } from "./effectsState.js";

export type DefenseKind = "resistance" | "immunity" | "vulnerability";

export interface DamageDefense extends Pick<DamageModifier, "damageType" | "conditionNote"> {
  kind: DefenseKind;
  /** What gives it, for the GM to read. No part of the rule: two sources of one resistance halve once. */
  sources?: string[];
}

type Defenses = PcCalculatedSheet["defenses"];

/**
 * What defends a combatant now: `own`, from its stat block or sheet, and what each effect gives it for as long as it
 * counts there, with the name of the effect. The one answer for preview, review and Apply.
 */
export function defensesNow(own: Defenses, effects: Pick<EffectsState, "applications"> | undefined, instanceId: number): Defenses {
  const now: Defenses = { resist: [...own.resist], immune: [...own.immune], vulnerable: [...own.vulnerable], conditionImmune: [...own.conditionImmune] };
  for (const app of effects?.applications ?? []) for (const recipient of app.recipients) {
    if (recipient.instanceId !== instanceId || recipient.dormant) continue;
    const { name, changes = [] } = recipientEffect(app, recipient);
    for (const { mode, value } of changes.filter(isDefenseChange)) now[mode].push({ value, sourceLabel: name });
  }
  return now;
}

/** The same on the board of the GM, whose combatants carry these lists. */
export function boardDefenses(entity: Parameters<typeof itemDefenses>[1], effects: EffectsState | undefined, instanceId: number) {
  const { resist, immune, vulnerable, conditionImmune } = defensesNow(itemDefenses([], entity), effects, instanceId);
  const about = ({ note, sourceLabel }: typeof resist[number]) => ({ ...(note && { conditionNote: note }), ...(sourceLabel && { sourceLabel }) });
  const damage = (rows: typeof resist) => rows.map(row => ({ damageType: row.value, ...about(row) }));
  return {
    resistances: damage(resist), immunities: damage(immune), vulnerabilities: damage(vulnerable),
    conditionImmunities: conditionImmune.map(row => ({ conditionName: row.value, ...about(row) })),
  };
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

/** What gives the rules against these damage types, each name once. Without types, against any. */
export const defenseSources = (rules: readonly DamageDefense[], types?: readonly (string | null | undefined)[]) =>
  [...new Set(rules.filter(rule => !types || types.some(type => defenseText(type) === defenseText(rule.damageType))).flatMap(rule => rule.sources ?? []))];

/**
 * Drops rules without a damage type, which name nothing a hit can match, and repeats of one rule.
 * Conflicting kinds and different qualifiers stay. The first wording of a qualifier is kept as stored.
 */
export function normalizeDamageDefenses(rules: readonly DamageDefense[]): DamageDefense[] {
  const unique = new Map<string, DamageDefense>();
  for (const rule of rules) {
    const damageType = defenseText(rule.damageType);
    const key = damageDefenseKey(rule);
    if (!damageType) continue;
    const { kind, conditionNote } = unique.get(key) ?? rule;
    const sources = [...new Set([...unique.get(key)?.sources ?? [], ...rule.sources ?? []])];
    unique.set(key, { damageType, kind, ...(defenseText(conditionNote) ? { conditionNote } : {}), ...(sources.length && { sources }) });
  }
  return [...unique.values()];
}

/**
 * The stat block's own defenses, with those of active items when `items` are a player character's rows, and of the
 * infusions and runes its `build` puts on them.
 * Uses the sheet's own item calculation.
 */
export function ownDefenses(
  entity: Pick<DnD5eEntityDetails, "resistances" | "immunities" | "vulnerabilities" | "conditionImmunities">, items: readonly PcInventoryRow[] = [],
  build?: Pick<PcBuild, "classes" | "features" | "story"> | null,
): Defenses {
  return itemDefenses(projectItemEffects(items, build ? pcItemPicks(build, items) : [], build ?? undefined).modifiers, entity);
}

/** The damage rules among them. Condition immunities are none. */
export function resolvedDamageDefenses({ resist, immune, vulnerable }: Defenses): DamageDefense[] {
  const rules = (entries: typeof resist, kind: DefenseKind) =>
    entries.map(({ value, note, sourceLabel = "", item = sourceLabel }): DamageDefense =>
      ({ damageType: value, kind, ...(note ? { conditionNote: note } : {}), ...(item && { sources: [item] }) }));
  return normalizeDamageDefenses([
    ...rules(resist, "resistance"), ...rules(immune, "immunity"), ...rules(vulnerable, "vulnerability"),
  ]);
}
