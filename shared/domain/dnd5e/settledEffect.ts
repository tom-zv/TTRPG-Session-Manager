import { settledHit, type HitHolder } from "./hitNumbers.js";
import { isHitChange, isRollChange, STAT_CHANGE_LIMITS, type ChangeDice, type StatChange } from "./statChange.js";
import type { LastingEffect } from "./useRules.js";

type Rows = Pick<LastingEffect, "changes">;
type Amounts = Rows & { variants?: { rules: Rows }[] };

const within = (amount: number) => Math.max(-STAT_CHANGE_LIMITS.amount, Math.min(STAT_CHANGE_LIMITS.amount, amount));

/** Every number that an effect changes something by, as `settle` has it. What comes to nothing is left out. */
export function withAmounts<T extends Amounts>(effect: T, settle: (row: StatChange) => number | ChangeDice | undefined): T {
  const settled = <R extends Rows>(rules: R): R => !rules.changes ? rules : { ...rules, changes: rules.changes.flatMap(row => {
    const amount = settle(row);
    return amount === undefined ? [row] : amount === 0 ? [] : [{ ...row, amount: typeof amount === "number" ? within(amount) : amount } as StatChange];
  }) };
  return { ...settled(effect), ...(effect.variants && { variants: effect.variants.map(variant => ({ ...variant, rules: settled(variant.rules) })) }) };
}

const bySlot = (row: StatChange) => (isHitChange(row) || isRollChange(row)) && typeof row.amount === "object" && "by" in row.amount && row.amount.by === "slot";
/** Whether a higher slot changes a number of it. */
export const growsBySlot = ({ changes = [], variants = [] }: Amounts) => [changes, ...variants.map(({ rules }) => rules.changes ?? [])].some(rows => rows.some(bySlot));

/** With what its slot gives. Everything else it asks for stays. */
export const atSlot = <T extends Amounts>(effect: T, slot: NonNullable<HitHolder["slot"]>): T => !growsBySlot(effect) ? effect
  : withAmounts(effect, row => bySlot(row) && (isHitChange(row) || isRollChange(row)) ? settledHit(row.amount, () => 0, { slot }) : undefined);
