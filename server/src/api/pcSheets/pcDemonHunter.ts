import type { PcBuild, PcBuildSave } from "shared/DTO/pcSheets/types.js";
import { holdsDemonHunter } from "shared/domain/encounters/dnd5e/pcClassPrintings.js";
import { demonHunterSubclass, directDemonHunter } from "shared/domain/encounters/dnd5e/pcSubclasses.js";
import { ValidationError } from "src/api/HttpErrors.js";
import type { BuildResolver } from "./pcBuildResolver.js";

function refuse(path: string, message: string): never {
  throw new ValidationError("Invalid character build.", [{ path, message }]);
}

/** Use resolved links and the locked availability. A legacy loan or blank can stay without a new decision. */
export async function checkDemonHunter(
  resolver: BuildResolver, stored: PcBuild | null, build: PcBuild, save: PcBuildSave, available: number,
) {
  let starts = false;
  for (const [index, entry] of build.classes.entries()) {
    const previous = stored?.classes.find(row => row.id === entry.id);
    const parent = entry.origin.catalogId;
    const id = entry.subclass?.catalogId;
    const added = parent !== previous?.origin.catalogId;
    const changed = id !== previous?.subclass?.catalogId || !!entry.subclass !== !!previous?.subclass;
    if (!added && !changed) continue;
    const path = `build.classes.${index}.subclass`;
    const option = id === undefined ? null : await resolver.option(id);
    // A fresh link has the server's printing mark. Older characters may still need a catalog lookup.
    const hero = parent && (holdsDemonHunter(entry) || (!added && holdsDemonHunter(entry, await resolver.ownedDetail(parent))));
    if (!hero) {
      if (option && demonHunterSubclass(option)) refuse(path, "Choose the Demon Hunter class for this subclass.");
      continue;
    }
    if (!added && !entry.subclass && previous?.subclass) {
      // Old borrowed choices can be removed, including by Undo. A hidden fixed choice is still fixed.
      const old = previous.subclass.catalogId;
      const held = old && await resolver.ownedDetail(old);
      if (!old || (held && !demonHunterSubclass(held))) continue;
    }
    const revision = save.build.classes[index].subclass?.catalogRevision;
    if (!option || !directDemonHunter(option, parent) || (revision !== undefined && revision !== option.revision)) {
      refuse(path, "Demon Hunter requires its own printed subclass from creation.");
    }
    if (added) starts = true;
  }
  if (starts && available < 3 && !save.earlyDemonHunter) {
    refuse("earlyDemonHunter", "Confirm DM permission to start a Demon Hunter below level 3.");
  }
  if (!starts && save.earlyDemonHunter) refuse("earlyDemonHunter", "Review the Demon Hunter start again.");
}
