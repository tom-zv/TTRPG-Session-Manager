import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { mayKeepCompanionTurn } from "shared/domain/encounters/dnd5e/pcRangerBeast.js";
import { hasPcConditionExpired } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { isWizard } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { calculatePcSheetPreview } from "shared/domain/encounters/dnd5e/pcResources.js";
import { artificerOf } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { pcFormUser } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { wornGuardian } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";

/** Quick sheets don't refetch on a hit or a turn. Use what the player sees when previewing a combined payment. */
export function liveDruid(sheet: PcSheet, encounterId: number, entity?: DnD5eEntity, ownTurn?: boolean, reactionSpent?: boolean) {
  const { authority } = sheet.context;
  const wizard = sheet.build.classes.some(isWizard);
  const paladin = paladinOf(sheet.build);
  if (!entity || sheet.entity.templateId !== entity.templateId || authority.kind !== "live" || authority.encounterId !== encounterId || authority.instanceId !== entity.instanceId
    || (!wizard && !paladin && !sheet.ranger?.beasts && !sheet.ranger?.drake && !artificerOf(sheet.build) && !pcFormUser(sheet.build,
      !!wornGuardian(sheet.inventory.items, sheet.play.druid) || sheet.play.druid?.shape?.form === "guardian"))) return sheet;
  const { currentHp, maxHp, tempHp, exhaustion, conditions } = entity;
  const now = Date.now();
  const vitals = { ...sheet.vitals, currentHp, maxHp, tempHp: tempHp ?? 0, exhaustion: exhaustion ?? sheet.vitals.exhaustion,
    conditions: (conditions ?? []).flatMap(row => row.carry && !hasPcConditionExpired(row.carry, now) ? [row.carry] : []) };
  const combat = { ...authority.combat, ...((paladin || mayKeepCompanionTurn(sheet.build, sheet.play)) && ownTurn !== undefined && { ownTurn }), ...(reactionSpent !== undefined && { reactionSpent }), isConcentrating: entity.isConcentrating, conditions: conditions?.filter(row => !row.carry) ?? null };
  const live = { ...authority, vitals, combat, druidTurn: ownTurn ?? authority.druidTurn };
  const shown = { ...sheet, vitals, context: { ...sheet.context, authority: live } };
  if (wizard || paladin) shown.calculated = calculatePcSheetPreview(shown);
  return shown;
}
