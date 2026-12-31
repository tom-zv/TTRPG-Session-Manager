import type { PcBuild, PcPlayState, PcSheet } from "shared/DTO/pcSheets/types.js";
import { druidArmor } from "./pcDruid/projection.js";
import { wizardFeature } from "./pcWizard/features.js";
import { activeWizardForm } from "./pcWizard/shape.js";

/** A Beast's body, or a War Wizard concentrating on a board spell, changes this copy's AC without changing the saved template. */
export function hasWizardArmor(build: PcBuild | null, play: PcPlayState | null, concentrating: boolean) {
  return !!build && (!!(play && activeWizardForm(build, play))
    || concentrating && build.classes.some(entry => wizardFeature(build, entry, "durableMagic")));
}

export function pcBoardArmor(sheet: PcSheet) {
  const { authority } = sheet.context;
  return hasWizardArmor(sheet.build, sheet.play, authority.kind === "live" && authority.combat.isConcentrating)
    ? sheet.calculated.ac.total : druidArmor(sheet);
}
