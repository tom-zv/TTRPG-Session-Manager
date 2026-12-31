import type { PoolConnection } from "mysql2/promise";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { artificerBoardAction, artificerReactionName } from "shared/domain/encounters/dnd5e/artificer/board.js";
import type { PcSheetRow } from "./pcSheetModel.js";
import { reactionPayment, type PaidReaction } from "./pcReactionUse.js";
import { ownerReaction } from "./artificerReaction.js";
import { spentArtificerCharge } from "./artificerCharges.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";
import { commandOnLockedSheet } from "./pcSheetService.js";

/** The executor authorizes the request and each resulting event in the same locked transaction. */
export async function payForArtificer(
  db: PoolConnection, viewer: PcSheetViewer, member: DnD5eEntityState,
  { targetId, command }: Extract<DnD5eEncounterEvent, { type: "useArtificer" }>["values"], before: PcSheetRow,
) {
  if (!artificerBoardAction(command.action)) throw new Error("Choose a live Artificer action.");
  const { templateId } = member;
  const { locked, input, row, inventory, artificerVitals } = await commandOnLockedSheet(db, viewer, templateId, command, { artificerLive: true, row: before });
  const { authority } = input.context;
  if (authority.kind !== "live" || authority.instanceId !== targetId || !artificerVitals
    || member.currentHp !== input.vitals.currentHp || (member.tempHp ?? 0) !== input.vitals.tempHp) {
    throw new Error("The live character changed. Review the action.");
  }
  const events: DnD5eEncounterEvent[] = [];
  let reaction: PaidReaction | undefined;
  if ("tempHp" in artificerVitals) {
    events.push({ type: "setTempHp", values: { targetId, tempHp: artificerVitals.tempHp } });
  } else {
    const name = artificerReactionName(command.action);
    if (!name || authority.combat.reactionSpent || !row.play) throw new Error("The reaction is unavailable.");
    const { costs, pools, monk } = reactionPayment({ locked, input, row });
    const charge = inventory && "rowId" in command.action
      ? spentArtificerCharge(command.action.rowId, locked.inventory.items, inventory.items) : undefined;
    if (charge) costs.push({ kind: "pool", label: "Charge", amount: 1 });
    const artificer = ownerReaction(input.play, row.play, input.revisions.build, charge);
    const use = { name, spell: false, costs };
    reaction = { use, pools, artificer, ...(monk && { monk }) };
    events.push({ type: "namedReaction", values: { targetId, ...(!member.hidden && { use }) } });
    const hp = artificerVitals.currentHp;
    if (hp !== undefined && hp > member.currentHp) events.push({ type: "heal", values: { targetId, amount: hp - member.currentHp } });
  }
  const payment = reaction ? { kind: "reaction" as const, reaction } : { kind: "field" as const };
  return { events, after: row, payment };
}
