import type { PcDruidAction, PcDruidBeastChoice, PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcBuild, PcPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";

export const FLUID_FORMS_MARK = "effect.druid=fluid-forms";
export const EFA_SHIFTER_MARK = "effect.druid=efa-shifter";
const boon = "Boon of Fluid Forms";

/** Match the acquired feat and its own counter. A Wizard's Shapechanger is a different award. */
export function fluidFormsPool(build: PcBuild): PcPoolId | undefined {
  if (!build.pools.some(pool => pool.resourceKey === "shapechanger")) return;
  const feat = build.features.find(feature => feature.category === "feat" && feature.source.name === boon
    && feature.source.book === "FRHoF" && !feature.source.custom);
  if (!feat || build.classes.reduce((level, entry) => level + entry.level, 0) < 19) return;
  return build.pools.find(pool => pool.resourceKey === "shapechanger" && pool.source?.name === boon && pool.source.book === "FRHoF"
    && !pool.source.custom && (feat.source.applied?.includes(FLUID_FORMS_MARK)
      || (feat.source.catalogId !== undefined && feat.source.catalogId === pool.source.catalogId)))?.id;
}

/** Hardy Transformation increases a new grant exactly once, before the choice to keep existing temporary HP. */
export const shiftingHp = (amount: number, fluid: PcPoolId | undefined) => amount > 0 && fluid ? amount + 20 : amount;

/** Only the Eberron: Forge of the Artificer printing calls this a shape-shift here.
 * The species supplies the pool, and the selected lineage determines the additional die. */
export function hardyShifting(build: PcBuild) {
  const species = build.species;
  if (species?.name !== "Shifter" || species.book !== "EFA" || species.custom) return;
  const lineage = build.features.find(feature => feature.from?.ref === "species" && feature.from.choice === "lineage")?.source;
  if (!lineage || lineage.book !== "EFA" || lineage.custom ||
    !/^Shifter – (Beasthide|Longtooth|Swiftstride|Wildhunt)$/.test(lineage.name)) return;
  if (!lineage.applied?.includes(EFA_SHIFTER_MARK) && (species.catalogId === undefined || lineage.catalogId === undefined)) return;
  const pool = build.pools.find(row => row.resourceKey === "shifting" && row.source?.name === species.name
    && row.source.book === "EFA" && !row.source.custom);
  if (!pool || !fluidFormsPool(build)) return;
  return { id: pool.id, beasthide: lineage.name === "Shifter – Beasthide" };
}

export const isBeast = ({ creatureType }: Pick<PcDruidBeastChoice, "creatureType">) =>
  creatureType === undefined || creatureType === "beast";

export function eligibleShapechanger(creature: Pick<PcDruidBeastChoice, "cr" | "creatureType" | "hp">) {
  return creature.hp > 0 && creature.cr >= 0 && creature.cr <= 10 && (isBeast(creature)
    || creature.creatureType === "humanoid" || creature.creatureType === "monstrosity");
}

/** A creature chosen on the board is resolved privately by the server. The public picker summary is enough to route payment. */
export function shapechangerNeedsBoard(sheet: PcSheet, action: PcDruidAction) {
  if (sheet.context.authority.kind !== "live" || (action.kind !== "fluidForm" && action.kind !== "guardian")) return false;
  const entry = sheet.druidBeasts?.find(row => row.id === action.beastId);
  return !!entry && entry.hp > 0 && !(action.keepTemp && sheet.vitals.tempHp > 0);
}

export function fluidSnapshot(state: PcDruidPlay) {
  return state.shape?.form === "fluid" && state.shape.fluidAt === state.fluid?.at ? state.fluid?.beast : undefined;
}
