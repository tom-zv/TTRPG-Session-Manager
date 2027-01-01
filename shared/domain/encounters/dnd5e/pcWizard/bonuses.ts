import type { PcBuild, PcSheetAuthority } from "shared/DTO/pcSheets/types.js";
import type { PcBoardChanges } from "../pcArmor.js";
import { isWizard, wizardFeature } from "./features.js";

/** What the board adds to the character's numbers. Durable Magic counts here: it lasts as long as the Concentration. */
export function pcBoardChanges(build: PcBuild, authority: PcSheetAuthority): PcBoardChanges | undefined {
  if (authority.kind !== "live") return undefined;
  const { isConcentrating, changes = [], typedAc } = authority.combat;
  const durable = isConcentrating ? build.classes.filter(isWizard).flatMap(entry => wizardFeature(build, entry, "durableMagic") ?? []) : [];
  return { changes: [...durable.map(({ name }) => ({ source: name, rows: [{ kind: "add" as const, to: "ac" as const, amount: 2 }, { kind: "add" as const, to: "save" as const, amount: 2 }] })), ...changes], typed: typedAc };
}
