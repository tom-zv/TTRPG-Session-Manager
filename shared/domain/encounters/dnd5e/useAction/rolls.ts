import type { UseRoll } from "./types.js";

/** Dice with a flat part. No total goes below zero. */
export function useRoll(count: number, sides: number, flat = 0): UseRoll {
  const plus = flat === 0 ? "" : flat > 0 ? `+${flat}` : `${flat}`;
  return { text: count ? `${count}d${sides}${plus}` : `${flat}`, min: Math.max(0, count + flat), max: Math.max(0, count * sides + flat) };
}

/** `2d6+4` as printed, with twice the dice on a critical hit. Null for anything else. */
export function printedRolls(dice: string): { roll: UseRoll; critical: UseRoll; average: number } | null {
  const match = /^(\d+)d(\d+)([+-]\d+)?$/.exec(dice);
  if (!match) return null;
  const [count, sides, flat] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  return { roll: useRoll(count, sides, flat), critical: useRoll(count * 2, sides, flat), average: Math.floor(count * (sides + 1) / 2 + flat) };
}

export const rollIssue = ({ text, min, max }: UseRoll) => min === max ? `Enter ${min}.` : `Enter ${min} to ${max} (${text}).`;
export const inRoll = (total: number, { min, max }: UseRoll) => Number.isInteger(total) && total >= min && total <= max;
