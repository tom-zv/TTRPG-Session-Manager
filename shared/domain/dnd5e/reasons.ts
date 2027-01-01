// What the functions that add up a number from its reasons have in common.

type PlainAmount<Of> = number | { of: Of; times?: number; atLeast?: 1 } | { ask: string };

/** Undefined while somebody still has to type it. */
export function settledAmount<Of extends string>(amount: PlainAmount<Of>, number: (of: Of) => number): number | undefined {
  if (typeof amount === "number") return amount;
  if ("ask" in amount) return undefined;
  return Math.max(amount.atLeast ?? -Infinity, Math.floor(number(amount.of) * (amount.times ?? 1)));
}

/** The same thing counts once, the stronger. Different things all count. `same`: what makes two of them the same. */
export function once<Part>(parts: readonly Part[], same: (part: Part) => unknown, amount: (part: Part) => number, lose: (part: Part, why: string) => void): Part[] {
  const best = new Map<unknown, Part>();
  for (const part of parts) {
    const key = same(part), had = best.get(key);
    if (had === undefined) best.set(key, part);
    else if (Math.abs(amount(part)) > Math.abs(amount(had))) {
      lose(had, "a stronger one counts");
      best.set(key, part);
    } else lose(part, amount(had) === amount(part) ? "counts once" : "a stronger one counts");
  }
  return [...best.values()];
}
