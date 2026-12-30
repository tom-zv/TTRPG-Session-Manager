import type { UseAttacks, UseRoll, UseStrike } from "./types.js";

/** Dice with a flat part. No total goes below zero. */
export function useRoll(count: number, sides: number, flat = 0): UseRoll {
  const plus = flat === 0 ? "" : flat > 0 ? `+${flat}` : `${flat}`;
  return { text: count ? `${count}d${sides}${plus}` : `${flat}`, min: Math.max(0, count + flat), max: Math.max(0, count * sides + flat) };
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
