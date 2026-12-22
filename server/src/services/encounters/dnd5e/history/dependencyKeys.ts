import { countsEveryTurn } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { isExtraTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { SlotId } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { EffectDuration, EffectTiming } from "shared/DTO/effects/types.js";
import type { ActionRecord } from "./actionRecord.js";

type Boundary = EffectTiming["boundary"];

/** What a timed effect waits for. A duration in rounds passes only at main turns. `timing` stands for
 * every turn, as in older rows, which did not tell them apart. */
export function timingKey(instanceId: number | string, boundary: Boundary, duration?: EffectDuration) {
  return `linkEdit:${duration && !countsEveryTurn(duration) ? "round" : "timing"}:${instanceId}:${boundary}`;
}

/** What a turn boundary counts for one member. */
export function boundaryKeys(slotId: SlotId, instanceId: number, boundary: Boundary) {
  const keys = [`linkEdit:timing:${instanceId}:${boundary}`];
  if (!isExtraTurn(slotId)) keys.push(`linkEdit:round:${instanceId}:${boundary}`);
  return keys;
}

/** Which passing turns of a dead anchor an effect counts. Every row that writes `anchor` for a member
 * also writes `known`, so an older row, which could not say, is told apart. */
export const anchorKeys = {
  main: (id: number) => `linkEdit:anchor:${id}`,
  known: (id: number) => `linkEdit:anchorKnown:${id}`,
  /** Counts at the second position too. */
  extra: (id: number) => `linkEdit:anchorExtra:${id}`,
  /** Holds a record from before blank turns were marked, which compares stored numbers. */
  numeric: (id: number) => `linkEdit:anchorNumeric:${id}`,
};

/** An older anchor may have counted either way, so it stands for all of them. */
export function writesOf({ writeKeys }: Pick<ActionRecord, "writeKeys">): Set<string> {
  const writes = new Set(writeKeys);
  for (const key of writeKeys) {
    const id = Number(/^linkEdit:anchor:(\d+)$/.exec(key)?.[1] ?? NaN);
    if (Number.isNaN(id) || writes.has(anchorKeys.known(id))) continue;
    writes.add(anchorKeys.extra(id)).add(anchorKeys.numeric(id));
  }
  return writes;
}
