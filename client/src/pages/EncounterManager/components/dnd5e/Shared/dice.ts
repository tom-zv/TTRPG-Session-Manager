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

/** Rolls `2d6+4` as the action reader writes it. A critical doubles the dice and not the modifier. */
export function rollDice(dice: string, critical = false, die: Die = rollDie): DiceRoll {
  const [, count, sides, modifier = "0"] = /^(\d+)d(\d+)([+-]\d+)?$/.exec(dice)!;
  const rolls = Array.from({ length: Number(count) * (critical ? 2 : 1) }, () => die(Number(sides)));
  return { total: Math.max(0, rolls.reduce((sum, roll) => sum + roll, 0) + Number(modifier)), rolls, modifier: Number(modifier) };
}
