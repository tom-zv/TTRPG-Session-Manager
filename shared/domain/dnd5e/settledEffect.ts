import { settledHit, type HitHolder } from "./hitNumbers.js";
import { isSpeedChange, isHitChange, isHitPointChange, isRollChange, STAT_CHANGE_LIMITS, type ChangeDice, type GrowingAmount, type StatChange } from "./statChange.js";
import type { LastingEffect } from "./useRules.js";

type Rows = Pick<LastingEffect, "changes">;
type Amounts = Rows & { variants?: { rules: Rows }[] };

/** Hit Points are only ever added. */
function within(row: StatChange, amount: number) {
  const [least, most] = isSpeedChange(row) ? [-1000, 1000] : isHitPointChange(row) ? [0, STAT_CHANGE_LIMITS.hitPoints] : [-STAT_CHANGE_LIMITS.amount, STAT_CHANGE_LIMITS.amount];
  return Math.max(least, Math.min(most, amount));
}

/** Every number that an effect changes something by, as `settle` has it. What comes to nothing is left out. */
export function withAmounts<T extends Amounts>(effect: T, settle: (row: StatChange) => number | ChangeDice | undefined): T {
  const settled = <R extends Rows>(rules: R): R => !rules.changes ? rules : { ...rules, changes: rules.changes.flatMap(row => {
    const settled = settle(row), amount = typeof settled === "number" ? within(row, settled) : settled;
    return amount === undefined ? [row] : amount === 0 ? [] : [{ ...row, amount } as StatChange];
  }) };
  return { ...settled(effect), ...(effect.variants && { variants: effect.variants.map(variant => ({ ...variant, rules: settled(variant.rules) })) }) };
}

const bySlot = (row: StatChange) => (isSpeedChange(row) && row.kind === "add" || isHitChange(row) || isRollChange(row) || isHitPointChange(row)) && typeof row.amount === "object" && "by" in row.amount && row.amount.by === "slot";
/** Whether a higher slot changes a number of it. */
export const growsBySlot = ({ changes = [], variants = [] }: Amounts) => [changes, ...variants.map(({ rules }) => rules.changes ?? [])].some(rows => rows.some(bySlot));

/** With what its slot gives. Everything else it asks for stays. */
export const atSlot = <T extends Amounts>(effect: T, slot: NonNullable<HitHolder["slot"]>): T => !growsBySlot(effect) ? effect
  : withAmounts(effect, row => bySlot(row) && "amount" in row ? settledHit(row.amount as GrowingAmount, () => 0, { slot }) : undefined);
