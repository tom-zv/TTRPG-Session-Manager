import type { PoolConnection } from "mysql2/promise";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { pcPoolStored } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { druidChange } from "src/services/encounters/dnd5e/history/druidHistory.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";
import { commandOnLockedSheet } from "./pcSheetService.js";
import type { PoolFact } from "./pcReactionUse.js";

/** Only called inside the live board transaction, with the PC already locked, bound and authorized. */
export async function payForDruid(
  db: PoolConnection, viewer: PcSheetViewer, member: DnD5eEntityState,
  { targetId, command }: Extract<DnD5eEncounterEvent, { type: "useDruid" }>["values"],
) {
  const { templateId } = member;
  const { locked, input, row, druidVitals } = await commandOnLockedSheet(db, viewer, templateId, command, { druidLive: true });
  const authority = input.context.authority;
  if (authority.kind !== "live" || authority.instanceId !== targetId || !druidVitals
    || member.currentHp !== authority.vitals.currentHp || (member.tempHp ?? 0) !== authority.vitals.tempHp) {
    throw new Error("The Druid's form or board changed. Review the action.");
  }
  const { currentHp, tempHp, reaction } = druidVitals;
  const events: DnD5eEncounterEvent[] = [];
  if (tempHp !== undefined) events.push({ type: "setTempHp", values: { targetId, tempHp } });
  if (currentHp !== undefined) events.push({ type: "heal", values: { targetId, amount: currentHp - member.currentHp } });
  if (reaction) events.push({ type: "setReactionUsed", values: { targetId, used: true } });
  const pools: PoolFact[] = [];
  for (const pool of input.calculated.pools) {
    const before = pcPoolStored(input.play.spent, pool);
    const after = pcPoolStored(row.play?.spent ?? {}, pool);
    if (before === after) continue;
    pools.push({
      poolId: pool.id, label: pool.label,
      before: { spent: before, at: locked.row.spentAt[pool.id] ?? null }, after: { spent: after, at: row.playRevision },
    });
  }
  // Keep these private. The locked command can change several classes on the same write, even if a pool didn't move.
  return { events, change: druidChange(templateId, targetId, locked.row, row, pools), before: locked.row, after: row };
}
