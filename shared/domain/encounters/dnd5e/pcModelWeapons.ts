import type { HitReason } from "shared/domain/dnd5e/hitNumbers.js";
import { weaponBonus, type ChangeDice } from "shared/domain/dnd5e/statChange.js";
import type { PcAbility, PcAttack, PcAttackId } from "shared/DTO/pcSheets/types.js";

// Weapons built into worn armor, given like a natural attack: a mark holds only the rule's ID (`PC_UNARMED_RULES`) and the
// line is made here. Each is a simple weapon that may use Intelligence, and grows with the class that gives it. Changed
// rules need a new ID.

interface ModelWeapon {
  name: string;
  type: string;
  ranged?: true;
  range?: string;
  properties?: string[];
  notes?: string;
  /** The die from each class level on, highest level first. */
  dice: readonly (readonly [level: number, count: number, sides: number])[];
  /** The class level from which attack and damage rolls have +1. */
  plusOneFrom?: number;
  /** More of its damage on one hit each turn. */
  onceATurn?: ChangeDice;
}

const LAUNCHER = {
  name: "Lightning Launcher", type: "lightning", ranged: true, range: "90/300 ft.", onceATurn: { count: 1, sides: 6 },
} as const;

const MODEL_WEAPONS = {
  /** EFA p15-16. */
  forceDemolisher: { name: "Force Demolisher", type: "force", properties: ["Reach"], dice: [[15, 2, 6], [0, 1, 10]], plusOneFrom: 9 },
  thunderPulse: { name: "Thunder Pulse", type: "thunder", dice: [[15, 1, 10], [0, 1, 8]], plusOneFrom: 9 },
  lightningLauncher: { ...LAUNCHER, dice: [[15, 2, 6], [0, 1, 6]], plusOneFrom: 9 },
  /** TCE p15: no +1 and no larger die later. */
  thunderGauntlets: { name: "Thunder Gauntlets", type: "thunder", notes: "Only a gauntlet that holds nothing", dice: [[0, 1, 8]] },
  lightningLauncher2020: { ...LAUNCHER, dice: [[0, 1, 6]] },
} satisfies Record<string, ModelWeapon>;

export type PcModelWeapon = keyof typeof MODEL_WEAPONS;
export const PC_MODEL_WEAPONS = Object.keys(MODEL_WEAPONS) as PcModelWeapon[];
export const isPcModelWeapon = (id: string): id is PcModelWeapon => Object.hasOwn(MODEL_WEAPONS, id);

/** Whether a later level of the giving class changes the weapon. */
export const pcModelWeaponFollowsClass = (id: PcModelWeapon): boolean => {
  const weapon: ModelWeapon = MODEL_WEAPONS[id];
  return weapon.plusOneFrom !== undefined || weapon.dice.length > 1;
};

/** Its +1 from a later level, and what one hit a turn deals more. */
export function pcModelWeaponHits(id: PcModelWeapon, level: number): HitReason[] {
  const { name, type, plusOneFrom = Infinity, onceATurn }: ModelWeapon = MODEL_WEAPONS[id], attack = `unarmed:${id}`;
  return [
    ...(level < plusOneFrom ? [] : [{ source: `${name}, level ${plusOneFrom}`, id: `model:${id}`, attack, rows: weaponBonus(1) }]),
    ...(onceATurn ? [{
      source: name, id: `model:${id}:turn`, attack,
      rows: [{ kind: "add" as const, to: "damage" as const, amount: onceATurn, type, only: { with: ["this" as const] }, when: "once a turn on a hit" }],
    }] : []),
  ];
}

/**
 * The attack line, at `level` of the class that gives the weapon. `proficient`: whether simple weapons are trained.
 */
export function pcModelWeaponAttack(
  id: PcModelWeapon, level: number, abilities: Record<PcAbility, number>, proficient: boolean,
): PcAttack {
  const weapon: ModelWeapon = MODEL_WEAPONS[id];
  const usual = weapon.ranged ? "dex" : "str";
  const ability: PcAbility = abilities.int > abilities[usual] ? "int" : usual;
  const [, count, sides] = weapon.dice.find(([from]) => level >= from)!;
  return {
    id: `unarmed:${id}` as PcAttackId, name: weapon.name, timing: "action",
    roll: { kind: "attack", ability, proficient },
    damage: [{ type: weapon.type, dice: { count, sides }, ability }],
    ...(weapon.range ? { range: weapon.range } : {}),
    ...(weapon.properties ? { properties: [...weapon.properties] } : {}),
    ...(weapon.notes ? { notes: weapon.notes } : {}),
  };
}
