import type { PoolConnection } from "mysql2/promise";
import type { EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { pcIncapacitated } from "shared/domain/encounters/dnd5e/pcConditions.js";
import { markCopy, markEffect } from "shared/domain/encounters/dnd5e/pcRangerMark.js";
import { huntersMarks } from "./pcRangerMarkModel.js";
import { reactionPayment } from "./pcReactionUse.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";
import type { PcSheetRow } from "./pcSheetModel.js";
import { commandOnLockedSheet } from "./pcSheetService.js";

/** Pays for the cast and says what it does to the board. The caller has checked the caster, the quarry and `replaces`. */
export async function payForMark(
  db: PoolConnection, viewer: PcSheetViewer, member: DnD5eEntityState,
  { targetId, command, quarryId, replaces }: Extract<DnD5eEncounterEvent, { type: "useMark" }>["values"], before: PcSheetRow,
) {
  const { locked, input, row, inventory, currentHp, castLevel, wizardBoard } =
    await commandOnLockedSheet(db, viewer, member.templateId, command, { row: before, markLive: true });
  const { authority } = input.context;
  if (authority.kind !== "live" || authority.instanceId !== targetId || castLevel === undefined
    || inventory || wizardBoard || currentHp !== locked.currentHp) throw new Error("The character changed. Review the cast and try again.");
  const { currentHp: hp, exhaustion, conditions } = member;
  if (pcIncapacitated({ currentHp: hp, exhaustion: exhaustion ?? 0, conditions: conditions ?? [] })) {
    throw new Error("A character who cannot concentrate cannot cast this.");
  }
  let effect: EffectChange = { type: "endConcentration", instanceId: targetId };
  if (quarryId !== undefined) {
    const copy = markCopy(await huntersMarks(db, before.build), command);
    if (!copy) throw new Error("Only Hunter's Mark takes a quarry.");
    effect = { type: "apply", source: targetId, preset: markEffect(castLevel, copy.printing), targets: [{ instanceId: quarryId }],
      cast: { name: "huntersMark", printing: copy.printing }, ...(replaces && { concentration: "replace", replaces }) };
  }
  return { events: [{ type: "effect", values: effect }] satisfies DnD5eEncounterEvent[], effect, after: row, payment: { kind: "mark" as const, pools: reactionPayment({ locked, input, row }).pools } };
}
