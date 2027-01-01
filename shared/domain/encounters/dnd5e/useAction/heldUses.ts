import type { PcFeature, PcSheet } from "../../../../DTO/pcSheets/types.js";
import type { FeatureUse } from "../../../dnd5e/featureUse.js";
import { pcBranchSelected } from "../pcBranchMarks.js";
import { pcMonk } from "../pcMonk/grants.js";

export interface HeldUse {
  feature: PcFeature;
  use: FeatureUse;
  option: { id: number; revision: number };
}

export type HeldSheet = Pick<PcSheet, "build" | "featureCatalog">;
/** Uses name each other by key within one class, so that those of two classes never meet. */
const names = (field: "replaces" | "with", one: Pick<HeldUse, "feature" | "use">, other: Pick<HeldUse, "feature" | "use">) =>
  one.use[field] === other.use.key && one.feature.classId === other.feature.classId;

/** What a character has now. A feature that was exchanged stays on the sheet for Undo, and does nothing. */
export function activeFeatures(build: HeldSheet["build"]): PcFeature[] {
  const dormant = pcMonk(build)?.dormant;
  return build.features.filter(({ id }) => !dormant?.has(id));
}

export const chosenUse = (active: PcFeature[], feature: PcFeature, use: FeatureUse) =>
  (!use.branch || pcBranchSelected(use.branch, feature.choices)) &&
  (!use.requiresFeature || feature.classId !== undefined && active.some(other => other.id !== feature.id && other.classId === feature.classId
    && other.source.catalogId !== undefined && other.source.name === use.requiresFeature && (!use.requiresBook || other.source.book === use.requiresBook)));

/** The uses of the features on a sheet, by the options they are linked to, without those that a better version replaces. */
export function heldUses({ build, featureCatalog }: HeldSheet): HeldUse[] {
  const active = activeFeatures(build);
  const all = active.flatMap((feature): HeldUse[] => {
    const id = feature.source.catalogId, option = id === undefined ? undefined : featureCatalog?.[id];
    return id === undefined || !option?.uses ? [] : option.uses.filter(use => chosenUse(active, feature, use)).map(use => ({ feature, use, option: { id, revision: option.revision } }));
  });
  return all.filter(held => !all.some(other => names("replaces", other, held)));
}
