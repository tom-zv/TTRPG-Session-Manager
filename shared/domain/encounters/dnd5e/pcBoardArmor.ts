import type { PcBuild, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import { druidArmor } from "./pcDruid/projection.js";
import { trackedSpell } from "./pcWizard/bonuses.js";
import { wizardFeature } from "./pcWizard/features.js";
import { activeWizardForm } from "./pcWizard/shape.js";

/** A spell or a song can change this copy's AC without changing the saved template.
 * A War Wizard can be concentrating on a board spell with no private Play document. */
export function hasWizardArmor(build: PcBuild | null, play: PcPlayState | null, concentrating: boolean) {
  if (!build) return false;
  return !!(play && activeWizardForm(build, play)) || build.classes.some(entry =>
    ((concentrating || play && trackedSpell(play)) && wizardFeature(build, entry, "durableMagic"))
    || (play?.wizards?.some(row => row.classId === entry.id && row.singing) && wizardFeature(build, entry, "bladesong")));
}

export function pcBoardArmor(sheet: PcSheet) {
  const { authority } = sheet.context;
  return hasWizardArmor(sheet.build, sheet.play, authority.kind === "live" && authority.combat.isConcentrating)
    ? sheet.calculated.ac.total : druidArmor(sheet);
}
