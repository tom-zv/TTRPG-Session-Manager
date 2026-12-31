import type { PcBuild, PcCalculatedSheet, PcSheetAuthority } from "shared/DTO/pcSheets/types.js";
import { isWizard, wizardFeature } from "./features.js";

/** Durable Magic reads the board's Concentration. Applied to the Play projection, never the stat block used by Build. */
export function wizardBonuses(calculated: PcCalculatedSheet, build: PcBuild, authority: PcSheetAuthority): PcCalculatedSheet {
  if (authority.kind !== "live" || !authority.combat.isConcentrating) return calculated;
  for (const entry of build.classes.filter(isWizard)) {
    const durable = wizardFeature(build, entry, "durableMagic");
    if (!durable) continue;
    calculated.ac.total += 2;
    for (const save of Object.values(calculated.saves)) {
      save.derived += 2;
      if (typeof save.total === "number") save.total += 2;
      save.granted = (save.granted ?? 0) + 2;
      save.grantedBy = [...save.grantedBy ?? [], { source: durable.name, amount: 2 }];
    }
  }
  return calculated;
}
