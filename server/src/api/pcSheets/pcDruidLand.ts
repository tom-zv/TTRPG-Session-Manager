import type { PcAcquireEntity, PcBuild, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import type { PcDruidLand } from "shared/DTO/pcSheets/druid.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { pcDruid } from "shared/domain/encounters/dnd5e/pcDruid/rules.js";
import { druidTerrain, landChoices } from "shared/domain/encounters/dnd5e/pcDruid/land.js";
import { pcTotalLevel } from "shared/domain/encounters/dnd5e/pcLevels.js";
import { ValidationError } from "../HttpErrors.js";
import type { BuildResolver } from "./pcBuildResolver.js";

export function landAtRest(command: PcSheetCommand) {
  return command.kind === "rest" && command.rest.kind === "long" && command.rest.completed ? command.rest.druidLand : undefined;
}

/** Apply only the selected package. The Build resolver removes the previous branch's own spells and defense. */
export async function acquireDruidLand(resolver: BuildResolver, build: PcBuild, entity: PcAcquireEntity, name: PcDruidLand) {
  const druid = pcDruid(build);
  const id = druid?.entry.subclass?.catalogId;
  const option = id && await resolver.option(id);
  const land = druid && option && landChoices(druid, option).find(row => row.name === name);
  if (!druid || !option || !land) throw new ValidationError("That Circle of the Land choice is unavailable.");
  if (druidTerrain(druid)?.name === name) return;
  const classId = druid.entry.id;
  const selections = [{ key: "branch.spell-package", selections: [{ key: land.id, label: land.label }] }];
  const { lines } = resolveAcquirePlan(option, { build, entity, selections, classId, characterLevel: pcTotalLevel(build) });
  const keys = lines.flatMap(({ key, apply }) => {
    const branch = apply?.kind === "spell" ? apply.spell.branch : apply?.kind === "defense" ? apply.branch : undefined;
    return branch?.groupId === "spell-package" && branch.alternativeId === land.id ? [key] : [];
  });
  resolver.useStored(build);
  const next = await resolver.acquire({ build, entity }, { optionId: option.id, classId, selections, keys }, "rest.druidLand");
  return { ...next, build: await resolver.leftOutMarks(build, next.build) };
}
