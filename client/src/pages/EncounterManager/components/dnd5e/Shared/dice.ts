import type { ChangeDice } from "shared/domain/dnd5e/statChange.js";

/** Dice the GM rolls in the browser. Only what Apply sends ever leaves it. */

/** One die of `sides`, from 1 up. */
export type Die = (sides: number) => number;

export const rollDie: Die = sides => 1 + Math.floor(Math.random() * sides);

export interface DiceRoll {
  /** Never below 0. */
  total: number;
  rolls: number[];
  modifier: number;
}

/** Rolls `dice`, adding one more of `sides` for each highest face, the added ones included, `extra` at most. */
export function rollBurst({ dice, extra }: { dice: string; extra: number }, die: Die = rollDie): number {
  const { total, rolls } = rollDice(dice, false, die);
  const sides = Number(dice.split("d")[1].split(/[+-]/)[0]);
  let owed = rolls.filter(roll => roll === sides).length, added = 0, sum = total;
  for (; owed && added < extra; added++, owed--) {
    const roll = die(sides);
    sum += roll;
    if (roll === sides) owed++;
  }
  return sum;
}

/** Rolls `2d6+4` as the action reader writes it. A critical doubles the dice and not the modifier. */
export function rollDice(dice: string, critical = false, die: Die = rollDie): DiceRoll {
  const [, count, sides, modifier = "0"] = /^(\d+)d(\d+)([+-]\d+)?$/.exec(dice)!;
  const rolls = Array.from({ length: Number(count) * (critical ? 2 : 1) }, () => die(Number(sides)));
  return { total: Math.max(0, rolls.reduce((sum, roll) => sum + roll, 0) + Number(modifier)), rolls, modifier: Number(modifier) };
}

/** Dice that count with another roll, or against it. */
export function rollExtra(dice: readonly ChangeDice[], die: Die = rollDie): { total: number; text: string } {
  const rolls = dice.map(({ count, sides }) => Math.sign(count) * Array.from({ length: Math.abs(count) }, () => die(sides)).reduce((sum, roll) => sum + roll, 0));
  return { total: rolls.reduce((sum, roll) => sum + roll, 0), text: rolls.map(roll => ` ${roll < 0 ? "−" : "+"} ${Math.abs(roll)}`).join("") };
}
