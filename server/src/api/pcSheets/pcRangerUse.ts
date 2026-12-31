import type { PoolConnection } from "mysql2/promise";
import type { EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { pcIncapacitated } from "shared/domain/encounters/dnd5e/pcConditions.js";
import { hauntEffect, winterCast } from "shared/domain/encounters/dnd5e/pcWinterWalker.js";
import { markCopy, markEffect } from "shared/domain/encounters/dnd5e/pcRangerMark.js";
import { FOE_SLAYER_LEVEL, hasFoeSlayer } from "shared/domain/encounters/dnd5e/pcRangerFocus.js";
import { reactionPayment } from "./pcReactionUse.js";
import type { PcSheetViewer } from "./pcSheetAccess.js";
import { readRangerPrintings, type PcSheetRow } from "./pcSheetModel.js";
import { commandOnLockedSheet } from "./pcSheetService.js";

/** Pays for the cast and says what it does to the board. The caller has checked the caster, the quarry and `replaces`. */
export async function payForMark(
  db: PoolConnection, viewer: PcSheetViewer, member: DnD5eEntityState,
  { targetId, command, quarryId, replaces }: Extract<DnD5eEncounterEvent, { type: "useMark" }>["values"], before: PcSheetRow,
) {
  const { locked, input, row, inventory, currentHp, castLevel, takesConcentration, wizardBoard, winterTempHp } =
    await commandOnLockedSheet(db, viewer, member.templateId, command, { row: before, markLive: true });
  const { authority } = input.context;
  if (authority.kind !== "live" || authority.instanceId !== targetId || castLevel === undefined
    || inventory || wizardBoard || currentHp !== locked.currentHp
    || (member.tempHp ?? 0) !== authority.vitals.tempHp) throw new Error("The character changed. Review the cast and try again.");
  const { currentHp: hp, exhaustion, conditions } = member;
  if (pcIncapacitated({ currentHp: hp, exhaustion: exhaustion ?? 0, conditions: conditions ?? [] })) {
    throw new Error("A character who cannot concentrate cannot cast this.");
  }
  // The locked cast decides whether anything ends, not the request.
  if (!takesConcentration) throw new Error(quarryId === undefined ? "This cast ends no concentration." : "Only Hunter's Mark takes a quarry.");
  // A quarry off the board leaves a concentration that is no mark to the table, as an ordinary cast does.
  let effect: EffectChange | undefined = replaces && { type: "endConcentration", instanceId: targetId };
  const copy = markCopy(input.huntersMarks, command);
  if (quarryId === undefined) {
    if (copy && !command.noQuarry) throw new Error("Choose a quarry, or say that it is not on the board.");
  } else {
    if (!copy) throw new Error("Only Hunter's Mark takes a quarry.");
    const slayer = !!before.build?.classes.some(entry => entry.level >= FOE_SLAYER_LEVEL) && hasFoeSlayer(before.build, await readRangerPrintings(db));
    effect = { type: "apply", source: targetId, preset: markEffect(castLevel, copy.printing, slayer ? "1d10" : "1d6", !!winterCast(input, command)), targets: [{ instanceId: quarryId }],
      cast: { name: "huntersMark", printing: copy.printing }, ...(replaces && { concentration: "replace", replaces }) };
  }
  const events: DnD5eEncounterEvent[] = [];
  if (effect) events.push({ type: "effect", values: effect });
  if (winterTempHp !== undefined) events.push({ type: "setTempHp", values: { targetId, tempHp: winterTempHp } });
  // An operation has to change the board. The sheet's own cast pays for one that does not.
  if (!events.length) throw new Error("This cast changes nothing on the board. Review it and try again.");
  // The board shows the form beside the spell it lasts for, so without a mark there it stays at the table.
  const form: EffectChange | undefined = quarryId !== undefined && command.winter?.haunt !== undefined
    ? { type: "apply", source: targetId, preset: hauntEffect, targets: [{ instanceId: targetId }] } : undefined;
  return { events, effect, form, after: row, payment: { kind: "mark" as const, pools: reactionPayment({ locked, input, row }).pools } };
}
