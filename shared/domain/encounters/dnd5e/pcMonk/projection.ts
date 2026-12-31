import type { PcAttack, PcAttackId, PcBuild, PcInventoryRow, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { monkEquipment } from "./gear.js";
import { pcMonk } from "./grants.js";
import { isPcUnarmedStrike, pcMartialArtsDieAt } from "../pcUnarmedRules.js";

/** FTD p23, PHB pp78–81. A discipline cast through a Ki grant uses the same
 * save DC bonus as its Monk action. Ordinary slot casts and explicit overrides do not. */
export function monkSpellDcs(build: PcBuild, items: readonly PcInventoryRow[], spells: PcSpellView[]) {
  if (!spells.length || !items.some(row => row.rules?.monkGear?.kind === "belt")) return spells;
  const bonus = monkEquipment(items).dc;
  const monk = bonus && pcMonk(build);
  if (!monk) return spells;
  const features = new Set([...monk.features.values()].map(feature => feature.id));
  const granted = new Set(build.spellSources.filter(source => source.dcOverride === undefined && (
    source.featureId ? features.has(source.featureId)
      : source.origin.catalogId !== undefined && source.origin.catalogId === monk.entry.subclass?.catalogId
  )).map(source => source.id));
  return spells.map(spell => spell.binding?.kind === "resource" && spell.binding.classId === monk.entry.id
    && ["focus-points", "ki-points"].includes(spell.binding.resourceKey) && spell.rights?.poolId && spell.eligible
    && granted.has(spell.sourceId) && spell.dcOverride === undefined && spell.dc !== undefined
    ? { ...spell, dc: spell.dc + bonus } : spell);
}

function attackBonus(attack: PcAttack, bonus: number): PcAttack {
  if (!bonus || attack.roll.kind !== "attack") return attack;
  return {
    ...attack, roll: { ...attack.roll, adjustment: (attack.roll.adjustment ?? 0) + bonus },
    damage: attack.damage.map((part, index) => index || part.expression ? part : { ...part, flat: (part.flat ?? 0) + bonus }),
  };
}

/** Worn gear and the attacks a Monk grants, after choosing the stored item attack. Nothing here changes the player's copy. */
export function monkAttacks(build: PcBuild, items: readonly PcInventoryRow[], attacks: PcAttack[]): PcAttack[] {
  const monk = pcMonk(build);
  if (!monk) return attacks;
  const gear = monkEquipment(items);
  const held = attacks.map(attack => attackBonus(attack,
    isPcUnarmedStrike(attack.id) ? gear.strike : attack.id === "unarmed:vampiricBite" ? gear.insignia : 0));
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
    roll: { kind: "attack", ability: "wis", proficient: true, adjustment: gear.strike },
    damage: strike.damage.map((part, index) => index ? part : { ...part, type: "force", ability: "wis" }),
    notes: "Wisdom instead of Strength or Dexterity · normal reach off your turn",
  });
  return held;
}
