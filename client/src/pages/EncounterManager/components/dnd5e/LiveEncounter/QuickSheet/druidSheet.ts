import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { paladinOf } from "shared/domain/encounters/dnd5e/pcPaladin/traits.js";
import { hasPcConditionExpired, pcShownVitals } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { isWizard } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { calculatePcSheetPreview } from "shared/domain/encounters/dnd5e/pcResources.js";
import { artificerOf } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import { pcFormUser } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { wornGuardian } from "shared/domain/encounters/dnd5e/pcDruid/guardian.js";

/** Quick sheets don't refetch on a hit or a turn. Use what the player sees when previewing a combined payment. */
export function liveDruid(sheet: PcSheet, encounterId: number, entity?: DnD5eEntity) {
  const { authority } = sheet.context;
  const exhaustionChanged = entity?.exhaustion !== undefined && entity.exhaustion !== sheet.vitals.exhaustion;
  const wizard = sheet.build.classes.some(isWizard);
  const paladin = !!paladinOf(sheet.build);
  if (!entity || sheet.entity.templateId !== entity.templateId || authority.kind !== "live" || authority.encounterId !== encounterId) return sheet;
  const movement = (current: PcSheet): PcSheet => entity.liveSpeeds ? {
    ...current, calculated: { ...current.calculated, speeds: entity.liveSpeeds, speedCard: entity.speedCard },
  } : current;
  // A second copy of a character has speeds of its own. The rest of the sheet belongs to the bound one.
  if (authority.instanceId !== entity.instanceId) return movement(sheet);
  if (!exhaustionChanged && !wizard && !paladin && !sheet.ranger?.beasts && !sheet.ranger?.drake && !artificerOf(sheet.build) && !pcFormUser(sheet.build,
      !!wornGuardian(sheet.inventory.items, sheet.play.druid) || sheet.play.druid?.shape?.form === "guardian")) return movement(sheet);
  const { currentHp, maxHp, tempHp, exhaustion, conditions } = entity;
  const now = Date.now();
  const own = { currentHp, maxHp, tempHp: tempHp ?? 0, exhaustion: exhaustion ?? sheet.vitals.exhaustion,
    conditions: (conditions ?? []).flatMap(row => row.carry && !hasPcConditionExpired(row.carry, now) ? [row.carry] : []) };
  const combat = { ...authority.combat, isConcentrating: entity.isConcentrating, conditions: conditions?.filter(row => !row.carry) ?? null };
  const live = { ...authority, vitals: own, combat }, vitals = pcShownVitals(own, combat.changes);
  const shown = { ...sheet, vitals, context: { ...sheet.context, authority: live } };
  if (exhaustionChanged || wizard || paladin) shown.calculated = calculatePcSheetPreview(shown);
  return movement(shown);
}
