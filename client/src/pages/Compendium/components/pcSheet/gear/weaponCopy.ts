import type { PcCalculatedAttack, PcCalculatedSheet, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcUpdatedWeaponCopy } from "shared/domain/encounters/dnd5e/pcItemEffects.js";
import { calculatePcSheetPreview } from "shared/domain/encounters/dnd5e/pcResources.js";

const numbers = ({ rollValue, damageValues }: PcCalculatedAttack) =>
  [`${typeof rollValue === "number" && rollValue >= 0 ? "+" : ""}${rollValue} to hit`, damageValues[0]?.expression].filter(Boolean).join(", ");

/**
 * The numbers of an attack added before attacks followed their item, and those it would have if it did, when they differ.
 * Both come from the whole sheet, so a pact or dedicated weapon mark or a passing effect on both is no difference.
 */
export function outdatedWeaponCopy(
  sheet: PcSheet, { id, stored }: PcCalculatedSheet["suggestedAttacks"][number],
): { saved: string; current: string } | undefined {
  const copy = sheet.build.attacks.find(attack => attack.id === id);
  if (!copy || copy.followsItem || copy.roll.kind !== "attack") return undefined;
  const build = { ...sheet.build, attacks: sheet.build.attacks.map(attack => attack === copy ? pcUpdatedWeaponCopy(copy, stored) : attack) };
  const shown = sheet.calculated.attacks.find(attack => attack.id === id);
  const updated = calculatePcSheetPreview({ ...sheet, build }).attacks.find(attack => attack.id === id);
  if (!shown || !updated) return undefined;
  const [saved, current] = [numbers(shown), numbers(updated)];
  return saved === current ? undefined : { saved, current };
}
