import type { PcCalculatedAttack, PcCalculatedSheet, PcSheet } from "shared/DTO/pcSheets/types.js";
import { isPcWeaponReplaced, pcUpdatedWeaponCopy } from "shared/domain/encounters/dnd5e/pcItemEffects.js";
import { calculatePcSheetPreview } from "shared/domain/encounters/dnd5e/pcResources.js";

const numbers = ({ rollValue, damageValues }: PcCalculatedAttack) =>
  [`${typeof rollValue === "number" && rollValue >= 0 ? "+" : ""}${rollValue} to hit`, damageValues[0]?.expression].filter(Boolean).join(", ");
/** With what else a new link changes. */
const weapon = (attack: PcCalculatedAttack) => [[numbers(attack), attack.damageValues[0]?.type].filter(Boolean).join(" "), attack.range].filter(Boolean).join(", ");

/**
 * What Update attack would change on the attack of a Gear row: one added before attacks followed their item, when its numbers
 * differ from those it would have if it did, or one that follows the item the row was linked to before (`replaced`).
 * Both sides come from the whole sheet, so a pact or dedicated weapon mark or a passing effect on both is no difference.
 */
export function outdatedWeaponCopy(
  sheet: PcSheet, { id, stored }: PcCalculatedSheet["suggestedAttacks"][number],
): { saved: string; current: string; replaced: boolean } | undefined {
  const copy = sheet.build.attacks.find(attack => attack.id === id);
  const update = copy && pcUpdatedWeaponCopy(copy, stored);
  if (!copy || update === copy) return undefined;
  const build = { ...sheet.build, attacks: sheet.build.attacks.map(attack => attack === copy ? update! : attack) };
  const shown = sheet.calculated.attacks.find(attack => attack.id === id);
  const updated = calculatePcSheetPreview({ ...sheet, build }).attacks.find(attack => attack.id === id);
  if (!shown || !updated) return undefined;
  const replaced = isPcWeaponReplaced(copy, stored);
  const [saved, current] = [shown, updated].map(replaced ? weapon : numbers);
  return !replaced && saved === current ? undefined : { saved, current, replaced };
}
