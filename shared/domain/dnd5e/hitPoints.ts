import type { StatCard } from "./armorClass.js";
import { once } from "./reasons.js";
import { isHitPointChange, type HitPointChange, type StatChange } from "./statChange.js";

// The one place that adds up the Hit Point maximum. `maxHp` is always a creature's own, as it is stored. `fullHp` is the
// maximum in use, with what runs on the creature, and is never stored or added to.

/** Something that raises the maximum now. An effect that has ended is not one. */
export interface HitPointReason {
  /** As the reader may see it. */
  source: string;
  /** What counts once: the spell, the feature. Absent: every reason counts beside the others. */
  id?: string;
  rows: readonly StatChange[];
}

export interface HitPoints {
  /** `total` is the maximum in use, and `base` its own. */
  card: StatCard;
  /** The part of it that raises current Hit Points too, as it begins. */
  current: number;
}

const sum = (rows: readonly HitPointChange[]) => rows.reduce((total, { amount }) => total + (typeof amount === "number" ? amount : 0), 0);

/** `reasons`: in the order in which they began. */
export function hitPoints(maxHp: number, reasons: readonly HitPointReason[]): HitPoints {
  const calls: StatCard["calls"] = [], lost: StatCard["lost"] = [];
  const parts = reasons.flatMap(({ source, id, rows }) => {
    const own = rows.filter(isHitPointChange), settled = own.filter(({ amount }) => typeof amount === "number");
    for (const { amount } of own) if (typeof amount === "object") calls.push({ source, when: "ask" in amount ? `plus ${amount.ask}` : "nobody has said how much" });
    return settled.length ? [{ source, id, amount: sum(settled), current: sum(settled.filter(row => row.current)) }] : [];
  });
  const counted = once(parts, part => part.id ?? part, part => part.amount, ({ source }, why) => lost.push({ source, why }), () => true);
  return {
    card: {
      total: maxHp + counted.reduce((total, { amount }) => total + amount, 0), base: { source: "Own maximum", total: maxHp },
      counts: counted.map(({ source, amount }) => ({ source, amount })), calls, lost,
    },
    current: counted.reduce((total, { current }) => total + current, 0),
  };
}
