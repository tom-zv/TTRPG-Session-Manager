import type { PcPlayState, PcPoolId, PcPoolView } from "shared/DTO/pcSheets/types.js";

export function setSpentCount(spent: PcPlayState["spent"], poolId: PcPoolId, count: number): void {
  if (count > 0) spent[poolId] = count;
  else delete spent[poolId];
}

/** Writes a pool's count, which replaces any count it still read from its key before a link (`legacyId`). */
export function setPoolSpent(spent: PcPlayState["spent"], pool: Pick<PcPoolView, "id" | "legacyId">, count: number): void {
  setSpentCount(spent, pool.id, count);
  if (pool.legacyId !== undefined) delete spent[pool.legacyId];
}
