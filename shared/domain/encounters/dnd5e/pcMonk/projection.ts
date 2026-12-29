import type { PcAttack, PcAttackId, PcBuild, PcCalculatedSheet, PcInventoryRow, PcItemModifier, PcPlayState, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { monkEquipment } from "./gear.js";
import { activeBrew } from "./brewing.js";
import { pcMonk } from "./grants.js";
import { kenseiRows, sharpenable } from "./kensei.js";
import { monkState, type MonkVitals } from "./state.js";
import { isPcUnarmedStrike, pcMartialArtsDieAt } from "../pcUnarmedRules.js";
import { pcAttackRow } from "../pcAttackCount.js";
import { pcDrawnWeapon, type PcItemWielder } from "../pcItemEffects.js";
import { isMelee, pcWeaponHas } from "../pcWeaponRules.js";
import { pcIncapacitated } from "../pcConditions.js";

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

/** Apply temporary benefits after choosing the stored item attack. Nothing here changes the player's copy. */
export function monkAttacks(
  build: PcBuild, play: PcPlayState, items: readonly PcInventoryRow[], modifiers: PcItemModifier[], wielder: PcItemWielder, attacks: PcAttack[], suggested = false,
): PcAttack[] {
  const monk = pcMonk(build);
  if (!monk) return attacks;
  const gear = monkEquipment(items);
  const { effects } = monkState(monk, play);
  const sharpen = effects.find(effect => effect.key === "sharpen");
  const kensei = sharpen && kenseiRows(monk, items, false).find(row => row.rowId === sharpen.rowId);
  const maul = effects.find(effect => effect.key === "maul");
  const tattoo = maul && gear.active.some(({ row }) => row.rowId === maul.rowId);
  const held = attacks.map(attack => {
    const strike = isPcUnarmedStrike(attack.id);
    const drawn = pcDrawnWeapon(build, items, attack, wielder);
    const row = pcAttackRow(attack, drawn?.rows ?? items);
    const weapon = row?.equipped ? row : undefined;
    const blade = weapon && weapon.rowId === kensei?.rowId && sharpenable(weapon, drawn?.modifiers ?? modifiers);
    const bite = attack.id === "unarmed:vampiricBite";
    const bonus = strike ? gear.strike : blade ? sharpen?.amount ?? 0 : bite ? gear.insignia : 0;
    const changed = attackBonus(attack, bonus);
    const fangs = strike && effects.some(effect => effect.key === "fangs");
    if (fangs || (strike && effects.some(effect => effect.key === "attune"))) {
      const damage = fangs ? changed.damage.map((part, index) => index ? part : { ...part, type: "fire" }) : changed.damage;
      return { ...changed, range: "15 ft", damage: tattoo ? [...damage, { type: "force", dice: { count: 1, sides: 6 } }] : damage };
    }
    if (!tattoo) return changed;
    const melee = weapon && isMelee(weapon) ? weapon : undefined;
    if (!strike && !bite && !melee) return changed;
    const thrown = melee && pcWeaponHas(melee, "thrown");
    return {
      ...changed, range: thrown && attack.range ? "15 ft melee · " + attack.range + " thrown" : "15 ft",
      damage: [...changed.damage, { type: "force", dice: { count: 1, sides: 6 } }],
      ...(thrown ? { notes: [attack.notes, "Eldritch Maul adds 1d6 Force on melee hits only"].filter(Boolean).join(". ") } : {}),
    };
  });
  if (suggested) return held;
  const die = pcMartialArtsDieAt("monk2024", monk.entry.level);
  if (die && monk.has("bolt")) held.push({
    id: "unarmed:sunBolt" as PcAttackId, name: "Radiant Sun Bolt", timing: "action", range: "30 ft",
    roll: { kind: "attack", ability: "dex", proficient: true },
    damage: [{ type: "radiant", dice: { count: 1, sides: die }, ability: "dex" }],
    notes: "Ranged spell attack · can replace attacks in the Attack action",
  });
  if (die && effects.some(row => row.key === "arms" || row.key === "awakened")) {
    const strike = held.find(row => row.id === "unarmed:strike");
    if (strike) held.push({
      ...strike, id: "unarmed:astral" as PcAttackId, name: "Astral Arms", range: tattoo ? "15 ft" : "10 ft on your turn",
      roll: { kind: "attack", ability: "wis", proficient: true, adjustment: gear.strike },
      damage: strike.damage.map((part, index) => index ? part : { ...part, type: "force", ability: "wis" }),
      notes: "Wisdom instead of Strength or Dexterity" + (tattoo ? "" : " · normal reach off your turn"),
    });
  }
  return held;
}

/** Sheet presentation only. The stat block's permanent AC must not absorb a temporary +2 on the next Build save. */
export function monkView(
  calculated: PcCalculatedSheet, build: PcBuild, play: PcPlayState, rows: readonly PcInventoryRow[], vitals: MonkVitals,
): PcCalculatedSheet {
  const monk = pcMonk(build);
  if (!monk) return calculated;
  const state = monkState(monk, play, vitals);
  const { effects } = state;
  const on = (key: string) => effects.find(row => row.key === key);
  const held = !pcIncapacitated(vitals);
  const speeds = { ...calculated.speeds };
  const walk = (speeds.walk ?? 0) + (on("brewSpeed") || on("drunken") ? 10 : 0) + (on("stride") ? 20 : 0);
  if (walk) speeds.walk = walk;
  const stride = held && on("attune") && monk.has("stride");
  if (stride || on("wings")) speeds.fly = Math.max(walk, speeds.fly ?? 0);
  if (stride) speeds.swim = Math.max(walk, speeds.swim ?? 0);
  if (on("ride")) speeds.fly = Math.max(60, speeds.fly ?? 0);
  const resist = [...calculated.defenses.resist];
  const add = (type: string) => {
    if (!resist.some(row => row.value.toLowerCase() === type.toLowerCase() && !row.note)) resist.push({ value: type.toLowerCase() });
  };
  const element = on("attune")?.choice;
  if (held && element && monk.has("epitome")) add(element);
  const mist = on("mistStance");
  if (mist || on("mountain")) for (const type of ["bludgeoning", "piercing", "slashing"]) add(type);
  const conditionImmune = [...calculated.defenses.conditionImmune];
  if (mist && mist.choice !== "PHB" && !conditionImmune.some(row => row.value.toLowerCase() === "prone" && !row.note)) {
    conditionImmune.push({ value: "prone" });
  }
  const skills = { ...calculated.skills };
  if (on("shadowTrace")) {
    const stealth = skills.stealth;
    const derived = stealth.derived + 10;
    skills.stealth = { ...stealth, derived, total: stealth.override ?? derived, granted: (stealth.granted ?? 0) + 10,
      grantedBy: [...stealth.grantedBy ?? [], { source: "Pass without Trace", amount: 10 }] };
  }
  if (held && on("superior")) {
    for (const type of ["acid", "bludgeoning", "cold", "fire", "lightning", "necrotic", "piercing", "poison", "psychic", "radiant", "slashing", "thunder"]) add(type);
  }
  const aura = on("wyrm")?.choice;
  if (aura && aura !== "Fear") add(aura);
  for (const type of activeBrew(state)?.resistances ?? []) add(type);
  const parry = held && on("parry") && kenseiRows(monk, rows).some(row => row.rowId === on("parry")?.rowId);
  const awake = held && on("awakened");
  const ac = calculated.ac;
  const bonus = monkEquipment(rows).dc;
  return {
    ...calculated, skills, speeds: mist ? { fly: 10 } : speeds, defenses: { ...calculated.defenses, resist, conditionImmune },
    ...(bonus ? { monkDcBonus: bonus } : {}),
    ac: { ...ac, total: ac.total + (parry ? 2 : 0) + (awake ? 2 : 0) },
  };
}
