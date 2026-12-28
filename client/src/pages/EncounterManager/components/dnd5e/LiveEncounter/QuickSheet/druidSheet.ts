import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { artificerOf } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { pcFormUser } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { wornGuardian } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";

/** Quick sheets don't refetch on a hit or a turn. Use what the player sees when previewing a combined payment. */
export function liveDruid(sheet: PcSheet, encounterId: number, entity?: DnD5eEntity, ownTurn?: boolean) {
  const { authority } = sheet.context;
  if (!entity || authority.kind !== "live" || authority.encounterId !== encounterId || authority.instanceId !== entity.instanceId
    || (!artificerOf(sheet.build) && !pcFormUser(sheet.build,
      !!wornGuardian(sheet.inventory.items, sheet.play.druid) || sheet.play.druid?.shape?.form === "guardian"))) return sheet;
  const { currentHp, maxHp, tempHp, exhaustion, reactionUsed, conditions } = entity;
  const vitals = { ...sheet.vitals, currentHp, maxHp, tempHp: tempHp ?? 0, exhaustion: exhaustion ?? sheet.vitals.exhaustion,
    conditions: (conditions ?? []).flatMap(row => row.carry ?? []) };
  const combat = { ...authority.combat, reactionUsed, conditions: conditions?.filter(row => !row.carry) ?? null };
  const live = { ...authority, vitals, combat, druidTurn: ownTurn ?? authority.druidTurn };
  return { ...sheet, vitals, context: { ...sheet.context, authority: live } };
}
