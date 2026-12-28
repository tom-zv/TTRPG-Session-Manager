import type { PcSheet, PcSheetCommand } from "shared/DTO/pcSheets/types.js";
import { pcAcquireEntity } from "shared/domain/encounters/dnd5e/pcAcquire/traits.js";
import { resolveAcquirePlan } from "shared/domain/encounters/dnd5e/pcAcquire/plan.js";
import { wizardClass, wizardFeature } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { stoneAnswers, type StoneChange } from "shared/domain/encounters/dnd5e/pcWizard/stone.js";
import type { BuildResolver } from "./pcBuildResolver.js";

export function writesStone(command: PcSheetCommand) {
  if (command.kind !== "wizard") return false;
  const { action } = command;
  return action.kind === "stone" || action.kind === "lendStone" || action.kind === "takeStone" || (action.kind === "masterStone" && !action.slot);
}

/** The player supplies only the desired benefits. Acquire and release the corresponding owned traits exactly as Build does. */
export async function resolveStone(resolver: BuildResolver, sheet: PcSheet, { classId, benefits }: StoneChange) {
  const { build } = sheet;
  const entry = wizardClass(build, classId);
  const stone = entry && wizardFeature(build, entry, "stone");
  const option = stone?.source.catalogId && await resolver.option(stone.source.catalogId);
  if (!entry || !stone || !option || option.origin !== "imported" || option.metadata.wizardRule !== "stone") return;
  resolver.useStored(build);
  const entity = pcAcquireEntity(sheet.entity);
  const featureId = stone.id;
  const selections = stoneAnswers(benefits, !!wizardFeature(build, entry, "potentStone"));
  const { lines } = resolveAcquirePlan(option, { build, entity, characterLevel: sheet.calculated.level, classId, featureId, selections });
  const keys = lines.filter(line => line.apply && !line.alreadyPresent && line.unticked !== "choice").map(line => line.key);
  const acquired = await resolver.acquire({ build, entity }, { optionId: option.id, classId, featureId, selections, keys }, "stone");
  // Lending or crumbling turns off the second question, including the sense or resistance it granted.
  const state = await resolver.askedAnswers(build, acquired);
  const released = await resolver.released(build, state.build);
  return { ...state, build: await resolver.carriedRanks(build, released) };
}
