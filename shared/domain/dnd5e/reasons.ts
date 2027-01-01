import type { AskedAmount } from "./statChange.js";

// What the functions that add up a number from its reasons have in common.

type PlainAmount<Of> = number | { of: Of; times?: number; atLeast?: 1 } | AskedAmount;

/** Undefined while somebody still has to type it, or where nobody knows the number of its bearer. Neither is a 0. */
export function settledAmount<Of extends string>(amount: PlainAmount<Of>, number: (of: Of) => number | undefined): number | undefined {
  if (typeof amount === "number") return amount;
  if ("ask" in amount) return undefined;
  const value = number(amount.of);
  return value === undefined ? undefined : Math.max(amount.atLeast ?? -Infinity, Math.floor(value * (amount.times ?? 1)));
}

/**
 * The same thing counts once, the stronger. Different things all count. `same`: what makes two of them the same. `dated`: those that
 * stand in the order in which they began, so that of two equal ones the later counts.
 */
export function once<Part>(parts: readonly Part[], same: (part: Part) => unknown, amount: (part: Part) => number, lose: (part: Part, why: string) => void,
  dated: (part: Part) => boolean): Part[] {
  const best = new Map<unknown, Part>();
  for (const part of parts) {
    const key = same(part), had = best.get(key);
    if (had === undefined) best.set(key, part);
    else {
      const more = Math.abs(amount(part)) - Math.abs(amount(had)), wins = more > 0 || more === 0 && dated(part);
      lose(wins ? had : part, amount(had) === amount(part) ? "counts once" : more ? "a stronger one counts" : "a later one counts");
      if (wins) best.set(key, part);
    }
  }
  return [...best.values()];
}
