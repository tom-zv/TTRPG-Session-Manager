import { canRestoreWorkshop, type ArtificerReaction } from "src/api/pcSheets/artificerReaction.js";
import type { ActionRecord } from "./actionRecord.js";
import type { FieldReplay, ReplayField } from "./fieldReplay.js";
import type { ReversalContext } from "./planReversal.js";

interface Decision {
  operationId: string;
  entityId: number;
  change: ArtificerReaction;
  payment: ReplayField;
}

/** Last cast, companion list and each charged copy have independent histories.
 * Share the payment with the other journals of this reaction. */
export function planArtificerPayments(
  { artificerOf, mayReadCast }: ReversalContext, ordered: readonly ActionRecord[], replay: FieldReplay,
) {
  const groups = new Map<string, Decision[]>();
  for (const { operationId, sheetUse } of ordered) {
    if (!sheetUse?.artificer) continue;
    const { entityId, artificer } = sheetUse;
    if (!mayReadCast?.(entityId)) return "forbidden";
    const { owner } = artificer;
    const field = !owner ? "cast" : owner.charge ? "charge:" + owner.charge.rowId
      : owner.companions ? "companions" : "pool:" + operationId;
    const key = `${entityId}/${field}`;
    const group = groups.get(key) ?? [];
    const payment = replay.payment(entityId, operationId);
    if (replay.previous?.keptArtificer?.includes(operationId)) payment.kept = true;
    if (group.length) payment.pair(group[0].payment);
    group.push({ operationId, entityId, change: artificer, payment });
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const { entityId, payment } = group[0];
    const stand = artificerOf?.(entityId);
    if (!stand) return "forbidden";
    payment.check(canRestoreWorkshop(stand, group.map(entry => entry.change), replay.redo));
  }
  return () => new Set([...groups.values()].flat().filter(entry => entry.payment.kept).map(entry => entry.operationId));
}
