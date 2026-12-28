import type { PcBuild, PcInventoryRow, PcInventoryRowId, PcItemModifier, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import { pcTrainingKey } from "../pcTraining.js";
import { pcWeaponHas } from "../pcWeaponRules.js";
import { pcMonk, type PcMonk, type PcMonkRule } from "./grants.js";

const weaponKeys = new Set(["kensei-melee", "kensei-ranged", "kensei-6", "kensei-11", "kensei-17"]);

/** XGE p34. Proficiency is a benefit if missing, never a prerequisite to skip the type. */
export function isKenseiWeaponChoice(rule: PcMonkRule | undefined, key: string) {
  return weaponKeys.has(key) && (rule === "kenseiWeapons" || rule === "blade" || rule === "sharpen" || rule === "accuracy");
}

function picks(monk: PcMonk) {
  return (["kenseiWeapons", "blade", "sharpen", "accuracy"] as const).flatMap(grant => {
    const feature = monk.features.get(grant);
    if (!feature) return [];
    return feature.choices.flatMap(choice => !weaponKeys.has(choice.key) ? [] : choice.selections.map((pick, at) => ({
      ref: `feature:${feature.id}` as const, key: choice.key, at, value: pick.key,
    })));
  });
}

/** A later award can train a weapon the character knows already, but cannot choose a Kensei type twice. */
export function otherKenseiPicks(build: PcBuild, key: string): Set<string> {
  const monk = pcMonk(build);
  return new Set(monk ? picks(monk).filter(pick => pick.key !== key).map(pick => pick.value) : []);
}

export function kenseiIssue(build: PcBuild, only: (ref: PcOriginRef) => boolean) {
  const monk = pcMonk(build);
  if (!monk) return;
  const held = picks(monk);
  const duplicate = held.find(pick => only(pick.ref) && held.some(other => other !== pick && other.value === pick.value));
  if (duplicate) return { ...duplicate, message: "Choose a different Kensei weapon type for each award." };
}

/** A magic or renamed copy follows the catalog's weapon type. Only an exact word or phrase counts. */
export function kenseiRows(monk: PcMonk, rows: readonly PcInventoryRow[], heldOnly = true): PcInventoryRow[] {
  const types = picks(monk).map(pick => pick.value.slice("weapon:".length)).filter(Boolean);
  if (!types.length) return [];
  return rows.filter(row => {
    const weapon = row.rules?.weapon;
    if ((heldOnly && !row.equipped) || !weapon || !["simple", "martial"].includes(weapon.weaponCategory ?? "")) return false;
    const name = `-${pcTrainingKey(weapon.name ?? row.name)}-`;
    if (pcWeaponHas(row, "heavy") || pcWeaponHas(row, "special")) return name.includes("-longbow-") && types.includes("longbow");
    return types.some(type => name.includes(`-${type}-`));
  });
}

/** XGE p35. Magic alone is fine. A weapon already enhanced for attack and damage is not. */
export function sharpenable(row: PcInventoryRow, modifiers: PcItemModifier[]) {
  const bonuses = [...row.rules?.effects ?? [], ...modifiers.filter(mod => mod.rowId === row.rowId).map(mod => mod.effect)]
    .filter(rule => rule.kind === "attack");
  return !bonuses.some(rule => rule.attackBonus) || !bonuses.some(rule => rule.damageBonus);
}

export function extraMonkWeapons(build: PcBuild, rows: readonly PcInventoryRow[], dedicated?: PcInventoryRowId) {
  const monk = pcMonk(build);
  const ids = new Set<PcInventoryRowId>(monk ? kenseiRows(monk, rows).map(row => row.rowId) : []);
  if (dedicated) ids.add(dedicated);
  return ids;
}
