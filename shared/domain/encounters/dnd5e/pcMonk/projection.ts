import type { PcAttack, PcAttackId, PcBuild, PcSpellSource, PcSpell } from "shared/DTO/pcSheets/types.js";
import { pcMonk } from "./grants.js";
import { pcMartialArtsDieAt } from "../pcUnarmedRules.js";

/** FTD p23, PHB pp78–81. A discipline cast through a Ki grant uses the same
 * save DC bonus as its Monk action. Ordinary slot casts and explicit overrides do not. */
export function monkSpell(build: PcBuild, source: PcSpellSource, spell: PcSpell, paid: boolean) {
  if (!paid || spell.binding?.kind !== "resource" || !["focus-points", "ki-points"].includes(spell.binding.resourceKey)) return false;
  const monk = pcMonk(build);
  if (!monk || spell.binding.classId !== monk.entry.id) return false;
  return source.featureId ? [...monk.features.values()].some(feature => feature.id === source.featureId)
    : source.origin.catalogId !== undefined && source.origin.catalogId === monk.entry.subclass?.catalogId;
}

/** The attacks that a Monk's features make from the others. */
export function monkAttacks(build: PcBuild, attacks: PcAttack[]): PcAttack[] {
  const monk = pcMonk(build);
  if (!monk) return attacks;
  const held = [...attacks];
  const die = pcMartialArtsDieAt("monk2024", monk.entry.level);
  if (die && monk.has("bolt")) held.push({
    id: "unarmed:sunBolt" as PcAttackId, name: "Radiant Sun Bolt", timing: "action", range: "30 ft",
    roll: { kind: "attack", ability: "dex", proficient: true },
    damage: [{ type: "radiant", dice: { count: 1, sides: die }, ability: "dex" }],
    notes: "Ranged spell attack · can replace attacks in the Attack action",
  });
  const strike = die && monk.has("arms") ? held.find(row => row.id === "unarmed:strike") : undefined;
  if (strike) held.push({
    ...strike, id: "unarmed:astral" as PcAttackId, name: "Astral Arms", range: "10 ft on your turn",
    roll: { kind: "attack", ability: "wis", proficient: true },
    damage: strike.damage.map((part, index) => index ? part : { ...part, type: "force", ability: "wis" }),
    notes: "Wisdom instead of Strength or Dexterity · normal reach off your turn",
  });
  return held;
}
