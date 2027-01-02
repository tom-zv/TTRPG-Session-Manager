import type { PoolConnection } from "mysql2/promise";
import type { PcPlayState, PcSlotPoolId } from "shared/DTO/pcSheets/types.js";
import type { ReactionCost } from "shared/DTO/pcSheets/reactions.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { pcPoolSpent, pcPoolUsed } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { pcTrade } from "shared/domain/encounters/dnd5e/pcTrade.js";
import { costOf, type PaidReaction, reactionPayment } from "./pcReactionUse.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";
import type { PcSheetRow } from "./pcSheetModel.js";
import { commandOnLockedSheet } from "./pcSheetService.js";

type TradeRequest = Extract<DnD5eEncounterEvent, { type: "useTrade" }>["values"];

const createdCount = (play: PcPlayState | null, id: PcSlotPoolId) => play?.createdSlots?.[id] ?? 0;

/** Trades on the locked sheet and says what that is on the board. The caller has checked who may run this combatant and `spends`. */
export async function payForTrade(
  db: PoolConnection, viewer: PcSheetViewer, member: DnD5eEntityState, { targetId, command, spends }: TradeRequest, before: PcSheetRow,
) {
  const result = await commandOnLockedSheet(db, viewer, member.templateId, command, { row: before });
  const { locked, input, row } = result;
  const { authority } = input.context;
  const trade = pcTrade(input, command);
  if (!trade || authority.kind !== "live" || authority.instanceId !== targetId) throw new Error("The character changed. Review the trade and try again.");

  const { pools, costs } = reactionPayment(result);
  const gained: ReactionCost[] = input.calculated.pools.flatMap(pool => {
    // As the sheet counts them. What was spent beyond a maximum that fell since is put right on the way, and is nothing gained.
    const back = pcPoolUsed(input.play.spent, pool) - pcPoolUsed(row.play?.spent ?? {}, pool);
    return back > 0 ? [costOf(pool, back)] : [];
  });
  let created: PaidReaction["created"];
  if (command.kind === "convertSlot" && command.gain === "slot") {
    const poolId = command.slotPoolId as PcSlotPoolId;
    const [was, is] = [createdCount(input.play, poolId), createdCount(row.play, poolId)];
    if (is > was) {
      created = { poolId, before: was, after: is };
      // Whatever is cast with a slot of this level rests on the one that was made, so its pool is part of the trade unspent too.
      if (!pools.some(pool => pool.poolId === poolId)) {
        const stand = { spent: pcPoolSpent(input.play.spent, poolId), at: locked.row.spentAt[poolId] ?? null };
        // A lost class level can leave more spent than there are slots, which the trade puts right as it is stored.
        const spent = pcPoolSpent(row.play?.spent ?? {}, poolId);
        pools.push({ poolId, label: `Level ${poolId.slice("slot:".length)} spell slots`, before: stand, after: spent === stand.spent ? stand : { spent, at: row.playRevision } });
      }
      // Slots spent beyond what the level has now are put right on the way. That is nothing gained.
      gained.splice(0, gained.length, { kind: "slot", label: `level ${poolId.slice("slot:".length)} slot`, amount: is - was });
    }
  }

  // Everybody receives the mark, so it does not say what the turn went to.
  const events: DnD5eEncounterEvent[] = [
    { type: "sheetTrade", values: { targetId } },
    ...(spends ? [{ type: "setSpend", values: { targetId, kind: spends.kind, used: true } } as const] : [{ type: "privateWork", values: {} } as const]),
  ];
  const reaction: PaidReaction = {
    use: { name: trade.name, spell: false, costs, ...(gained.length && { gained }), ...(spends?.kind !== "reaction" && { took: spends?.kind ?? null }) },
    pools, ...(created && { created }),
  };
  // The kind keeps its type apart from that of a cast, which has everything else here and more.
  return { kind: "trade" as const, events, after: row, payment: { kind: "reaction" as const, reaction } };
}
