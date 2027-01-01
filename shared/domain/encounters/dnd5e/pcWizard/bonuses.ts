import type { PcBuild, PcCalculatedSheet, PcSheetAuthority } from "shared/DTO/pcSheets/types.js";
import type { PcBoardChanges } from "../pcArmor.js";
import { isWizard, wizardFeature } from "./features.js";

/** What the board adds to the character's numbers. Durable Magic counts here: it lasts as long as the Concentration. */
export function pcBoardChanges(build: PcBuild, authority: PcSheetAuthority): PcBoardChanges | undefined {
  if (authority.kind !== "live") return undefined;
  const { isConcentrating, changes = [], typedAc } = authority.combat;
  const durable = isConcentrating ? build.classes.filter(isWizard).flatMap(entry => wizardFeature(build, entry, "durableMagic") ?? []) : [];
  return { changes: [...durable.map(({ name }) => ({ source: name, rows: [{ kind: "add" as const, to: "ac" as const, amount: 2 }] })), ...changes], typed: typedAc };
}

/** Durable Magic reads the board's Concentration. Applied to the Play projection, never the stat block used by Build. */
export function wizardBonuses(calculated: PcCalculatedSheet, build: PcBuild, authority: PcSheetAuthority): PcCalculatedSheet {
  if (authority.kind !== "live" || !authority.combat.isConcentrating) return calculated;
  for (const entry of build.classes.filter(isWizard)) {
    const durable = wizardFeature(build, entry, "durableMagic");
    if (!durable) continue;
    for (const save of Object.values(calculated.saves)) {
      save.derived += 2;
      if (typeof save.total === "number") save.total += 2;
      save.granted = (save.granted ?? 0) + 2;
      save.grantedBy = [...save.grantedBy ?? [], { source: durable.name, amount: 2 }];
    }
  }
  return calculated;
}
