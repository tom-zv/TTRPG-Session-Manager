import type { PcHitDiceSpend } from "../../../../DTO/pcSheets/types.js";
import type { UseAttacks, UseHitDice, UseRoll, UseStrike } from "./types.js";

/** Dice with a flat part. No total goes below zero. */
export function useRoll(count: number, sides: number, flat = 0): UseRoll {
  const plus = flat === 0 ? "" : flat > 0 ? `+${flat}` : `${flat}`;
  return { text: count ? `${count}d${sides}${plus}` : `${flat}`, min: Math.max(0, count + flat), max: Math.max(0, count * sides + flat) };
}

/** Hit Dice of several sizes with one flat part: `2d6+1d10+3`. */
export function mixedRoll(dice: readonly { count: number; sides: number }[], flat: number): UseRoll {
  const parts = dice.map(({ count, sides }) => useRoll(count, sides));
  const sum = (key: "min" | "max") => Math.max(0, parts.reduce((total, part) => total + part[key], flat));
  return { text: parts.map(part => part.text).join("+") + (flat ? `${flat > 0 ? "+" : ""}${flat}` : ""), min: sum("min"), max: sum("max") };
}

/** What the picked Hit Dice can roll, or why this slot or this sheet does not allow them. */
export function hitDiceRoll({ pools, most, modifier }: UseHitDice, picked: readonly PcHitDiceSpend[] = []):
  { dice: { count: number; sides: number }[]; roll: UseRoll } | { open: string } | { wrong: string } {
  if (!pools.some(pool => pool.left)) return { wrong: "There are no unspent Hit Dice, so this restores nothing." };
  if (!picked.length) return { open: `Choose 1 to ${most} Hit Dice to spend.` };
  const again = { wrong: "Choose the Hit Dice again." };
  const dice = [];
  for (const { poolId, count } of picked) {
    const pool = pools.find(entry => entry.poolId === poolId);
    if (!pool || count < 1 || picked.filter(entry => entry.poolId === poolId).length > 1) return again;
    if (count > pool.left) return { wrong: `Only ${pool.left} of the ${pool.label} Hit Dice can be spent. ${again.wrong}` };
    dice.push({ count, sides: pool.die });
  }
  if (dice.reduce((sum, { count }) => sum + count, 0) > most) return { wrong: `This slot spends at most ${most} Hit Dice.` };
  return { dice, roll: mixedRoll(dice, modifier) };
}

/** Lets each die that shows its highest face add another, `extra` at most. */
export function burstRoll(base: UseRoll, sides: number, extra: number): UseRoll {
  if (!extra) return base;
  return { text: `${base.text}, up to ${extra}d${sides} more on ${sides}s`, min: base.min, max: base.max + extra * sides, burst: { dice: base.text, extra } };
}

/** `2d6+4` as printed, with twice the dice on a critical hit. Null for anything else. */
export function printedRolls(dice: string): { roll: UseRoll; critical: UseRoll; average: number } | null {
  const match = /^(\d+)d(\d+)([+-]\d+)?$/.exec(dice);
  if (!match) return null;
  const [count, sides, flat] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  return { roll: useRoll(count, sides, flat), critical: useRoll(count * 2, sides, flat), average: Math.floor(count * (sides + 1) / 2 + flat) };
}

/** The Hex die, doubled on a critical hit like the attack's own dice. */
export const hexDice = (grade?: UseStrike["grade"]) => useRoll(grade === "critical" ? 2 : 1, 6);

export const rollIssue = ({ text, min, max }: UseRoll, what?: string) =>
  `Enter ${min === max ? min : `${min} to ${max}`}${what ? ` for ${what}` : ""}${min === max ? "" : ` (${text})`}.`;
export const inRoll = (total: number, { min, max }: UseRoll) => Number.isInteger(total) && total >= min && total <= max;

/** "Ray 2". The one attack beside a save needs no number. */
export const strikeLabel = (unit: UseAttacks["unit"], index: number) => unit === "Attack" ? unit : `${unit} ${index + 1}`;

/** Agonizing Blast is optional on each hit. Use a helpful modifier by default and never assume a penalty. */
export function strikeDice({ damage, agonizing }: Pick<UseAttacks, "damage" | "agonizing">, strike: Pick<UseStrike, "grade" | "agonizing">) {
  const applied = agonizing && (strike.agonizing ?? agonizing.modifier > 0);
  const dice = applied ? agonizing : damage;
  return { roll: strike.grade === "critical" ? dice.critical : dice.roll, applied: !!applied };
}
